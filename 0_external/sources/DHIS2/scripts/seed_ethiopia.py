#!/usr/bin/env python3
"""Overlay the NHDW Ethiopia model on a freshly restored SL-demo DHIS2.

Run AFTER `bash scripts/restore.sh` and AFTER DHIS2 finished migrations
(`/api/ping` returns "pong"). All writes go through the REST API; no SQL.

Steps: (1) 5-level org-unit tree, (2) dataElements (1 per indicator),
(3) dataElementGroups (1 per programme), (4) one 'HMIS Monthly' dataSet
assigned to every facility, (5) ~50k synth dataValues over 36 months.

Idempotent: UIDs are deterministic SHA-256 hashes of the shared IDs, so
re-runs no-op for metadata; dataValueSets upserts on (DE, period, OU).
Stdlib only — urllib, json, hashlib, random, base64, argparse, datetime.

Demonstration scenario: NHDW_SCENARIO=<name> rescales the malaria values the
scenario names (0_external/sources/scenarios/<name>.json) after the baseline
facility-month is drawn, so the random stream and every other value are the
same as without it. It only changes values that the baseline already reports
(no new keys), so re-running without the scenario restores the baseline. The
scenario name and SYNTH_VERSION are recorded in the DHIS2 dataStore
(namespace nhdw-synth, key hmis).

Dry run: --dry-run DIR writes the dataValues (and markers) this seed and the
chained IDSR seed would push to DIR. Nothing is sent anywhere.

Scenario delta: --scenario-delta (with NHDW_SCENARIO set) builds the HMIS and
IDSR values twice in memory, without and with the scenario, and pushes ONLY the
values that differ plus the two dataStore markers. No metadata, no deletes;
every pushed value is printed (org unit, period, data element, old -> new).
With --dry-run DIR it writes that list to DIR/scenario_delta.csv instead.

Percentage model: NHDW_PCT_MODEL=bounded (the default) draws percentage data
elements on a bounded (logit) scale around their configured value, with no
call-volume factor; NHDW_PCT_MODEL=legacy reproduces the earlier generator
(value x volume bias, then a cap at 100). See PCT_MIDPOINT below.

Correction delta: --correction-delta builds the HMIS and IDSR output twice in
memory, as the earlier generator wrote it (legacy percentages, IDSR without
reporting completeness) and as this one writes it, both with NHDW_SCENARIO as
set, and pushes only the difference: the changed percentage values, the IDSR
metadata change (zeroIsSignificant on the IDSR case elements), the explicit
IDSR zeros, the deletes for deliberately missing IDSR reports, the IDSR
complete data set registrations and the two dataStore markers. Before any
write it reads the two markers: it refuses when they name another scenario
and pushes nothing when they show the corrections already applied (--force
pushes again). With --dry-run DIR it writes the lists to DIR instead and
contacts nothing.

Org-unit names: --org-unit-names renames the org units whose name or short
name in DHIS2 differs from the entity-model build (for example a woreda display
name corrected in build_sample.py) and changes nothing else. A full metadata
run (--skip-values) would also re-import every data element, the HMIS data set
and every org unit, and it would move each facility's opening date to the run
date. This mode reads each changed unit with all its owned fields, replaces
only name and shortName, and imports it with importStrategy=UPDATE (never
create) and atomicMode=ALL. It refuses when a built unit is missing in DHIS2 or
sits under another parent (that is a full seed's job). With --dry-run DIR it
still reads DHIS2 (GET only) and writes DIR/org_unit_names.csv; nothing pushed.
"""
from __future__ import annotations

import argparse
import base64
import csv
import hashlib
import json
import math
import os
import random
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date
from pathlib import Path

def _repo_root() -> Path:
    """Walk up to the repo root (marker: bootstrap.sh) — path-move-proof, unlike
    counting parents[] levels (which silently broke when sources moved deeper)."""
    p = Path(__file__).resolve()
    while not (p / "bootstrap.sh").exists():
        if p.parent == p:
            raise RuntimeError("repo root (bootstrap.sh) not found above " + __file__)
        p = p.parent
    return p

REPO_ROOT = _repo_root()


# --- Paths & constants ----------------------------------------------------
ROOT = Path(__file__).resolve().parents[1]

# WHICH COUNTRY's sample this generator consumes.
#
# build_sample.py emits Ethiopia's sample to _build/ and any other country's to
# _build-<model stem>/, so the two never overwrite each other. This resolves the
# matching directory instead of naming _build outright — a generator hardwired
# to _build silently produces Ethiopian rows under a Zambian profile, which is
# the failure the whole profile mechanism exists to prevent.
#
# Order: $NHDW_ENTITY_BUILD, then the ACTIVE profile's declared entity model,
# then _build. A deployment with no profile is unchanged.
#
# Copied rather than imported: these source projects are deliberately
# independent of each other and of the repo's packages.
def _entity_build_dir(default_root):
    import os as _os
    from pathlib import Path as _P
    env = _os.environ.get("NHDW_ENTITY_BUILD", "").strip()
    if env:
        return _P(env)
    try:
        import yaml as _y
        pdir  = _P(_os.environ.get("NHDW_PROFILE_DIR", "/opt/nhdw-profiles"))
        state = _P(_os.environ.get("NHDW_PROFILE_STATE_DIR", "/opt/nhdw-state"))
        key = ""
        for ptr in (state / "ACTIVE", pdir / "ACTIVE"):
            if ptr.is_file():
                key = ptr.read_text(encoding="utf-8").strip()
                break
        key = key or _os.environ.get("NHDW_PROFILE", "").strip()
        if key:
            man = _y.safe_load((pdir / key / "profile.yaml").read_text(encoding="utf-8"))
            declared = (((man or {}).get("layers") or {}).get("data") or {}).get("entity_model")
            if declared:
                stem = _P(declared).stem
                if stem != "entity-model":
                    return default_root / f"_build-{stem}"
    except Exception:
        pass
    return default_root / "_build"

SHARED = _entity_build_dir(REPO_ROOT / "bundle" / "seeds" / "entity-model")
ENTITY_MODEL = REPO_ROOT / "bundle" / "seeds" / "entity-model" / "entity-model.yaml"

DEFAULT_BASE = os.environ.get("DHIS2_BASE_URL", "http://127.0.0.1:8080")
DEFAULT_USER = os.environ.get("DHIS2_ADMIN_USER", "admin")
DEFAULT_PASS = os.environ.get("DHIS2_ADMIN_PASSWORD", "district")

SCENARIO_DIR = ROOT.parent / "scenarios"
# Marker version stamped into the DHIS2 dataStore (nhdw-synth/hmis). 1 was the
# seeder before it carried a marker; 2 adds the optional scenario; 3 is the
# bounded percentage model (NHDW_PCT_MODEL=legacy still writes version 2).
SYNTH_VERSION = 3
LEGACY_SYNTH_VERSION = 2
MARKER_NAMESPACE = "nhdw-synth"

# Percentage model for the pct_of / coverage data elements: "bounded" (the
# default) or "legacy" (the earlier bias-then-cap draw). See PCT_MIDPOINT.
PCT_MODELS = ("bounded", "legacy")
PCT_MODEL = (os.environ.get("NHDW_PCT_MODEL", "").strip().lower() or "bounded")
if PCT_MODEL not in PCT_MODELS:
    raise SystemExit(f"NHDW_PCT_MODEL={PCT_MODEL!r}: use one of {', '.join(PCT_MODELS)}")

DATASET_CODE = "HMIS_MONTHLY"
DATASET_NAME = "HMIS Monthly"
HISTORY_MONTHS = 36
DATAVALUE_CAP = 800_000  # SAFETY VALVE, not a budget: the submission model's
                         # natural volume is ~680k (893 facilities × 36 months ×
                         # tier service profiles × ~88% compliance). The old 55k
                         # cap starved reporting to 5-55% per facility-month,
                         # which made completeness metrics measure the CAP, not
                         # behaviour (the 21/0/0 risk-band defect).

# Salt for the deterministic per-facility reporting profiles — reassigned in
# main() from the canonical entity-model seed so re-runs are reproducible.
SEEDABLE_PROFILE_SALT = "profile"

# Region bias (relative call-volume multiplier).
REGION_BIAS = {
    "ET-OR": 1.7, "ET-AM": 1.3, "ET-AA": 1.1, "ET-SO": 0.8,
    "ET-SE": 0.9, "ET-CE": 0.9, "ET-SW": 0.7, "ET-TI": 0.9,
    "ET-SI": 0.8, "ET-BG": 0.5, "ET-AF": 0.5, "ET-GA": 0.4,
    "ET-DD": 0.5, "ET-HA": 0.4,
}

# Tier bias (hospitals see more counts per facility-month than HPs).
TIER_BIAS = {
    "HP": 0.4, "HC": 1.0, "PHC": 0.7, "MC": 1.2,
    "PH": 2.5, "GH": 4.0, "SH": 6.0, "PH-": 0.3, "DS": 0.2,
}

# Programme seasonality (multiplier by Gregorian month 1..12).
SEASONALITY = {
    "MALARIA": [0.5, 0.5, 0.6, 0.7, 0.9, 1.3, 1.6, 1.5, 1.2, 0.9, 0.7, 0.6],
    "EPI":     [1.0, 1.0, 1.1, 1.1, 1.0, 0.9, 0.9, 1.0, 1.1, 1.1, 1.0, 1.0],
    "MNCH":    [1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0],
    "HIV":     [1.0] * 12,
    "TB":      [1.1, 1.1, 1.0, 1.0, 0.9, 0.9, 0.9, 1.0, 1.0, 1.1, 1.1, 1.1],
    "NCD":     [1.0] * 12,
    "FP":      [1.0] * 12,
    "NUTRITION": [0.9, 0.9, 1.0, 1.1, 1.2, 1.3, 1.2, 1.1, 1.0, 0.9, 0.9, 0.9],
}

# Base monthly count (HC, mid-region, no season) per indicator id prefix.
BASE_MEAN = {
    "HIV-TEST": 80, "HIV-POS": 4,  "HIV-ART-NEW": 3, "HIV-ART-CURR": 60,
    "TB-NOTIF": 6,  "TB-BACT": 4,  "TB-TX-NEW": 5,  "TB-LTFU": 1,
    "BCG": 22, "PENTA1": 24, "PENTA3": 22, "MR1": 21, "MR2": 18,
    "ANC1": 30, "ANC4": 22, "SBA": 18, "PNC1": 17,
    "HTN-SCRN": 90, "HTN-DX": 12, "HTN-TX": 35,
    "MAL-SUSP": 135, "MAL-MICRO": 32, "MAL-CONF": 18, "MAL-RDT": 90,
    "MAL-TX-AL": 16, "MAL-DEATH": 1,
    "FP-NEW": 25, "FP-IMPL": 6, "FP-DEPO": 40, "FP-CYP": 70,
    "NUT-SAM": 4, "NUT-RUTF": 30,
    # EPI safety surveillance (small counts per facility-month).
    "AEFI-MILD": 6, "AEFI-SERIOUS": 1, "CC-EXCURSION": 2,
}

# ── Reporting model (2026-07-10 rewrite) ─────────────────────────────────────
# Real DHIS2 reporting is a monthly facility SUBMISSION: a facility either
# submits its month's report (containing all elements it offers) or misses it.
# The old per-indicator coin flips at 5-85% probability made every
# multi-facility woreda look chronically incomplete (coverage 20-40%) while
# single-facility woredas always looked perfect — the risk widgets were
# measuring WOREDA SIZE, not risk. National monthly reporting compliance is
# ~90% (the HLR's own §3.2.4 completeness threshold for DHIS2).

# Which indicators a facility reports = its tier's SERVICE PROFILE.
# A facility offers an indicator when TIER_RANK[tier] >= IND_MIN_RANK[id]
# (health posts run the community subset; only hospitals report the
# cohort-outcome and registry-grade indicators).
TIER_RANK = {"DS": 0, "PH-": 0, "HP": 1, "PHC": 2, "HC": 3, "MC": 3,
             "PH": 4, "GH": 5, "SH": 6}
IND_MIN_RANK = {
    **{i: 0 for i in (
        "ANC1", "BCG", "PENTA1", "PENTA3", "MR1", "MR2", "AEFI-MILD",
        "MAL-SUSP", "MAL-MICRO", "MAL-RDT", "MAL-CONF", "MAL-TX-AL",
        "FP-NEW", "FP-DEPO", "NUT-SAM", "NUT-RUTF", "HIV-TEST")},
    **{i: 2 for i in ("ANC4", "HTN-SCRN", "FP-IMPL", "CC-EXCURSION")},
    # PNC1 rides the SBA tier: the funnel semantic is facility-based postnatal
    # care after a facility delivery — HP-tier PNC contacts with no SBA
    # counterpart made region PNC1 exceed SBA (50 funnel inversions).
    **{i: 3 for i in (
        "SBA", "PNC1", "HIV-POS", "HIV-ART-NEW", "TB-NOTIF", "TB-BACT", "TB-TX-NEW",
        "HTN-DX", "HTN-TX", "AEFI-SERIOUS", "NUT-SAM-CURE", "FP-CYP", "MAL-DEATH")},
    **{i: 4 for i in (
        "HIV-ART-CURR", "HIV-VL-SUPP", "TB-TX-SUCC", "TB-LTFU", "HTN-CTRL",
        "MMR", "PENTA3-COV", "ANC4-COV", "SBA-COV", "FP-MCPR", "NUT-STUNT",
        "PHEM-TIMELY", "PHEM-COMPL", "MAL-INC", "MAL-ITN-COV", "MAL-IRS-COV")},
}
DEFAULT_MIN_RANK = 3

# Monthly submission compliance by tier — hospitals are near-perfect, health
# posts miss more (connectivity); a laggard cohort + outage streaks sit on top.
TIER_COMPLIANCE = {"DS": .70, "PH-": .70, "HP": .82, "PHC": .87, "HC": .92,
                   "MC": .92, "PH": .95, "GH": .96, "SH": .97}
LAGGARD_SHARE = 0.07          # chronic under-reporters
LAGGARD_COMPLIANCE = (0.45, 0.65)
ELEMENT_OMISSION = 0.03       # per-element miss inside a submitted report

# Funnel coherence: these counts are stages of the SAME cohort, so each is a
# binomial draw on the parent's value in the SAME facility-month — cascade
# monotonicity becomes structural (aggregates inherit it) instead of relying
# on independent means lining up. child: (parent, rate_lo, rate_hi).
FUNNEL_CHAIN = {
    "HIV-POS":     ("HIV-TEST", 0.03, 0.07),
    "HIV-ART-NEW": ("HIV-POS",  0.75, 0.95),
    "TB-BACT":     ("TB-NOTIF", 0.55, 0.75),
    "TB-TX-NEW":   ("TB-NOTIF", 0.80, 0.95),
    "ANC4":        ("ANC1",     0.60, 0.80),
    "SBA":         ("ANC4",     0.75, 0.95),
    "PNC1":        ("SBA",      0.80, 0.97),
    "HTN-DX":      ("HTN-SCRN", 0.08, 0.16),
    "MAL-MICRO":   ("MAL-SUSP", 0.15, 0.30),
    "MAL-CONF":    ("MAL-RDT",  0.10, 0.30),
    "MAL-TX-AL":   ("MAL-CONF", 0.85, 1.00),
}
# Prevalent stocks derived from their inflow (persistent per-facility ratio):
# on-treatment / on-ART populations move slowly, they don't re-randomise monthly.
STOCK_OF_FLOW = {"HTN-TX": ("HTN-DX", 2.0, 3.2),
                 "HIV-ART-CURR": ("HIV-ART-NEW", 12.0, 20.0)}


def _binom(rng: random.Random, n: int, p: float) -> int:
    """Binomial draw (exact for small n, normal approximation beyond)."""
    if n <= 0 or p <= 0:
        return 0
    if p >= 1:
        return n
    if n <= 64:
        return sum(1 for _ in range(n) if rng.random() < p)
    mu, sd = n * p, math.sqrt(n * p * (1 - p))
    return max(0, min(n, int(round(rng.gauss(mu, sd)))))


# --- Tiny HTTP client (stdlib only) ---------------------------------------
class Dhis2:
    def __init__(self, base: str, user: str, pwd: str):
        self.base = base.rstrip("/")
        tok = base64.b64encode(f"{user}:{pwd}".encode()).decode()
        self.headers = {
            "Authorization": f"Basic {tok}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        }

    def _req(self, method: str, path: str, body=None, params=None):
        url = f"{self.base}{path}"
        if params:
            url += "?" + urllib.parse.urlencode(params, doseq=True)
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(url, data=data, method=method, headers=self.headers)
        try:
            with urllib.request.urlopen(req, timeout=600) as r:
                raw = r.read()
                if not raw:
                    return {}
                return json.loads(raw)
        except urllib.error.HTTPError as e:
            err = e.read().decode(errors="ignore")
            raise RuntimeError(f"{method} {path} -> {e.code}: {err[:300]}") from e

    def get(self, path, **params):
        return self._req("GET", path, params=params or None)

    def post(self, path, body, **params):
        return self._req("POST", path, body=body, params=params or None)

    def put(self, path, body):
        return self._req("PUT", path, body=body)

    def exists(self, resource: str, uid: str) -> bool:
        try:
            self._req("GET", f"/api/{resource}/{uid}", params={"fields": "id"})
            return True
        except RuntimeError as e:
            if "404" in str(e):
                return False
            raise

    def ping(self, retries: int = 30, delay: int = 5) -> None:
        for _ in range(retries):
            try:
                with urllib.request.urlopen(f"{self.base}/api/ping", timeout=5) as r:
                    if r.status == 200:
                        return
            except Exception:
                time.sleep(delay)
        raise RuntimeError(f"DHIS2 not responding at {self.base}/api/ping")


# --- Deterministic 11-char DHIS2 UID  ^[A-Za-z][A-Za-z0-9]{10}$ ----------
_ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
_ALNUM = _ALPHA + "0123456789"


def make_uid(*parts: str) -> str:
    """Stable 11-char UID derived from the joined parts."""
    digest = hashlib.sha256("::".join(parts).encode()).digest()
    n = int.from_bytes(digest[:9], "big")
    first = _ALPHA[n % len(_ALPHA)]
    rest = []
    n //= len(_ALPHA)
    for _ in range(10):
        rest.append(_ALNUM[n % len(_ALNUM)])
        n //= len(_ALNUM)
    return first + "".join(rest)


# --- Helpers --------------------------------------------------------------
def load_random_seed() -> int:
    if not ENTITY_MODEL.exists():
        return 20260624
    m = re.search(r"^random_seed:\s*(\d+)", ENTITY_MODEL.read_text(), re.M)
    return int(m.group(1)) if m else 20260624


def load_json(name: str):
    return json.loads((SHARED / name).read_text())


def chunks(seq, size):
    for i in range(0, len(seq), size):
        yield seq[i:i + size]


def log(msg: str) -> None:
    print(f"[seed_ethiopia] {msg}", flush=True)


def import_count(summary) -> dict:
    """The importCount of a dataValueSets or registrations ImportSummary (2.40
    wraps it in a WebMessage `response`), plus the number of conflicts. Logged
    per batch, so a caller can compare what DHIS2 accepted with what a dry run
    said would be sent. DHIS2 2.40 counts a value it already holds unchanged as
    ignored with no conflict; a rejected value is ignored with a conflict."""
    summary = (summary or {}).get("response", summary or {})
    out = dict(summary.get("importCount", {}))
    out["conflicts"] = len(summary.get("conflicts") or [])
    return out


def upsert(api: Dhis2, resource: str, uid: str, payload: dict) -> str:
    """Create-or-update a metadata object by UID. Returns 'created' or 'kept'."""
    payload = {**payload, "id": uid}
    if api.exists(resource, uid):
        return "kept"
    api.post(f"/api/{resource}", payload)
    return "created"


def metadata_import(api: Dhis2, payload: dict, label: str) -> None:
    """Bulk metadata import via /api/metadata (server handles upsert)."""
    log(f"  importing {label} ({sum(len(v) for v in payload.values())} objects)...")
    api.post("/api/metadata", payload,
             importStrategy="CREATE_AND_UPDATE",
             atomicMode="NONE",
             flushMode="OBJECT")


# --- Payload builders -----------------------------------------------------
def _ou(uid, name, code, parent=None, opening="1900-01-01"):
    o = {"id": uid, "name": name, "shortName": name[:50],
         "code": code, "openingDate": opening}
    if parent:
        o["parent"] = {"id": parent}
    return o


def build_orgunits(regions, zones, woredas, facilities):
    """Return (units, country_uid, {facility_id: uid}) — units in level order."""
    today = date.today().isoformat()
    units = []
    country_uid = make_uid("ou", "country", "ET")
    units.append(_ou(country_uid, "Ethiopia", "ET"))

    reg_uid = {}
    for r in regions:
        uid = make_uid("ou", "region", r["id"])
        reg_uid[r["id"]] = uid
        units.append(_ou(uid, r["name"], r["id"], country_uid))

    zon_uid = {}
    for z in zones:
        uid = make_uid("ou", "zone", z["zone_id"])
        zon_uid[z["zone_id"]] = uid
        units.append(_ou(uid, z["name"], z["zone_id"], reg_uid[z["region_id"]]))

    zone_by_region_name = {(z["region_id"], z["name"]): z["zone_id"] for z in zones}

    wor_uid = {}
    for w in woredas:
        z_id = zone_by_region_name.get((w["region_id"], w["zone"]))
        parent = zon_uid[z_id] if z_id else reg_uid[w["region_id"]]
        uid = make_uid("ou", "woreda", w["woreda_id"])
        wor_uid[w["woreda_id"]] = uid
        units.append(_ou(uid, w["name"], w["woreda_id"], parent))

    fac_uid = {}
    for f in facilities:
        parent = wor_uid.get(f.get("woreda_id") or "") or reg_uid[f["region_id"]]
        uid = make_uid("ou", "facility", f["facility_id"])
        fac_uid[f["facility_id"]] = uid
        nm = f["name"].strip() or f["facility_id"]
        units.append(_ou(uid, nm[:230], f["facility_id"], parent, opening=today))

    return units, country_uid, fac_uid


def build_data_elements(api: Dhis2, indicators):
    """Return list of DE dicts (with stable UIDs) and {indicator_id: uid}."""
    # Fetch default categoryCombo once.
    cc = api.get("/api/categoryCombos", filter="name:eq:default", fields="id")
    cc_uid = cc["categoryCombos"][0]["id"]

    des, ind_uid = [], {}
    for ind in indicators:
        uid = make_uid("de", ind["id"])
        ind_uid[ind["id"]] = uid
        is_pct = ind["calc"] in ("pct_of", "coverage")
        des.append({
            "id": uid,
            "name": ind["name"][:230],
            "shortName": ind["name"][:50],
            "code": ind["id"],
            "domainType": "AGGREGATE",
            "valueType": "PERCENTAGE" if is_pct else "NUMBER",
            "aggregationType": "SUM",
            "categoryCombo": {"id": cc_uid},
            "zeroIsSignificant": False,
        })
    return des, ind_uid, cc_uid


def build_de_groups(programmes, indicators, ind_uid):
    by_prog = {}
    for ind in indicators:
        by_prog.setdefault(ind["programme"], []).append(ind_uid[ind["id"]])
    groups = []
    for p in programmes:
        uid = make_uid("deg", p["id"])
        groups.append({
            "id": uid,
            "name": p["name"][:230],
            "shortName": p["name"][:50],
            "code": p["id"],
            "dataElements": [{"id": u} for u in by_prog.get(p["id"], [])],
        })
    return groups


def build_dataset(de_uids, cc_uid, facility_uids, required_attr_uids=None):
    uid = make_uid("ds", DATASET_CODE)
    payload = {
        "id": uid,
        "name": DATASET_NAME,
        "shortName": DATASET_NAME[:50],
        "code": DATASET_CODE,
        "periodType": "Monthly",
        "categoryCombo": {"id": cc_uid},
        "openFuturePeriods": 0,
        "expiryDays": 0,
        "timelyDays": 15,
        "dataSetElements": [
            {"dataSet": {"id": uid}, "dataElement": {"id": de_uid}}
            for de_uid in de_uids
        ],
        "organisationUnits": [{"id": u} for u in facility_uids],
    }
    if required_attr_uids:
        payload["attributeValues"] = [
            {"attribute": {"id": a}, "value": "HMIS"} for a in required_attr_uids
        ]
    return uid, payload


# --- Demonstration scenario ----------------------------------------------
def load_scenario():
    """The scenario named by NHDW_SCENARIO, or None (the default)."""
    name = os.environ.get("NHDW_SCENARIO", "").strip()
    if not name or name.lower() in ("none", "off"):
        return None
    spec = SCENARIO_DIR / f"{name}.json"
    if not spec.is_file():
        raise SystemExit(f"NHDW_SCENARIO={name}: no scenario file at {spec}")
    sc = json.loads(spec.read_text())
    if sc.get("name") != name:
        raise SystemExit(f"{spec}: name {sc.get('name')!r} does not match NHDW_SCENARIO={name}")
    return sc


def testing_available_share(scenario) -> dict:
    """{month_id: 1 - days_without_stock / 30} for the hub x commodity the
    scenario's testing follows, taken from the HCMIS generator's own stock
    balance (loaded and run in memory: nothing is written or loaded)."""
    h = (scenario or {}).get("hmis") or {}
    follows = h.get("testing_follows")
    if not follows:
        return {}
    import importlib.util
    path = ROOT.parent / "HCMISWDM" / "scripts" / "synthesize_analytics.py"
    spec = importlib.util.spec_from_file_location("synthesize_analytics", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    out = {}
    for k, v in mod.scenario_stock_check().items():
        hub, cid, month_id = k.split("|")
        if hub == follows["hub"] and cid == follows["commodity"] and v["days_without_stock"] > 0:
            out[month_id] = round(1 - v["days_without_stock"] / 30, 4)
    return out


def scenario_factors(scenario, fac: dict, month_id: str) -> dict:
    """{indicator_id: multiplier} for one facility-month (empty when untouched).
    case_uplift scales the surge woreda's malaria counts with its cases;
    scenario["_testing_share"] (from testing_available_share) cuts the region's
    testing and what follows from it (confirmed, treated) by the share of days
    the hub had no RDT."""
    h = (scenario or {}).get("hmis")
    if not h or fac.get("region_id") != h["region"]:
        return {}
    out: dict[str, float] = {}
    if fac.get("woreda_id") == h["woreda"] and month_id in h["case_uplift"]:
        for iid in h["case_indicators"]:
            out[iid] = out.get(iid, 1.0) * float(h["case_uplift"][month_id])
    share = scenario.get("_testing_share", {})
    if month_id in share:
        for iid in h["testing_indicators"]:
            out[iid] = out.get(iid, 1.0) * float(share[month_id])
    return out


def marker(scenario, pct_model: str | None = None) -> dict:
    pct_model = pct_model or PCT_MODEL
    legacy = pct_model == "legacy"
    m = {"generator": "seed_ethiopia",
         "synth_version": LEGACY_SYNTH_VERSION if legacy else SYNTH_VERSION,
         "scenario": scenario["name"] if scenario else None,
         "synthetic": True}
    if scenario and scenario.get("_testing_share"):
        m["testing_available_share"] = scenario["_testing_share"]
    if not legacy:
        m["pct_model"] = pct_model
    return m


def put_marker(api: "Dhis2", key: str, payload: dict) -> None:
    """Create or replace one dataStore entry (PUT updates, POST creates)."""
    path = f"/api/dataStore/{MARKER_NAMESPACE}/{key}"
    try:
        api._req("PUT", path, body=payload)
    except RuntimeError as e:
        if "-> 404" not in str(e):
            raise
        api._req("POST", path, body=payload)


# --- Percentage data elements ---------------------------------------------
# Configured national values, anchored to real Ethiopia public figures (EDHS
# 2019 / WHO-UNICEF / WHO GTB) so the synthetic rates resemble reality:
# SBA-COV about 50% and FP-MCPR about 41% are the EDHS 2019 national values;
# ANC4 about 43% (EDHS 2019); under-5 stunting about 37% (EDHS 2019).
PCT_MIDPOINT = {
    "HIV-VL-SUPP": 86, "TB-TX-SUCC": 84, "HTN-CTRL": 38,
    "PENTA3-COV": 78, "ANC4-COV": 64, "NUT-SAM-CURE": 78,
    "NUT-STUNT": 33, "PHEM-TIMELY": 81, "PHEM-COMPL": 88,
    "SBA-COV": 52, "FP-MCPR": 41,
    "MAL-ITN-COV": 65, "MAL-IRS-COV": 22,
}
PCT_DEFAULT_MIDPOINT = 70
# Spread of one value around its configured midpoint, in percentage points
# (the slope of the logit curve at the midpoint turns this into the logit
# scale). 8 is the spread the earlier model drew before its volume factor.
PCT_SPREAD_POINTS = 8.0
# Why bounded: a percentage is a rate, not a volume. The earlier model
# multiplied it by REGION_BIAS x TIER_BIAS, a call-volume multiplier (hospital
# tiers 2.5 to 6.0, and these elements are reported by hospitals only), then
# capped at 100. Values piled at exactly 100 (70.7% of HIV-VL-SUPP values,
# 66.4% TB-TX-SUCC, 48.5% PENTA3-COV), national means sat far above the
# configured values and regions ranked by call volume. The bounded model:
#   value = 100 x expit(c + s x z)
# z is the same single standard-normal draw the earlier model took (so the
# random stream, and therefore every count, is unchanged); s gives
# PCT_SPREAD_POINTS of spread at the midpoint; c is solved so the expected
# value equals the configured midpoint. Values approach 0 and 100 but do not
# pile up there. There is no region or tier factor: the generator has no
# source for regional differences in these rates.
_Z_GRID = [-6.0 + 12.0 * i / 1200 for i in range(1201)]
_Z_WEIGHT = [math.exp(-z * z / 2.0) for z in _Z_GRID]
_PCT_PARAMS: dict[float, tuple[float, float]] = {}


def _expit(x: float) -> float:
    if x >= 0:
        return 1.0 / (1.0 + math.exp(-x))
    e = math.exp(x)
    return e / (1.0 + e)


def pct_params(midpoint: float) -> tuple[float, float]:
    """(c, s) of the bounded model for one configured midpoint (cached)."""
    if midpoint not in _PCT_PARAMS:
        m = min(0.99, max(0.01, midpoint / 100.0))
        s = (PCT_SPREAD_POINTS / 100.0) / (m * (1.0 - m))
        wsum = sum(_Z_WEIGHT)

        def mean(c: float) -> float:
            return sum(w * _expit(c + s * z) for z, w in zip(_Z_GRID, _Z_WEIGHT)) / wsum

        lo, hi = -30.0, 30.0
        for _ in range(60):              # bisection: mean() rises with c
            mid = (lo + hi) / 2.0
            if mean(mid) < m:
                lo = mid
            else:
                hi = mid
        _PCT_PARAMS[midpoint] = ((lo + hi) / 2.0, s)
    return _PCT_PARAMS[midpoint]


def bounded_pct(midpoint: float, z: float) -> float:
    c, s = pct_params(midpoint)
    return 100.0 * _expit(c + s * z)


# --- Data values ----------------------------------------------------------
def synth_value(rng: random.Random, ind: dict, fac: dict, month_idx: int,
                gregorian_month: int, pct_model: str | None = None) -> float:
    """Produce one plausible monthly value for (indicator, facility, month)."""
    base = BASE_MEAN.get(ind["id"], 10)
    bias = REGION_BIAS.get(fac["region_id"], 1.0) * TIER_BIAS.get(fac["tier_id"], 1.0)
    season = SEASONALITY.get(ind["programme"], [1.0] * 12)[gregorian_month - 1]
    # Mild upward trend over history (newer months slightly higher).
    trend = 1.0 + 0.005 * month_idx
    mean = max(0.0, base * bias * season * trend)
    noise = rng.gauss(1.0, 0.35)

    calc = ind["calc"]
    if calc in ("pct_of", "coverage"):
        # Percentages: cluster around the configured value (PCT_MIDPOINT).
        # Both models take exactly one gauss() draw, so the random stream
        # is the same whichever model runs.
        midpoint = PCT_MIDPOINT.get(ind["id"], PCT_DEFAULT_MIDPOINT)
        if (pct_model or PCT_MODEL) == "legacy":
            v = max(0.0, min(100.0, rng.gauss(midpoint, 8) * (0.9 + 0.1 * bias)))
        else:
            v = bounded_pct(midpoint, rng.gauss(0.0, 1.0))
        return round(v, 1)
    if calc.startswith("rate_per_"):
        return round(max(0.0, mean * noise * 0.1), 2)
    # Counts: integer, never negative.
    return float(max(0, int(round(mean * noise))))


def gen_data_values(rng, indicators, facilities, months, fac_uid, ind_uid,
                    cap: int, scenario=None, pct_model: str | None = None):
    """Yield {dataElement,period,orgUnit,value} dicts up to `cap`.

    Facility-month SUBMISSION model (see the Reporting model block above):
      1. Each facility gets a deterministic profile — its service subset
         (tier rank vs IND_MIN_RANK), a compliance rate (tier base, 7%
         chronic laggards), and 1-3-month outage streaks.
      2. Each month the facility either submits (all profile indicators,
         ~3% element omission) or misses entirely — like real DHIS2.
      3. Funnel indicators are binomial draws on their parent's value in the
         SAME facility-month (FUNNEL_CHAIN), prevalent stocks track their
         inflow (STOCK_OF_FLOW) — cascades are monotone by construction.
    """
    if not facilities or not indicators or not months:
        return

    n_months = len(months)
    ind_by_id = {i["id"]: i for i in indicators}

    # Topological order: funnel parents before children, then everything else.
    ordered: list[dict] = []
    placed: set[str] = set()

    def _place(iid: str):
        if iid in placed or iid not in ind_by_id:
            return
        parent = FUNNEL_CHAIN.get(iid, (None,))[0] or STOCK_OF_FLOW.get(iid, (None,))[0]
        if parent:
            _place(parent)
        placed.add(iid)
        ordered.append(ind_by_id[iid])

    for i in indicators:
        _place(i["id"])

    # Deterministic per-facility profile: service subset, compliance, outages,
    # funnel rates and stock ratios (persistent — cohorts don't re-randomise).
    profiles: dict[str, dict] = {}
    for f in facilities:
        r = random.Random(f"{SEEDABLE_PROFILE_SALT}|{f['facility_id']}")
        rank = TIER_RANK.get(f["tier_id"], 3)
        offered = [i for i in ordered
                   if rank >= IND_MIN_RANK.get(i["id"], DEFAULT_MIN_RANK)]
        compliance = TIER_COMPLIANCE.get(f["tier_id"], 0.90)
        # Region tilt: weaker-infrastructure regions report a little less.
        compliance += (REGION_BIAS.get(f["region_id"], 1.0) - 1.0) * 0.04
        if r.random() < LAGGARD_SHARE:
            compliance = r.uniform(*LAGGARD_COMPLIANCE)
        compliance = max(0.30, min(0.99, compliance))
        # 0-2 connectivity outages across the history, 1-3 months each.
        outages: set[int] = set()
        for _ in range(r.randint(0, 2)):
            start = r.randint(0, max(0, n_months - 4))
            for k in range(r.randint(1, 3)):
                outages.add(start + k)
        rates = {iid: r.uniform(lo, hi) for iid, (par, lo, hi) in FUNNEL_CHAIN.items()}
        stock_ratio = {iid: r.uniform(lo, hi) for iid, (par, lo, hi) in STOCK_OF_FLOW.items()}
        profiles[f["facility_id"]] = {
            "offered": offered, "compliance": compliance, "outages": outages,
            "rates": rates, "stock_ratio": stock_ratio,
        }

    total = 0
    for m_idx, m in enumerate(months):
        if total >= cap:
            log(f"dataValue cap {cap} reached at month {m['month_id']} — "
                f"raise --cap to extend the series")
            return
        gm = int(m["month_id"].split("-")[1])
        period = m["month_id"].replace("-", "")  # DHIS2 monthly = YYYYMM
        for f in facilities:
            prof = profiles[f["facility_id"]]
            if m_idx in prof["outages"] or rng.random() > prof["compliance"]:
                continue  # missed submission — the WHOLE month is absent
            # COMPUTE first, EMIT second: the facility's internal cohort funnel
            # exists whether or not each element makes it into the report, so
            # chain children always read their parent's TRUE value — an omitted
            # parent hides a number, it must not desync the funnel (the old
            # inline re-draw produced occasional child>parent inversions).
            vals: dict[str, float] = {}
            for ind in prof["offered"]:
                iid = ind["id"]
                if iid in FUNNEL_CHAIN:
                    parent = FUNNEL_CHAIN[iid][0]
                    base = int(vals.get(parent, -1))
                    if base < 0:  # parent outside the tier profile → safety draw
                        base = int(synth_value(rng, ind_by_id.get(parent, ind), f, m_idx, gm, pct_model)) \
                            if parent in ind_by_id else 0
                    v: float = float(_binom(rng, base, prof["rates"][iid]))
                elif iid in STOCK_OF_FLOW:
                    parent = STOCK_OF_FLOW[iid][0]
                    inflow = vals.get(parent)
                    if inflow is None:
                        inflow = float(synth_value(rng, ind_by_id.get(parent, ind), f, m_idx, gm, pct_model)) \
                            if parent in ind_by_id else 0.0
                    v = float(max(0, int(round(
                        inflow * prof["stock_ratio"][iid] * rng.gauss(1.0, 0.08)))))
                else:
                    v = synth_value(rng, ind, f, m_idx, gm, pct_model)
                vals[iid] = v
            # Scenario: rescale AFTER the whole facility-month is drawn, so no
            # draw (funnel binomials included) sees a changed value. Equal
            # factors along MAL-RDT > MAL-CONF > MAL-TX-AL keep the funnel order.
            for iid, k in scenario_factors(scenario, f, m["month_id"]).items():
                if iid in vals:
                    vals[iid] = float(max(0, int(round(vals[iid] * k))))
            # FUNNEL-COHERENT omission: element omission must not desync a
            # cascade. If a funnel PARENT is omitted this month, its
            # descendants are omitted too — a facility can't report "20 on
            # ART" while omitting the positives that fed them. Without this,
            # independent per-element omission lets a region-year SUM of a
            # child exceed its parent in small regions (Harari HIV-ART-NEW 20 >
            # POS 18 — caught by cascade_monotonicity).
            omitted: set[str] = set()
            for ind in prof["offered"]:
                iid = ind["id"]
                parent = FUNNEL_CHAIN.get(iid, (None,))[0]
                if (parent and parent in omitted) or rng.random() < ELEMENT_OMISSION:
                    omitted.add(iid)
                    continue
                yield {
                    "dataElement": ind_uid[iid],
                    "period": period,
                    "orgUnit": fac_uid[f["facility_id"]],
                    "value": str(vals[iid]),
                }
                total += 1
                if total >= cap:
                    log(f"dataValue cap {cap} reached mid-month {m['month_id']} — "
                        f"raise --cap to avoid a truncated tail")
                    return


# --- Dry run --------------------------------------------------------------
def dry_run(out_dir, rng, scenario, regions, zones, woredas, facilities,
            indicators, months, cap) -> int:
    """Write the dataValues main() would push, then the chained IDSR seed's,
    to out_dir. UIDs are the same deterministic ones the live run uses."""
    out = Path(out_dir); out.mkdir(parents=True, exist_ok=True)
    _, _, fac_uid = build_orgunits(regions, zones, woredas, facilities)
    ind_uid = {i["id"]: make_uid("de", i["id"]) for i in indicators}
    n = 0
    with open(out / "hmis_datavalues.csv", "w") as fh:
        fh.write("dataElement,period,orgUnit,value\n")
        for dv in gen_data_values(rng, indicators, facilities, months,
                                  fac_uid, ind_uid, cap, scenario):
            fh.write(f'{dv["dataElement"]},{dv["period"]},{dv["orgUnit"]},{dv["value"]}\n')
            n += 1
    (out / "hmis_marker.json").write_text(json.dumps(marker(scenario), indent=2) + "\n")
    log(f"dry run: {n} HMIS dataValues -> {out}")
    import importlib.util
    _idsr = ROOT.parent / "IDSR" / "seed_idsr_dhis2.py"
    _spec = importlib.util.spec_from_file_location("seed_idsr_dhis2", _idsr)
    _mod = importlib.util.module_from_spec(_spec)
    _spec.loader.exec_module(_mod)
    return _mod.dry_run(out)


# --- Scenario delta -------------------------------------------------------
def _load_idsr():
    """A FRESH copy of the IDSR seeder module (its RNG starts from its seed)."""
    import importlib.util
    path = ROOT.parent / "IDSR" / "seed_idsr_dhis2.py"
    spec = importlib.util.spec_from_file_location("seed_idsr_dhis2", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _diff(off: list, on: list, label: str) -> list:
    """Values in `on` that are new or different from `off`, in push order.
    Refuses if the scenario would need a value REMOVED (delta never deletes)."""
    before = {(v["dataElement"], v["period"], v["orgUnit"]): v["value"] for v in off}
    after = {(v["dataElement"], v["period"], v["orgUnit"]) for v in on}
    gone = [k for k in before if k not in after]
    if gone:
        raise SystemExit(f"{label}: scenario removes {len(gone)} value(s); delta mode never deletes")
    return [(v, before.get((v["dataElement"], v["period"], v["orgUnit"])))
            for v in on
            if before.get((v["dataElement"], v["period"], v["orgUnit"])) != v["value"]]


def scenario_delta(args, seed, scenario, regions, zones, woredas, facilities,
                   indicators, months) -> int:
    if not scenario:
        raise SystemExit("--scenario-delta needs NHDW_SCENARIO=<name>")
    # HMIS: the same generator path, run twice from the same seed.
    _, _, fac_uid = build_orgunits(regions, zones, woredas, facilities)
    ind_uid = {i["id"]: make_uid("de", i["id"]) for i in indicators}
    hmis_off = list(gen_data_values(random.Random(seed), indicators, facilities, months,
                                    fac_uid, ind_uid, args.cap, None))
    hmis_on = list(gen_data_values(random.Random(seed), indicators, facilities, months,
                                   fac_uid, ind_uid, args.cap, scenario))
    hmis_delta = _diff(hmis_off, hmis_on, "HMIS")
    # IDSR: two fresh module copies, so each RNG starts from its seed.
    idsr_off_mod, idsr_on_mod = _load_idsr(), _load_idsr()
    idsr_api = None
    if args.dry_run:
        wor = idsr_off_mod.woredas_from_build()
    else:
        idsr_api = idsr_off_mod.Dhis2(args.base, args.user, args.password)
        wor = idsr_off_mod.fetch_woredas(idsr_api)          # read-only GET
    # With reporting completeness on, both runs use the same expected-report
    # manifest (it does not depend on the scenario), so missing reports drop
    # out of both and the delta stays the scenario's own values.
    manifest = idsr_on_mod.reporting_manifest(wor) if idsr_on_mod.completeness_enabled() else None
    idsr_delta = _diff(idsr_off_mod.build_values(wor, idsr_off_mod.element_ids(), None, manifest),
                       idsr_on_mod.build_values(wor, idsr_on_mod.element_ids(), scenario, manifest),
                       "IDSR")
    # Readable names for the list.
    ou_name = {fac_uid[f["facility_id"]]: f["facility_id"] for f in facilities}
    ou_name.update({u: c for lst in wor.values() for u, c in lst})
    de_name = {u: i for i, u in ind_uid.items()}
    de_name.update({u: f"IDSR-{dz}-{m}" for (dz, m), u in idsr_off_mod.element_ids().items()})
    rows = [("HMIS", v, old) for v, old in hmis_delta] + [("IDSR", v, old) for v, old in idsr_delta]
    log(f"scenario delta {scenario['name']}: {len(hmis_delta)} HMIS + {len(idsr_delta)} IDSR values")
    lines = ["source,orgUnit,orgUnitCode,period,dataElement,dataElementCode,old,new"]
    for src, v, old in rows:
        lines.append(f'{src},{v["orgUnit"]},{ou_name.get(v["orgUnit"], "")},{v["period"]},'
                     f'{v["dataElement"]},{de_name.get(v["dataElement"], "")},'
                     f'{"" if old is None else old},{v["value"]}')
        log(f"  {src} {ou_name.get(v['orgUnit'], v['orgUnit'])} {v['period']} "
            f"{de_name.get(v['dataElement'], v['dataElement'])}: "
            f"{'(none)' if old is None else old} -> {v['value']}")
    hmis_mark = marker(scenario)
    idsr_mark = idsr_on_mod.marker(scenario, manifest)
    if args.dry_run:
        out = Path(args.dry_run); out.mkdir(parents=True, exist_ok=True)
        (out / "scenario_delta.csv").write_text("\n".join(lines) + "\n")
        (out / "hmis_marker.json").write_text(json.dumps(hmis_mark, indent=2) + "\n")
        (out / "idsr_marker.json").write_text(json.dumps(idsr_mark, indent=2) + "\n")
        log(f"dry run: delta written to {out / 'scenario_delta.csv'} (nothing pushed)")
        return 0
    # Live: the same calls, auth and import strategy the full seed uses.
    api = Dhis2(args.base, args.user, args.password)
    api.ping()
    require_corrections_applied(api, manifest is not None)
    BATCH = 5000
    hv = [v for v, _ in hmis_delta]
    for batch in chunks(hv, BATCH):
        summary = api.post("/api/dataValueSets", {"dataValues": batch},
                           importStrategy="CREATE_AND_UPDATE", dryRun="false")
        log(f"pushed {len(batch)} HMIS dataValues: {import_count(summary)}")
    log(f"pushed {len(hv)} HMIS dataValues")
    iv = [v for v, _ in idsr_delta]
    for batch in chunks(iv, BATCH):
        summary = idsr_api.post_datavalues(batch)
        log(f"pushed {len(batch)} IDSR dataValues: {import_count(summary)}")
    put_marker(api, "hmis", hmis_mark)
    idsr_on_mod.put_marker(idsr_api, "idsr", idsr_mark)
    log(f"markers {MARKER_NAMESPACE}/hmis, {MARKER_NAMESPACE}/idsr written. DONE.")
    return 0


# --- Correction delta -----------------------------------------------------
def get_marker(api: "Dhis2", key: str) -> dict:
    """One dataStore marker ({} when absent). Read-only."""
    try:
        return api._req("GET", f"/api/dataStore/{MARKER_NAMESPACE}/{key}") or {}
    except RuntimeError as e:
        if "-> 404" in str(e):
            return {}
        raise


def require_corrections_applied(api: "Dhis2", completeness: bool) -> None:
    """Refuse a scenario delta on a DHIS2 that still holds the earlier
    generator's percentages or IDSR reports: the delta would write markers
    claiming corrections that were never pushed. Read-only."""
    need = []
    if PCT_MODEL != "legacy" and get_marker(api, "hmis").get("pct_model") != PCT_MODEL:
        need.append(f"HMIS percentages ({PCT_MODEL})")
    if completeness and "reporting" not in get_marker(api, "idsr"):
        need.append("IDSR reporting completeness")
    if need:
        raise SystemExit(
            "DHIS2 still holds the earlier generator's output for: " + ", ".join(need)
            + ". Run --correction-delta first, or set NHDW_PCT_MODEL=legacy and "
              "NHDW_IDSR_COMPLETENESS=off to keep the earlier output.")


def correction_delta(args, seed, scenario, regions, zones, woredas, facilities,
                     indicators, months) -> int:
    """Push only what this generator changes against the earlier one, with
    NHDW_SCENARIO as set in both runs (the live data carries the scenario).
    Earlier = legacy percentages and IDSR without reporting completeness."""
    idsr_prev_mod, idsr_new_mod = _load_idsr(), _load_idsr()
    completeness = idsr_new_mod.completeness_enabled()
    if PCT_MODEL == "legacy" and not completeness:
        raise SystemExit("--correction-delta: NHDW_PCT_MODEL=legacy and NHDW_IDSR_COMPLETENESS=off "
                         "is the earlier generator itself; nothing to correct")
    # HMIS: the same seed twice; only the percentage model differs.
    _, _, fac_uid = build_orgunits(regions, zones, woredas, facilities)
    ind_uid = {i["id"]: make_uid("de", i["id"]) for i in indicators}
    hmis_prev = list(gen_data_values(random.Random(seed), indicators, facilities, months,
                                     fac_uid, ind_uid, args.cap, scenario, "legacy"))
    hmis_new = list(gen_data_values(random.Random(seed), indicators, facilities, months,
                                    fac_uid, ind_uid, args.cap, scenario, PCT_MODEL))
    hmis_delta = _diff(hmis_prev, hmis_new, "HMIS")
    pct_uids = {ind_uid[i["id"]] for i in indicators if i["calc"] in ("pct_of", "coverage")}
    stray = [v for v, _ in hmis_delta if v["dataElement"] not in pct_uids]
    if stray:
        raise SystemExit(f"HMIS: {len(stray)} non-percentage value(s) changed; refusing")
    # IDSR: fresh module copies so each RNG starts from its seed.
    idsr_api = None
    if args.dry_run:
        wor = idsr_prev_mod.woredas_from_build()
    else:
        idsr_api = idsr_prev_mod.Dhis2(args.base, args.user, args.password)
        wor = idsr_prev_mod.fetch_woredas(idsr_api)          # read-only GET
    de_ids = idsr_new_mod.element_ids()
    manifest = idsr_new_mod.reporting_manifest(wor) if completeness else None
    idsr_prev = idsr_prev_mod.build_values(wor, de_ids, scenario)
    idsr_new = idsr_new_mod.build_values(wor, de_ids, scenario, manifest)
    key = lambda v: (v["dataElement"], v["period"], v["orgUnit"])
    prev_by_key = {key(v): v["value"] for v in idsr_prev}
    new_keys = {key(v) for v in idsr_new}
    idsr_upserts = [(v, prev_by_key.get(key(v))) for v in idsr_new
                    if prev_by_key.get(key(v)) != v["value"]]
    idsr_deletes = [v for v in idsr_prev if key(v) not in new_keys]
    changed = [v for v, old in idsr_upserts if old is not None]
    if changed:
        raise SystemExit(f"IDSR: {len(changed)} existing value(s) would change; refusing")
    regs = idsr_new_mod.registrations(manifest) if manifest is not None else []
    hmis_mark = marker(scenario)
    idsr_mark = idsr_new_mod.marker(scenario, manifest)

    # The list, with readable names.
    ou_name = {fac_uid[f["facility_id"]]: f["facility_id"] for f in facilities}
    ou_name.update({u: c for lst in wor.values() for u, c in lst})
    de_name = {u: i for i, u in ind_uid.items()}
    de_name.update({u: f"IDSR-{dz}-{m}" for (dz, m), u in de_ids.items()})
    rows = ([("HMIS", "upsert", v, old) for v, old in hmis_delta]
            + [("IDSR", "upsert", v, old) for v, old in idsr_upserts]
            + [("IDSR", "delete", v, v["value"]) for v in idsr_deletes])
    lines = ["source,action,orgUnit,orgUnitCode,period,dataElement,dataElementCode,old,new"]
    for src, action, v, old in rows:
        lines.append(f'{src},{action},{v["orgUnit"]},{ou_name.get(v["orgUnit"], "")},{v["period"]},'
                     f'{v["dataElement"]},{de_name.get(v["dataElement"], "")},'
                     f'{"" if old is None else old},{"" if action == "delete" else v["value"]}')
    per_de: dict[str, int] = {}
    for v, _ in hmis_delta:
        per_de[de_name[v["dataElement"]]] = per_de.get(de_name[v["dataElement"]], 0) + 1
    log(f"correction delta (pct_model={PCT_MODEL}, idsr_completeness={'on' if completeness else 'off'}, "
        f"scenario={scenario['name'] if scenario else None}): {len(hmis_delta)} HMIS values, "
        f"{len(idsr_upserts)} IDSR values (explicit zeros), {len(idsr_deletes)} IDSR deletes "
        f"(missing reports), {len(regs)} IDSR registrations")
    for d in sorted(per_de):
        log(f"  HMIS {d}: {per_de[d]}")
    if args.dry_run:
        out = Path(args.dry_run); out.mkdir(parents=True, exist_ok=True)
        (out / "correction_delta.csv").write_text("\n".join(lines) + "\n")
        (out / "hmis_marker.json").write_text(json.dumps(hmis_mark, indent=2) + "\n")
        (out / "idsr_marker.json").write_text(json.dumps(idsr_mark, indent=2) + "\n")
        if manifest is not None:
            idsr_new_mod.write_reporting(out, manifest)
        log(f"dry run: delta written to {out / 'correction_delta.csv'} (nothing pushed)")
        return 0
    # Live, in dependency order: zeroIsSignificant before the zeros it lets
    # DHIS2 keep; values before the registrations that mark their reports.
    api = Dhis2(args.base, args.user, args.password)
    api.ping()
    # Both runs carry NHDW_SCENARIO; it must be the scenario DHIS2 holds, or
    # an explicit zero could overwrite a scenario case count. Read-only.
    want = scenario["name"] if scenario else None
    held = {k: get_marker(api, k) for k in ("hmis", "idsr")}
    for k, m in held.items():
        if m.get("scenario") != want:
            raise SystemExit(f"DHIS2 marker {MARKER_NAMESPACE}/{k} has scenario {m.get('scenario')!r}, "
                             f"this run {want!r}: set NHDW_SCENARIO to match; nothing pushed")
    # Already applied (both markers say so): nothing to push unless --force.
    # A run that failed part-way writes no marker, so it is simply repeated.
    hmis_done = PCT_MODEL == "legacy" or held["hmis"].get("pct_model") == PCT_MODEL
    idsr_done = not completeness or "reporting" in held["idsr"]
    if hmis_done and idsr_done and not args.force:
        log("DHIS2 markers show these corrections are already applied; nothing pushed "
            "(--force pushes them again)")
        return 0
    BATCH = 5000
    hv = [v for v, _ in hmis_delta]
    for batch in chunks(hv, BATCH):
        summary = api.post("/api/dataValueSets", {"dataValues": batch},
                           importStrategy="CREATE_AND_UPDATE", dryRun="false")
        log(f"pushed {len(batch)} HMIS dataValues: {import_count(summary)}")
    log(f"pushed {len(hv)} HMIS dataValues")
    if completeness:
        cc_id, _ = idsr_new_mod.discover_defaults(idsr_api)          # read-only GET
        idsr_api.post("/api/metadata", {"dataElements": idsr_new_mod.build_elements(cc_id, True)},
                      importStrategy="CREATE_AND_UPDATE")
        log("IDSR case elements: zeroIsSignificant=true")
    for label, vals, strategy in (("IDSR values", [v for v, _ in idsr_upserts], "CREATE_AND_UPDATE"),
                                  ("IDSR deletes", idsr_deletes, "DELETE")):
        for batch in chunks(vals, BATCH):
            summary = idsr_api.post_datavalues(batch, strategy)
            log(f"pushed {len(batch)} {label}: {import_count(summary)}")
    for batch in chunks(regs, BATCH):
        summary = idsr_api.post_registrations(batch)
        log(f"pushed {len(batch)} IDSR registrations: {import_count(summary)}")
    put_marker(api, "hmis", hmis_mark)
    idsr_new_mod.put_marker(idsr_api, "idsr", idsr_mark)
    log(f"markers {MARKER_NAMESPACE}/hmis, {MARKER_NAMESPACE}/idsr written. DONE.")
    return 0


# --- Org-unit names ------------------------------------------------------
def org_unit_names(args, regions, zones, woredas, facilities) -> int:
    """Rename the org units whose name or short name in DHIS2 differs from the
    build; nothing else changes (see the module docstring)."""
    units, _, _ = build_orgunits(regions, zones, woredas, facilities)
    api = Dhis2(args.base, args.user, args.password)
    api.ping()
    live = {o["id"]: o for o in api.get(
        "/api/organisationUnits", fields="id,code,name,shortName,level,parent[id]",
        paging="false").get("organisationUnits", [])}            # read-only GET
    missing = [u["code"] for u in units if u["id"] not in live]
    moved = [u["code"] for u in units if u["id"] in live
             and (live[u["id"]].get("parent") or {}).get("id") != (u.get("parent") or {}).get("id")]
    if missing or moved:
        raise SystemExit(f"org-unit names: {len(missing)} unit(s) missing in DHIS2 {missing[:5]}, "
                         f"{len(moved)} under another parent {moved[:5]}; that needs a full seed, "
                         "not a rename; nothing pushed")
    changes = [(u, live[u["id"]]) for u in units
               if live[u["id"]].get("name") != u["name"]
               or live[u["id"]].get("shortName") != u["shortName"]]
    log(f"org-unit names: {len(changes)} of {len(units)} org units differ from the build")
    for u, o in changes:
        log(f"  {u['code']} (level {o.get('level')}): {o.get('name')!r} -> {u['name']!r}")
    if args.dry_run:
        out = Path(args.dry_run); out.mkdir(parents=True, exist_ok=True)
        with open(out / "org_unit_names.csv", "w", newline="") as fh:
            w = csv.writer(fh)
            w.writerow(["orgUnit", "code", "level", "old_name", "new_name",
                        "old_short_name", "new_short_name"])
            for u, o in changes:
                w.writerow([u["id"], u["code"], o.get("level"), o.get("name"), u["name"],
                            o.get("shortName"), u["shortName"]])
        log(f"dry run: list written to {out / 'org_unit_names.csv'} (nothing pushed)")
        return 0
    if not changes:
        log("org-unit names already match the build; nothing pushed")
        return 0
    ids = [u["id"] for u, _ in changes]
    full = {o["id"]: o for o in api.get(
        "/api/organisationUnits", filter=f"id:in:[{','.join(ids)}]",
        fields=":owner", paging="false").get("organisationUnits", [])}   # read-only GET
    if set(full) != set(ids):
        raise SystemExit(f"org-unit names: read back {len(full)} of {len(ids)} units; nothing pushed")
    payload = []
    for u, _ in changes:
        o = dict(full[u["id"]])
        o["name"], o["shortName"] = u["name"], u["shortName"]
        payload.append(o)
    report = api.post("/api/metadata", {"organisationUnits": payload},
                      importStrategy="UPDATE", atomicMode="ALL", flushMode="OBJECT")
    report = report.get("response", report) if isinstance(report, dict) else {}
    log(f"pushed {len(payload)} org units: {report.get('stats', {})}")
    if report.get("status") not in (None, "OK"):
        raise SystemExit(f"org-unit names: DHIS2 import status {report.get('status')}")
    log("org-unit names DONE.")
    return 0


# --- Main -----------------------------------------------------------------
def main() -> int:
    ap = argparse.ArgumentParser(description="Seed DHIS2 with NHDW Ethiopia model")
    ap.add_argument("--base", default=DEFAULT_BASE)
    ap.add_argument("--user", default=DEFAULT_USER)
    ap.add_argument("--password", default=DEFAULT_PASS)
    ap.add_argument("--skip-values", action="store_true",
                    help="Only push metadata; skip generating dataValues.")
    ap.add_argument("--cap", type=int, default=DATAVALUE_CAP,
                    help="Max dataValues to push (default 50000).")
    ap.add_argument("--dry-run", metavar="DIR",
                    help="write the HMIS and IDSR dataValues and markers to DIR; contact nothing")
    ap.add_argument("--scenario-delta", action="store_true",
                    help="push only the HMIS + IDSR values the scenario changes, plus the markers")
    ap.add_argument("--correction-delta", action="store_true",
                    help="push only what this generator changes against the earlier one "
                         "(percentages, IDSR zeros, missing reports, registrations), plus the markers")
    ap.add_argument("--force", action="store_true",
                    help="with --correction-delta: push even when the markers show it was applied")
    ap.add_argument("--org-unit-names", action="store_true",
                    help="rename only the org units whose name differs from the build; "
                         "nothing else changes (with --dry-run DIR: read DHIS2, write the list)")
    args = ap.parse_args()
    if sum(map(bool, (args.scenario_delta, args.correction_delta, args.org_unit_names))) > 1:
        ap.error("--scenario-delta, --correction-delta and --org-unit-names are separate runs")
    scenario = load_scenario()

    seed = load_random_seed()
    rng = random.Random(seed)
    global SEEDABLE_PROFILE_SALT
    SEEDABLE_PROFILE_SALT = f"profile-{seed}"
    log(f"seed={seed} base={args.base}")

    regions    = load_json("regions.json")
    zones      = load_json("zones.json")
    woredas    = load_json("woredas.json")
    facilities = load_json("facilities.json")
    indicators = load_json("indicators.json")
    programmes = load_json("programmes.json")
    periods    = load_json("periods.json")
    months_all = periods["months"]
    months = months_all[-HISTORY_MONTHS:] if len(months_all) >= HISTORY_MONTHS else months_all

    log(f"loaded: {len(regions)} regions, {len(zones)} zones, "
        f"{len(woredas)} woredas, {len(facilities)} facilities, "
        f"{len(indicators)} indicators, {len(months)} months")
    if scenario:
        scenario["_testing_share"] = testing_available_share(scenario)
        log(f"scenario {scenario['name']} enabled; testing share from the HCMIS "
            f"balance: {scenario['_testing_share']}")

    if args.org_unit_names:
        return org_unit_names(args, regions, zones, woredas, facilities)
    if args.scenario_delta:
        return scenario_delta(args, seed, scenario, regions, zones, woredas,
                              facilities, indicators, months)
    if args.correction_delta:
        return correction_delta(args, seed, scenario, regions, zones, woredas,
                                facilities, indicators, months)
    if args.dry_run:
        return dry_run(args.dry_run, rng, scenario, regions, zones, woredas,
                       facilities, indicators, months, args.cap)

    api = Dhis2(args.base, args.user, args.password)
    api.ping()
    log("DHIS2 reachable.")

    # 1) Org-unit hierarchy ------------------------------------------------
    log("Step 1/5 · organisationUnits")
    units, country_uid, fac_uid = build_orgunits(regions, zones, woredas, facilities)
    log(f"  total org units to upsert: {len(units)}")
    # Import level by level so parent always exists when child arrives.
    # We rebuild level groups from the units list (parent absence marks L1).
    levels = []
    cur, last_count = list(units), -1
    while cur and len(cur) != last_count:
        ready_ids = {u["id"] for layer in levels for u in layer} | {country_uid}
        next_layer = [u for u in cur if "parent" not in u or u["parent"]["id"] in ready_ids]
        if not next_layer:
            break
        levels.append(next_layer)
        last_count = len(cur)
        cur = [u for u in cur if u["id"] not in {n["id"] for n in next_layer}]
    for i, layer in enumerate(levels, 1):
        for batch in chunks(layer, 100):
            metadata_import(api, {"organisationUnits": batch}, f"OU L{i} batch")

    # Assign the current (admin) user's data-capture + data-view org units to the
    # Ethiopia country root. On the SL-demo base admin was already scoped; on an
    # EMPTY DHIS2 it has NO scope over this new tree, so dataValue imports fail with
    # E7617 ("org unit not in hierarchy of current user"). This makes the seeder
    # self-sufficient on a fresh instance.
    me_id = api.get("/api/me", fields="id")["id"]
    for coll in ("organisationUnits", "dataViewOrganisationUnits", "teiSearchOrganisationUnits"):
        try:
            api._req("POST", f"/api/users/{me_id}/{coll}/{country_uid}")
        except RuntimeError as e:
            log(f"  ! assign {coll} failed: {e}")
    log(f"  assigned admin user {me_id} to country root {country_uid}")

    # 2) Data elements + DE groups ----------------------------------------
    log("Step 2/5 · dataElements")
    des, ind_uid, cc_uid = build_data_elements(api, indicators)
    for batch in chunks(des, 200):
        metadata_import(api, {"dataElements": batch}, "DE batch")

    log("Step 3/5 · dataElementGroups")
    degs = build_de_groups(programmes, indicators, ind_uid)
    metadata_import(api, {"dataElementGroups": degs}, "DE groups")

    # 3) Data set ---------------------------------------------------------
    log("Step 4/5 · dataSet HMIS Monthly")
    facility_uids = [fac_uid[f["facility_id"]] for f in facilities]
    de_uids = [ind_uid[i["id"]] for i in indicators]
    attrs = api.get("/api/attributes",
                    filter=["dataSetAttribute:eq:true", "mandatory:eq:true"],
                    fields="id,name", paging="false")
    required_attr_uids = [a["id"] for a in attrs.get("attributes", [])]
    if required_attr_uids:
        log(f"  satisfying {len(required_attr_uids)} required dataSet attribute(s): {required_attr_uids}")
    ds_uid, ds_payload = build_dataset(de_uids, cc_uid, facility_uids, required_attr_uids)
    metadata_import(api, {"dataSets": [ds_payload]}, "dataSet")

    # 4) Data values ------------------------------------------------------
    if args.skip_values:
        log("Step 5/5 · skipped (--skip-values)")
        log("DONE.")
        return 0

    log(f"Step 5/5 · dataValues (cap={args.cap})")
    pushed = 0
    buf = []
    BATCH = 5000
    for dv in gen_data_values(rng, indicators, facilities, months,
                              fac_uid, ind_uid, args.cap, scenario):
        buf.append(dv)
        if len(buf) >= BATCH:
            api.post("/api/dataValueSets",
                     {"dataValues": buf},
                     importStrategy="CREATE_AND_UPDATE",
                     dryRun="false")
            pushed += len(buf)
            log(f"  pushed {pushed} dataValues...")
            buf = []
    if buf:
        api.post("/api/dataValueSets",
                 {"dataValues": buf},
                 importStrategy="CREATE_AND_UPDATE",
                 dryRun="false")
        pushed += len(buf)

    log(f"pushed {pushed} dataValues total.")
    put_marker(api, "hmis", marker(scenario))
    log(f"marker {MARKER_NAMESPACE}/hmis: {marker(scenario)}")

    # Step 6 — IDSR weekly disease surveillance. IDSR is DHIS2 data (Ethiopia
    # reports weekly surveillance THROUGH DHIS2), so it is seeded HERE as part of
    # the DHIS2 source seed — not a separate step. Requires the climate source CSV
    # to exist first (case counts are rainfall-lag coupled).
    if not args.skip_values:
        log("Step 6 · IDSR weekly disease surveillance")
        import importlib.util
        _idsr = ROOT.parent / "IDSR" / "seed_idsr_dhis2.py"
        _spec = importlib.util.spec_from_file_location("seed_idsr_dhis2", _idsr)
        _mod = importlib.util.module_from_spec(_spec)
        _spec.loader.exec_module(_mod)
        _mod.seed_idsr(args.base, args.user, args.password)

    log("DONE. Tip: trigger analytics rebuild with "
        "`curl -u admin:district -X POST {base}/api/resourceTables/analytics`"
        .format(base=args.base))
    return 0


if __name__ == "__main__":
    sys.exit(main())
