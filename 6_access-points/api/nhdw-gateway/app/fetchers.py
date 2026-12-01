"""Widget data fetchers — bind a widget_id to a REAL mart query through Trino.

Each Fetcher declares (a) its mart (Trino `marts.<schema>.<table>`), (b) the OPA
resource attributes (subject/data_class/granularity/sensitivity) so the widget_data
endpoint can ask OPA for a decision with a COMPLETE payload — which is what lets OPA
ALLOW legitimate reads instead of denying on a missing data_class — and (c) the
column each row_filter dimension maps to, so OPA's `row_filter` obligation (from the
caller's granted scope) is AND-applied to the query.

Global-filter reactivity: the widget_data endpoint folds the UI filter bar's
validated params (geography/programme/period) into the row_filter via
`merge_ui_filters` (NARROW-ONLY — the UI can never widen the OPA scope), and
`period_col`/`period_kind` bind each widget's native time column so the period
filter becomes a rolling window anchored at the scoped data's max date (never
now(); the demo data ends mid-2026). `widget_supports()` exposes the per-widget
dim support to the dashboard-spec resolver (the additive supports{} key).

Widgets with no fetcher fall back to the permitted-stub. The fetcher declares its own
OPA attrs on purpose: the ops_perm.mart_attrs catalog uses names that don't match the
real dbt mart schemas, so binding + attrs live together here as the source of truth.

ML-fed widgets (the EWARS dz-* family) additionally join the marts to the LIVE
model predictions in ops_ml.ml_predictions through Trino's `ops` catalog
(cross-catalog join; 1_infrastructure/k8s/base/trino.yaml). Their `params_spec`
declares allowlist-validated server-side params (?model=, ?metric=) — the only
request values ever spliced into SQL text.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any, Callable

from . import trino_client
from .dimensions import DIMENSIONS

log = logging.getLogger("gateway.fetchers")


def _in_clause(col: str, values) -> str:
    lits = ",".join("'" + str(v).replace("'", "''") + "'" for v in values)
    return f'"{col}" IN ({lits})'


# ── period windows (global-filter reactivity) ──────────────────────────────
# The UI's period filter sends one of these canonical keys (they mirror the
# ops_perm.filter 'period' catalog row AND biApp.ts PERIOD_OPTS — change one,
# change all three). Every window is a ROLLING window anchored at the DATA'S
# max date (the existing fetchers' max(week_start) idiom) — never now(), since
# the demo data ends mid-2026. The anchor is computed over the SAME geo/prog-
# scoped subset the query reads, so a scoped view keeps its own latest window.
PERIOD_KEYS = ("last_4wk", "last_12wk", "last_6mo", "last_12mo", "last_24mo", "ytd", "efy_ytd")

# date-typed window templates: {e} = the date expression, {a} = its scoped max.
_PERIOD_DATE_WINDOWS = {
    "last_4wk":  "{e} > date_add('day', -28, {a})",
    "last_12wk": "{e} > date_add('day', -84, {a})",
    "last_6mo":  "{e} > date_add('month', -6, {a})",
    "last_12mo": "{e} > date_add('month', -12, {a})",
    "last_24mo": "{e} > date_add('month', -24, {a})",
    "ytd":       "{e} >= date_trunc('year', {a})",
}
# month-grain ('YYYY-MM' varchar) windows: months back INCLUSIVE of the anchor
# month (11 back + anchor = 12 months). last_4wk ≈ the anchor month.
_PERIOD_MONTHS_BACK = {"last_4wk": 0, "last_12wk": 2, "last_6mo": 5,
                       "last_12mo": 11, "last_24mo": 23}


def _period_clause(value: str, col: str, kind: str, fq_table: str,
                   scope_clauses: tuple[str, ...] = ()) -> str:
    """SQL predicate restricting `col` to the rolling window `value`, anchored
    at max(col) over `fq_table` (with the caller's geo/prog scope applied so
    the anchor follows the scoped data, not the global table).

    kind: 'date'     → col is a DATE (week_start, declared_date, ...)
          'month'    → col is a 'YYYY-MM' varchar (month_id; lexicographic >=)
          'iso_week' → col is a zero-padded 'YYYY-Www' varchar (converted via
                       from_iso8601_date; NON-padded '2026W9' is NOT supported)
          'year'     → col is a 'YYYY' varchar (year_id) — the coarsest honest
                       cut: sub-year windows + ytd collapse to the anchor year,
                       last_24mo to the anchor + previous year

    `value` is allowlist-validated here — this is the only guard between a
    query param and SQL text, keep it strict."""
    if value not in PERIOD_KEYS:
        raise ValueError(f"period={value!r} not allowed; valid: {sorted(PERIOD_KEYS)}")
    if kind not in ("date", "month", "iso_week", "year"):
        raise ValueError(f"unknown period_kind {kind!r}")
    scope_where = (" WHERE " + " AND ".join(scope_clauses)) if scope_clauses else ""
    if kind == "year":
        anchor = f'(SELECT max("{col}") FROM {fq_table}{scope_where})'
        if value == "last_24mo":
            return f'"{col}" >= CAST(CAST({anchor} AS integer) - 1 AS varchar)'
        # year grain is coarser than the EFY boundary → efy_ytd == ytd == anchor year
        return f'"{col}" >= {anchor}'
    if kind == "month":
        anchor = f'(SELECT max("{col}") FROM {fq_table}{scope_where})'
        if value == "ytd":
            return f'"{col}" >= substr({anchor}, 1, 4) || \'-01\''
        if value == "efy_ytd":
            # Ethiopian fiscal/HMIS year = Hamle..Sene ≈ July..June (§2.8.3).
            # EFY start month = July of the anchor's year if the anchor month
            # is >= July, else July of the previous year.
            ay = f'CAST(substr({anchor}, 1, 4) AS integer)'
            am = f'CAST(substr({anchor}, 6, 2) AS integer)'
            efy_start = (f'CAST(IF({am} >= 7, {ay}, {ay} - 1) AS varchar) || \'-07\'')
            return f'"{col}" >= {efy_start}'
        n = _PERIOD_MONTHS_BACK[value]
        return (f'"{col}" >= date_format(date_add(\'month\', -{n}, '
                f'date_parse({anchor} || \'-01\', \'%Y-%m-%d\')), \'%Y-%m\')')
    expr = f'"{col}"' if kind == "date" else f'from_iso8601_date("{col}" || \'-1\')'
    anchor = f'(SELECT max({expr}) FROM {fq_table}{scope_where})'
    if value == "efy_ytd":
        # July 1 (Hamle-boundary) of the EFY that contains the anchor date.
        efy_start = (f"IF(month({anchor}) >= 7, "
                     f"from_iso8601_date(format('%04d-07-01', year({anchor}))), "
                     f"from_iso8601_date(format('%04d-07-01', year({anchor}) - 1)))")
        return f'{expr} >= {efy_start}'
    return _PERIOD_DATE_WINDOWS[value].format(e=expr, a=anchor)


def _where_period(period: str | None, col: str, kind: str, fq_table: str) -> str:
    """' WHERE <period window>' or '' — for period_param fetchers whose bespoke
    cross-mart SQL applies the window to OTHER marts than the declared one."""
    return f" WHERE {_period_clause(period, col, kind, fq_table)}" if period else ""


def _and_period(period: str | None, col: str, kind: str, fq_table: str) -> str:
    """' AND <period window>' or '' — same, appended to an existing WHERE."""
    return f" AND {_period_clause(period, col, kind, fq_table)}" if period else ""


def _where(row_filter: dict[str, Any], *, geo_col: str | None,
           prog_col: str | None, commodity_col: str | None = None,
           period_col: str | None = None,
           period_kind: str = "date", fq_table: str | None = None) -> str:
    """Build a WHERE clause from the merged row_filter (OPA's scope obligation
    ∩ the UI's validated global-filter narrowing). Only dimensions the mart
    actually has a column for are applied. The period predicate goes into the
    SAME WHERE as geo/prog/commodity (it bounds the base CTE `b`), so every
    fetcher's internal max()-anchored window coherently narrows with it instead of
    stacking a second conflicting clause. commodity is a PLAIN UI filter (no OPA
    scope obligation ever carries it) applied exactly like geo/prog — the commodity
    clause precedes period so the period anchor follows the commodity-scoped data."""
    clauses: list[str] = []
    if geo_col and row_filter.get("geography"):
        clauses.append(_in_clause(geo_col, row_filter["geography"]))
    if prog_col and row_filter.get("programme"):
        clauses.append(_in_clause(prog_col, row_filter["programme"]))
    if commodity_col and row_filter.get("commodity"):
        clauses.append(_in_clause(commodity_col, row_filter["commodity"]))
    if period_col and fq_table and row_filter.get("period"):
        pv = row_filter["period"]
        pv = pv[0] if isinstance(pv, (list, tuple)) else pv
        clauses.append(_period_clause(str(pv), period_col, period_kind,
                                      fq_table, scope_clauses=tuple(clauses)))
    return (" WHERE " + " AND ".join(clauses)) if clauses else ""


# ── UI global-filter → row_filter merge (narrow-only) ──────────────────────
# The internal-bi filter bar's dims and the query-param spellings they may
# arrive under. 'geography' values are region ids ('OR'); the catalog governs
# them under filter id 'region', so both spellings are accepted.
FILTER_DIM_PARAMS: dict[str, tuple[str, ...]] = {
    "geography": ("geography", "region"),
    "programme": ("programme",),
    "period":    ("period",),
    "commodity": ("commodity",),
}


def merge_ui_filters(row_filter: dict[str, Any] | None,
                     ui_params: dict[str, Any]) -> dict[str, Any]:
    """Fold the UI's (already gate-2-validated) filter params into OPA's
    row_filter scope obligation. NARROW-ONLY: a UI value inside the scope
    replaces it ([OR] ∩ 'OR' → ['OR']); 'all'/absent keeps the scope
    unchanged; a value outside the scope keeps the (tighter) scope — the UI
    can never widen what OPA granted."""
    merged: dict[str, Any] = dict(row_filter or {})
    for dim, names in FILTER_DIM_PARAMS.items():
        val = next((str(ui_params[n]) for n in names
                    if ui_params.get(n) not in (None, "", "all")), None)
        if val is None:
            continue
        scope = merged.get(dim)
        if scope:
            if val in {str(v) for v in scope}:
                merged[dim] = [val]
            # else: out-of-scope value — keep the tighter OPA scope (never widen)
        else:
            merged[dim] = [val]
    return merged


@dataclass(frozen=True)
class Param:
    """A server-side widget query param (?model=, ?metric=) folded into the SQL.
    Allowlist-validated so only known literals ever reach the query text."""
    default: str
    allowed: tuple[str, ...]

    def resolve(self, name: str, raw: Any) -> str:
        val = str(raw) if raw not in (None, "") else self.default
        if val not in self.allowed:
            raise ValueError(
                f"{name}={val!r} not allowed; valid: {sorted(self.allowed)}")
        return val


# Disease-family models with batch forecasts in ops_ml.ml_predictions (MLflow
# registry @champion aliases). stockout_forecast is deliberately absent — its
# `district` is a commodity, not a woreda_uid.
DZ_MODELS = ("ears", "outbreak", "seasonal", "ewars_lite")


def _ml_latest_run(model: str) -> str:
    """Predictions of `model`'s most recent successful run, via the Trino `ops`
    catalog (nhdw_ops). Same latest-run pattern as routes/ml.py. `model` is
    already allowlist-validated by Param.resolve."""
    # The latest SUCCESSFUL run that actually produced predictions — a train run
    # is also status='success' but writes no ml_predictions, so filtering on
    # status alone can select a run with zero prediction rows (→ empty widgets).
    run = (f"SELECT r.id FROM ops.ops_ml.ml_run r WHERE r.model_name = '{model}' "
           f"AND r.status = 'success' "
           f"AND r.id IN (SELECT run_id FROM ops.ops_ml.ml_predictions WHERE model_name = '{model}') "
           f"ORDER BY r.finished_at DESC NULLS LAST LIMIT 1")
    return (f"SELECT * FROM ops.ops_ml.ml_predictions "
            f"WHERE model_name = '{model}' AND run_id = ({run})")


@dataclass
class Fetcher:
    schema: str                       # bi_idsr
    table: str                        # mart_idsr_disease_weekly
    subject: str                      # PRG/PT/HP/FAC/PRD → OPA resource.subject
    data_class: str                   # DC.PRO/DC.PRF/DC.STK/...
    sql: Callable[..., str]           # (fq_table, where_clause) -> SELECT ...
                                      # (+ a resolved-params dict when params_spec is set)
    granularity: str = "aggregate"
    sensitivity: str = "default"
    geo_col: str | None = None        # column for the geography row_filter (or None)
    prog_col: str | None = None       # column for the programme row_filter (or None)
    commodity_col: str | None = None  # column for the commodity UI filter (or None).
                                      # Plain narrowing dim (not an OPA scope obligation):
                                      # set on commodity-grain rm-* marts that carry a
                                      # commodity_name column; region-grain marts leave
                                      # it None (they honestly can't apply it).
    period_col: str | None = None     # the widget's native date/week/month column
                                      # (week_start, month_id, ...) — None = the mart
                                      # genuinely has no time dimension (honest
                                      # 'unsupported' signal, surfaces in supports{})
    period_kind: str = "date"         # 'date' | 'month' ('YYYY-MM') | 'iso_week' | 'year'
    period_param: bool = False        # bespoke cross-mart SQL: instead of a single
                                      # period_col clause, the sql callable takes a
                                      # period=<key|None> kwarg and applies its own
                                      # _where_period/_and_period windows per mart.
                                      # Counts as period support in supports{}.
    params_spec: dict[str, Param] | None = None   # server-side widget params
    geo_where: bool = False           # also pass wg=<geography-only WHERE> to the sql
                                      # callable, for a part of the query that the
                                      # programme does not narrow (IDSR reporting)

    def opa_attributes(self) -> dict[str, str]:
        return {"data_class": self.data_class, "granularity": self.granularity,
                "sensitivity": self.sensitivity}

    def supports(self) -> dict[str, bool]:
        """Which global-filter dims this widget's mart can honestly apply —
        drives the additive supports{} key in the resolved dashboard spec.
        supports.period=true MUST mean the SQL actually responds to the period
        param (via period_col OR the period_param seam) — never advertise a
        dim the query ignores (that would re-create the L1 bug per-widget)."""
        return {"geography": bool(self.geo_col), "programme": bool(self.prog_col),
                "period": bool(self.period_col) or self.period_param,
                "commodity": bool(self.commodity_col)}

    async def fetch(self, params: dict, row_filter: dict[str, Any]) -> dict[str, Any]:
        fq = f'marts.{self.schema}."{self.table}"'
        where = _where(row_filter, geo_col=self.geo_col, prog_col=self.prog_col,
                       commodity_col=self.commodity_col,
                       period_col=self.period_col, period_kind=self.period_kind,
                       fq_table=fq)
        args: list[Any] = [fq, where]
        if self.params_spec:
            args.append({name: spec.resolve(name, params.get(name))
                         for name, spec in self.params_spec.items()})
        kw: dict[str, Any] = {}
        if self.geo_where:
            kw["wg"] = _where(row_filter, geo_col=self.geo_col, prog_col=None)
        if self.period_param:
            pv = row_filter.get("period")
            pv = pv[0] if isinstance(pv, (list, tuple)) else pv
            period_val = str(pv) if pv else None
            if period_val is not None and period_val not in PERIOD_KEYS:
                raise ValueError(
                    f"period={period_val!r} not allowed; valid: {sorted(PERIOD_KEYS)}")
            query = self.sql(*args, period=period_val, **kw)
        else:
            query = self.sql(*args, **kw)
        res = await trino_client.query(query)
        return {"columns": res.get("columns", []), "rows": res.get("rows", []),
                "row_count": res.get("row_count", len(res.get("rows", [])))}


# ── Disease shared measures ────────────────────────────────────────────────
# A woreda-week without a case row had no cases: sums over the feed read a
# missing row as 0 (reporting itself is measured apart, from the expected list
# in bi_idsr.mart_idsr_reporting_completeness).
#
# Reference week. Every Disease summary, comparison, ranking and episode status
# anchors on the LAST COMPLETE ISO WEEK of the reference period, defined once in
# bi_idsr.mart_idsr_reference_week (the marts read the same row). The week that
# starts inside the period and ends after it (the partial week) is kept and
# shown with its own label, but never enters a complete-week comparison.
# Windows anchor on the same week for every scope, so a scope whose own last
# case is older still reports that week.
_IDSR_WEEKLY = "bi_idsr.mart_idsr_disease_weekly"
_IDSR_REF = "bi_idsr.mart_idsr_reference_week"
_IDSR_ANCHOR_WEEK = f"(SELECT anchor_week_start FROM {_IDSR_REF})"
_IDSR_PARTIAL_WEEK = f"(SELECT partial_week_start FROM {_IDSR_REF})"
# Year * 100 + ISO week of the anchor, for the ML predictions' (year, week) grain.
_IDSR_ANCHOR_YW = (f"(SELECT CAST(substr(anchor_iso_week, 1, 4) AS integer) * 100 "
                   f"+ CAST(substr(anchor_iso_week, 7, 2) AS integer) FROM {_IDSR_REF})")
# Older name, kept so any caller still compiles; it now means the anchor week.
_IDSR_LATEST_WEEK = _IDSR_ANCHOR_WEEK

# Complete-week windows for the page period filter, ending at the anchor week.
# The window is N whole ISO weeks (anchor included); Year to date and the
# Ethiopian fiscal year run from the first week starting on or after 1 January
# or 1 July of the anchor's year. No period = the card's own default length.
_PERIOD_WEEKS = {"last_4wk": 4, "last_12wk": 12, "last_6mo": 26, "last_12mo": 52, "last_24mo": 104}


def _anchor_window_start(period: str | None, default_weeks: int = 4) -> str:
    """SQL date: the Monday of the first week in the window that ends at the
    anchor week. `period` must already be allowlist-validated (PERIOD_KEYS)."""
    a = _IDSR_ANCHOR_WEEK
    if period is None:
        return f"date_add('day', -7 * {default_weeks - 1}, {a})"
    if period not in PERIOD_KEYS:
        raise ValueError(f"period={period!r} not allowed; valid: {sorted(PERIOD_KEYS)}")
    if period in _PERIOD_WEEKS:
        return f"date_add('day', -7 * {_PERIOD_WEEKS[period] - 1}, {a})"
    first = (f"date_trunc('year', {a})" if period == "ytd" else
             f"IF(month({a}) >= 7, from_iso8601_date(format('%04d-07-01', year({a}))), "
             f"from_iso8601_date(format('%04d-07-01', year({a}) - 1)))")
    # first Monday on or after the start date
    return f"date_add('day', MOD(8 - day_of_week({first}), 7), {first})"


def _prior_window_start(start: str) -> str:
    """SQL date: the start of the window of the same length just before `start`."""
    return f"date_add('day', -(date_diff('day', {start}, {_IDSR_ANCHOR_WEEK}) + 7), {start})"


def _and_where(w: str, pred: str) -> str:
    """Append one predicate to a ' WHERE ...' clause (or start one)."""
    return f"{w} AND {pred}" if w else f" WHERE {pred}"


def _sql_outbreaks_scoped(w: str) -> str:
    """mart_idsr_outbreaks rows with their disease's programme_id attached (from
    the weekly mart, one programme per disease), so `w` -- a WHERE over
    region_id / programme_id as _where builds it for the weekly mart -- scopes
    episodes exactly like the weekly rows."""
    return (f"SELECT * FROM (SELECT o.*, dp.programme_id FROM bi_idsr.mart_idsr_outbreaks o "
            f"LEFT JOIN (SELECT disease_code, max(programme_id) AS programme_id "
            f"FROM {_IDSR_WEEKLY} GROUP BY 1) dp ON dp.disease_code = o.disease_code) e{w}")


def _sql_active_episodes(w: str) -> str:
    """M1 Active outbreak episodes: mart_idsr_outbreaks rows with status
    'active' in the region / programme scope `w`. The mart measures status
    against the anchor week. One row: active_episodes, as_of_week."""
    return (f"SELECT count(*) FILTER (WHERE status = 'active') AS active_episodes, "
            f"{_IDSR_ANCHOR_WEEK} AS as_of_week FROM ({_sql_outbreaks_scoped(w)}) s")


def _sql_cases_latest_week(w: str) -> str:
    """M2 Cases in the last complete week: sum(new_cases) of
    mart_idsr_disease_weekly in the anchor week for the scope `w` (a WHERE over
    the weekly mart). The partial week's count comes back apart, with its start
    and the number of its days inside the reference period, for a separate label.
    One row: cases_latest_week, week_start, cases_partial_week,
    partial_week_start, partial_week_days."""
    return (f"SELECT CAST(COALESCE(sum(new_cases) FILTER (WHERE week_start = {_IDSR_ANCHOR_WEEK}), 0) AS bigint) "
            f"AS cases_latest_week, {_IDSR_ANCHOR_WEEK} AS week_start, "
            f"CAST(sum(new_cases) FILTER (WHERE week_start = {_IDSR_PARTIAL_WEEK}) AS bigint) AS cases_partial_week, "
            f"{_IDSR_PARTIAL_WEEK} AS partial_week_start, "
            f"(SELECT partial_week_days_in_period FROM {_IDSR_REF}) AS partial_week_days "
            f"FROM {_IDSR_WEEKLY}"
            f"{_and_where(w, f'week_start IN ({_IDSR_ANCHOR_WEEK}, {_IDSR_PARTIAL_WEEK})')}")


# ── dz-region-map SQL (aggregate map + weekly sparkline) ────────────────────
# Two shapes off the SAME fetcher/grant so the redesigned widget's sparkline
# needs no new widget id: default = one row per region (map + Top-5 + summary);
# ?spark=1 = the scoped region's weekly case series for the sidebar sparkline.
#
# Window: complete weeks ending at the anchor week; the page period sets the
# length (default 4 weeks). Incidence = cases in the window per 100,000 people
# of the woredas that report into IDSR (any disease), not the whole region: the
# feed covers 1 to 6 woredas per region. covered_woredas / covered_population
# name that denominator, per region and in total (the national rate over all
# covered woredas is returned beside the regional rows so the widget can show
# it next to the median of regional rates).
def _dz_map_pop_sql() -> str:
    """Per covered woreda: its region and DHIS2 population (POP-TOTAL, from
    bi_idsr.mart_ml_disease_input). Covered = reports into the IDSR feed."""
    return (f"SELECT d.region_id, d.woreda_uid, max(i.population) AS p "
            f"FROM (SELECT DISTINCT region_id, woreda_uid FROM {_IDSR_WEEKLY}) d "
            f"JOIN bi_idsr.mart_ml_disease_input i ON i.woreda_uid = d.woreda_uid "
            f"WHERE i.population IS NOT NULL GROUP BY 1, 2")


def _dz_region_map_sql(t: str, w: str, p: dict, period: str | None = None) -> str:
    ws = _anchor_window_start(period)
    return (
        f"WITH b AS (SELECT * FROM {t}{w}), "
        f"mx AS (SELECT {_IDSR_ANCHOR_WEEK} AS m, {ws} AS s), "
        f"reg AS (SELECT DISTINCT region_id FROM b), "
        f"obs AS (SELECT b.region_id, sum(b.new_cases) AS cases_7d, sum(b.deaths) AS deaths_7d "
        f"FROM b CROSS JOIN mx WHERE b.week_start = mx.m GROUP BY 1), "
        f"scope AS (SELECT DISTINCT woreda_uid, region_id, disease_code FROM b), "
        f"ml AS ({_ml_latest_run(p['model'])}), "
        f"pr AS (SELECT s.region_id, max(m.alarm_prob) AS p_alarm "
        f"FROM ml m JOIN scope s ON s.woreda_uid = m.district AND s.disease_code = m.disease "
        f"WHERE m.year * 100 + m.week = {_IDSR_ANCHOR_YW} GROUP BY 1), "
        # IDSR reporting: woreda reports received over reports expected (the
        # IDSR_WEEKLY assignment), complete weeks of the same window. Reporting is
        # per woreda-week, so the programme filter does not narrow it.
        f"rel AS (SELECT c.region_id, CAST(round(100.0 * sum(c.received_reports) "
        f"/ NULLIF(sum(c.expected_reports), 0), 1) AS double) AS reliability_pct, "
        f"CAST(sum(c.received_reports) AS bigint) AS reports_received, "
        f"CAST(sum(c.expected_reports) AS bigint) AS reports_expected "
        f"FROM bi_idsr.mart_idsr_reporting_completeness c CROSS JOIN mx "
        f"WHERE c.week_start >= mx.s AND c.week_start <= mx.m GROUP BY 1), "
        # response stock = share of commodities with >= 1 month of stock per region
        # in the latest stock month (bi_supply); earlier months are history.
        f"sm AS (SELECT max(month_id) AS m FROM bi_supply.mart_supply_region_stock), "
        f"rdy AS (SELECT s.region_id, CAST(round(100.0 * count_if(s.mos >= 1) "
        f"/ NULLIF(count(*), 0), 1) AS double) AS readiness_pct "
        f"FROM bi_supply.mart_supply_region_stock s CROSS JOIN sm WHERE s.month_id = sm.m "
        f"GROUP BY s.region_id), "
        f"wp AS ({_dz_map_pop_sql()}), "
        f"pop AS (SELECT region_id, sum(p) AS pop, count(*) AS n_woredas FROM wp GROUP BY 1), "
        f"win AS (SELECT b.region_id, COALESCE(sum(b.new_cases) "
        f"FILTER (WHERE b.week_start >= mx.s AND b.week_start <= mx.m), 0) AS cases_win "
        f"FROM b CROSS JOIN mx GROUP BY b.region_id), "
        f"inc AS (SELECT win.region_id, win.cases_win, pop.pop, pop.n_woredas, "
        f"CAST(round(1e5 * win.cases_win / NULLIF(pop.pop, 0), 1) AS double) AS burden_incidence_100k "
        f"FROM win JOIN pop ON pop.region_id = win.region_id) "
        f"SELECT reg.region_id AS region, "
        f"inc.burden_incidence_100k, "
        f"rdy.readiness_pct, rel.reliability_pct, rel.reports_received, rel.reports_expected, "
        f"round(pr.p_alarm, 3) AS p_alarm, CAST(COALESCE(o.cases_7d, 0) AS bigint) AS cases_7d, "
        f"round(100.0 * o.deaths_7d / NULLIF(o.cases_7d, 0), 2) AS cfr_pct, "
        f"CAST(inc.cases_win AS bigint) AS cases_window, "
        f"CAST(inc.n_woredas AS bigint) AS covered_woredas, CAST(inc.pop AS bigint) AS covered_population, "
        # totals over every region in scope (the covered-population rate)
        f"CAST(sum(inc.n_woredas) OVER () AS bigint) AS covered_woredas_total, "
        f"CAST(sum(inc.pop) OVER () AS bigint) AS covered_population_total, "
        f"CAST(round(1e5 * sum(inc.cases_win) OVER () / NULLIF(sum(inc.pop) OVER (), 0), 1) AS double) "
        f"AS covered_incidence_100k, "
        # data_through = the anchor week; window_start = first week of the window.
        f"(SELECT m FROM mx) AS data_through, (SELECT s FROM mx) AS window_start, "
        f"(SELECT anchor_week_end FROM {_IDSR_REF}) AS window_end, "
        f"(SELECT m FROM sm) AS stock_month "
        f"FROM reg LEFT JOIN obs o ON o.region_id = reg.region_id "
        f"LEFT JOIN pr ON pr.region_id = reg.region_id "
        f"LEFT JOIN rel ON rel.region_id = reg.region_id "
        f"LEFT JOIN rdy ON rdy.region_id = reg.region_id "
        f"LEFT JOIN inc ON inc.region_id = reg.region_id "
        f"ORDER BY 1")


def _dz_region_spark_sql(t: str, w: str) -> str:
    # Weekly case series for the scoped region ({w} already narrows region_id +
    # programme), complete weeks up to the anchor. Ordered ascending; the widget
    # takes the trailing weeks.
    return (
        f"SELECT date_format(week_start, '%Y-%m-%d') AS week, "
        f"CAST(sum(new_cases) AS bigint) AS cases "
        f"FROM {t}{_and_where(w, f'week_start <= {_IDSR_ANCHOR_WEEK}')} "
        f"GROUP BY week_start ORDER BY week_start")


def _dz_region_woreda_sql(t: str, w: str, p: dict, period: str | None = None) -> str:
    # Single-region drill-down: one row per WOREDA in the scoped region so the
    # map's ranked list can PIVOT from "Top regions" to "Top woredas by burden"
    # when exactly one region is in scope (a regional-bureau role, or a picked
    # region). Same grant/mart/shape family as the region + spark shapes, no
    # new widget id. burden = cases in the window per 100k on the woreda's DHIS2
    # population (the region shape's measure); cases_7d/cfr = the anchor week;
    # p_alarm = the woreda's peak forecast alarm in the anchor week.
    ws = _anchor_window_start(period)
    return (
        f"WITH b AS (SELECT * FROM {t}{w}), "
        f"mx AS (SELECT {_IDSR_ANCHOR_WEEK} AS m, {ws} AS s), "
        f"obs AS (SELECT b.woreda_uid, max(b.woreda_name) AS woreda_name, "
        f"max(b.region_id) AS region_id, "
        f"COALESCE(sum(b.new_cases) FILTER (WHERE b.week_start = (SELECT m FROM mx)), 0) AS cases_7d, "
        f"sum(b.deaths) FILTER (WHERE b.week_start = (SELECT m FROM mx)) AS deaths_7d, "
        f"COALESCE(sum(b.new_cases) FILTER (WHERE b.week_start >= (SELECT s FROM mx) "
        f"AND b.week_start <= (SELECT m FROM mx)), 0) AS cases_win "
        f"FROM b GROUP BY b.woreda_uid), "
        f"pop AS (SELECT woreda_uid, max(population) AS pop "
        f"FROM bi_idsr.mart_ml_disease_input WHERE population IS NOT NULL GROUP BY 1), "
        f"scope AS (SELECT DISTINCT woreda_uid, disease_code FROM b), "
        f"ml AS ({_ml_latest_run(p['model'])}), "
        f"pr AS (SELECT s.woreda_uid, max(m.alarm_prob) AS p_alarm "
        f"FROM ml m JOIN scope s ON s.woreda_uid = m.district AND s.disease_code = m.disease "
        f"WHERE m.year * 100 + m.week = {_IDSR_ANCHOR_YW} GROUP BY 1) "
        f"SELECT obs.woreda_uid AS region, obs.woreda_name, obs.region_id, "
        f"CAST(round(1e5 * obs.cases_win / NULLIF(pop.pop, 0), 1) AS double) AS burden_incidence_100k, "
        f"CAST(obs.cases_7d AS bigint) AS cases_7d, "
        f"round(100.0 * obs.deaths_7d / NULLIF(obs.cases_7d, 0), 2) AS cfr_pct, "
        f"round(pr.p_alarm, 3) AS p_alarm, CAST(pop.pop AS bigint) AS population, "
        f"(SELECT m FROM mx) AS data_through, (SELECT s FROM mx) AS window_start "
        f"FROM obs LEFT JOIN pop ON pop.woreda_uid = obs.woreda_uid "
        f"LEFT JOIN pr ON pr.woreda_uid = obs.woreda_uid "
        f"ORDER BY burden_incidence_100k DESC NULLS LAST")


# ── Service Performance: indicator results against target ─────────────────
# One definition for the scorecard (sv-flagship-table), the headline card
# (sv-topline-kpis) and the woreda table (sv-risk-woredas), so the three can
# never disagree. Inputs: t = marts.bi_hmis."mart_hmis_indicator_coverage",
# w = the merged geo / programme / period WHERE (the page period filter,
# anchored at the scoped data's max month; 'All time' = every month loaded).
#
# Value = the indicator's own reported value (mean_value), facility-weighted
# over every woreda-month in the window, the same weighting as
# mart_public_indicator_kpis. coverage_pct is the reporting rate and only
# feeds the completeness column. Targets and direction come from the
# public_indicator_reference seed. kpi_kind 'trust' rows (PHEM-COMPL,
# PHEM-TIMELY) measure reporting, not services, so they are left out of the
# scorecard and of the met / eligible count.
_SV_REF = "marts.bi_public.public_indicator_reference"
_SV_VALUE = ("CAST(sum({p}mean_value * {p}facilities_reporting) / "
             "nullif(sum(IF({p}mean_value IS NOT NULL, {p}facilities_reporting)), 0) AS double)")


def _sv_status_sql(value: str, target: str, direction: str) -> str:
    return (f"CASE WHEN {target} IS NULL OR {value} IS NULL THEN 'Not assessed' "
            f"WHEN {direction} = 'lower_better' THEN IF({value} <= {target}, 'Met', 'Not met') "
            f"ELSE IF({value} >= {target}, 'Met', 'Not met') END")


def _sql_indicator_results(t: str, w: str) -> str:
    """One row per indicator in scope: value, unit, target, direction, status,
    gap to target in points (positive = below target) and reporting
    completeness. Status compares the rounded value the table shows."""
    return (
        f"WITH b AS (SELECT * FROM {t}{w}), "
        f"ref AS (SELECT indicator_id, kpi_kind, unit, CAST(hsdip_target AS double) AS target, "
        f"target_direction FROM {_SV_REF}), "
        # value type for indicators the seed does not describe (counts vs percentages)
        f"vt AS (SELECT indicator_id, max(value_type) AS value_type "
        f"FROM marts.nhdw_vault_business.v_indicator_resolution "
        f"WHERE source_system = 'DHIS2.dataElement' GROUP BY 1), "
        f"a AS (SELECT indicator_id, programme_id, round({_SV_VALUE.format(p='')}, 1) AS value, "
        f"round(100.0 * sum(facilities_reporting) / nullif(sum(facilities_expected), 0), 1) AS completeness_pct "
        f"FROM b GROUP BY 1, 2) "
        f"SELECT a.indicator_id, a.programme_id, a.value, "
        f"IF(ref.unit = 'percent' OR vt.value_type = 'PERCENTAGE', 'percent', 'per_facility_month') AS unit, "
        f"ref.target, ref.target_direction AS direction, "
        f"{_sv_status_sql('a.value', 'ref.target', 'ref.target_direction')} AS status, "
        f"round(IF(ref.target_direction = 'lower_better', a.value - ref.target, ref.target - a.value), 1) AS gap_pts, "
        f"a.completeness_pct "
        f"FROM a LEFT JOIN ref ON ref.indicator_id = a.indicator_id "
        f"LEFT JOIN vt ON vt.indicator_id = a.indicator_id "
        f"WHERE COALESCE(ref.kpi_kind, '') <> 'trust'")


def _sql_indicators_meeting_target(t: str, w: str) -> str:
    """M6: indicators meeting target (met) of those with a target (eligible),
    plus the first and last month of the window the figures cover."""
    return (
        f"WITH r AS ({_sql_indicator_results(t, w)}) "
        f"SELECT count_if(status = 'Met') AS met, "
        f"count_if(status IN ('Met', 'Not met')) AS eligible, "
        f"(SELECT min(month_id) FROM {t}{w}) AS first_month, "
        f"(SELECT max(month_id) FROM {t}{w}) AS last_month "
        f"FROM r")

# Care-pathway stages per programme: (mart step_indicator, display label).
# Each funnel shows its stages as % of the first, so only stages counted in
# people per year (mart value_unit 'annual_count') belong here. Left out:
# HIV-ART-CURR, HIV-VL-SUPP, HTN-TX and HTN-CTRL count people currently on
# treatment (value_unit 'average_current'); the mart gives suppression and
# control as % of those on treatment (pct_of_base), not as % of tests or
# screenings. TB-TX-SUCC sits on the cohort year of the starts it reports on,
# so the latest year (the default period) has no outcome yet; it stays out
# until the funnel can pick the latest cohort with an outcome. HIV-POS as % of
# tests is test positivity, labelled as such.
_SV_CASCADE_STAGES = {
    "HIV":  (("HIV-TEST", "Tests"), ("HIV-POS", "Positivity"), ("HIV-ART-NEW", "ART starts")),
    "TB":   (("TB-NOTIF", "Notified"), ("TB-TX-NEW", "Treatment starts")),
    "MNCH": (("ANC1", "ANC1"), ("ANC4", "ANC4"), ("SBA", "Skilled birth"), ("PNC1", "PNC1")),
    "NCD":  (("HTN-SCRN", "Screened"), ("HTN-DX", "Diagnosed")),
}


def _sv_cascade_sql(t: str, w: str, prog: str, stages) -> str:
    """Yearly stage counts for one programme as % of its first listed stage."""
    vals = ", ".join(f"('{code}', '{label}')" for code, label in stages)
    return (
        f"WITH lb (step_indicator, stage) AS (VALUES {vals}), "
        f"c AS (SELECT step_order, step_indicator, sum(value_total) AS v "
        f"FROM {t}{w} {'AND' if w else 'WHERE'} programme_id = '{prog}' "
        f"AND step_indicator IN (SELECT step_indicator FROM lb) GROUP BY 1, 2) "
        f"SELECT lb.stage, round(100.0 * c.v / nullif((SELECT v FROM c WHERE step_order = "
        f"(SELECT min(step_order) FROM c)), 0), 1) AS pct "
        f"FROM c JOIN lb ON lb.step_indicator = c.step_indicator ORDER BY c.step_order")


def _idsr_reporting_sql(wg: str, start: str) -> str:
    """IDSR reporting completeness from the expected list: woreda reports
    received over reports expected (the IDSR_WEEKLY assignment), complete weeks
    from `start` to the anchor. `wg` is a geography-only WHERE (reporting is per
    woreda-week, so no programme applies). One row: received, expected,
    first_week, last_week."""
    return (f"SELECT CAST(sum(received_reports) AS bigint) AS received, "
            f"CAST(sum(expected_reports) AS bigint) AS expected, "
            f"min(week_start) AS first_week, max(week_start) AS last_week "
            f"FROM bi_idsr.mart_idsr_reporting_completeness"
            f"{_and_where(wg, f'week_start >= {start} AND week_start <= {_IDSR_ANCHOR_WEEK}')}")


def _dz_kpi_sql(t: str, w: str, period: str | None, wg: str = "") -> str:
    # w scopes region + programme over the weekly mart; wg scopes region only
    # (IDSR reporting has no programme axis). Every window ends at the anchor
    # week. The period sets the window of the 4-week tiles (case fatality,
    # largest increase: the window vs the window of the same length before it)
    # and of the reporting tile; with no period the case tiles use 4 weeks and
    # the reporting tile the anchor week alone.
    ws = _anchor_window_start(period)
    rs = ws if period else _IDSR_ANCHOR_WEEK
    return (
        f"WITH g AS (SELECT * FROM {t}{w}), "
        f"mx AS (SELECT {_IDSR_ANCHOR_WEEK} AS m, {ws} AS s, {_prior_window_start(ws)} AS ps), "
        f"ae AS ({_sql_active_episodes(w)}), "
        f"cl AS ({_sql_cases_latest_week(w)}), "
        f"cw AS (SELECT COALESCE(sum(g.new_cases) FILTER (WHERE g.week_start = mx.m - INTERVAL '7' DAY), 0) AS prev, "
        f"COALESCE(sum(g.new_cases) FILTER (WHERE g.week_start >= mx.s), 0) AS cases_w, "
        f"COALESCE(sum(g.deaths) FILTER (WHERE g.week_start >= mx.s), 0) AS deaths_w "
        f"FROM g CROSS JOIN mx WHERE g.week_start <= mx.m), "
        # largest rise in cases by woreda: the window vs the window before it
        f"wr AS (SELECT g.woreda_uid, max(g.woreda_name) AS woreda_name, "
        f"COALESCE(sum(g.new_cases) FILTER (WHERE g.week_start >= mx.s), 0) AS c4, "
        f"COALESCE(sum(g.new_cases) FILTER (WHERE g.week_start < mx.s), 0) AS p4 "
        f"FROM g CROSS JOIN mx WHERE g.week_start >= mx.ps AND g.week_start <= mx.m "
        f"GROUP BY 1), "
        f"top AS (SELECT woreda_name, c4, p4 FROM wr WHERE c4 > p4 "
        f"ORDER BY c4 - p4 DESC, c4 DESC, woreda_uid LIMIT 1), "
        f"rep AS ({_idsr_reporting_sql(wg, rs)}) "
        f"SELECT tile, value, unit, delta_direction, icon, "
        f"CAST((SELECT m FROM mx) AS varchar) AS as_of_week, "
        f"CAST((SELECT s FROM mx) AS varchar) AS window_start, "
        f"CAST((SELECT anchor_week_end FROM {_IDSR_REF}) AS varchar) AS window_end, "
        f"current_4w, previous_4w, "
        f"CAST((SELECT cases_partial_week FROM cl) AS bigint) AS cases_partial_week, "
        f"CAST((SELECT partial_week_start FROM cl) AS varchar) AS partial_week_start, "
        f"(SELECT partial_week_days FROM cl) AS partial_week_days, "
        f"CAST((SELECT first_week FROM rep) AS varchar) AS reporting_first_week, "
        f"CAST((SELECT last_week FROM rep) AS varchar) AS reporting_last_week FROM ("
        f"SELECT 1 AS ord, 'Active outbreak episodes' AS tile, "
        f"CAST((SELECT active_episodes FROM ae) AS varchar) AS value, 'count' AS unit, "
        f"CAST(NULL AS varchar) AS delta_direction, 'triangle-alert' AS icon, "
        f"CAST(NULL AS bigint) AS current_4w, CAST(NULL AS bigint) AS previous_4w "
        f"UNION ALL SELECT 2, 'Cases, last complete week', CAST((SELECT cases_latest_week FROM cl) AS varchar), 'count', "
        f"CASE WHEN (SELECT cases_latest_week FROM cl) > (SELECT prev FROM cw) THEN 'watch' ELSE 'good' END, "
        f"'users', CAST((SELECT cases_latest_week FROM cl) AS bigint), CAST((SELECT prev FROM cw) AS bigint) "
        f"UNION ALL SELECT 3, 'Case fatality', "
        f"CAST(round(100.0 * (SELECT deaths_w FROM cw) / nullif((SELECT cases_w FROM cw), 0), 1) AS varchar), "
        f"'percent', 'alert', 'shield', CAST((SELECT deaths_w FROM cw) AS bigint), CAST((SELECT cases_w FROM cw) AS bigint) "
        f"UNION ALL SELECT 4, 'Largest increase', COALESCE((SELECT woreda_name FROM top), 'None'), 'text', "
        f"CASE WHEN (SELECT woreda_name FROM top) IS NULL THEN 'good' ELSE 'watch' END, 'trend-up', "
        f"(SELECT CAST(c4 AS bigint) FROM top), (SELECT CAST(p4 AS bigint) FROM top) "
        f"UNION ALL SELECT 5, 'IDSR reports received', "
        f"CAST(round(100.0 * (SELECT received FROM rep) / nullif((SELECT expected FROM rep), 0), 1) AS varchar), 'percent', "
        f"CAST(NULL AS varchar), 'check-circle', (SELECT received FROM rep), (SELECT expected FROM rep) "
        f") AS x ORDER BY ord")


def _dz_outbreaks_sql(t: str, w: str, period: str | None) -> str:
    # Episodes in the region / programme scope. With a period: episodes flagged
    # in at least one week of the window that ends at the anchor week.
    wp = _and_where(w, f"last_flagged_date >= {_anchor_window_start(period)}") if period else w
    return (
        f"WITH o AS ({_sql_outbreaks_scoped(wp)}), "
        f"span AS (SELECT CAST(date_diff('week', min(week_start), {_IDSR_ANCHOR_WEEK}) + 1 AS bigint) AS weeks "
        f"FROM {_IDSR_WEEKLY}), "
        # the shared concern priority (bi_supply.mart_priority_concern), the same
        # band and order the Overview's Priority concerns shows
        f"pc AS (SELECT region_id, disease_code, priority_band, priority_order "
        f"FROM bi_supply.mart_priority_concern), "
        f"st AS (SELECT region_id, disease_code, commodity_name, mos, supply_status, "
        f"row_number() OVER (PARTITION BY region_id, disease_code "
        f"ORDER BY mos ASC NULLS LAST, commodity_name) AS rn "
        f"FROM bi_supply.mart_supply_outbreak_response) "
        f"SELECT o.outbreak_id AS id, o.disease_label AS disease, o.region_id AS region, "
        f"o.programme_id AS programme, "
        f"CAST(NULL AS varchar) AS woreda, o.declared_date AS declared, o.last_flagged_date AS last_flagged, "
        # duration_days: Monday of the first flagged week to Sunday of the last
        f"CAST(o.duration_days AS bigint) AS days, CAST(o.weeks_active AS bigint) AS weeks_flagged, "
        f"CAST(o.cases_total AS bigint) AS total, "
        # the episode's own last flagged week (never today's region count)
        f"CAST(o.last_week_cases AS bigint) AS last_week_cases, "
        f"CAST(o.partial_week_cases AS bigint) AS partial_week_cases, "
        f"round(o.cfr_pct, 1) AS cfr_pct, o.status, "
        f"IF(o.status = 'active', pc.priority_band) AS priority, "
        f"IF(o.status = 'active', pc.priority_order) AS priority_order, "
        f"CAST(NULL AS varchar) AS rrt, CAST(NULL AS varchar) AS readiness, "
        # supply strain describes today's stock, so active episodes only
        f"IF(o.status = 'active', st.commodity_name) AS strain_commodity, "
        f"IF(o.status = 'active', CAST(round(st.mos, 2) AS double)) AS strain_mos, "
        f"IF(o.status = 'active', st.supply_status) AS strain_status, "
        f"count(*) OVER () AS episodes, count_if(o.status = 'active') OVER () AS active_episodes, "
        f"(SELECT weeks FROM span) AS weeks_covered, "
        f"{_IDSR_ANCHOR_WEEK} AS anchor_week, (SELECT anchor_week_end FROM {_IDSR_REF}) AS anchor_week_end, "
        f"{_IDSR_PARTIAL_WEEK} AS partial_week_start "
        f"FROM o LEFT JOIN pc ON pc.region_id = o.region_id AND pc.disease_code = o.disease_code "
        f"LEFT JOIN st ON st.region_id = o.region_id AND st.disease_code = o.disease_code AND st.rn = 1 "
        # active first; among active the shared concern priority, then the
        # episode's own last flagged week (largest first); then newest first
        f"ORDER BY CASE WHEN o.status = 'active' THEN 0 ELSE 1 END, "
        f"CASE WHEN o.status = 'active' THEN COALESCE(pc.priority_order, 9) END, "
        f"CASE WHEN o.status = 'active' THEN o.last_week_cases END DESC NULLS LAST, "
        f"o.declared_date DESC, o.outbreak_id "
        f"LIMIT 500")


def _dz_woreda_sql(t: str, w: str, period: str | None = None) -> str:
    # Woredas to focus on. The period sets the window length (default 4 weeks):
    # first the end week (the anchor), then the window of N complete weeks and
    # the N weeks before it are read, then the two are compared. Woredas whose
    # cases rose are ranked by incidence in the window per 100,000 (woreda DHIS2
    # population), ties by cases.
    ws = _anchor_window_start(period)
    return (
        f"WITH mx AS (SELECT {_IDSR_ANCHOR_WEEK} AS m, {ws} AS s, {_prior_window_start(ws)} AS ps), "
        f"b AS (SELECT * FROM {t}{_and_where(w, f'week_start >= (SELECT ps FROM mx) AND week_start <= (SELECT m FROM mx)')}), "
        f"win AS (SELECT b.woreda_uid, max(b.woreda_dhis2_uid) AS woreda_dhis2_uid, "
        f"max(b.woreda_name) AS woreda, max(b.region_id) AS region, "
        f"COALESCE(sum(b.new_cases) FILTER (WHERE b.week_start >= mx.s), 0) AS cases_4w, "
        f"COALESCE(sum(b.new_cases) FILTER (WHERE b.week_start < mx.s), 0) AS cases_prev_4w, "
        f"COALESCE(sum(b.deaths) FILTER (WHERE b.week_start >= mx.s), 0) AS deaths_4w "
        f"FROM b CROSS JOIN mx GROUP BY 1), "
        f"pop AS (SELECT woreda_uid, max(population) AS pop "
        f"FROM bi_idsr.mart_ml_disease_input WHERE population IS NOT NULL GROUP BY 1), "
        # HMIS facility reporting in the latest HMIS month (facility x indicator
        # reports over those expected; a different system from IDSR)
        f"hm AS (SELECT max(month_id) AS m FROM bi_hmis.mart_hmis_indicator_coverage), "
        f"rel AS (SELECT c.woreda_uid, CAST(round(100.0 * sum(c.facilities_reporting) "
        f"/ NULLIF(sum(c.facilities_expected), 0), 1) AS double) AS reporting_pct "
        f"FROM bi_hmis.mart_hmis_indicator_coverage c CROSS JOIN hm "
        f"WHERE c.month_id = hm.m GROUP BY 1), "
        f"sm AS (SELECT max(month_id) AS m FROM bi_supply.mart_supply_region_stock), "
        f"rdy AS (SELECT s.region_id, CAST(round(100.0 * count_if(s.mos >= 1) "
        f"/ NULLIF(count(*), 0), 1) AS double) AS stock_pct "
        f"FROM bi_supply.mart_supply_region_stock s CROSS JOIN sm WHERE s.month_id = sm.m "
        f"GROUP BY 1), "
        f"ranked AS (SELECT win.*, CAST(round(1e5 * win.cases_4w / NULLIF(pop.pop, 0), 1) AS double) "
        f"AS incidence_100k FROM win LEFT JOIN pop ON pop.woreda_uid = win.woreda_uid "
        f"WHERE win.cases_4w > win.cases_prev_4w) "
        f"SELECT row_number() OVER (ORDER BY r.incidence_100k DESC NULLS LAST, r.cases_4w DESC, "
        f"r.woreda_uid) AS rank, "
        f"r.woreda, r.region, CAST(r.cases_4w AS bigint) AS cases_4w, "
        f"CAST(r.cases_prev_4w AS bigint) AS cases_prev_4w, "
        f"CAST(r.cases_4w - r.cases_prev_4w AS bigint) AS change, r.incidence_100k, "
        f"CAST(r.deaths_4w AS bigint) AS deaths_4w, rdy.stock_pct, rel.reporting_pct, "
        f"(SELECT s FROM mx) AS window_start, (SELECT anchor_week_end FROM {_IDSR_REF}) AS window_end, "
        f"(SELECT ps FROM mx) AS prior_start, "
        f"CAST(date_diff('week', (SELECT s FROM mx), (SELECT m FROM mx)) + 1 AS integer) AS window_weeks, "
        f"(SELECT m FROM hm) AS hmis_month, (SELECT m FROM sm) AS stock_month "
        f"FROM ranked r LEFT JOIN rdy ON rdy.region_id = r.region "
        f"LEFT JOIN rel ON rel.woreda_uid = r.woreda_dhis2_uid "
        f"ORDER BY rank LIMIT 12")


def _dz_signal_sql(t: str, w: str, p: dict) -> str:
    # Observed vs the detector's expected count, range and threshold per disease
    # x ISO week for the scope (region + programme). The week after the anchor
    # (the partial week) is kept and flagged is_partial_week; it gets no alarm
    # flag, since it is not a complete week. threshold_k = the detector's own
    # multiplier k in mean + k SD for this run (from its rows), for the legend.
    return (
        f"WITH b AS (SELECT * FROM {t}{w}), "
        f"obs AS (SELECT disease_code, max(disease_label) AS disease_label, "
        f"year, week, sum(cases) AS observed FROM b GROUP BY 1, 3, 4), "
        f"scope AS (SELECT DISTINCT woreda_uid, disease_code FROM b), "
        f"ml AS ({_ml_latest_run(p['model'])}), "
        f"pred AS (SELECT m.disease, m.year, m.week, "
        f"sum(m.pred_cases_mean) AS pred_mean, "
        f"sqrt(sum(power(m.pred_cases_mean - m.pred_cases_lwr95, 2))) AS lwr_dev, "
        f"sqrt(sum(power(m.pred_cases_upr95 - m.pred_cases_mean, 2))) AS upr_dev, "
        f"sum(m.endemic_mean) AS endemic, "
        f"sqrt(sum(power(m.alarm_threshold - m.endemic_mean, 2))) AS thr_dev, "
        f"max(m.alarm_prob) AS alarm_prob "
        f"FROM ml m JOIN scope s ON s.woreda_uid = m.district AND s.disease_code = m.disease "
        f"GROUP BY 1, 2, 3), "
        f"kk AS (SELECT round(avg((m.alarm_threshold - m.endemic_mean) / nullif(m.endemic_sd, 0)), 1) AS k "
        f"FROM ml m WHERE m.endemic_sd > 0), "
        f"j AS (SELECT COALESCE(o.disease_code, pr.disease) AS disease_code, o.disease_label, "
        f"COALESCE(o.year, pr.year) AS year, COALESCE(o.week, pr.week) AS week, "
        f"o.observed, pr.pred_mean, pr.lwr_dev, pr.upr_dev, pr.endemic, pr.thr_dev, pr.alarm_prob "
        f"FROM obs o FULL JOIN pred pr ON pr.disease = o.disease_code "
        f"AND pr.year = o.year AND pr.week = o.week) "
        f"SELECT disease_code, disease_label, year, week, "
        f"format('%d-W%02d', year, week) AS iso_week, "
        f"observed, round(pred_mean, 1) AS pred_cases_mean, "
        f"round(greatest(pred_mean - lwr_dev, 0), 1) AS pred_cases_lwr95, "
        f"round(pred_mean + upr_dev, 1) AS pred_cases_upr95, "
        f"round(endemic, 1) AS endemic_mean, round(endemic + thr_dev, 1) AS alarm_threshold, "
        f"round(alarm_prob, 3) AS alarm_prob, "
        f"year * 100 + week > {_IDSR_ANCHOR_YW} AS is_partial_week, "
        f"CASE WHEN observed IS NULL OR thr_dev IS NULL OR year * 100 + week > {_IDSR_ANCHOR_YW} THEN NULL "
        f"WHEN observed > endemic + thr_dev THEN 1 ELSE 0 END AS alarm_flag, "
        f"(SELECT k FROM kk) AS threshold_k "
        f"FROM j ORDER BY 1, 3, 4")


# ── the registry ──────────────────────────────────────────────────────────
# Grows as widgets are bound to marts. Keyed by the canonical widget id
# (bundle/seed-pack/app/security/widgets.yaml).
FETCHERS: dict[str, Fetcher] = {
    # ── internal-bi · disease — EWARS-style surveillance (LIVE model-fed) ────
    # Observed epi data (bi_idsr marts) joined with the latest successful run's
    # predictions in ops_ml.ml_predictions (flat forecast schema, woreda_uid ×
    # disease_code × ISO year/week grain) through the Trino `ops` catalog.
    # Widget ↔ data-contract mapping follows the EWARS reference adoption notes
    # (_archive/2026-07-02/docs/ewars-reference-adoption.md). The ?model= param
    # picks the forecast model (default ears). The caller's row_filter is
    # applied to the MART side; predictions inherit it through a `scope` CTE
    # join on (woreda_uid, disease_code) — geography scopes via woreda, and a
    # programme scope narrows to that programme's diseases.
    # Disease KPI strip: one row per tile (tile, value, unit, delta_direction,
    # icon, plus as_of_week / window dates / tile counts for the subtitles).
    # Active episodes (M1) and cases in the last complete week (M2) are the
    # shared measures; every window ends at the anchor week. The period sets the
    # window of the case-fatality, largest-increase and reporting tiles. The
    # reporting tile reads the expected list and is narrowed by region only.
    # No tile reads the detection model.
    "dz-kpi-strip": Fetcher(
        schema="bi_idsr", table="mart_idsr_disease_weekly",
        subject="PRG", data_class="DC.PRO",
        geo_col="region_id", prog_col="programme_id", period_param=True, geo_where=True,
        sql=lambda t, w, period=None, wg="": _dz_kpi_sql(t, w, period, wg)),
    # Alarm Signal (flagship): observed line + model mean with its expected
    # range (mean +/- 1.96 SD) + alarm threshold + alarm flags, per disease x week.
    # Woreda-grain forecasts are aggregated to the disease x week grain of the
    # scope. Means add; standard deviations do not, so the range and the
    # threshold are rebuilt from the summed mean plus the root-sum-square of each
    # woreda's distance from its own mean:
    #   threshold = sum(mean) + sqrt(sum((threshold_i - mean_i)^2))
    # which is sum(mean) + k * sqrt(sum(sd_i^2)) for a mean + k*sd rule
    # (independent woredas). alarm_flag is the scope's own test (observed above
    # that threshold), not "any woreda in alarm". programme_id on
    # mart_ml_disease_input (same disease-to-programme map as the weekly mart)
    # narrows the programme filter to that programme's diseases.
    "dz-signal-chart": Fetcher(
        schema="bi_idsr", table="mart_ml_disease_input",
        subject="PRG", data_class="DC.PRO",
        geo_col="region_id", prog_col="programme_id", period_col="week_start",
        params_spec={"model": Param("ears", DZ_MODELS)},
        sql=lambda t, w, p: _dz_signal_sql(t, w, p)),
    # Region choropleth: one row per region (region, burden_incidence_100k,
    # readiness_pct, reliability_pct, p_alarm, cases_7d, cfr_pct, coverage):
    #   burden_incidence_100k - cases in the window (complete weeks to the anchor,
    #                           page period, default 4) per 100k people of the
    #                           region's covered (IDSR-reporting) woredas
    #   readiness_pct         - share of tracer commodities with >= 1 month stock
    #                           (bi_supply.mart_supply_region_stock)
    #   reliability_pct       - IDSR reports received over expected, same window
    #                           (bi_idsr.mart_idsr_reporting_completeness)
    #   p_alarm               - region peak forecast alarm in the anchor week
    #   cases_7d / cfr_pct    - the anchor week
    "dz-region-map": Fetcher(
        schema="bi_idsr", table="mart_idsr_disease_weekly",
        subject="PRG", data_class="DC.PRO",
        geo_col="region_id", prog_col="programme_id", period_param=True,
        # spark=1: the scoped region's weekly case series (sidebar sparkline);
        # woreda=1: one row per WOREDA in the scoped region (single-region
        # ranked-list pivot). Same grant/mart as the region shape, no new widget id.
        params_spec={"model": Param("ears", DZ_MODELS),
                     "spark": Param("0", ("0", "1")),
                     "woreda": Param("0", ("0", "1"))},
        sql=lambda t, w, p, period=None: (
            _dz_region_spark_sql(t, w) if p.get("spark") == "1"
            else _dz_region_woreda_sql(t, w, p, period) if p.get("woreda") == "1"
            else _dz_region_map_sql(t, w, p, period))),
    # Woredas to focus on: cases in the window (complete weeks to the anchor;
    # page period, default 4 weeks) vs the window of the same length before it,
    # among woredas whose cases rose, ranked by incidence per 100k (woreda DHIS2
    # population), ties by cases. Region response stock = share of the region's
    # commodities with >= 1 month of stock in the latest stock month (supply is
    # region-grain). HMIS reporting = the woreda's HMIS facility reporting in the
    # latest HMIS month (hmis_month); the HMIS mart keys woredas by DHIS2 UID,
    # which the IDSR mart carries as woreda_dhis2_uid. No detection model.
    "dz-woreda-table": Fetcher(
        schema="bi_idsr", table="mart_idsr_disease_weekly",
        subject="PRG", data_class="DC.PRO",
        geo_col="region_id", prog_col="programme_id", period_param=True,
        sql=lambda t, w, period=None: _dz_woreda_sql(t, w, period)),

    # ── internal-bi · disease climate ────────────────────────────────────────
    # Weekly series (bi_idsr.mart_idsr_climate_drivers, zero-filled calendar
    # weeks); is_partial_week marks the week that runs past the reference end.
    "dz-climate-ts": Fetcher(
        schema="bi_idsr", table="mart_idsr_climate_drivers",
        subject="PRG", data_class="DC.PRO",
        geo_col="region_id", prog_col="programme_id", period_col="week_start",
        sql=lambda t, w: (
            f"SELECT iso_week, week_start, region_id, "
            f"round(avg(rainfall_mm), 1) AS rainfall_mm, "
            f"round(avg(temp_celsius), 1) AS temp_celsius, "
            f"round(avg(humidity_pct), 1) AS humidity_pct, "
            f"CAST(sum(cases) AS bigint) AS cases, bool_or(is_partial_week) AS is_partial_week "
            f"FROM {t}{w} GROUP BY 1, 2, 3 "
            f"ORDER BY region_id, week_start LIMIT 2000")),
    # Rainfall to cases correlation per disease (bi_idsr.mart_idsr_climate_correlation):
    # region rows under a region filter, the national pooled row (one common
    # lag, standardised within region) otherwise. The correlation is computed
    # once over its own analysis period (analysis_start to analysis_end), so the
    # page period does not change it: period is unsupported and the widget says so.
    "dz-climate-corr": Fetcher(
        schema="bi_idsr", table="mart_idsr_climate_correlation",
        subject="PRG", data_class="DC.PRO",
        geo_col="region_id", prog_col="programme_id",
        sql=lambda t, w: (
            f"WITH b AS (SELECT * FROM {t}{w}), "
            f"lv AS (SELECT IF(bool_or(geography_level = 'national'), 'national', 'region') AS g FROM b) "
            f"SELECT geography_level, region_id, disease_code, disease_label, climate_variable, "
            f"CAST(correlation AS double) AS rainfall_lag_correlation, lag_weeks, n_week_pairs, n_regions, "
            f"analysis_start, analysis_end, method "
            f"FROM b WHERE geography_level = (SELECT g FROM lv) "
            f"ORDER BY abs(correlation) DESC NULLS LAST, disease_label, region_id LIMIT 200")),

    # ── internal-bi · disease outbreaks: bi_idsr.mart_idsr_outbreaks ─────────
    # One row per detected episode (region x disease). Status, duration and the
    # episode's own last-flagged-week cases come from the mart (anchored on the
    # last complete week). Active episodes come first, in the shared concern
    # priority (mart_priority_concern), then the episode's last week; contained
    # ones newest first. Supply strain (active only) = the response commodity
    # with the lowest months of stock (bi_supply.mart_supply_outbreak_response).
    # episodes / active_episodes / weeks_covered are counted before the LIMIT for
    # the header. Programme scope uses the disease's programme
    # (_sql_outbreaks_scoped); a period keeps episodes flagged in the window.
    "dz-outbreaks-table": Fetcher(
        schema="bi_idsr", table="mart_idsr_outbreaks",
        subject="PRG", data_class="DC.PRO", geo_col="region_id",
        prog_col="programme_id", period_param=True,
        sql=lambda t, w, period=None: _dz_outbreaks_sql(t, w, period)),

    # ── internal-bi · service — bi_hmis / bi_service ─────────────────────────
    # sv-compliance (repurposed, see _sql_sv_testing_by_month): malaria rapid
    # tests by month for the scope, with the facilities that reported them
    # and the stockout demand estimate of mart_service_demand_estimate (the
    # model the Resource impact reads: one source of truth). Reaches the same
    # widget id the old guideline-compliance chart had; it was never placed.
    "sv-compliance": Fetcher(
        schema="bi_service", table="mart_service_demand_estimate",
        subject="PRG", data_class="DC.PRO",
        geo_col="region_id", prog_col="programme_id", period_param=True,
        sql=lambda t, w, period=None: _sql_sv_testing_by_month(t, w, period)),
    # Indicator results against target. One row per indicator in scope (no row
    # cap, the table pages), from _sql_indicator_results over the period window
    # (_sv_month_window), and the same measure over the previous window of equal
    # length (prev_value; NULL with no period or no complete earlier window).
    # Timeliness is not returned: DHIS2 carries no per-report arrival time here
    # (its `created` column is a single bulk-load day); the widget says so.
    # Order: Not met (largest gap first), then Met, then Not assessed.
    "sv-flagship-table": Fetcher(
        schema="bi_hmis", table="mart_hmis_indicator_coverage",
        subject="PRG", data_class="DC.PRO",
        geo_col="region_id", prog_col="programme_id", period_param=True,
        sql=lambda t, w, period=None: _sql_sv_scorecard(t, w, period)),
    # Care-pathway volumes: the programme is hard-locked per widget (prog_col=None),
    # only geography row-filters apply. mart_programme_cascade is YEAR-grain
    # (year_id '2023'..'2026') so period_kind 'year': sub-year windows coarsen to
    # the anchor year, last_24mo = 2 years. Each stage is a separate yearly count
    # (not a followed cohort), shown as % of the first stage; see _sv_cascade_sql.
    "sv-cascade-hiv": Fetcher(
        schema="bi_service", table="mart_programme_cascade",
        subject="PRG", data_class="DC.PRO", geo_col="region_id",
        period_col="year_id", period_kind="year",
        sql=lambda t, w: _sv_cascade_sql(t, w, "HIV", _SV_CASCADE_STAGES["HIV"])),
    "sv-cascade-tb": Fetcher(
        schema="bi_service", table="mart_programme_cascade",
        subject="PRG", data_class="DC.PRO", geo_col="region_id",
        period_col="year_id", period_kind="year",
        sql=lambda t, w: _sv_cascade_sql(t, w, "TB", _SV_CASCADE_STAGES["TB"])),
    "sv-cascade-mnch": Fetcher(
        schema="bi_service", table="mart_programme_cascade",
        subject="PRG", data_class="DC.PRO", geo_col="region_id",
        period_col="year_id", period_kind="year",
        sql=lambda t, w: _sv_cascade_sql(t, w, "MNCH", _SV_CASCADE_STAGES["MNCH"])),
    "sv-cascade-ncd": Fetcher(
        schema="bi_service", table="mart_programme_cascade",
        subject="PRG", data_class="DC.PRO", geo_col="region_id",
        period_col="year_id", period_kind="year",
        sql=lambda t, w: _sv_cascade_sql(t, w, "NCD", _SV_CASCADE_STAGES["NCD"])),

    # ── internal-bi · resource (supply): bi_supply.mart_supply_region_stock ─
    # rm-hero: stockout-watch headline for the scope (national, or the regions
    # of a region filter). Commodities under 3 months = per commodity, the
    # scope's stock over the scope's 12-month average consumption (region stock
    # is summed over supply modes and weighted by catchment share, so with no
    # region filter it is the national stock). The out-of-stock pill is M3 at
    # the hubs serving the scope, and the active episode behind it from
    # mart_supply_stockout_events (days without stock, start, as-of date). The
    # missed-services estimate is returned only when it covers ONE service
    # indicator: unlike services are never added into one number.
    # Sibling marts are narrowed to the regions and commodities of b, so they
    # inherit every scope and UI filter. period HIDDEN: a current snapshot.
    "rm-hero": Fetcher(
        schema="bi_supply", table="mart_supply_region_stock",
        subject="PRD", data_class="DC.STK", geo_col="region_id", prog_col="programme_id",
        commodity_col="commodity_name",
        sql=lambda t, w: _sql_rm_hero(t, w)),
    # rm-statboard: commodity status tiles for the scope, latest month
    # (kind, label, value, unit, note, data_month). Units wasted has no region
    # breakdown (mart_resource_allocation is national): it is returned only
    # when the scope covers every region, NULL with a note otherwise.
    "rm-statboard": Fetcher(
        schema="bi_supply", table="mart_supply_region_stock",
        subject="PRD", data_class="DC.STK", geo_col="region_id", prog_col="programme_id",
        commodity_col="commodity_name",
        sql=lambda t, w: _sql_rm_statboard(t, w)),
    # rm-forecast: days-to-stockout timeline, one row per hub x commodity with
    # stock left (pairs already at zero are the hero's out-of-stock count, not a
    # projection). The 12 rows are a display cap; n_pairs is the true number of
    # pairs with stock so the chart never reads the cap as a count. horizon_days
    # is the model horizon used by M4. A region filter keeps the hubs serving
    # that region (_sql_forecast_hubs_in_scope). period HIDDEN (owner rule): the
    # mart is a single-as_of forward-looking snapshot: a history window can't
    # change "current forecast", so binding as_of made every window identical
    # (harness lie). The widget hides honestly when period is narrowed.
    "rm-forecast": Fetcher(
        schema="bi_supply", table="mart_supply_stockout_forecast",
        subject="PRD", data_class="DC.STK", geo_col="region_id",
        commodity_col="commodity_name",
        sql=lambda t, w: (
            f"SELECT h.*, 0 AS floor_days, {_RM_HORIZON_DAYS} AS horizon_days "
            f"FROM ({_sql_forecast_hub_rows(_sql_forecast_hubs_in_scope(t, w), '')}) h "
            f"ORDER BY h.days_left, h.commodity, h.hub LIMIT 12")),
    # rm-wastage: % of received units expired or damaged, per commodity, over
    # the period window (national: the mart has no region). The 14 rows are a
    # display cap; n_total and the band counts are over every commodity with
    # receipts, counted before the cap. first_month / last_month name the window.
    "rm-wastage": Fetcher(
        schema="bi_supply", table="mart_resource_allocation",
        subject="PRD", data_class="DC.STK", prog_col="programme_id",
        commodity_col="commodity_name",
        period_col="month_id", period_kind="month",
        sql=lambda t, w: (
            f"WITH b AS (SELECT commodity_name, sum(wastage_units) AS wu, sum(received) AS rc, "
            f"min(month_id) AS m1, max(month_id) AS m2 FROM {t}{w} GROUP BY 1), "
            f"s AS (SELECT commodity_name, 100.0 * wu / nullif(rc, 0) AS score FROM b WHERE rc > 0 AND wu IS NOT NULL), "
            f"k AS (SELECT count(*) AS n_total, count_if(score >= 10) AS n_high, "
            f"count_if(score >= 3 AND score < 10) AS n_moderate, count_if(score < 3) AS n_low FROM s), "
            f"win AS (SELECT min(m1) AS m1, max(m2) AS m2 FROM b) "
            f"SELECT s.commodity_name AS commodity, round(s.score, 1) AS wastage_score, "
            f"CASE WHEN s.score >= 10 THEN 'High' WHEN s.score >= 3 THEN 'Moderate' ELSE 'Low' END AS use_band, "
            f"CAST(k.n_total AS bigint) AS n_total, CAST(k.n_high AS bigint) AS n_high, "
            f"CAST(k.n_moderate AS bigint) AS n_moderate, CAST(k.n_low AS bigint) AS n_low, "
            f"win.m1 AS first_month, win.m2 AS last_month "
            f"FROM s CROSS JOIN k CROSS JOIN win ORDER BY wastage_score DESC, commodity LIMIT 14")),

    # ── internal-bi · resource (facilities) — bi_facility.mart_facility_capacity
    # Facility grain (one row per MFR facility) — aggregate with count(*).
    # Tiers observed live: HP/HC/PHC (primary care), PH/GH/SH (hospitals), MC/DS.
    # subject/data_class mirror the ops_perm.mart_attrs classification for
    # bi_facility_* (PRG/DC.PRF).
    # rm-hotspots: regions ranked by the share of their commodities under 3
    # months of stock (n_under_3m of n_commodities with a mos value, latest
    # month). exposed_services/volume/trend stay NULL (no commodity-to-service
    # linkage at region grain). period HIDDEN (symmetry with rm-map, same mart,
    # same latest-month measure). Deterministic rank (region tiebreak) so ties
    # do not reshuffle across calls.
    "rm-hotspots": Fetcher(
        schema="bi_supply", table="mart_supply_region_stock",
        subject="PRD", data_class="DC.STK", geo_col="region_id",
        sql=lambda t, w: (
            f"WITH b AS (SELECT * FROM {t}{w}), mx AS (SELECT max(month_id) AS m FROM b), "
            f"s AS ({_sql_region_share_under_3m()}) "
            f"SELECT row_number() OVER (ORDER BY share_under_3m DESC NULLS LAST, region_id) AS rank, region_id AS region, "
            f"share_under_3m, CAST(n_under_3m AS bigint) AS n_under_3m, CAST(n_commodities AS bigint) AS n_commodities, "
            f"CAST(NULL AS bigint) AS exposed_services, CAST(NULL AS bigint) AS service_volume_month, "
            f"CAST(NULL AS varchar) AS trend FROM s ORDER BY rank")),
    # rm-map: one row per region, share_under_3m = share of the region's
    # commodities under 3 months of stock (same measure as rm-hotspots).
    # facility_gap/readiness_gap stay NULL (no facility stock or readiness mart);
    # the widget offers a view only for a measure that has values.
    # period HIDDEN (owner ruling): latest-month regional stress map — current
    # state, a window can't change it; hides honestly when period is narrowed.
    "rm-map": Fetcher(
        schema="bi_supply", table="mart_supply_region_stock",
        subject="PRD", data_class="DC.STK", geo_col="region_id",
        sql=lambda t, w: (
            f"WITH b AS (SELECT * FROM {t}{w}), mx AS (SELECT max(month_id) AS m FROM b), "
            f"s AS ({_sql_region_share_under_3m()}) "
            f"SELECT region_id AS region, share_under_3m, CAST(n_under_3m AS bigint) AS n_under_3m, "
            f"CAST(n_commodities AS bigint) AS n_commodities, (SELECT m FROM mx) AS data_month, "
            f"CAST(NULL AS double) AS facility_gap, CAST(NULL AS double) AS readiness_gap FROM s ORDER BY region_id")),
    "rm-facilities": Fetcher(
        schema="bi_facility", table="mart_facility_capacity",
        subject="PRG", data_class="DC.PRF", geo_col="region_id",
        sql=lambda t, w: (
            f"SELECT region_id, facility_tier, count(*) AS n_fac "
            f"FROM {t}{w} GROUP BY region_id, facility_tier "
            f"ORDER BY region_id, facility_tier LIMIT 200")),

    # ── public — bi_public (deidentified aggregates only) ────────────────────
    "pub-hero": Fetcher(
        schema="bi_public", table="bi_facility_distribution_public",
        subject="PRG", data_class="DC.PRF", granularity="aggregate",
        geo_col="region_id",
        sql=lambda t, w: (
            f"SELECT count(*) AS regions, sum(n_facilities) AS facilities FROM {t}{w}")),
    # National indicator ACHIEVEMENT rate × month + reference metadata — serves
    # BOTH the 8 KPI tiles (latest + prior month per indicator, vs HSDIP target)
    # and the 24-month indicator trend. Region cells are aggregated to national
    # with a facility-reporting weighting; the mart already applied k≥5 per cell.
    "pub-insights": Fetcher(
        schema="bi_public", table="mart_public_indicator_kpis",
        subject="PRG", data_class="DC.PRF", granularity="aggregate",
        geo_col="region_id", prog_col="programme_id",
        sql=lambda t, w: (
            f"SELECT indicator_id, kpi_label, kpi_order, kpi_kind, unit, definition, "
            f"hsdip_target, target_direction, target_source, month_id, "
            f"ROUND(SUM(rate_pct * facilities_reporting) "
            f"      / NULLIF(SUM(facilities_reporting), 0), 1) AS rate_pct, "
            f"SUM(facilities_reporting) AS facilities_reporting "
            f"FROM {t}{w} "
            f"GROUP BY indicator_id, kpi_label, kpi_order, kpi_kind, unit, "
            f"definition, hsdip_target, target_direction, target_source, month_id "
            f"ORDER BY kpi_order, month_id")),
    # Public service-readiness — national commodity availability (k≥5 aggregate)
    # from the supply stockout public mart + facility distribution totals.
    "pub-supply": Fetcher(
        schema="bi_public", table="mart_supply_stockout_public",
        subject="PRG", data_class="DC.PRF", granularity="aggregate",
        sql=lambda t, w: (
            f"SELECT region_name, n_facilities, n_stocked, stocked_pct, "
            f"(SELECT sum(n_facilities) FROM bi_public.bi_facility_distribution_public) AS total_facilities, "
            f"(SELECT count(*) FROM bi_public.bi_facility_distribution_public) AS total_regions "
            f"FROM {t}{w}")),
    # Region × indicator (latest month) for the "coverage by region" equity bar —
    # coverage-kind indicators only. Region cells carry k≥5 from the mart.
    "pub-region": Fetcher(
        schema="bi_public", table="mart_public_indicator_kpis",
        subject="PRG", data_class="DC.PRF", granularity="aggregate",
        geo_col="region_id", prog_col="programme_id",
        sql=lambda t, w: (
            f"SELECT region_id, region_name, indicator_id, kpi_label, kpi_order, "
            f"rate_pct "
            f"FROM {t}{w} "
            f"{'AND' if w else 'WHERE'} kpi_kind = 'coverage' "
            f"AND month_id = (SELECT max(month_id) FROM {t}) "
            f"ORDER BY region_name, kpi_order")),
    # (admin DQ widget-data fetchers adm-dq-kpis / adm-dq-source-pulse removed
    #  2026-07-07 — the DQ page reads live from /gw/dq/* and the catalog-collapse
    #  retired those fine-grained ids into the single adm-dq organism widget.)
}

# ── Zambia eLMIS supply — public widgets (pub-zm-supply, zm-v1). NEW ids only:
#    et-v3 disables these and zm-v1 disables the DHIS2-coverage widgets, so the
#    country switch is pure catalog config and no existing fetcher is touched.
#    Same OPA attrs as pub-region so R-PUB-ANON reads them. All from bi_supply
#    (the real Zambian eLMIS marts), same row shape as pub-insights/pub-region.
FETCHERS["pub-zm-kpi"] = Fetcher(
    schema="bi_supply", table="mart_pct_kpi",
    subject="PRG", data_class="DC.PRF", granularity="aggregate",
    geo_col="region_id", prog_col="programme_id",
    sql=lambda t, w: (
        f"WITH k AS (SELECT kpi_code, kpi_name, month_id, "
        f"sum(numerator) AS num, sum(denominator) AS den FROM {t}{w} "
        f"{'AND' if w else 'WHERE'} kpi_code IN "
        f"('osa_s8','order_fill','stockout_exposure','stockout_days_rate') "
        f"GROUP BY 1,2,3) "
        f"SELECT kpi_code AS indicator_id, kpi_name AS kpi_label, "
        f"CASE kpi_code WHEN 'osa_s8' THEN 1 WHEN 'order_fill' THEN 2 "
        f"WHEN 'stockout_exposure' THEN 3 ELSE 4 END AS kpi_order, "
        f"'coverage' AS kpi_kind, month_id, "
        f"round(100.0*num/NULLIF(den,0),1) AS rate_pct, "
        f"CASE kpi_code WHEN 'osa_s8' THEN '90' WHEN 'order_fill' THEN '90' "
        f"ELSE '' END AS hsdip_target, 'platform KPI' AS target_source, "
        f"CASE WHEN kpi_code LIKE 'stockout%' THEN 'lower_better' "
        f"ELSE 'higher_better' END AS target_direction "
        f"FROM k ORDER BY month_id, kpi_order"))

FETCHERS["pub-zm-province"] = Fetcher(
    schema="bi_supply", table="mart_pct_kpi",
    subject="PRG", data_class="DC.PRF", granularity="aggregate",
    geo_col="region_id", prog_col="programme_id",
    sql=lambda t, w: (
        f"SELECT region_name, kpi_name AS kpi_label, "
        f"round(100.0*sum(numerator)/NULLIF(sum(denominator),0),1) AS rate_pct "
        f"FROM {t}{w} "
        f"{'AND' if w else 'WHERE'} kpi_code = 'osa_s8' AND region_name IS NOT NULL "
        f"AND month_id = (SELECT max(month_id) FROM {t}) "
        f"GROUP BY region_name, kpi_name ORDER BY region_name"))


# ── Health workforce (MFR facility staffing → region density) ──────────────
FETCHERS["rm-workforce"] = Fetcher(
    schema="bi_facility", table="mart_health_workforce",
    subject="PRG", data_class="DC.PRF", geo_col="region_id",
    sql=lambda t, w: (
        f"SELECT region_id, hcw_total, density_per_10k, phys, nurse, hew "
        f"FROM {t}{w} ORDER BY density_per_10k DESC NULLS LAST, region_id"))


# ── Equipment availability (MFR FHIR Device → national inventory by type) ──
# rm-equipment: working/broken/missing per equipment_type (stacked bar).
# National aggregate — no geo_col (the mart carries no region dimension).
FETCHERS["rm-equipment"] = Fetcher(
    schema="bi_facility", table="mart_equipment_availability",
    subject="PRG", data_class="DC.PRF",
    sql=lambda t, w: (
        f"SELECT equipment_type, working, broken, missing "
        f"FROM {t}{w} ORDER BY total DESC, equipment_type"))


# ── Resource shared measures (M3, M4, M5 helpers) ──────────────────────────
# Built once here so the Overview summary can reuse the same definitions.
# Each takes a fully qualified table and a WHERE string (the fetcher's scoped
# `w`, or a commodity subselect that inherits another fetcher's scope) and
# returns one SELECT.
_RM_FORECAST_T = 'marts.bi_supply."mart_supply_stockout_forecast"'
_SV_COVERAGE_T = 'marts.bi_hmis."mart_hmis_indicator_coverage"'
_RM_IMPACT_T = 'marts.bi_supply."mart_stockout_service_impact"'
_RM_HUB_NAME_T = "marts.nhdw_vault_business.v_sat_hcmis_environment_current"
_RM_CATCHMENT_T = "marts.bi_public.epss_hub_catchment"
# Scope a sibling mart to the commodities of the calling fetcher's CTE b.
_RM_IN_B = " WHERE commodity_name IN (SELECT DISTINCT commodity_name FROM b)"
# The stockout_forecast model horizon (bundle/seed-pack/app/ml/stockout_forecast/
# params.yaml horizon_days); "projected out" means within this many days.
_RM_HORIZON_DAYS = 30


def _sql_out_of_stock_now(t: str, w: str) -> str:
    """M3: hub x commodity pairs with stock on hand at zero in the latest stock
    snapshot, distinct commodities among them, the snapshot date and where
    ('Commodity at Hub; ...')."""
    return (
        f"SELECT CAST(count(*) FILTER (WHERE f.soh_now <= 0) AS bigint) AS pairs_out, "
        f"CAST(count(DISTINCT f.commodity_name) FILTER (WHERE f.soh_now <= 0) AS bigint) AS commodities_out, "
        f"max(f.as_of) AS as_of, "
        f"array_join(array_agg(f.commodity_name || ' at ' || coalesce(e.name, 'unnamed hub') "
        f"ORDER BY f.commodity_name, e.name) FILTER (WHERE f.soh_now <= 0), '; ') AS out_where "
        f"FROM (SELECT * FROM {t}{w}) f "
        f"LEFT JOIN {_RM_HUB_NAME_T} e ON e.hk_hcmis_environment = f.hk_hcmis_environment")


def _sql_projected_out_30d(t: str, w: str) -> str:
    """M4: hub x commodity pairs with stock left and projected days remaining
    within the model horizon, distinct commodities among them, the pairs and
    commodities with stock left (denominators) and the snapshot date."""
    cond = f"f.soh_now > 0 AND f.projected_days_remaining <= {_RM_HORIZON_DAYS}"
    return (
        f"SELECT CAST(count(*) FILTER (WHERE {cond}) AS bigint) AS pairs_30d, "
        f"CAST(count(DISTINCT f.commodity_name) FILTER (WHERE {cond}) AS bigint) AS commodities_30d, "
        f"CAST(count(*) FILTER (WHERE f.soh_now > 0) AS bigint) AS pairs_with_stock, "
        f"CAST(count(DISTINCT f.commodity_name) AS bigint) AS commodities_total, "
        f"max(f.as_of) AS as_of "
        f"FROM (SELECT * FROM {t}{w}) f")


def _sql_forecast_hubs_in_scope(t: str, w: str) -> str:
    """The forecast mart (hub grain) narrowed to the hubs serving the regions
    in `w`, as a parenthesised relation for the helpers above. The mart has no
    region: a hub serves one or more regions (epss_hub_catchment), so the scope
    is applied to hub x region keys and folded back to one row per hub x
    commodity. A hub serving several regions in scope is counted once, and with
    no region filter every hub is kept (LEFT JOIN)."""
    return (
        f"(SELECT f.* FROM {t} f JOIN (SELECT DISTINCT hub_id, commodity_name FROM "
        f"(SELECT x.hub_id, x.commodity_name, c.region_id FROM {t} x "
        f"LEFT JOIN {_RM_CATCHMENT_T} c ON c.hub_id = x.hub_id) s{w}) k "
        f"ON k.hub_id = f.hub_id AND k.commodity_name = f.commodity_name)")


def _sql_forecast_hub_rows(t: str, w: str) -> str:
    """Hub-labelled forecast rows with stock left and a projection (amc > 0),
    soonest first; n_pairs counts every such row before any cap."""
    return (
        f"SELECT f.commodity_name AS commodity, e.name AS hub, "
        f"CAST(f.projected_days_remaining AS bigint) AS days_left, f.as_of, "
        f"CAST(count(*) OVER () AS bigint) AS n_pairs "
        f"FROM (SELECT * FROM {t}{w}) f "
        f"LEFT JOIN {_RM_HUB_NAME_T} e ON e.hk_hcmis_environment = f.hk_hcmis_environment "
        f"WHERE f.soh_now > 0 AND f.projected_days_remaining IS NOT NULL")


def _sql_services_missed_window(t: str, w: str) -> str:
    """Estimated services missed during stockouts over the impact mart's window
    (NULL when no row carries an estimate) and the window's first and last
    month, as the mart computed them (12 months to the latest stock month)."""
    return (
        f"SELECT sum(est_missed_services) AS est_missed, "
        f"max(window_start_month) AS window_start, max(window_end_month) AS window_end "
        f"FROM {t}{w}")


def _sql_region_share_under_3m() -> str:
    """Per region, latest month in b: commodities under 3 months of stock, of
    commodities with a months-of-stock value, and the share in percent.
    Expects the caller's CTEs b (scoped region stock) and mx (latest month)."""
    return (
        "SELECT region_id, count(*) FILTER (WHERE mos < 3) AS n_under_3m, count(mos) AS n_commodities, "
        "round(100.0 * count(*) FILTER (WHERE mos < 3) / nullif(count(mos), 0), 1) AS share_under_3m "
        "FROM b JOIN mx ON b.month_id = mx.m GROUP BY 1")


# ── Resource: scope helpers for the headline cards ─────────────────────────
# rm-hero and rm-statboard read mart_supply_region_stock as their CTE b (scoped
# by region, programme and commodity). Sibling marts with no such columns are
# narrowed to the regions and commodities of b, so every filter reaches them.
_RM_EVENTS_T = 'marts.bi_supply."mart_supply_stockout_events"'
_RM_REGION_STOCK_T = 'marts.bi_supply."mart_supply_region_stock"'
_RM_ALLOC_T = 'marts.bi_supply."mart_resource_allocation"'
_SV_DEMAND_T = 'marts.bi_service."mart_service_demand_estimate"'
_RM_B_REGIONS = "(SELECT DISTINCT region_id FROM b)"
_RM_B_COMMODITIES = "(SELECT DISTINCT commodity_name FROM b)"
# Per commodity, the scope's months of stock: stock over 12-month average
# consumption, both summed over the regions in b at the latest month. Region
# stock is hub stock summed over modes and weighted by catchment share, so the
# sum over every region is the national stock (same 8 of 34 as the national
# mart in Jun 2026). Expects CTEs b and mx.
_RM_SCOPE_MOS = ("SELECT commodity_name, sum(soh_eom_avg) / nullif(sum(amc), 0) AS mos "
                 "FROM b JOIN mx ON b.month_id = mx.m GROUP BY 1")
# TRUE only when b covers every region the mart holds in its latest month.
# A figure that exists only nationally (no region column) is returned only
# then, so a region-scoped caller never receives a national number.
_RM_B_IS_NATIONAL = ("(SELECT count(DISTINCT region_id) FROM b JOIN mx ON b.month_id = mx.m) = "
                     f"(SELECT count(DISTINCT region_id) FROM {_RM_REGION_STOCK_T} "
                     "WHERE month_id = (SELECT m FROM mx))")


def _sql_rm_hero(t: str, w: str) -> str:
    fx = (f"(SELECT f.* FROM {_RM_FORECAST_T} f WHERE f.commodity_name IN {_RM_B_COMMODITIES} "
          f"AND f.hub_id IN (SELECT c.hub_id FROM {_RM_CATCHMENT_T} c WHERE c.region_id IN {_RM_B_REGIONS}))")
    return (
        f"WITH b AS (SELECT * FROM {t}{w}), mx AS (SELECT max(month_id) AS m FROM b), "
        f"c AS ({_RM_SCOPE_MOS}), "
        f"nat AS (SELECT count(*) FILTER (WHERE mos < 3) AS at_risk, count(*) FILTER (WHERE mos < 1) AS under_1m, "
        f"count(mos) AS measured FROM c), "
        f"rp AS (SELECT count(*) FILTER (WHERE b.mos < 3) AS pairs, count(b.mos) AS total, "
        f"count(DISTINCT b.region_id) AS regions FROM b JOIN mx ON b.month_id = mx.m), "
        f"oos AS ({_sql_out_of_stock_now(fx, '')}), "
        # the active episodes behind the pairs at zero, one per hub x commodity
        f"ev AS (SELECT hub_id, commodity_name, max(hub_name) AS hub_name, max(days_out) AS days_out, "
        f"max(stockout_start_date) AS start_date, max(as_of_date) AS as_of_date, max(duration_basis) AS basis "
        f"FROM {_RM_EVENTS_T} WHERE status = 'active' AND region_id IN {_RM_B_REGIONS} "
        f"AND commodity_name IN {_RM_B_COMMODITIES} GROUP BY 1, 2), "
        f"ev1 AS (SELECT * FROM ev ORDER BY days_out DESC, commodity_name, hub_id LIMIT 1), "
        f"imp AS (SELECT count(DISTINCT enables_indicator) FILTER (WHERE est_missed_services IS NOT NULL) AS n_services, "
        f"sum(est_missed_services) AS est_missed, "
        f"max(enables_indicator) FILTER (WHERE est_missed_services IS NOT NULL) AS service_indicator, "
        f"count(DISTINCT region_id) FILTER (WHERE est_missed_services IS NOT NULL) AS n_regions, "
        f"max(window_start_month) AS window_start, max(window_end_month) AS window_end "
        f"FROM {_RM_IMPACT_T} WHERE region_id IN {_RM_B_REGIONS} AND commodity_name IN {_RM_B_COMMODITIES}), "
        f"em AS (SELECT min(month_id) AS m1, max(month_id) AS m2 FROM {_SV_DEMAND_T} "
        f"WHERE estimate_status = 'estimated' AND region_id IN {_RM_B_REGIONS} "
        f"AND stockout_commodity IN {_RM_B_COMMODITIES} "
        f"AND month_id BETWEEN (SELECT window_start FROM imp) AND (SELECT window_end FROM imp)) "
        f"SELECT CAST(nat.at_risk AS bigint) AS commodities_at_risk, CAST(nat.measured AS bigint) AS commodities_total, "
        f"CAST(nat.under_1m AS bigint) AS commodities_under_1m, "
        f"CAST(rp.pairs AS bigint) AS commodity_region_pairs, CAST(rp.total AS bigint) AS total_region_pairs, "
        f"CAST(rp.regions AS bigint) AS regions_in_scope, (SELECT m FROM mx) AS data_month, "
        f"oos.pairs_out, oos.commodities_out, oos.as_of AS out_as_of, oos.out_where, "
        f"CAST((SELECT count(*) FROM ev) AS bigint) AS active_episodes, "
        f"ev1.commodity_name AS active_commodity, ev1.hub_name AS active_hub, "
        f"CAST(ev1.days_out AS double) AS active_days_out, ev1.start_date AS active_start_date, "
        f"ev1.as_of_date AS active_as_of, ev1.basis AS active_basis, "
        f"CAST(imp.n_services AS bigint) AS estimated_services, "
        f"IF(imp.n_services = 1, CAST(imp.est_missed AS double)) AS estimated_missed, "
        f"imp.service_indicator AS estimated_indicator, CAST(imp.n_regions AS bigint) AS estimated_regions, "
        f"em.m1 AS estimate_first_month, em.m2 AS estimate_last_month, "
        f"imp.window_start AS missed_window_start, imp.window_end AS missed_window_end "
        f"FROM nat CROSS JOIN rp CROSS JOIN oos CROSS JOIN imp CROSS JOIN em LEFT JOIN ev1 ON true")


def _sql_rm_statboard(t: str, w: str) -> str:
    return (
        f"WITH b AS (SELECT * FROM {t}{w}), mx AS (SELECT max(month_id) AS m FROM b), "
        f"c AS ({_RM_SCOPE_MOS}), "
        f"a AS (SELECT count(*) FILTER (WHERE mos >= 3) AS ok3, count(mos) AS n, round(avg(mos), 1) AS avg_mos, "
        f"count(*) FILTER (WHERE mos < 1) AS under1 FROM c), "
        f"sc AS (SELECT {_RM_B_IS_NATIONAL} AS is_national), "
        f"ws AS (SELECT CAST(sum(wastage_units) AS bigint) AS wasted FROM {_RM_ALLOC_T} "
        f"WHERE month_id = (SELECT m FROM mx) AND commodity_name IN {_RM_B_COMMODITIES}) "
        f"SELECT kind, label, value, unit, note, (SELECT m FROM mx) AS data_month FROM ("
        f"SELECT 1 AS ord, 'adequacy' AS kind, 'Commodities with 3 or more months of stock' AS label, "
        f"CAST(a.ok3 AS varchar) || ' / ' || CAST(a.n AS varchar) AS value, 'ratio' AS unit, "
        f"CAST(NULL AS varchar) AS note FROM a "
        f"UNION ALL SELECT 2, 'mos', 'Average months of stock', CAST(CAST(a.avg_mos AS decimal(8,1)) AS varchar), 'months', "
        f"'Hides single-hub shortages' FROM a "
        f"UNION ALL SELECT 3, 'stockout', 'Commodities under 1 month of stock', CAST(a.under1 AS varchar), 'count', "
        f"CAST(NULL AS varchar) FROM a "
        f"UNION ALL SELECT 4, 'wastage', 'Units wasted, latest month', "
        f"IF((SELECT is_national FROM sc), CAST((SELECT wasted FROM ws) AS varchar)), 'count', "
        f"IF((SELECT is_national FROM sc), CAST(NULL AS varchar), 'National only: no region breakdown') "
        f") x ORDER BY ord")


# ── Service: period window and comparison ──────────────────────────────────
def _sv_mon(expr: str) -> str:
    """'YYYY-MM' expression -> 'Jun 2026'."""
    return f"date_format(date_parse({expr} || '-01', '%Y-%m-%d'), '%b %Y')"


def _sv_month_window(t: str, w: str, period: str | None) -> dict[str, str]:
    """The period window of a month-grain mart and the window of equal length
    just before it, anchored like _period_clause at the scoped data's latest
    month, computed ONCE in a CTE named svwin (the caller puts win['cte'] first
    in its WITH): cs/ce = current start/end ('YYYY-MM'), ps/pe = previous
    start/end, NULL when no period is set (All time) or the earlier window does
    not lie wholly inside the data; label / prev_label name them ('Jun 2026',
    'Jul 2023 to Jun 2026'). The other keys are scalar reads of svwin."""
    a, f = "x0.a", "x0.f"
    ad = f"date_parse({a} || '-01', '%Y-%m-%d')"
    if period is None:
        cs = f
    elif period == "ytd":
        cs = f"(substr({a}, 1, 4) || '-01')"
    elif period == "efy_ytd":
        ay = f"CAST(substr({a}, 1, 4) AS integer)"
        am = f"CAST(substr({a}, 6, 2) AS integer)"
        cs = f"(CAST(IF({am} >= 7, {ay}, {ay} - 1) AS varchar) || '-07')"
    else:
        cs = f"date_format(date_add('month', -{_PERIOD_MONTHS_BACK[period]}, {ad}), '%Y-%m')"
    if period is None:
        prev = "CAST(NULL AS varchar) AS ps, CAST(NULL AS varchar) AS pe"
    else:
        csd = "date_parse(x1.cs || '-01', '%Y-%m-%d')"
        ced = "date_parse(x1.ce || '-01', '%Y-%m-%d')"
        ps_raw = f"date_format(date_add('month', -(date_diff('month', {csd}, {ced}) + 1), {csd}), '%Y-%m')"
        pe_raw = f"date_format(date_add('month', -1, {csd}), '%Y-%m')"
        prev = f"IF({ps_raw} >= x1.f, {ps_raw}) AS ps, IF({ps_raw} >= x1.f, {pe_raw}) AS pe"
    cte = (
        f"svwin AS (SELECT cs, ce, ps, pe, "
        f"IF(cs = ce, {_sv_mon('ce')}, {_sv_mon('cs')} || ' to ' || {_sv_mon('ce')}) AS label, "
        f"IF(ps = pe, {_sv_mon('pe')}, {_sv_mon('ps')} || ' to ' || {_sv_mon('pe')}) AS prev_label "
        f"FROM (SELECT x1.cs, x1.ce, {prev} FROM ("
        f"SELECT greatest({cs}, {f}) AS cs, {a} AS ce, {f} AS f "
        f"FROM (SELECT max(month_id) AS a, min(month_id) AS f FROM {t}{w}) x0) x1) x2)")
    out = {k: f"(SELECT {k} FROM svwin)" for k in ("cs", "ce", "ps", "pe", "label", "prev_label")}
    out["cte"] = cte
    return out


def _sql_sv_scorecard(t: str, w: str, period: str | None) -> str:
    win = _sv_month_window(t, w, period)
    wc = _and_where(w, f"month_id BETWEEN {win['cs']} AND {win['ce']}")
    wp = _and_where(w, f"month_id BETWEEN {win['ps']} AND {win['pe']}")
    return (
        f"WITH {win['cte']}, r AS ({_sql_indicator_results(t, wc)}), p AS ({_sql_indicator_results(t, wp)}) "
        f"SELECT r.indicator_id AS indicator, r.programme_id AS programme, r.value, r.unit, "
        f"r.target AS target_pct, r.direction, r.status, r.completeness_pct, "
        f"p.value AS prev_value, {win['label']} AS window_label, {win['prev_label']} AS prev_window_label "
        f"FROM r LEFT JOIN p ON p.indicator_id = r.indicator_id AND p.programme_id = r.programme_id "
        f"ORDER BY CASE r.status WHEN 'Not met' THEN 0 WHEN 'Met' THEN 1 ELSE 2 END, "
        f"r.gap_pts DESC NULLS LAST, r.programme_id, r.indicator_id LIMIT 500")


def _sql_sv_topline(t: str, w: str, period: str | None) -> str:
    win = _sv_month_window(t, w, period)
    wc = _and_where(w, f"month_id BETWEEN {win['cs']} AND {win['ce']}")
    wp = _and_where(w, f"month_id BETWEEN {win['ps']} AND {win['pe']}")

    def agg(wx: str) -> str:
        return (f"SELECT round(100.0 * sum(facilities_reporting) / nullif(sum(facilities_expected), 0), 1) AS comp, "
                f"CAST(round(sum(facilities_reporting) * 1.0 / nullif(count(DISTINCT month_id), 0)) AS bigint) AS reports "
                f"FROM {t}{wx}")
    return (
        f"WITH {win['cte']}, m6 AS ({_sql_indicators_meeting_target(t, wc)}), m6p AS ({_sql_indicators_meeting_target(t, wp)}), "
        f"a AS ({agg(wc)}), ap AS ({agg(wp)}), "
        f"tr AS (SELECT count(*) AS inds FROM ({_sql_indicator_results(t, wc)}) x), "
        f"lb AS (SELECT {win['label']} AS cur, {win['prev_label']} AS prev) "
        f"SELECT metric, value, unit, subtitle, delta_text, delta_dir, target_text, icon FROM ("
        f"SELECT 1 AS ord, 'Indicators meeting target' AS metric, "
        f"IF(m6.eligible > 0, CAST(m6.met AS varchar) || ' / ' || CAST(m6.eligible AS varchar), 'Not assessed') AS value, "
        f"'ratio' AS unit, "
        f"IF(m6.eligible > 0, 'Of ' || CAST(m6.eligible AS varchar) || ' with a target, ', "
        f"'No targets in scope, ') || lb.cur AS subtitle, "
        f"IF(m6p.eligible > 0, lb.prev || ': ' || CAST(m6p.met AS varchar) || ' / ' || CAST(m6p.eligible AS varchar)) AS delta_text, "
        f"CAST(NULL AS varchar) AS delta_dir, CAST(NULL AS varchar) AS target_text, 'activity' AS icon "
        f"FROM m6 CROSS JOIN m6p CROSS JOIN lb "
        f"UNION ALL SELECT 2, 'Reporting completeness', CAST(a.comp AS varchar), 'percent', "
        f"'Received of expected, ' || lb.cur, "
        f"IF(ap.comp IS NOT NULL, IF(a.comp = ap.comp, 'No change vs ' || lb.prev, "
        f"format('%+.1f pts vs %s', a.comp - ap.comp, lb.prev))), "
        # neutral: completeness here spans every indicator in scope, so a change
        # is not coloured as good or bad news for one service
        f"CAST(NULL AS varchar), "
        f"CAST(NULL AS varchar), 'check-circle' FROM a CROSS JOIN ap CROSS JOIN lb "
        f"UNION ALL SELECT 3, 'Facility reports', CAST(a.reports AS varchar), 'count', "
        f"'Per month, facility x indicator', "
        f"IF(ap.reports IS NOT NULL, lb.prev || ': ' || format('%,d', ap.reports)), "
        f"CAST(NULL AS varchar), CAST(NULL AS varchar), 'building' FROM a CROSS JOIN ap CROSS JOIN lb "
        f"UNION ALL SELECT 4, 'Indicators tracked', CAST(tr.inds AS varchar), 'count', "
        f"'HMIS indicators in scope', "
        f"CAST(NULL AS varchar), CAST(NULL AS varchar), CAST(NULL AS varchar), 'list' FROM tr "
        f") x ORDER BY ord")


def _sql_sv_testing_by_month(t: str, w: str, period: str | None) -> str:
    """Malaria rapid tests (MAL-RDT) by month for the scope: the 12 months to
    the window's end (or the whole window when a longer period is set; All time
    shows the latest 12), in_window marking the selected months. tests and facilities_reporting are the delivered volume
    and the facilities that reported it; facilities_expected comes from the
    coverage mart for the same scope. estimated_demand and est_missed exist
    only in months the demand model estimated (is_estimate), with its method;
    months whose stockout days were not measured are counted in not_estimated."""
    base = _and_where(w, "indicator_id = 'MAL-RDT'")
    win = _sv_month_window(t, base, period)
    ce = win["ce"]
    last12 = f"date_format(date_add('month', -11, date_parse({ce} || '-01', '%Y-%m-%d')), '%Y-%m')"
    # All time shows the latest 12 months; a set period shows at least 12
    start = last12 if period is None else f"least({win['cs']}, {last12})"
    rng = _and_where(base, f"month_id BETWEEN {start} AND {ce}")
    return (
        f"WITH {win['cte']}, d AS (SELECT * FROM {t}{rng}), "
        f"fe AS (SELECT month_id, sum(facilities_expected) AS expected FROM {_SV_COVERAGE_T}{rng} GROUP BY 1), "
        f"m AS (SELECT month_id, sum(delivered) AS tests, sum(facilities_reporting) AS fr, "
        f"bool_or(is_estimate) AS has_estimate, "
        f"sum(IF(is_estimate, est_missed_services)) AS est_missed, "
        f"count_if(estimate_status LIKE 'not_estimated%') AS not_estimated, "
        f"max(IF(is_estimate, days_out)) AS days_out, max(IF(is_estimate, days_with_stock)) AS days_with_stock, "
        f"max(IF(is_estimate, stockout_commodity)) AS stockout_commodity, max(IF(is_estimate, hubs_out)) AS hubs_out, "
        f"max(IF(is_estimate, method)) AS method, max(as_of_date) AS as_of_date FROM d GROUP BY 1) "
        f"SELECT m.month_id, CAST(m.tests AS double) AS tests, CAST(m.fr AS bigint) AS facilities_reporting, "
        f"CAST(fe.expected AS bigint) AS facilities_expected, m.has_estimate, "
        f"IF(m.has_estimate, CAST(m.tests + m.est_missed AS double)) AS estimated_demand, "
        f"IF(m.has_estimate, CAST(m.est_missed AS double)) AS est_missed, CAST(m.not_estimated AS bigint) AS not_estimated, "
        f"CAST(m.days_out AS double) AS days_out, CAST(m.days_with_stock AS double) AS days_with_stock, "
        f"m.stockout_commodity, m.hubs_out, m.method, m.as_of_date, "
        f"m.month_id BETWEEN {win['cs']} AND {ce} AS in_window, "
        f"{win['label']} AS window_label, {_sv_mon(start)} || ' to ' || {_sv_mon(ce)} AS chart_label "
        f"FROM m LEFT JOIN fe ON fe.month_id = m.month_id ORDER BY m.month_id")


# rm-stockout-risk-kpi: M4 headline for the Upcoming supply risks strip, plus
# the soonest hub x commodity pair. The widget adds the national ML model's
# count beside it under the same 30-day horizon. A region filter keeps the
# hubs serving that region, like rm-forecast. Snapshot (single as_of), so no
# period column.
FETCHERS["rm-stockout-risk-kpi"] = Fetcher(
    schema="bi_supply", table="mart_supply_stockout_forecast",
    subject="PRD", data_class="DC.STK", geo_col="region_id",
    commodity_col="commodity_name",
    sql=lambda t, w: (
        f"SELECT p.*, s.commodity AS soonest_commodity, s.hub AS soonest_hub, "
        f"s.days_left AS soonest_days, {_RM_HORIZON_DAYS} AS horizon_days "
        f"FROM ({_sql_projected_out_30d(_sql_forecast_hubs_in_scope(t, w), '')}) p "
        f"LEFT JOIN (SELECT * FROM ({_sql_forecast_hub_rows(_sql_forecast_hubs_in_scope(t, w), '')}) h "
        f"ORDER BY h.days_left, h.commodity, h.hub LIMIT 1) s ON true"))


# ── EPI cold-chain safety (DHIS2 EPI indicators) ───────────────────────────
# rm-cold-chain: latest-month excursions + AEFI, national aggregate.
# Only measured values: excursions and AEFI reports (mild + serious) for the
# latest month, with that month. No batch or recipient feed exists, and AEFI
# reports are counted in the same month, not linked to excursions.
# period HIDDEN (owner ruling): latest-month excursion/AEFI snapshot — a
# max-anchored window always contains the latest month, so a period filter
# can't change it; the widget hides honestly when period is narrowed.
FETCHERS["rm-cold-chain"] = Fetcher(
    schema="bi_hmis", table="mart_epi_cold_chain_safety",
    subject="PRG", data_class="DC.CAT",
    sql=lambda t, w: (
        f"WITH b AS (SELECT * FROM {t}{w}), mx AS (SELECT max(month_id) AS m FROM b) "
        f"SELECT b.month_id, CAST(b.excursions AS bigint) AS temperature_excursions, "
        f"CAST(b.aefi_total AS bigint) AS aefi_reports "
        f"FROM b CROSS JOIN mx WHERE b.month_id = mx.m"))


# ── Region-grained supply (HCMIS EPSS hub → region_id) ─────────────────────
# rm-stock-heatmap: latest-month months-on-hand per commodity × region (the
# widget pivots these rows into a commodity × region heatmap). rm-events: one
# row per stockout episode. Both geo_col=region_id → the geography filter scopes.
FETCHERS["rm-stock-heatmap"] = Fetcher(
    schema="bi_supply", table="mart_supply_region_stock",
    subject="PRD", data_class="DC.STK", geo_col="region_id", prog_col="programme_id",
    commodity_col="commodity_name",
    period_col="month_id", period_kind="month",
    sql=lambda t, w: (
        f"WITH b AS (SELECT * FROM {t}{w}), "
        f"mx AS (SELECT max(month_id) AS m FROM b) "
        f"SELECT b.commodity_name, b.region_id, round(b.mos, 1) AS mos "
        f"FROM b CROSS JOIN mx WHERE b.month_id = mx.m AND b.mos IS NOT NULL "
        f"ORDER BY b.commodity_name, b.region_id"))

FETCHERS["rm-events"] = Fetcher(
    schema="bi_supply", table="mart_supply_stockout_events",
    subject="PRD", data_class="DC.STK", geo_col="region_id", prog_col="programme_id",
    commodity_col="commodity_name",
    period_col="episode_start_month", period_kind="month",   # episodes STARTING in window
    # disruption = the mart's severity, banded on days without stock (up to 31
    # Moderate, 32 to 62 High, over 62 Critical). days_out is measured where
    # duration_basis is derived_from_demand (with the start date) and an upper
    # bound where it is inferred_month (month-end stock only). n_status counts
    # every episode of that status before the row cap.
    sql=lambda t, w: (
        f"SELECT region_id, programme_id, commodity_name, hub_name, episode_start_month, episode_end_month, "
        f"months_out, CAST(days_out AS double) AS days_out, severity AS disruption, "
        f"duration_basis, stockout_start_date, as_of_date, duration_note, "
        f"status, CAST(count(*) OVER (PARTITION BY status) AS bigint) AS n_status "
        f"FROM {t}{w} ORDER BY status = 'active' DESC, episode_start_month DESC, region_id, commodity_name, episode_id LIMIT 500"))



# ── Overview digest widgets ────────────────────────────────────────────────
# The overview page summarises each other page in a couple of widgets. The
# per-page digests REUSE that page's fetcher verbatim (same mart, same OPA
# subject/scope) — no duplicated SQL. Only the general "national snapshot" band
# needs its own cross-mart query.
# ov-disease-pulse: overview mini-KPI (friend contract cases_wk, alarms_now,
# active_diseases) — its own fetcher now that dz-kpi-strip carries the tile shape.
FETCHERS["ov-disease-pulse"] = Fetcher(
    schema="bi_idsr", table="mart_idsr_disease_weekly",
    subject="PRG", data_class="DC.PRO", geo_col="region_id", prog_col="programme_id",
    period_col="week_start",
    params_spec={"model": Param("ears", DZ_MODELS)},
    sql=lambda t, w, p: (
        f"WITH b AS (SELECT * FROM {t}{w}), "
        f"mx AS (SELECT max(week_start) AS m FROM b), "
        f"o AS (SELECT COALESCE(sum(new_cases) FILTER (WHERE week_start = mx.m), 0) AS cases_wk, "
        f"count(DISTINCT disease_label) FILTER (WHERE week_start = mx.m) AS active_diseases "
        f"FROM b CROSS JOIN mx), "
        f"scope AS (SELECT DISTINCT woreda_uid, disease_code FROM b), "
        f"ml AS ({_ml_latest_run(p['model'])}), "
        f"mlx AS (SELECT max(year * 100 + week) AS yw FROM ml), "
        f"pr AS (SELECT count(*) FILTER (WHERE m.alarm_flag = 1) AS alarms_now "
        f"FROM ml m CROSS JOIN mlx JOIN scope s ON s.woreda_uid = m.district "
        f"AND s.disease_code = m.disease WHERE m.year * 100 + m.week = mlx.yw) "
        f"SELECT o.cases_wk, pr.alarms_now, o.active_diseases FROM o CROSS JOIN pr"))

# ── internal-bi · Overview (friend's new widgets) ────────────────────────────
# ov-disease-snapshot: new cases in the last complete week (the anchor week, the
# same measure as Disease's "Cases, last complete week"), the partial week's
# count apart, the number of diseases with a detector alarm in at least one
# woreda in that same week, and the top three with the region where each
# peaks. period is unsupported: the card is one fixed week. The detector score
# only orders the list and is not returned.
FETCHERS["ov-disease-snapshot"] = Fetcher(
    schema="bi_idsr", table="mart_idsr_disease_weekly",
    subject="PRG", data_class="DC.PRO", geo_col="region_id", prog_col="programme_id",
    params_spec={"model": Param("ears", DZ_MODELS)},
    sql=lambda t, w, p: (
        f"WITH b AS (SELECT * FROM {t}{w}), "
        f"cl AS ({_sql_cases_latest_week(w)}), "
        f"lbl AS (SELECT disease_code, max(disease_label) AS dl FROM b GROUP BY 1), "
        f"scope AS (SELECT DISTINCT woreda_uid, disease_code FROM b), "
        f"ml AS ({_ml_latest_run(p['model'])}), "
        # per-disease peak alarm + the REGION where it peaks (max_by), as the
        # nested-array contract [[disease, region]] (trino arrays serialize to
        # real JSON lists through the widget-data endpoint).
        f"worreg AS (SELECT DISTINCT woreda_uid, region_id FROM b), "
        f"rn AS (SELECT region_id, max(region_name) AS region_name "
        f"FROM bi_public.public_region_reference GROUP BY 1), "
        f"al AS (SELECT m.disease, max(m.alarm_flag) AS f, max(m.alarm_prob) AS ap, "
        f"max_by(COALESCE(rn.region_name, worreg.region_id), m.alarm_prob) AS region "
        f"FROM ml m "
        f"JOIN scope s ON s.woreda_uid = m.district AND s.disease_code = m.disease "
        f"JOIN worreg ON worreg.woreda_uid = m.district "
        f"LEFT JOIN rn ON rn.region_id = worreg.region_id "
        f"WHERE m.year * 100 + m.week = {_IDSR_ANCHOR_YW} GROUP BY 1), "
        # cases of each disease in the anchor week, so the card can draw one bar per flagged disease
        f"dc AS (SELECT b.disease_code, CAST(sum(b.new_cases) AS bigint) AS c FROM b CROSS JOIN cl "
        f"WHERE b.week_start = cl.week_start GROUP BY 1), "
        f"flagged AS (SELECT al.*, lbl.dl, COALESCE(dc.c, 0) AS c FROM al JOIN lbl ON lbl.disease_code = al.disease "
        f"LEFT JOIN dc ON dc.disease_code = al.disease WHERE al.f = 1), "
        # dl tiebreaks: alarm-prob ties must not reshuffle the top-3 across calls
        f"top3 AS (SELECT dl, region, ap, c FROM flagged ORDER BY ap DESC, dl LIMIT 3), "
        f"tp AS (SELECT CAST((SELECT count(*) FROM flagged) AS bigint) AS alert_count, "
        f"(SELECT array_agg(array[dl, region, CAST(c AS varchar)] ORDER BY ap DESC, dl) FROM top3) AS top_alerts) "
        f"SELECT cl.cases_latest_week AS new_cases, cl.week_start AS data_through, "
        f"cl.cases_partial_week, cl.partial_week_start, cl.partial_week_days, "
        f"tp.alert_count, tp.top_alerts, '{p['model']}' AS alert_model FROM cl CROSS JOIN tp"))

# ov-trust-completeness: IDSR weekly reporting from the expected list
# (bi_idsr.mart_idsr_reporting_completeness): woreda reports received over
# reports expected in the last complete week, the change on the week before,
# and a spark of the last 6 complete weeks. Reporting is per woreda-week, so
# there is no programme axis (see SCOPE_EXEMPT).
FETCHERS["ov-trust-completeness"] = Fetcher(
    schema="bi_idsr", table="mart_idsr_reporting_completeness",
    subject="PRG", data_class="DC.PRO", geo_col="region_id",
    sql=lambda t, w: (
        f"WITH b AS (SELECT * FROM {t}{_and_where(w, f'week_start <= {_IDSR_ANCHOR_WEEK}')}), "
        f"wk AS (SELECT week_start, sum(received_reports) AS r, sum(expected_reports) AS e, "
        f"round(100.0 * sum(received_reports) / nullif(sum(expected_reports), 0), 1) AS pct "
        f"FROM b GROUP BY 1 ORDER BY 1 DESC LIMIT 6), "
        f"latest AS (SELECT * FROM wk WHERE week_start = {_IDSR_ANCHOR_WEEK}), "
        f"prior AS (SELECT * FROM wk WHERE week_start = {_IDSR_ANCHOR_WEEK} - INTERVAL '7' DAY) "
        f"SELECT CAST((SELECT pct FROM latest) AS double) AS value, '%' AS suffix, "
        f"CAST((SELECT r FROM latest) AS bigint) AS received, CAST((SELECT e FROM latest) AS bigint) AS expected, "
        f"CAST((SELECT pct FROM latest) - (SELECT pct FROM prior) AS double) AS delta_pts, "
        f"{_IDSR_ANCHOR_WEEK} AS week_start, (SELECT anchor_week_end FROM {_IDSR_REF}) AS week_end, "
        f"(SELECT array_agg(CAST(pct AS double) ORDER BY week_start) FROM wk) AS spark"))

# ov-act-first-woredas = the Overview's Priority concerns: one row per region x
# disease from mart_priority_concern, whose rules set the band (rising cases in
# the 4 weeks to the anchor week against the 4 before, and the response
# commodity with the fewest months of stock). Ordered by band, then by that
# stock, then by cases. Every concern above Monitor is listed, topped up to 8
# rows. The window dates and the partial week's count come back for labels.
# No detector score.
FETCHERS["ov-act-first-woredas"] = Fetcher(
    schema="bi_supply", table="mart_priority_concern",
    subject="PRG", data_class="DC.PRO", geo_col="region_id", prog_col="programme_id",
    sql=lambda t, w: (
        f"WITH r AS (SELECT c.*, row_number() OVER (ORDER BY c.priority_order, c.worst_mos NULLS LAST, "
        f"c.cases_4w DESC, c.region_id, c.disease_code) AS rank FROM (SELECT * FROM {t}{w}) c) "
        f"SELECT CAST(rank AS integer) AS rank, priority_band, region_id, disease_code, disease_label, programme_id, "
        f"hotspot_woreda_name, CAST(hotspot_cases_4w AS bigint) AS hotspot_cases_4w, "
        f"CAST(cases_4w AS bigint) AS cases_4w, CAST(cases_prior_4w AS bigint) AS cases_prior_4w, "
        f"CAST(deaths_4w AS bigint) AS deaths_4w, worst_commodity_name, CAST(worst_mos AS double) AS worst_mos, "
        f"worst_supply_status, CAST(change_pct AS double) AS change_pct, priority_reason, as_of_week, stock_month, "
        f"anchor_week_end, CAST(cases_anchor_week AS bigint) AS cases_anchor_week, "
        f"partial_week_start, partial_week_days_in_period, CAST(cases_partial_week AS bigint) AS cases_partial_week, "
        f"(SELECT window_4w_start FROM {_IDSR_REF}) AS window_start, "
        f"(SELECT window_prior_4w_start FROM {_IDSR_REF}) AS prior_start, "
        f"(SELECT window_prior_4w_end FROM {_IDSR_REF}) AS prior_end "
        f"FROM r WHERE priority_band <> 'Monitor' OR rank <= 8 ORDER BY rank"))

# ov-benchmarks: 4 headline stat cards (icon, value, label, note) from the facility
# registry + workforce marts — facilities, population, regions, reporting rate.
FETCHERS["ov-benchmarks"] = Fetcher(
    schema="bi_facility", table="mart_facility_capacity",
    subject="PRG", data_class="DC.PRF", geo_col="region_id",
    sql=lambda t, w: (
        f"WITH f AS (SELECT * FROM {t}{w}), "
        f"fs AS (SELECT count(*) AS facilities, count(DISTINCT region_id) AS regions, "
        # 'Woredas covered' = distinct facility-parent org units in the DHIS2 path
        # (/root/region/zone/woreda/facility → strip the leaf). mart_facility_capacity
        # has no woreda column; the path is the honest woreda signal. Region-reactive
        # because f is already narrowed by the geography filter.
        f"count(DISTINCT regexp_replace(dhis2_path, '/[^/]+$', '')) AS woredas FROM f), "
        # Population MUST react to the region filter: sum only the regions present
        # in the (region-filtered) facility set, not the national total.
        f"pop AS (SELECT sum(population) AS population FROM bi_facility.mart_health_workforce "
        f"WHERE region_id IN (SELECT DISTINCT region_id FROM f)) "
        f"SELECT icon, value, label, note FROM ("
        f"SELECT 1 AS ord, 'building' AS icon, CAST((SELECT facilities FROM fs) AS varchar) AS value, "
        f"'Facilities' AS label, 'On the master registry' AS note "
        f"UNION ALL SELECT 2, 'users', CAST(CAST(round((SELECT population FROM pop) / 1e6, 1) AS decimal(8,1)) AS varchar) || 'M', 'Population', 'Catchment served' "
        f"UNION ALL SELECT 3, 'map', CAST((SELECT regions FROM fs) AS varchar), 'Regions', 'Administrative regions' "
        f"UNION ALL SELECT 4, 'map', CAST((SELECT woredas FROM fs) AS varchar), 'Woredas covered', 'Districts with a facility' "
        f") x ORDER BY ord"))

# ov-trust-mapping: registry linkage, the share of MFR facilities that have a
# DHIS2 facility org unit, from mart_registry_linkage (one row per MFR
# facility). mart_facility_capacity cannot answer this: it is built from the
# DHIS2 facility list, so it read 100% by construction. A region filter keeps
# the facilities whose FAC-id carries that region; name-resolved facilities
# have no region and count only nationally. No rows in scope gives NULL.
FETCHERS["ov-trust-mapping"] = Fetcher(
    schema="bi_quality", table="mart_registry_linkage",
    subject="PRG", data_class="DC.PRF", geo_col="region_id",
    sql=lambda t, w: (
        f"WITH f AS (SELECT * FROM {t}{w}) "
        f"SELECT CAST(round(100.0 * count_if(dhis2_linked) / nullif(count(*), 0), 1) AS double) AS value, "
        f"'%' AS suffix, "
        f"CAST(count_if(dhis2_linked) AS varchar) || ' of ' || CAST(count(*) AS varchar) "
        f"|| ' MFR facilities' AS note, "
        f"CAST(NULL AS varchar) AS delta_text, true AS delta_good, CAST(NULL AS varchar) AS spark FROM f"))

# ov-trust-silent: facilities without a linked HCMIS record: DHIS2 facilities
# (mart_facility_capacity) to which no HCMIS institution record resolves
# (hcmis_record_linked, from v_facility_resolution). Record linkage, not supply
# activity: HCMIS carries month-end stock per environment, so a facility's own
# supply activity cannot be measured.
FETCHERS["ov-trust-silent"] = Fetcher(
    schema="bi_facility", table="mart_facility_capacity",
    subject="PRG", data_class="DC.PRF", geo_col="region_id",
    sql=lambda t, w: (
        f"WITH f AS (SELECT * FROM {t}{w}) "
        f"SELECT CAST(count(*) FILTER (WHERE NOT COALESCE(hcmis_record_linked, false)) AS varchar) AS value, "
        f"'' AS suffix, CAST(count(*) AS bigint) AS facilities, "
        f"CAST(count(*) FILTER (WHERE NOT COALESCE(hcmis_record_linked, false)) AS varchar) || ' of ' "
        f"|| CAST(count(*) AS varchar) || ' facilities with no HCMIS record' AS note, "
        f"CAST(NULL AS varchar) AS delta_text, "
        f"false AS delta_good, CAST(NULL AS varchar) AS spark FROM f"))

# ov-reliability-table: per-region service-reliability composite. coverage_pct +
# coverage_confidence_pct (reporting completeness) from bi_hmis, commodity_readiness
# _pct (% commodities with ≥1 month of stock) from bi_supply. composite = 0.6·
# coverage + 0.4·readiness. pop_weight_status honest 'Unweighted' (no pop weighting).
FETCHERS["ov-reliability-table"] = Fetcher(
    schema="bi_hmis", table="mart_hmis_indicator_coverage",
    subject="PRG", data_class="DC.PRO", geo_col="region_id", prog_col="programme_id",
    period_col="month_id", period_kind="month",
    # GENUINELY WINDOWED on the coverage side: averaged over ALL months in the
    # window (was latest-month → identical across windows). The supply-readiness
    # leg stays latest-month (different mart, current-state signal) — the
    # composite still varies with the window through the coverage leg.
    # Deterministic rank (region tiebreak) — composite ties must not reshuffle.
    sql=lambda t, w: (
        f"WITH cov AS (SELECT * FROM {t}{w}), "
        f"cvr AS (SELECT region_id, round(avg(coverage_pct), 1) AS coverage_pct, "
        f"round(100.0 * sum(facilities_reporting) / nullif(sum(facilities_expected), 0), 1) AS conf "
        f"FROM cov GROUP BY 1), "
        f"smx AS (SELECT max(month_id) AS m FROM bi_supply.mart_supply_region_stock), "
        f"rdy AS (SELECT s.region_id, round(100.0 * count(*) FILTER (WHERE s.mos >= 1) / nullif(count(*), 0), 1) AS readiness "
        f"FROM bi_supply.mart_supply_region_stock s CROSS JOIN smx WHERE s.month_id = smx.m GROUP BY 1) "
        f"SELECT row_number() OVER (ORDER BY (COALESCE(cvr.coverage_pct, 0) * 0.40 + COALESCE(cvr.conf, 0) * 0.35 + COALESCE(rdy.readiness, 0) * 0.25) DESC, "
        f"COALESCE(cvr.region_id, rdy.region_id)) AS rank, "
        f"COALESCE(cvr.region_id, rdy.region_id) AS region, "
        f"round(COALESCE(cvr.coverage_pct, 0) * 0.40 + COALESCE(cvr.conf, 0) * 0.35 + COALESCE(rdy.readiness, 0) * 0.25, 1) AS composite_score, "
        f"cvr.coverage_pct, cvr.conf AS coverage_confidence_pct, rdy.readiness AS commodity_readiness_pct, "
        f"'Unweighted' AS pop_weight_status "
        f"FROM cvr FULL JOIN rdy ON rdy.region_id = cvr.region_id ORDER BY rank LIMIT 15"))

# ── internal-bi · Service (friend's new widgets) ─────────────────────────────
# sv-topline-kpis: 4 service headline tiles (metric, value, unit, subtitle,
# delta_text, delta_dir, target_text, icon) over the period window
# (_sv_month_window) and, with a period set, the previous window of equal
# length for the comparison line. Tile 1 is M6 (the scorecard's rows), tile 4
# counts the same indicators the scorecard lists (trust kind excluded), so the
# two always agree. Tile 3 counts facility x indicator reports (the mart has no
# facility grain across indicators), labelled as such.
FETCHERS["sv-topline-kpis"] = Fetcher(
    schema="bi_hmis", table="mart_hmis_indicator_coverage",
    subject="PRG", data_class="DC.PRO", geo_col="region_id", prog_col="programme_id",
    period_param=True,
    sql=lambda t, w, period=None: _sql_sv_topline(t, w, period))

# sv-continuity-mnch: DHIS2 maternal service counts over the period window,
# ANC1 -> ANC4 -> skilled birth -> PNC1, each as % of ANC1 (stage, visits,
# pct_of_anc1). Separate monthly counts summed over the window, not a followed
# cohort. Programme is fixed to the four MNCH elements (prog_col=None).
_SV_MNCH_STAGES = "(VALUES (1, 'ANC1', 'ANC1'), (2, 'ANC4', 'ANC4'), (3, 'SBA', 'Skilled birth'), (4, 'PNC1', 'PNC1'))"
FETCHERS["sv-continuity-mnch"] = Fetcher(
    schema="bi_hmis", table="mart_hmis_indicator_coverage",
    subject="PRG", data_class="DC.PRO", geo_col="region_id",
    period_col="month_id", period_kind="month",
    sql=lambda t, w: (
        f"WITH st (ord, indicator_id, stage) AS {_SV_MNCH_STAGES}, "
        f"s AS (SELECT indicator_id, sum(total_value) AS v FROM {t}{w} "
        f"{'AND' if w else 'WHERE'} indicator_id IN ('ANC1', 'ANC4', 'SBA', 'PNC1') GROUP BY 1) "
        f"SELECT st.stage, CAST(s.v AS bigint) AS visits, "
        f"round(100.0 * s.v / nullif((SELECT v FROM s WHERE indicator_id = 'ANC1'), 0), 1) AS pct_of_anc1 "
        f"FROM st JOIN s ON s.indicator_id = st.indicator_id ORDER BY st.ord"))

# sv-dropoff-region: per region, the gap between consecutive maternal services
# in points of ANC1 (same DHIS2 counts and window as sv-continuity-mnch). The
# three gaps add up to total_gap_pts = 100 - PNC1 as % of ANC1. A negative gap
# means the later service recorded more than the earlier one.
FETCHERS["sv-dropoff-region"] = Fetcher(
    schema="bi_hmis", table="mart_hmis_indicator_coverage",
    subject="PRG", data_class="DC.PRO", geo_col="region_id",
    period_col="month_id", period_kind="month",
    sql=lambda t, w: (
        f"WITH r AS (SELECT region_id, "
        f"sum(IF(indicator_id = 'ANC1', total_value)) AS anc1, sum(IF(indicator_id = 'ANC4', total_value)) AS anc4, "
        f"sum(IF(indicator_id = 'SBA', total_value)) AS sba, sum(IF(indicator_id = 'PNC1', total_value)) AS pnc1 "
        f"FROM {t}{w} {'AND' if w else 'WHERE'} indicator_id IN ('ANC1', 'ANC4', 'SBA', 'PNC1') GROUP BY 1) "
        f"SELECT region_id AS region, "
        f"round(100.0 * (anc1 - anc4) / nullif(anc1, 0), 1) AS anc1_anc4_gap_pts, "
        f"round(100.0 * (anc4 - sba) / nullif(anc1, 0), 1) AS anc4_sba_gap_pts, "
        f"round(100.0 * (sba - pnc1) / nullif(anc1, 0), 1) AS sba_pnc1_gap_pts, "
        f"round(100.0 * (anc1 - pnc1) / nullif(anc1, 0), 1) AS total_gap_pts "
        f"FROM r ORDER BY total_gap_pts DESC NULLS LAST, region_id LIMIT 20"))

# sv-zero-dose: reported Penta 1 reach per 1,000 estimated infants, per region,
# for one year (year grain: a sub-year period keeps the anchor year, so the
# table no longer vanishes under a period filter). penta1_annualized = doses x
# 12 / months observed; expected_infants = population x 3.2% (a labelled
# estimate). The numerator is the demo facility sample, so the index compares
# regions; it is not population coverage. months_observed lets the widget say
# how much of the year the figure is annualised from.
def _sv_zero_dose_base(t: str, w: str, period: str | None) -> str:
    """The zero-dose rows in scope and in the period window. year_id is an
    integer here, so the window applies to its text form (period_kind 'year'
    compares 'YYYY' strings)."""
    t2 = f"(SELECT z.*, CAST(z.year_id AS varchar) AS year_key FROM {t} z)"
    wp = _and_where(w, _period_clause(period, "year_key", "year", t2)) if period else w
    return f"SELECT * FROM {t2} zz{wp}"


FETCHERS["sv-zero-dose"] = Fetcher(
    schema="bi_hmis", table="mart_epi_zero_dose",
    subject="PRG", data_class="DC.PRO", geo_col="region_id", period_param=True,
    sql=lambda t, w, period=None: (
        f"WITH b AS ({_sv_zero_dose_base(t, w, period)}), mx AS (SELECT max(year_id) AS y FROM b) "
        f"SELECT b.region_id, b.year_id, CAST(b.expected_infants AS bigint) AS expected_infants, "
        f"CAST(b.penta1_annualized AS bigint) AS penta1_annualized, "
        f"CAST(round(12.0 * b.penta1_doses / nullif(b.penta1_annualized, 0)) AS bigint) AS months_observed, "
        f"b.reach_index, b.mbrana_zero_stock_pct, b.hotspot "
        f"FROM b JOIN mx ON b.year_id = mx.y "
        f"ORDER BY b.hotspot DESC, b.reach_index ASC NULLS LAST, b.region_id LIMIT 14"))

# sv-risk-woredas: woredas furthest below target. Per woreda, each indicator
# that has a target (trust kind excluded, as in the scorecard) is valued the
# same way as the scorecard (facility-weighted mean_value over the window);
# the row shows the one indicator where the woreda is furthest below its
# target, in points (direction-aware). Woredas meeting every target they
# report are left out. Reporting completeness = the woreda's facilities
# reporting / expected over all indicators in scope. No stock column: stock
# exists only at region grain.
FETCHERS["sv-risk-woredas"] = Fetcher(
    schema="bi_hmis", table="mart_hmis_indicator_coverage",
    subject="PRG", data_class="DC.PRO", geo_col="region_id", prog_col="programme_id",
    period_col="month_id", period_kind="month",
    sql=lambda t, w: (
        f"WITH b AS (SELECT * FROM {t}{w}), "
        f"ref AS (SELECT indicator_id, CAST(hsdip_target AS double) AS target, target_direction "
        f"FROM {_SV_REF} WHERE hsdip_target IS NOT NULL AND kpi_kind <> 'trust'), "
        f"wi AS (SELECT b.woreda_uid, b.indicator_id, round({_SV_VALUE.format(p='b.')}, 1) AS value "
        f"FROM b JOIN ref ON ref.indicator_id = b.indicator_id GROUP BY 1, 2), "
        f"g AS (SELECT wi.woreda_uid, wi.indicator_id, "
        f"round(IF(ref.target_direction = 'lower_better', wi.value - ref.target, ref.target - wi.value), 1) AS gap "
        f"FROM wi JOIN ref ON ref.indicator_id = wi.indicator_id WHERE wi.value IS NOT NULL), "
        f"worst AS (SELECT woreda_uid, indicator_id, gap FROM (SELECT g.*, row_number() OVER "
        f"(PARTITION BY woreda_uid ORDER BY gap DESC, indicator_id) AS rn FROM g WHERE gap > 0) WHERE rn = 1), "
        # the mart carries woreda_name (resolved from the DHIS2 org-unit tree)
        f"wz AS (SELECT woreda_uid, max(region_id) AS region, max(woreda_name) AS woreda_name, "
        f"round(100.0 * sum(facilities_reporting) / nullif(sum(facilities_expected), 0), 1) AS completeness "
        f"FROM b GROUP BY 1) "
        # targets_in_scope: indicators with a target that have a value in
        # scope. With no gap row, one header row (woreda NULL) carries it, so
        # "not assessed" (0) is told apart from "none below target" (> 0).
        f", tis AS (SELECT count(DISTINCT indicator_id) AS n FROM wi WHERE value IS NOT NULL), "
        f"rows_out AS (SELECT COALESCE(wz.woreda_name, worst.woreda_uid) AS woreda, wz.region, "
        f"worst.indicator_id AS indicator, worst.gap AS gap_to_target_pts, "
        f"wz.completeness AS reporting_completeness_pct "
        f"FROM worst JOIN wz ON wz.woreda_uid = worst.woreda_uid) "
        f"SELECT r.*, CAST((SELECT n FROM tis) AS bigint) AS targets_in_scope FROM ("
        f"SELECT * FROM rows_out UNION ALL "
        f"SELECT CAST(NULL AS varchar), CAST(NULL AS varchar), CAST(NULL AS varchar), CAST(NULL AS double), CAST(NULL AS double) "
        f"WHERE NOT EXISTS (SELECT 1 FROM rows_out)) r "
        f"ORDER BY r.gap_to_target_pts DESC NULLS LAST, r.woreda LIMIT 500"))

# sv-facility-outliers: per-facility observation outliers from the EMR feed —
# facility observation counts vs the cross-facility mean, flagged by z-distance.
# (Aggregated counts only → DC.PRO; no patient rows leave the mart.)
FETCHERS["sv-facility-outliers"] = Fetcher(
    schema="bi_staging", table="bi_demo_patient_observations",
    subject="PRG", data_class="DC.PRO", geo_col=None,
    period_col="encounter_date",
    sql=lambda t, w: (
        f"WITH b AS (SELECT * FROM {t}{w}), "
        f"fc AS (SELECT facility_code, observation, count(*) AS value FROM b GROUP BY 1, 2), "
        f"ex AS (SELECT observation, avg(value) AS expected, stddev_pop(value) AS sd FROM fc GROUP BY 1) "
        f"SELECT fc.facility_code AS facility, fc.observation AS indicator, CAST(fc.value AS bigint) AS value, "
        f"CAST(round(ex.expected, 0) AS bigint) AS expected, "
        f"CASE WHEN ex.sd > 0 AND abs(fc.value - ex.expected) / ex.sd >= 2 THEN 'high' "
        f"WHEN ex.sd > 0 AND abs(fc.value - ex.expected) / ex.sd >= 1 THEN 'moderate' ELSE 'low' END AS severity "
        f"FROM fc JOIN ex ON ex.observation = fc.observation "
        f"WHERE ex.sd > 0 AND abs(fc.value - ex.expected) / ex.sd >= 1 "
        f"ORDER BY abs(fc.value - ex.expected) / ex.sd DESC, fc.facility_code, fc.observation LIMIT 8"))

# sv-agreement-donut + sv-data-trust-table: DHIS2↔EMR agreement — REAL, from
# mart_reported_vs_recorded (the #33 reconciliation mart has since landed)
# (region × indicator × month; the demo EMR facilities aren't in the DHIS2 org
# tree, so REGION is the honest comparison grain — noted in BI-UI-GAPS.md).
# Both widgets read the same rows: region × indicator × observation, agreement
# averaged over every month in the period window (_sv_agreement_rows), and the
# same bands (>= 80 agree, 60 to 79 moderate, < 60 low), so the donut shares
# are the shares of the table's rows. The donut's delta is the latest month's
# average agreement minus the previous month's, in points.
_SV_AGREE_BANDS = (80, 60)


def _sv_agreement_rows(t: str, w: str) -> str:
    return (f"SELECT region_id, indicator_id, observation, "
            f"round(avg(agreement_pct), 1) AS agreement, "
            f"round(avg(dhis2_rate_per_facility)) AS dhis2_rate, "
            f"round(avg(emr_rate_per_facility)) AS emr_rate "
            f"FROM {t}{w} GROUP BY 1, 2, 3")


FETCHERS["sv-agreement-donut"] = Fetcher(
    schema="bi_service", table="mart_reported_vs_recorded",
    subject="PRG", data_class="DC.PRO", geo_col="region_id", prog_col="programme_id",
    period_col="month_id", period_kind="month",
    sql=lambda t, w: (
        f"WITH b AS (SELECT * FROM {t}{w}), agg AS ({_sv_agreement_rows(t, w)}), "
        f"mx AS (SELECT max(month_id) AS m FROM b), "
        f"pm AS (SELECT date_format(date_add('month', -1, date_parse(m || '-01', '%Y-%m-%d')), '%Y-%m') AS m FROM mx), "
        f"cur AS (SELECT avg(agreement_pct) AS a FROM b WHERE month_id = (SELECT m FROM mx)), "
        f"prev AS (SELECT avg(agreement_pct) AS a FROM b WHERE month_id = (SELECT m FROM pm)) "
        f"SELECT round(avg(agreement), 0) AS overall_agreement_pct, "
        f"round(100.0 * count_if(agreement >= {_SV_AGREE_BANDS[0]}) / nullif(count(agreement), 0), 0) AS agree_pct, "
        f"round(100.0 * count_if(agreement >= {_SV_AGREE_BANDS[1]} AND agreement < {_SV_AGREE_BANDS[0]}) / nullif(count(agreement), 0), 0) AS moderate_pct, "
        f"round(100.0 * count_if(agreement < {_SV_AGREE_BANDS[1]}) / nullif(count(agreement), 0), 0) AS low_pct, "
        f"count(agreement) AS compared_rows, "
        f"round((SELECT a FROM cur) - (SELECT a FROM prev), 1) AS delta_pts, "
        f"(SELECT m FROM mx) AS latest_month, (SELECT m FROM pm) AS previous_month "
        f"FROM agg"))
# sv-rr-timeliness: MEASURED reporting timeliness, from the eLMIS archive — the
# only source that records when each report actually arrived. No geo_col: the
# mart is month × programme with no geography, so a scoped user sees the same
# national figure rather than an empty table (the widget is national by design).
FETCHERS["sv-rr-timeliness"] = Fetcher(
    schema="bi_supply", table="mart_elmis_hist_timeliness",
    subject="PRD", data_class="DC.STK",
    period_col="month_id", period_kind="month",
    sql=lambda t, w: (
        f"SELECT month_id, programme_name, requisitions, on_time_requisitions, "
        f"on_time_pct, median_lag_days FROM {t}{w} "
        f"ORDER BY month_id DESC, programme_name"))

FETCHERS["sv-data-trust-table"] = Fetcher(
    schema="bi_service", table="mart_reported_vs_recorded",
    subject="PRG", data_class="DC.PRO", geo_col="region_id", prog_col="programme_id",
    period_col="month_id", period_kind="month",
    # Rows are regions (the mart's comparison grain). Rates are per reporting
    # facility per month, averaged over the window. difference = EMR minus
    # DHIS2, signed; direction says which source is higher, since agreement
    # (min / max) alone loses it. Every row in scope is returned (the table
    # pages), worst agreement first.
    sql=lambda t, w: (
        f"WITH agg AS ({_sv_agreement_rows(t, w)}), "
        # region display names from the public reference (id → name)
        f"rn AS (SELECT region_id, max(region_name) AS region_name "
        f"FROM marts.bi_public.public_region_reference GROUP BY 1) "
        f"SELECT COALESCE(rn.region_name, agg.region_id) AS region, "
        f"agg.observation || ' vs ' || agg.indicator_id AS indicator, "
        f"agg.agreement AS agreement_ratio_pct, "
        # two observed rates per facility-month (not expected vs actual); the
        # old aliases stay for older callers
        f"CAST(agg.dhis2_rate AS bigint) AS dhis2_rate, CAST(agg.emr_rate AS bigint) AS emr_rate, "
        f"CAST(agg.dhis2_rate AS bigint) AS expected_dhis2, "
        f"CAST(agg.emr_rate AS bigint) AS actual_emr, "
        f"CAST(agg.emr_rate - agg.dhis2_rate AS bigint) AS difference, "
        f"CASE WHEN agg.emr_rate > agg.dhis2_rate THEN 'EMR higher' "
        f"WHEN agg.emr_rate < agg.dhis2_rate THEN 'EMR lower' "
        f"WHEN agg.emr_rate = agg.dhis2_rate THEN 'Equal' END AS direction, "
        f"CASE WHEN agg.agreement IS NULL THEN NULL WHEN agg.agreement < {_SV_AGREE_BANDS[1]} THEN 'Alert' "
        f"WHEN agg.agreement < {_SV_AGREE_BANDS[0]} THEN 'Watch' ELSE 'OK' END AS severity "
        f"FROM agg LEFT JOIN rn ON rn.region_id = agg.region_id "
        f"ORDER BY agg.agreement ASC NULLS LAST, agg.region_id, agg.indicator_id, agg.observation LIMIT 500"))

# rm-act-week: THE warehouse join — IDSR outbreak pressure (4-week cases +
# trend) × response-commodity stock (catchment-blended latest-month mos),
# joined through the disease_response_map seed and ranked by act_score
# (cases × supply severity). supply_status 'no_countermeasure' is an HONEST
# absence (no tracked commodity answers that disease). Snapshot semantics
# like rm-hero: latest 4 IDSR weeks × latest stock month → no period_col
# (a period filter can't change it); geography row-filters apply.
FETCHERS["rm-act-week"] = Fetcher(
    schema="bi_supply", table="mart_supply_outbreak_response",
    subject="PRD", data_class="DC.STK", geo_col="region_id", prog_col="programme_id",
    # One CONCERN (region x disease) groups its response commodities: the
    # concern's cases, band and reason come from mart_priority_concern (the
    # Overview's rules) and are the same on every row of the group; each row
    # adds its commodity's own stock status. Rows arrive grouped: concerns by
    # priority band, then the lowest months of stock in the group, then cases;
    # inside a group by months of stock. concern_row numbers the rows of a group.
    sql=lambda t, w: (
        f"WITH o AS (SELECT * FROM {t}{w}), "
        f"j AS (SELECT o.region_id, o.disease_code, o.disease_label, CAST(o.cases_4w AS bigint) AS cases_4w, "
        f"CAST(c.cases_prior_4w AS bigint) AS cases_prior_4w, c.change_pct, "
        f"o.commodity_name, o.commodity_role, o.mos, o.supply_status, "
        f"c.priority_band, c.priority_order, c.priority_reason, c.anchor_week_end, "
        f"min(o.mos) OVER (PARTITION BY o.region_id, o.disease_code) AS concern_min_mos "
        f"FROM o LEFT JOIN bi_supply.mart_priority_concern c "
        f"ON c.region_id = o.region_id AND c.disease_code = o.disease_code) "
        f"SELECT j.*, CAST(row_number() OVER (PARTITION BY concern_key "
        f"ORDER BY mos NULLS LAST, commodity_name) AS bigint) AS concern_row "
        f"FROM (SELECT j.*, region_id || '-' || disease_code AS concern_key FROM j) j "
        f"ORDER BY priority_order NULLS LAST, concern_min_mos NULLS LAST, cases_4w DESC, "
        f"region_id, disease_code, mos NULLS LAST, commodity_name"))

# rm-stockout-impact: services missed during stockouts, per region x
# commodity, from mart_stockout_service_impact. The estimate is the demand
# model's (mart_service_demand_estimate, the Service page's source): delivered
# in the stockout month / days with stock x days without stock, made only where
# the days were derived from requested and issued quantities. Months known only
# from month-end stock get no estimate and say so (service_link_note), as do
# commodities with no service indicator. estimate_month = the latest estimated
# month in the window, so a link into Service can keep the stockout month.
# Days out are the hub days inside the mart's 12-month window. No row cap.
FETCHERS["rm-stockout-impact"] = Fetcher(
    schema="bi_supply", table="mart_stockout_service_impact",
    subject="PRD", data_class="DC.STK", geo_col="region_id", prog_col="programme_id",
    sql=lambda t, w: (
        f"WITH i AS (SELECT * FROM {t}{w}), "
        f"em AS (SELECT d.region_id, d.stockout_commodity AS commodity_name, max(d.month_id) AS estimate_month "
        f"FROM {_SV_DEMAND_T} d JOIN i ON i.region_id = d.region_id AND i.commodity_name = d.stockout_commodity "
        f"AND d.month_id BETWEEN i.window_start_month AND i.window_end_month "
        f"WHERE d.estimate_status = 'estimated' GROUP BY 1, 2) "
        f"SELECT i.commodity_name AS commodity, i.region_id AS region, i.programme_id AS programme, "
        f"CAST(i.days_out_12m AS double) AS days_out_12m, CAST(i.weighted_days_out_12m AS double) AS weighted_days_out_12m, "
        f"i.hubs_out, CAST(i.est_missed_services AS double) AS estimated_missed_services, "
        f"CAST(i.estimated_demand AS double) AS estimated_demand, CAST(i.baseline_delivered AS double) AS baseline_delivered, "
        f"CAST(i.baseline_days_with_stock AS double) AS baseline_days_with_stock, "
        f"CAST(i.days_out_estimated AS double) AS days_out_estimated, i.baseline_label, i.estimate_basis, "
        f"CAST(i.months_derived AS bigint) AS months_derived, CAST(i.months_inferred AS bigint) AS months_inferred, "
        f"i.service_link_status, i.service_link_note, i.enables_indicator, "
        f"i.window_start_month AS window_start, i.window_end_month AS window_end, em.estimate_month "
        f"FROM i LEFT JOIN em ON em.region_id = i.region_id AND em.commodity_name = i.commodity_name "
        f"ORDER BY i.est_missed_services DESC NULLS LAST, i.days_out_12m DESC, i.commodity_name, i.region_id"))
# ov-disease-outbreaks: overview mini-list (friend contract disease_label,
# region_id, cases_total, status) — its own fetcher now that dz-outbreaks-table
# carries the richer disease-page columns.
FETCHERS["ov-disease-outbreaks"] = Fetcher(
    schema="bi_idsr", table="mart_idsr_outbreaks",
    subject="PRG", data_class="DC.PRO", geo_col="region_id",
    period_col="declared_date",
    sql=lambda t, w: (
        f"SELECT disease_label, region_id, CAST(cases_total AS bigint) AS cases_total, status "
        f"FROM {t}{w} ORDER BY cases_total DESC, outbreak_id LIMIT 30"))
FETCHERS["ov-resource-status"]     = FETCHERS["rm-hero"]
FETCHERS["ov-resource-facilities"] = FETCHERS["rm-hotspots"]
FETCHERS["ov-service-attainment"]  = FETCHERS["sv-flagship-table"]
FETCHERS["ov-service-cascade"]     = FETCHERS["sv-compliance"]

# National snapshot — one row of whole-system headline numbers, joined across
# the four domains. National/aggregate (DC.CAT, no geo/prog scope): this is the
# general context header, not scoped detail (the digests below apply scope).
# period_param (not period_col): each figure windows its OWN mart's time column
# (outbreaks flagged in window, regions reporting in window, coverage over the
# window's months; supply stays latest-month — a max-anchored window always
# contains it; facilities is a timeless registry count). This keeps the header
# honestly period-responsive instead of hidden under the filter bar's
# always-active period default.
# ov-brief: the Policy-Maker DECISION BRIEF (HLR §2.2 persona / FR4.1
# role-specific KPIs) — one cross-domain morning brief only the warehouse can
# write: top outbreak-supply action, active outbreaks, consumption-weighted
# supply availability, national reporting completeness, weakest programme
# cascade. Every line derives from an existing mart; severity drives the chip.
# ov-source-pulse: one tile per source feed. Freshness comes from
# bi_quality.mart_source_health (data period, last loaded, source last changed,
# status by a written rule: Current, Behind source, Not connected, Archive, Not
# loaded); a period that ends with the reference period is never a fault. The
# reporting measure, where a source has an expected-report count (DHIS2 HMIS,
# IDSR), comes from bi_quality.mart_data_quality: reports received over reports
# expected in the source's latest complete period (IDSR: the anchor week, not
# the partial week after it), pooled across regions. A source without an
# expected count returns no received count either. The eLMIS history archive
# (a Zambian 2017 to 2018 archive) is not part of this deployment's national
# reporting and is left off the strip; it stays on Admin. mBrana has never
# been loaded on this deployment and is left off the strip too. geo_col: a region
# filter narrows the reporting measure; freshness is per feed (national).
FETCHERS["ov-source-pulse"] = Fetcher(
    schema="bi_quality", table="mart_data_quality",
    subject="PRG", data_class="DC.PRO", geo_col="region_id",
    sql=lambda t, w: (
        f"WITH b AS (SELECT * FROM {t}{w}), "
        f"lp AS (SELECT source, IF(source = 'IDSR', (SELECT anchor_iso_week FROM {_IDSR_REF}), "
        f"max(period_id)) AS m FROM b GROUP BY 1), "
        f"agg AS (SELECT b.source, max(b.period_id) AS latest, "
        f"sum(b.reports_received) FILTER (WHERE b.reports_expected IS NOT NULL) AS rr, "
        f"sum(b.reports_expected) AS re "
        f"FROM b JOIN lp ON lp.source = b.source AND b.period_id = lp.m GROUP BY 1), "
        f"h AS (SELECT * FROM marts.bi_quality.mart_source_health WHERE source NOT IN ('eLMIS-hist', 'mBrana')) "
        f"SELECT h.source, h.status, h.status_reason, "
        f"h.data_period_start, h.data_period_end, h.data_period_note, "
        f"h.last_loaded_at, h.source_last_changed_at, h.source_last_changed_note, h.snapshot_date, "
        f"h.reference_period_start, h.reference_period_end, "
        f"CAST(round(100.0 * agg.rr / nullif(agg.re, 0), 1) AS double) AS completeness_pct, "
        f"CAST(IF(agg.re IS NULL, NULL, agg.rr) AS bigint) AS reports_received, "
        f"CAST(agg.re AS bigint) AS reports_expected, "
        f"IF(agg.re IS NULL, NULL, agg.latest) AS latest_period "
        f"FROM h LEFT JOIN agg ON agg.source = h.source "
        f"ORDER BY CASE h.source WHEN 'DHIS2' THEN 1 WHEN 'IDSR' THEN 2 WHEN 'HCMIS' THEN 3 "
        f"WHEN 'EthioEMR' THEN 4 WHEN 'MFR' THEN 5 WHEN 'Climate' THEN 6 ELSE 9 END, h.source"))

# ov-brief = the Overview's Current situation: four national measures, each the
# same SQL builder its own page uses (M1/M2 Disease, M3/M4 Resource, M6 Service),
# so the Overview can never show a different number for the same definition.
# Each column set carries its own period: the last complete IDSR week (with the
# partial week's count apart), the stock snapshot and the months the indicator
# results cover.
FETCHERS["ov-brief"] = Fetcher(
    schema="bi_idsr", table="mart_idsr_outbreaks",
    subject="PRG", data_class="DC.CAT",
    sql=lambda t, w: (
        f"SELECT a.active_episodes, a.as_of_week, c.cases_latest_week, "
        f"c.cases_partial_week, c.partial_week_start, c.partial_week_days, "
        f"o.pairs_out, o.commodities_out, o.as_of AS stock_as_of, "
        f"p.pairs_30d, p.commodities_30d, p.pairs_with_stock, "
        f"m.met, m.eligible, m.first_month, m.last_month "
        f"FROM ({_sql_active_episodes('')}) a "
        f"CROSS JOIN ({_sql_cases_latest_week('')}) c "
        f"CROSS JOIN ({_sql_out_of_stock_now(_RM_FORECAST_T, '')}) o "
        f"CROSS JOIN ({_sql_projected_out_30d(_RM_FORECAST_T, '')}) p "
        f"CROSS JOIN ({_sql_indicators_meeting_target(_SV_COVERAGE_T, '')}) m"))

FETCHERS["ov-national-kpis"] = Fetcher(
    schema="bi_idsr", table="mart_idsr_outbreaks",
    subject="PRG", data_class="DC.CAT", period_param=True,
    sql=lambda t, w, period=None: (
        "SELECT "
        "(SELECT count(*) FROM marts.bi_idsr.mart_idsr_outbreaks WHERE status = 'active'"
        + _and_period(period, "last_flagged_date", "date", "marts.bi_idsr.mart_idsr_outbreaks")
        + ") AS active_outbreaks, "
        "(SELECT count(DISTINCT region_id) FROM marts.bi_idsr.mart_idsr_disease_weekly"
        + _where_period(period, "week_start", "date", "marts.bi_idsr.mart_idsr_disease_weekly")
        + ") AS regions_reporting, "
        "(SELECT count(*) FROM marts.bi_facility.mart_facility_capacity) AS facilities, "
        # supply availability weighted by CONSUMPTION (amc): "share of consumption
        # volume with ≥3 months of stock" — an equal-weight commodity average let
        # a low-volume reagent count the same as amoxicillin.
        "(SELECT round(100.0 * sum(CASE WHEN mos >= 3 THEN amc ELSE 0 END) / nullif(sum(amc), 0), 0) "
        " FROM marts.bi_supply.mart_resource_allocation "
        " WHERE month_id = (SELECT max(month_id) FROM marts.bi_supply.mart_resource_allocation"
        + _where_period(period, "month_id", "month", "marts.bi_supply.mart_resource_allocation")
        + ")) AS supply_avail_pct, "
        # coverage POPULATION-weighted: region coverage = ratio of sums (a tiny
        # woreda no longer counts as much as Addis), then regions blend by their
        # real population (mart_health_workforce, sums to the national 92.4M).
        "(SELECT round(sum(rc.cov * p.pop) / nullif(sum(p.pop), 0), 1) FROM "
        " (SELECT region_id, 100.0 * sum(facilities_reporting) / nullif(sum(facilities_expected), 0) AS cov "
        "  FROM marts.bi_hmis.mart_hmis_indicator_coverage"
        + _where_period(period, "month_id", "month", "marts.bi_hmis.mart_hmis_indicator_coverage")
        + "  GROUP BY region_id) rc "
        " JOIN (SELECT region_id, sum(population) AS pop "
        "       FROM marts.bi_facility.mart_health_workforce GROUP BY region_id) p "
        " ON p.region_id = rc.region_id) AS avg_coverage"))



# Widgets whose fetcher reads more than its declared mart. The OPA decision and
# the masking obligation come from the declared (first) mart only, so every
# other mart listed must carry the same access attributes —
# bundle/scripts/test_gen_exposures.py enforces it; gen-exposures.py reads this
# for lineage.
WIDGET_MARTS: dict[str, list[tuple[str, str]]] = {}


# Scope enforcement: fail closed.
# OPA returns the caller's data scope as the row_filter obligation
# ({geography|programme|facility: [values]}) on every allowed decision, and
# the gateway is the point that must apply it. _where can only apply a
# dimension the fetcher has a column for, so a scope dimension with no column
# used to be dropped silently and the widget ran unscoped (national or
# all-programme figures to a regional or programme user). The rule now: every
# scope dimension present in the OPA row_filter must be applied by the
# fetcher's SQL, or be satisfied by a fixed value below, or be listed as an
# exemption below; otherwise the request is refused.
#
# Facility: no fetcher has a facility column, so a facility scope refuses every
# bound widget that is not exempt for it.

class ScopeNotApplicable(Exception):
    """The widget cannot apply one or more of the caller's scope dimensions."""

    def __init__(self, widget_id: str, dimensions: list[str]):
        self.widget_id = widget_id
        self.dimensions = dimensions
        super().__init__(f"{widget_id}: cannot apply scope {', '.join(dimensions)}")


# The message a refused caller sees. It names no dimension, column or mart.
SCOPE_REFUSAL_MESSAGE = "This widget cannot be limited to your data scope."

# Widgets whose SQL is locked to one value of a dimension they have no column
# for. The dimension counts as applied only when that value is inside the
# caller's scope; a caller scoped to any other value is refused.
SCOPE_FIXED: dict[str, dict[str, str]] = {
    # _sv_cascade_sql filters programme_id to the literal below.
    "sv-cascade-hiv":  {"programme": "HIV"},
    "sv-cascade-tb":   {"programme": "TB"},
    "sv-cascade-mnch": {"programme": "MNCH"},
    "sv-cascade-ncd":  {"programme": "NCD"},
}

_PUBLIC_REASON = ("public page widget: the same rows are granted to R-PUB-ANON "
                  "and served to anonymous visitors, so a scoped caller sees "
                  "nothing beyond what the public sees")

# Reviewed exemptions, per widget and per dimension. Each must hold for every
# value of that dimension, not only for today's users. Adding an entry means
# the widget serves figures that are NOT narrowed by that dimension to callers
# scoped on it, so every entry needs a reason that says why that is safe.
SCOPE_EXEMPT: dict[str, dict[str, str]] = {
    "ov-trust-mapping": {
        "programme": ("share of MFR facilities linked to a DHIS2 org unit; a "
                      "registry measure with no programme axis"),
    },
    "ov-trust-silent": {
        "programme": ("count of DHIS2 facilities with no linked HCMIS record; a "
                      "facility record-linkage measure with no programme axis"),
    },
    "ov-trust-completeness": {
        "programme": ("IDSR woreda reports received over reports expected; one "
                      "weekly report per woreda covers every notifiable disease, "
                      "so the count has no programme axis and carries no case figure"),
    },
    "ov-source-pulse": {
        "programme": ("per-feed freshness and reports received over reports "
                      "expected (DHIS2 HMIS facility reports, IDSR woreda reports); "
                      "report counts only, no case or service figure (IDSR cases "
                      "sit in a separate column the fetcher does not read)"),
    },
    "pub-hero": {"programme": _PUBLIC_REASON, "facility": _PUBLIC_REASON},
    "pub-supply": {"geography": _PUBLIC_REASON, "programme": _PUBLIC_REASON,
                   "facility": _PUBLIC_REASON},
    "pub-insights": {"facility": _PUBLIC_REASON},
    "pub-region": {"facility": _PUBLIC_REASON},
    "pub-zm-kpi": {"facility": _PUBLIC_REASON},
    "pub-zm-province": {"facility": _PUBLIC_REASON},
}


def _scope_column(fetcher: Fetcher, dim: str) -> str | None:
    """The column _where applies for an OPA scope dimension (None if none)."""
    if dim == "geography":
        return fetcher.geo_col
    if dim == "programme":
        return fetcher.prog_col
    return None


def unapplied_scope(widget_id: str, row_filter: dict[str, Any] | None) -> list[str]:
    """Scope dimensions in OPA's row_filter that this widget would NOT apply:
    no column, no matching fixed value, no exemption. Empty list = safe to
    serve. Unbound widgets (no fetcher) return no data, so nothing to check."""
    fetcher = FETCHERS.get(widget_id)
    if fetcher is None:
        return []
    gaps: list[str] = []
    for dim in DIMENSIONS:
        vals = (row_filter or {}).get(dim)
        if not vals:
            continue
        if _scope_column(fetcher, dim):
            continue
        fixed = SCOPE_FIXED.get(widget_id, {}).get(dim)
        if fixed is not None and fixed in {str(v) for v in vals}:
            continue
        if dim in SCOPE_EXEMPT.get(widget_id, {}):
            continue
        gaps.append(dim)
    return gaps


def require_scope_applied(widget_id: str, row_filter: dict[str, Any] | None) -> None:
    """Raise ScopeNotApplicable when the widget cannot apply the caller's scope.
    Call with OPA's row_filter (the scope obligation), not the UI-merged one."""
    gaps = unapplied_scope(widget_id, row_filter)
    if gaps:
        log.info("scope refusal: widget=%s dimensions=%s", widget_id, ",".join(gaps))
        raise ScopeNotApplicable(widget_id, gaps)


def widget_supports(widget_id: str) -> dict[str, bool] | None:
    """supports{} for the resolved dashboard spec: which global-filter dims the
    widget's bound mart can honestly apply. None for UNBOUND widgets — the spec
    OMITS the key entirely and the host treats missing supports as never-hide.
    Must be called after all FETCHERS entries exist (aliases like
    ov-resource-status → rm-hero resolve through the shared Fetcher object)."""
    fetcher = FETCHERS.get(widget_id)
    return fetcher.supports() if fetcher is not None else None
