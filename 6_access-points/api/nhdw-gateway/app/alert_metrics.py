"""Alertable-metric registry — the one declarative catalogue every alert
surface reads from: the evaluator (routes/alerts.py), the
``GET /api/alerts/metrics`` endpoint, the internal-bi + admin alert-authoring
UIs, and the assistant ``author_alert`` chip.

A metric is described once, here, by a :class:`MetricDef`:

  * identity + presentation — ``key``, ``label``, ``unit``, ``description``
  * provenance              — the Trino ``mart`` (schema.table) + ``value_column``
                              it is computed from
  * ``scope_dims``          — the dimensions it can be filtered on
                              (region / disease / commodity …) with the option
                              lists the UI + chip pick from, plus a resolver that
                              turns a user token into the canonical value(s)
  * ``default_op`` + ``threshold`` — a sensible comparator and the threshold
                              bounds/kind (``probability`` / ``rate`` in 0..1 vs
                              a raw ``count`` number)
  * ``signal``              — an async resolver returning the live signal
                              (per-scope value + the period it was observed)
  * ``format_message``      — the human sentence a fired notification carries

Adding a metric = adding one :func:`_register` call below. The evaluator, the
endpoint, the create-subscription validation and both dashboards pick it up
with no further wiring — nothing downstream hard-codes a metric any more.

IMPORT NOTE: everything evaluated at module-import time is stdlib-only
(``dataclasses`` / ``itertools``), so the pure matching + validation + message
logic is unit-testable without the gateway's runtime deps. ``trino_client`` and
``fetchers`` are imported LAZILY inside the signal resolvers — they run only
under a live evaluation.
"""
from __future__ import annotations

import itertools
from dataclasses import dataclass
from typing import Any, Awaitable, Callable

# ── reconciliation vocabularies (the widget/model/mart tokens differ) ────────
# UI disease key → mart disease_code (only diseases that carry a forecast).
_DISEASE_CODE = {
    "cholera": "CHOL", "awd": "CHOL", "measles": "MEA", "malaria": "MAL",
    "meningitis": "MEN", "dengue": "DENG", "yellowfever": "YF",
    "typhoid": "TYPH", "tetanus": "NNT",
}
# mart disease_code → display label (notification message / UI).
_CODE_LABEL = {
    "CHOL": "Cholera (AWD)", "MEA": "Measles", "MAL": "Malaria",
    "MEN": "Meningitis", "DENG": "Dengue fever", "YF": "Yellow fever",
    "TYPH": "Typhoid fever", "NNT": "Neonatal tetanus",
    "TB": "Tuberculosis", "RELF": "Relapsing fever",
}
# SPA region name → mart region_id (2-letter org-unit code).
_REGION_ID = {
    "Addis Ababa": "AA", "Afar": "AF", "Amhara": "AM", "Benishangul Gumuz": "BG",
    "Central Ethiopia": "CE", "Dire Dawa": "DD", "Gambella": "GA",
    "Harari": "HA", "Oromia": "OR", "Sidama": "SI", "Somali": "SO",
    "South Ethiopia": "SE", "South West Ethiopia": "SW", "Tigray": "TI",
}
_REGION_NAME = {v: k for k, v in _REGION_ID.items()}

# Tracer commodity names — the EXACT bi_supply.mart_supply_region_stock
# commodity_name strings (the code IS the name there). Copied from the SPA's
# biApp.COMMODITIES + the filters.yaml `commodity` catalog rather than shared
# (per the dashboards repetition rule) so the chip + authoring UIs can emit
# canonical names. Reference data; drift is caught by the honest "no signal ⇒
# never fires" path.
_COMMODITIES = (
    "Amlodipine 5mg", "Amoxicillin 250 DT", "Artemether-Lumefantrine",
    "BCG vaccine", "COVID-19 vaccine", "Combined oral contracept.",
    "Depo-Provera", "Fortified blended food", "GeneXpert cartridge",
    "HIV RDT kit", "HPV vaccine", "IPV (inactivated polio)", "Implanon NXT",
    "Insulin · regular 100 IU", "Iron-folate", "Isoniazid 300mg",
    "LLIN bed net", "Losartan 50mg", "Magnesium sulphate 50%",
    "Malaria RDT pf/pv", "Measles-Rubella", "Metformin 500mg", "OPV trivalent",
    "ORS sachet", "Oxytocin 10 IU/ml", "PCV-13", "Paracetamol 500mg",
    "Pediatric ART", "Pentavalent DTwP-HepB-Hib", "RHZE fixed-dose combo",
    "RUTF (ready-to-use)", "Rotavirus vaccine", "TLD · adult ART",
    "Tetanus toxoid",
)

_OPS = (">=", ">", "<=", "<")


# ── scope-dim resolvers (token → canonical present value(s)) ─────────────────
def _resolve_disease(token: str, present: set[str]) -> list[str]:
    """'all' → every disease present; a UI key or raw code → that code; an
    unmappable token → [] (no signal ⇒ never fires — honest)."""
    if not token or token == "all":
        return sorted(present)
    code = _DISEASE_CODE.get(token) or (
        token.upper() if token.upper() in _CODE_LABEL else None)
    return [code] if code and code in present else []


def _resolve_region(token: str, present: set[str]) -> list[str]:
    if not token or token == "all":
        return sorted(present)
    reg = _REGION_ID.get(token) or (
        token.upper() if token.upper() in _REGION_NAME else None)
    return [reg] if reg and reg in present else []


def _resolve_commodity(token: str, present: set[str]) -> list[str]:
    if not token or token == "all":
        return sorted(present)
    if token in present:
        return [token]
    low = token.strip().lower()
    for c in present:
        if c.lower() == low:
            return [c]
    return []


def _num(x: float) -> str:
    """Pretty-print a threshold: drop a trailing .0 so '1.0 months' reads '1'."""
    return str(int(x)) if float(x).is_integer() else f"{x:g}"


# ── data structures ──────────────────────────────────────────────────────────
@dataclass(frozen=True)
class ScopeDim:
    key: str                                   # canonical key used in scope{}
    label: str                                 # human label (UI)
    resolve: Callable[[str, set[str]], list[str]]
    legacy_key: str | None = None              # pre-generalization top-level key
    options: tuple[tuple[str, str], ...] | None = None   # (value, label) pairs
    free_text: bool = False                    # True = accept any string

    def option_values(self) -> set[str]:
        return {v for v, _ in (self.options or ())}


@dataclass(frozen=True)
class Threshold:
    kind: str            # 'probability' | 'rate' | 'count'
    minimum: float
    maximum: float | None
    step: float
    default: float
    display: str         # 'percent' (value is a 0..1 fraction) | 'number'


@dataclass
class Signal:
    """A metric's live signal.

    ``cells`` maps a scope tuple (values in the metric's ``scope_dims`` order)
    to ``(value, period)`` where ``period`` is an ``int`` (yyyyww for weekly,
    yyyymm for monthly) used for idempotent per-period firing. ``present`` maps
    each ``dim.key`` to the set of values seen, so an 'all' subscription fans
    out to every present value.
    """
    cells: dict[tuple[str, ...], tuple[float, int]]
    present: dict[str, set[str]]


@dataclass(frozen=True)
class MetricDef:
    key: str
    label: str
    unit: str
    description: str
    mart: str
    value_column: str
    scope_dims: tuple[ScopeDim, ...]
    default_op: str
    threshold: Threshold
    signal: Callable[[], Awaitable[Signal]]
    format_message: Callable[..., str]
    # The alert_notification table keeps two text scope columns (disease,
    # geography) + a (sub, disease, geography, signal_period) dedup index. For a
    # generic metric these are just two scope slots: a dim.key routes that dim's
    # value into the column; None routes the metric key, so the slot is NEVER
    # NULL (a NULL would defeat the unique dedup index → duplicate firings).
    notif_disease_dim: str | None
    notif_geography_dim: str | None


# ── signal resolvers (lazy trino import — only run under a live evaluation) ──
async def _signal_alarm_probability() -> Signal:
    """Latest-week peak alarm probability per (disease_code, region_id), read
    through Trino (cross-catalog: marts + ops) — identical to the dz-* fetchers
    and the original _alarm_signal."""
    from . import trino_client
    from .fetchers import _ml_latest_run
    from .settings import settings

    model = settings.ALERT_EVAL_MODEL or "ears"
    sql = (
        f"WITH ml AS ({_ml_latest_run(model)}), "
        f"mlx AS (SELECT max(year * 100 + week) AS yw FROM ml), "
        f"scope AS (SELECT DISTINCT woreda_uid, region_id, disease_code "
        f'FROM marts.bi_idsr."mart_idsr_disease_weekly") '
        f"SELECT s.disease_code AS disease_code, s.region_id AS region_id, "
        f"max(m.alarm_prob) AS alarm_prob, "
        f"max(m.year * 100 + m.week) AS signal_period "
        f"FROM ml m CROSS JOIN mlx "
        f"JOIN scope s ON s.woreda_uid = m.district AND s.disease_code = m.disease "
        f"WHERE m.year * 100 + m.week = mlx.yw GROUP BY 1, 2")
    res = await trino_client.query(sql)
    cells: dict[tuple[str, ...], tuple[float, int]] = {}
    diseases: set[str] = set()
    regions: set[str] = set()
    for r in res.get("rows", []):
        code, reg = r.get("disease_code"), r.get("region_id")
        if code is None or reg is None:
            continue
        prob = float(r["alarm_prob"]) if r.get("alarm_prob") is not None else 0.0
        period = int(r["signal_period"]) if r.get("signal_period") is not None else 0
        cells[(code, reg)] = (prob, period)
        diseases.add(code)
        regions.add(reg)
    return Signal(cells=cells, present={"disease": diseases, "geography": regions})


async def _signal_stockout_rate() -> Signal:
    """Per region, the share of tracer commodities with under one month of
    supply at the LATEST reporting month (bi_supply.mart_supply_region_stock).
    Value is a 0..1 fraction; period = yyyymm of the latest month."""
    from . import trino_client

    sql = (
        "WITH smx AS (SELECT max(month_id) AS m "
        "FROM marts.bi_supply.mart_supply_region_stock) "
        "SELECT s.region_id AS region_id, "
        "CAST(SUM(CASE WHEN s.mos IS NOT NULL AND s.mos < 1 THEN 1 ELSE 0 END) AS double) "
        "/ NULLIF(SUM(CASE WHEN s.mos IS NOT NULL THEN 1 ELSE 0 END), 0) AS value, "
        "CAST(replace(max(smx.m), '-', '') AS integer) AS period "
        "FROM marts.bi_supply.mart_supply_region_stock s CROSS JOIN smx "
        "WHERE s.month_id = smx.m GROUP BY s.region_id")
    res = await trino_client.query(sql)
    cells: dict[tuple[str, ...], tuple[float, int]] = {}
    regions: set[str] = set()
    for r in res.get("rows", []):
        reg = r.get("region_id")
        if reg is None or r.get("value") is None:
            continue
        val = float(r["value"])
        period = int(r["period"]) if r.get("period") is not None else 0
        cells[(reg,)] = (val, period)
        regions.add(reg)
    return Signal(cells=cells, present={"region": regions})


async def _signal_months_of_supply() -> Signal:
    """Per (commodity, region), the lowest months-of-supply at the LATEST
    reporting month (bi_supply.mart_supply_region_stock). Value is a raw month
    count; period = yyyymm of the latest month."""
    from . import trino_client

    sql = (
        "WITH smx AS (SELECT max(month_id) AS m "
        "FROM marts.bi_supply.mart_supply_region_stock) "
        "SELECT s.commodity_name AS commodity, s.region_id AS region_id, "
        "MIN(s.mos) AS value, "
        "CAST(replace(max(smx.m), '-', '') AS integer) AS period "
        "FROM marts.bi_supply.mart_supply_region_stock s CROSS JOIN smx "
        "WHERE s.month_id = smx.m AND s.mos IS NOT NULL "
        "GROUP BY s.commodity_name, s.region_id")
    res = await trino_client.query(sql)
    cells: dict[tuple[str, ...], tuple[float, int]] = {}
    commodities: set[str] = set()
    regions: set[str] = set()
    for r in res.get("rows", []):
        com, reg = r.get("commodity"), r.get("region_id")
        if com is None or reg is None or r.get("value") is None:
            continue
        val = float(r["value"])
        period = int(r["period"]) if r.get("period") is not None else 0
        cells[(com, reg)] = (val, period)
        commodities.add(com)
        regions.add(reg)
    return Signal(cells=cells,
                  present={"commodity": commodities, "region": regions})


# ── message formatters ───────────────────────────────────────────────────────
def _fmt_alarm(scope_map, value, op, thr, period):
    code = scope_map.get("disease")
    reg = scope_map.get("geography")
    dlabel = _CODE_LABEL.get(code, code)
    rname = _REGION_NAME.get(reg, reg)
    yr, wk = period // 100, period % 100
    return (f"{dlabel} alarm probability reached {round(value * 100)}% "
            f"in {rname} (threshold {op} {round(thr * 100)}%), "
            f"forecast week {yr}-W{wk:02d}.")


def _fmt_stockout_rate(scope_map, value, op, thr, period):
    reg = scope_map.get("region")
    rname = _REGION_NAME.get(reg, reg)
    yr, mo = period // 100, period % 100
    return (f"Commodity stockout rate reached {round(value * 100)}% "
            f"in {rname} (threshold {op} {round(thr * 100)}%), "
            f"as of {yr}-{mo:02d}.")


def _fmt_mos(scope_map, value, op, thr, period):
    com = scope_map.get("commodity")
    reg = scope_map.get("region")
    rname = _REGION_NAME.get(reg, reg)
    yr, mo = period // 100, period % 100
    return (f"{com} is down to {value:.1f} months of supply in {rname} "
            f"(threshold {op} {_num(thr)} months), as of {yr}-{mo:02d}.")


# ── option lists (shared by the catalogue endpoint + validation) ─────────────
REGION_OPTIONS = tuple(
    (code, name) for name, code in sorted(_REGION_ID.items()))
# Only diseases that actually carry a surveillance forecast (the signal domain).
DISEASE_OPTIONS = (
    ("cholera", "Cholera (AWD)"), ("measles", "Measles"), ("malaria", "Malaria"),
    ("meningitis", "Meningitis"), ("dengue", "Dengue fever"),
    ("yellowfever", "Yellow fever"), ("typhoid", "Typhoid fever"),
    ("tetanus", "Neonatal tetanus"),
)
COMMODITY_OPTIONS = tuple((c, c) for c in _COMMODITIES)


# ── the registry ─────────────────────────────────────────────────────────────
REGISTRY: dict[str, MetricDef] = {}


def _register(md: MetricDef) -> None:
    REGISTRY[md.key] = md


_register(MetricDef(
    key="alarm_probability",
    label="Disease outbreak alarm probability",
    unit="%",
    description=("Peak EARS alarm probability for a disease in a region at the "
                 "latest forecast week — the signal the disease-surveillance "
                 "widgets render."),
    mart="marts.bi_idsr.mart_idsr_disease_weekly",
    value_column="alarm_prob",
    scope_dims=(
        ScopeDim(key="disease", label="Disease", resolve=_resolve_disease,
                 legacy_key="disease", options=DISEASE_OPTIONS),
        ScopeDim(key="geography", label="Region", resolve=_resolve_region,
                 legacy_key="geography", options=REGION_OPTIONS),
    ),
    default_op=">=",
    threshold=Threshold("probability", 0.0, 1.0, 0.05, 0.6, "percent"),
    signal=_signal_alarm_probability,
    format_message=_fmt_alarm,
    notif_disease_dim="disease",
    notif_geography_dim="geography",
))

_register(MetricDef(
    key="stockout_rate",
    label="Commodity stockout rate",
    unit="%",
    description=("Share of tracer commodities in a region with under one month "
                 "of supply at the latest reporting month "
                 "(bi_supply.mart_supply_region_stock)."),
    mart="marts.bi_supply.mart_supply_region_stock",
    value_column="mos",
    scope_dims=(
        ScopeDim(key="region", label="Region", resolve=_resolve_region,
                 options=REGION_OPTIONS),
    ),
    default_op=">=",
    threshold=Threshold("rate", 0.0, 1.0, 0.05, 0.2, "percent"),
    signal=_signal_stockout_rate,
    format_message=_fmt_stockout_rate,
    notif_disease_dim=None,
    notif_geography_dim="region",
))

_register(MetricDef(
    key="months_of_supply",
    label="Months of supply (commodity)",
    unit="months",
    description=("Lowest months-of-supply for a commodity in a region at the "
                 "latest reporting month — alert when it drops below your floor "
                 "(bi_supply.mart_supply_region_stock)."),
    mart="marts.bi_supply.mart_supply_region_stock",
    value_column="mos",
    scope_dims=(
        ScopeDim(key="commodity", label="Commodity", resolve=_resolve_commodity,
                 options=COMMODITY_OPTIONS),
        ScopeDim(key="region", label="Region", resolve=_resolve_region,
                 options=REGION_OPTIONS),
    ),
    default_op="<",
    threshold=Threshold("count", 0.0, None, 0.5, 1.0, "number"),
    signal=_signal_months_of_supply,
    format_message=_fmt_mos,
    notif_disease_dim="commodity",
    notif_geography_dim="region",
))


# ── public helpers ───────────────────────────────────────────────────────────
def get(metric: str) -> MetricDef | None:
    return REGISTRY.get(metric)


def catalogue() -> list[dict[str, Any]]:
    """Serialisable metric catalogue for the /api/alerts/metrics endpoint, the
    authoring UIs, and the chip's injected tool description."""
    out: list[dict[str, Any]] = []
    for md in REGISTRY.values():
        t = md.threshold
        out.append({
            "key": md.key,
            "label": md.label,
            "unit": md.unit,
            "description": md.description,
            "mart": md.mart,
            "value_column": md.value_column,
            "default_op": md.default_op,
            "ops": list(_OPS),
            "threshold": {
                "kind": t.kind, "min": t.minimum, "max": t.maximum,
                "step": t.step, "default": t.default, "display": t.display,
            },
            "scope_dims": [
                {
                    "key": d.key, "label": d.label, "free_text": d.free_text,
                    "options": [{"value": v, "label": lab}
                                for v, lab in (d.options or ())],
                }
                for d in md.scope_dims
            ],
        })
    return out


def effective_scope(spec: dict, md: MetricDef) -> dict[str, str]:
    """Build the scope dict for a (possibly legacy) trigger_spec: prefer the
    generic ``scope`` map, then fold in any pre-generalization top-level key
    (``disease`` / ``geography``) so existing disease rows still resolve."""
    scope = dict(spec.get("scope") or {})
    for d in md.scope_dims:
        if d.key not in scope and d.legacy_key and spec.get(d.legacy_key) is not None:
            scope[d.key] = spec.get(d.legacy_key)
    return scope


def compare(op: str, value: float, thr: float) -> bool:
    return {">=": value >= thr, ">": value > thr,
            "<=": value <= thr, "<": value < thr}.get(op, value >= thr)


def validate_rule(metric: str, scope: dict | None, op: str | None,
                  threshold: Any) -> tuple[str, dict[str, str], str, float]:
    """Validate a proposed alert rule against the registry (pure — no DB).

    Returns ``(metric, canonical_scope, op, threshold)`` with every scope dim
    defaulted to 'all' where absent. Raises :class:`ValueError` on an unknown
    metric, a bad comparator, an out-of-bounds threshold, an unknown scope
    dimension, or a scope value outside a dim's option list.
    """
    md = REGISTRY.get(metric)
    if md is None:
        raise ValueError(
            f"unknown metric '{metric}' — choose one of {sorted(REGISTRY)}")
    op = op or md.default_op
    if op not in _OPS:
        raise ValueError(f"invalid comparator '{op}' — use one of {list(_OPS)}")
    try:
        thr = float(threshold)
    except (TypeError, ValueError):
        raise ValueError("threshold must be a number")
    t = md.threshold
    hi_ok = t.maximum is None or thr <= t.maximum
    if thr < t.minimum or not hi_ok:
        hi = "∞" if t.maximum is None else t.maximum
        raise ValueError(
            f"threshold {thr} is out of range for {metric} ({t.minimum}..{hi})")
    dim_keys = {d.key for d in md.scope_dims}
    canonical: dict[str, str] = {}
    for k, v in (scope or {}).items():
        if k not in dim_keys:
            raise ValueError(
                f"unknown scope dimension '{k}' for {metric}; "
                f"allowed: {sorted(dim_keys)}")
        canonical[k] = v
    for d in md.scope_dims:
        val = canonical.get(d.key, "all")
        if val in (None, "", "all"):
            canonical[d.key] = "all"
            continue
        if d.options and not d.free_text and str(val) not in d.option_values():
            raise ValueError(f"'{val}' is not a valid {d.label} for {metric}")
        canonical[d.key] = str(val)
    return md.key, canonical, op, thr


def match_subscription(spec: dict, signals: dict[str, Signal]) -> list[dict]:
    """Pure matcher: given a parsed ``trigger_spec`` and a ``{metric: Signal}``
    map, return the cells that FIRE. No DB, no network — the DB insert/email is
    the evaluator's job.

    Each returned entry carries ``metric``, ``scope`` (dim→value), ``value``,
    ``op``, ``threshold``, ``period``, the two notification column slots
    (``disease_slot`` / ``geography_slot`` — never empty) and the ``message``.
    Honours 'all' fan-out and each dim's resolver.
    """
    metric = spec.get("metric") or "alarm_probability"
    md = REGISTRY.get(metric)
    if md is None:
        return []
    thr = spec.get("threshold")
    if thr is None:
        return []
    try:
        thr = float(thr)
    except (TypeError, ValueError):
        return []
    op = spec.get("op") or md.default_op
    sig = signals.get(metric)
    if sig is None:
        return []
    scope = effective_scope(spec, md)
    per_dim: list[list[str]] = []
    for d in md.scope_dims:
        token = scope.get(d.key, "all")
        per_dim.append(d.resolve(token, sig.present.get(d.key, set())))
    fired: list[dict] = []
    for combo in itertools.product(*per_dim):
        cell = sig.cells.get(tuple(combo))
        if not cell:
            continue
        value, period = cell
        if value is None or not compare(op, value, thr):
            continue
        scope_map = {d.key: combo[i] for i, d in enumerate(md.scope_dims)}
        disease_slot = (scope_map.get(md.notif_disease_dim)
                        if md.notif_disease_dim else metric) or metric
        geography_slot = (scope_map.get(md.notif_geography_dim)
                          if md.notif_geography_dim else "all") or "all"
        fired.append({
            "metric": metric,
            "scope": scope_map,
            "value": value,
            "op": op,
            "threshold": thr,
            "period": period,
            "disease_slot": disease_slot,
            "geography_slot": geography_slot,
            "message": md.format_message(scope_map, value, op, thr, period),
        })
    return fired


def notif_labels(metric: str, disease_slot: str | None,
                 geography_slot: str | None) -> tuple[str | None, str | None]:
    """(label for the disease-column value, label for the geography-column
    value) — how the notifications API renders a fired alert honestly per
    metric. Disease codes → disease names; region ids → region names; a metric
    with no disease dim labels that slot with the metric's own label."""
    md = REGISTRY.get(metric)
    if md is None:
        return disease_slot, geography_slot
    if md.notif_geography_dim in (None, "geography", "region"):
        geo_label = _REGION_NAME.get(geography_slot, geography_slot)
    else:
        geo_label = geography_slot
    if md.notif_disease_dim == "disease":
        dis_label = _CODE_LABEL.get(disease_slot, disease_slot)
    elif md.notif_disease_dim is None:
        dis_label = md.label
    else:
        dis_label = disease_slot
    return dis_label, geo_label
