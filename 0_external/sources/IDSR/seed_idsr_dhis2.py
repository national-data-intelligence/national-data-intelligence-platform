#!/usr/bin/env python3
"""inject_idsr_dhis2.py — inject PHEM/IDSR weekly disease surveillance INTO the
live DHIS2 source instance via REST.

Ethiopia's IDSR flows through DHIS2, so IDSR is modelled AS DHIS2 data (not a
separate source). This creates:
  · disease data ELEMENTS  IDSR-<DZ>-C (confirmed cases) / IDSR-<DZ>-D (deaths)
  · a weekly data SET      IDSR_WEEKLY (assigned to every woreda org-unit)
  · weekly-period data VALUES (2026Www) at real level-4 WOREDA org-units
The in-cluster DHIS2 ingestor then pulls them like any other dataSet.
Finally chains seed_population_dhis2.py (annual POP-TOTAL denominators per
woreda) so the whole DHIS2 fact seed stays a single entry point.

Demonstration scenario: NHDW_SCENARIO=<name> adds the scenario's single-woreda
outbreak (0_external/sources/scenarios/<name>.json) on top of the baseline.
The extra cases and deaths come from a separate random stream seeded from the
scenario name, so every other value is exactly what the generator writes
without it. The scenario name and SYNTH_VERSION are recorded in the DHIS2
dataStore (namespace nhdw-synth, key idsr).

Dry run: --dry-run DIR writes the dataValues it would push (and the marker) to
DIR, reading the woredas from the entity-model build instead of DHIS2. Nothing
is sent anywhere.

Reporting completeness: NHDW_IDSR_COMPLETENESS=on (the default) models the
weekly report itself, not only its cases. The expected reports are every
woreda the IDSR_WEEKLY dataSet is assigned to times every week of the series
(reporting_manifest). Each expected report is received or deliberately
missing (a per-woreda compliance drawn from its own random stream, see
REPORTING_SALT). A received report is a complete data set registration plus
its values, with an explicit 0 for every case element of a disease the woreda
reports on and had no case of that week (the IDSR case elements carry
zeroIsSignificant so DHIS2 keeps the zero). A missing report has no
registration and no values. NHDW_IDSR_COMPLETENESS=off reproduces the earlier
generator, which wrote neither zeros nor registrations.

Replaces the retired CSV-append path (generate_idsr_dhis2.py -> bundle
seed CSVs), which only worked while seed-minio was the ingestion stand-in.

Run AFTER: `seed_ethiopia.py` (creates the org tree) AND
`0_external/sources/Climate/generate_climate.py` (case counts are rainfall-lag coupled).
Idempotent: deterministic UIDs; dataValueSets upsert on (DE, period, OU).
Stdlib only.
"""
from __future__ import annotations

import argparse
import base64
import csv
import hashlib
import json
import os
import random
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict
from datetime import date, timedelta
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


RNG = random.Random(20260703)
ROOT = Path(__file__).resolve().parent
CLIMATE_CSV = REPO_ROOT / "bundle/seeds/sources/climate/weekly.csv"
SCENARIO_DIR = ROOT.parent / "scenarios"

# Marker version stamped into the DHIS2 dataStore (nhdw-synth/idsr). 1 was the
# generator before it carried a marker; 2 adds the optional scenario; 3 adds
# reporting completeness (NHDW_IDSR_COMPLETENESS=off still writes version 2).
SYNTH_VERSION = 3
LEGACY_SYNTH_VERSION = 2
MARKER_NAMESPACE = "nhdw-synth"

# Reporting completeness.
# Expected reports come from the IDSR_WEEKLY dataSet assignment (the woredas
# fetch_woredas picks, which seed_idsr assigns the dataSet to) x the weeks of
# iso_weeks(). Whether each one arrived is drawn from a random stream of its
# own, seeded per woreda from REPORTING_SALT, never from RNG: the case draws,
# and so every value of a received report, stay exactly as before.
# Rate: each woreda gets a weekly compliance between 93% and 99.5% (mean
# 96.25%), so roughly 3 to 4% of expected reports are missing once the kept
# weeks below are taken out. That stays well above the 80% completeness
# target of the WHO AFRO IDSR guidelines and leaves a small, visible gap
# rather than an outage.
# Kept whole, so the demonstration story reads the same records whatever
# the draw: the comparison region (PROTECTED_REGIONS) never misses a week; no
# woreda-week inside any scenario's IDSR outbreak window is missing; and no
# woreda of the scenario's region misses one of the scenario's last
# STORY_REGION_WEEKS weeks (for bg-malaria-2026: W09 to W27). Why that far
# back: the episode mart reads a missing report as 0 cases, and its
# baseline for week t is weeks t-10 to t-3, so a gap as early as W11 lowers
# the baseline of the first surge week (W22) and merges the seasonal rise
# into the surge; W09 leaves margin for the baselines of W22 to W27. It also
# covers the latest four complete weeks and the four they are compared with.
# Scenarios are read from every file in SCENARIO_DIR, enabled or not, so the
# manifest does not depend on NHDW_SCENARIO. The rest of the country is not
# protected: its totals follow the missing reports.
REPORTING_SALT = "idsr-reporting"
WOREDA_COMPLIANCE = (0.93, 0.995)
PROTECTED_REGIONS = ("GA",)
STORY_REGION_WEEKS = 19

N_WEEKS = 53
DS_CODE = "IDSR_WEEKLY"
DEFAULT_CC = "bjDvmb4bfuf"   # fallback; discovered live below


# ── DHIS2 REST client (mirrors seed_ethiopia.py) ────────────────────────────
class Dhis2:
    def __init__(self, base, user, pw):
        self.base = base.rstrip("/")
        tok = base64.b64encode(f"{user}:{pw}".encode()).decode()
        self.headers = {"Authorization": f"Basic {tok}", "Content-Type": "application/json"}

    def _req(self, method, path, body=None, params=None):
        url = f"{self.base}{path}"
        if params:
            url += "?" + urllib.parse.urlencode(params, doseq=True)
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(url, data=data, method=method, headers=self.headers)
        try:
            with urllib.request.urlopen(req, timeout=600) as r:
                raw = r.read()
                return json.loads(raw) if raw else {}
        except urllib.error.HTTPError as e:
            err = e.read().decode(errors="ignore")
            raise RuntimeError(f"{method} {path} -> {e.code}: {err[:400]}") from e

    def get(self, path, **params):
        return self._req("GET", path, params=params or None)

    def post(self, path, body, **params):
        return self._req("POST", path, body=body, params=params or None)

    def post_datavalues(self, values, strategy="CREATE_AND_UPDATE"):
        """POST dataValues tolerating 409 WARNING (DHIS2 imports the valid rows and
        reports per-row conflicts as WARNING — that is NOT a failure). Returns the
        ImportSummary either way. strategy DELETE removes the listed values."""
        return self._import("dataValueSets", {"dataValues": values}, strategy)

    def post_registrations(self, regs):
        """POST completeDataSetRegistrations (same 409 WARNING tolerance)."""
        return self._import("completeDataSetRegistrations",
                            {"completeDataSetRegistrations": regs}, "CREATE_AND_UPDATE")

    def _import(self, endpoint, payload, strategy):
        url = f"{self.base}/api/{endpoint}?importStrategy={strategy}&dryRun=false"
        data = json.dumps(payload).encode()
        req = urllib.request.Request(url, data=data, method="POST", headers=self.headers)
        try:
            with urllib.request.urlopen(req, timeout=600) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            body = json.loads(e.read().decode(errors="ignore") or "{}")
            if e.code == 409 and body.get("status") == "WARNING":
                return body
            raise RuntimeError(f"{endpoint} -> {e.code}: {json.dumps(body)[:400]}") from e


def log(m):
    print(f"[inject_idsr] {m}", flush=True)


# ── DHIS2-style uid ─────────────────────────────────────────────────────────
_B62 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
def uid(seed: str) -> str:
    h = int(hashlib.sha1(seed.encode()).hexdigest(), 16)
    letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
    out = letters[h % 52]; h //= 52
    for _ in range(10):
        out += _B62[h % 62]; h //= 62
    return out


def iso_weeks():
    last_monday = date.fromisocalendar(2026, 27, 1)
    out = []
    for i in range(N_WEEKS - 1, -1, -1):
        mon = last_monday - timedelta(weeks=i)
        y, w, _ = mon.isocalendar()
        out.append((f"{y}W{w}", mon))         # DHIS2 weekly period yyyyWnn
    return out


# ── disease model (from generate_idsr_dhis2.py) ─────────────────────────────
def _bump(w, c, s):
    d = min(abs(w - c), 53 - abs(w - c)); return pow(2.718281828, -(d * d) / (2 * s * s))
def malaria_season(w):    return 0.5 + 0.9 * _bump(w, 42, 8) + 0.35 * _bump(w, 18, 5)
def meningitis_season(w): return 0.4 + 1.1 * _bump(w, 8, 7)
def measles_season(w):    return 0.6 + 0.4 * _bump(w, 10, 9)
def cholera_season(w):    return 0.4 + 0.7 * _bump(w, 30, 7)
def dengue_season(w):     return 0.4 + 0.8 * _bump(w, 40, 6)
def flat_season(w):       return 0.85 + 0.15 * _bump(w, 26, 20)

DISEASES = [
    ("MAL",  "Malaria (confirmed)",        "MALARIA", "malaria", 42.0, 0.004, malaria_season,    7,  +1),
    ("MEN",  "Meningitis (meningococcal)", "EPI",     "belt",     3.0, 0.085, meningitis_season, 3,  -1),
    ("MEA",  "Measles",                    "EPI",     "pop",      2.4, 0.015, measles_season,    0,   0),
    ("CHOL", "Cholera (AWD)",              "WASH",    "lowland",  2.0, 0.021, cholera_season,    5,  +1),
    ("DENG", "Dengue fever",               "VBD",     "lowland",  1.8, 0.002, dengue_season,     6,  +1),
    ("YF",   "Yellow fever",               "EPI",     "malaria",  0.25,0.14,  cholera_season,    6,  +1),
    ("TB",   "Tuberculosis (new)",         "TB",      "pop",      6.5, 0.048, flat_season,       0,   0),
    ("TYPH", "Typhoid fever",              "WASH",    "pop",      4.0, 0.009, cholera_season,    4,  +1),
    ("RELF", "Relapsing fever",            "VBD",     "belt",     1.2, 0.03,  meningitis_season, 0,   0),
    ("NNT",  "Neonatal tetanus",           "EPI",     "lowland",  0.15,0.30,  flat_season,       0,   0),
]
REGION_ATTR = {
    "OR": (35, 1.00, 0.3, 0.4), "AM": (25, 0.55, 1.0, 0.2), "TI": (7, 0.20, 0.9, 0.2),
    "SO": (6, 0.45, 0.1, 1.0),  "SI": (5, 0.60, 0.2, 0.3),  "SW": (5, 0.95, 0.2, 0.5),
    "SE": (5, 0.70, 0.2, 0.5),  "CE": (5, 0.55, 0.3, 0.3),  "AF": (3, 0.35, 0.1, 1.0),
    "BG": (2, 0.95, 0.6, 0.6),  "GA": (1, 1.00, 0.2, 0.9),  "AA": (6, 0.05, 0.1, 0.0),
    "DD": (1, 0.40, 0.2, 0.9),  "HA": (1, 0.35, 0.2, 0.7),
}
OUTBREAKS = [("MEA","SO",12,6.0),("MEA","OR",47,5.0),("CHOL","AF",8,7.0),("CHOL","SO",33,8.0),
             ("CHOL","OR",36,4.0),("MEN","AM",6,5.5),("MEN","TI",4,4.0),("MAL","GA",44,3.0),
             ("DENG","DD",41,5.0)]
N_WOREDAS = {"OR": 6, "AM": 6, "TI": 4, "SO": 4, "SI": 3, "SW": 3, "SE": 3, "CE": 3,
             "AF": 3, "BG": 3, "GA": 2, "AA": 3, "DD": 2, "HA": 2}

def region_weight(field, pop_w, malaria, belt, lowland):
    return {"malaria": malaria, "belt": belt, "lowland": lowland, "pop": pop_w / 35.0, "": 1.0}[field]

def completeness_enabled():
    v = os.environ.get("NHDW_IDSR_COMPLETENESS", "").strip().lower() or "on"
    if v not in ("on", "off"):
        raise SystemExit(f"NHDW_IDSR_COMPLETENESS={v!r}: use on or off")
    return v == "on"


def _binom(n, p, rng=None):
    rng = rng or RNG
    return sum(1 for _ in range(n) if rng.random() < p)


# ── demonstration scenario ──────────────────────────────────────────────────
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


def woreda_outbreaks(scenario):
    """{(disease, woreda_code): [(year, first_week, last_week, center, magnitude, width)]}.
    Single-woreda counterpart of the region-wide OUTBREAKS list."""
    out = defaultdict(list)
    if scenario and scenario.get("idsr"):
        o = scenario["idsr"]
        out[(o["disease"], o["woreda"])].append(
            (int(o.get("year", 2026)), int(o["first_week"]), int(o["last_week"]),
             int(o["center_week"]), float(o["magnitude"]), float(o.get("width_weeks", 3))))
    return out


def scenario_rng(scenario):
    """The scenario's own random stream: seeded from its name, never from RNG."""
    return random.Random(f"{scenario['name']}|idsr") if scenario else None


def marker(scenario, manifest=None):
    if manifest is None:
        return {"generator": "seed_idsr_dhis2", "synth_version": LEGACY_SYNTH_VERSION,
                "scenario": scenario["name"] if scenario else None,
                "synthetic": True}
    received = sum(1 for r in manifest if r[4])
    return {"generator": "seed_idsr_dhis2", "synth_version": SYNTH_VERSION,
            "scenario": scenario["name"] if scenario else None,
            "synthetic": True,
            "reporting": {"expected": len(manifest), "received": received,
                          "missing": len(manifest) - received,
                          "woreda_compliance": list(WOREDA_COMPLIANCE),
                          "protected_regions": list(PROTECTED_REGIONS),
                          "story_region_weeks": STORY_REGION_WEEKS}}


def _scenario_idsr_blocks():
    for spec in sorted(SCENARIO_DIR.glob("*.json")):
        o = (json.loads(spec.read_text()) or {}).get("idsr")
        if o:
            yield o


def protected_woreda_weeks():
    """{(woreda_code, iso_year, iso_week)} inside any scenario's IDSR outbreak
    window, read from every scenario file whether or not it is enabled."""
    out = set()
    for o in _scenario_idsr_blocks():
        for w in range(int(o["first_week"]), int(o["last_week"]) + 1):
            out.add((o["woreda"], int(o.get("year", 2026)), w))
    return out


def protected_region_weeks():
    """{(region, iso_year, iso_week)}: the last STORY_REGION_WEEKS weeks of any
    scenario's IDSR window, for every woreda of the scenario's region (the
    region is the second part of the woreda code, WOR-<region>-...)."""
    out = set()
    for o in _scenario_idsr_blocks():
        region = o["woreda"].split("-")[1]
        last = int(o["last_week"])
        for w in range(last - STORY_REGION_WEEKS + 1, last + 1):
            out.add((region, int(o.get("year", 2026)), w))
    return out


def reporting_manifest(woredas):
    """Every expected weekly report, in a fixed order:
    [(region, ou_uid, woreda_code, period, received)]."""
    weeks = iso_weeks()
    protected = protected_woreda_weeks()
    region_weeks = protected_region_weeks()
    out = []
    for reg in sorted(woredas):
        for ou_uid, code in woredas[reg]:
            r = random.Random(f"{REPORTING_SALT}|{code}")
            compliance = r.uniform(*WOREDA_COMPLIANCE)
            for wk, mon in weeks:
                y, w, _ = mon.isocalendar()
                draw = r.random()           # drawn every week: one rule never shifts the next draw
                received = (reg in PROTECTED_REGIONS or (code, y, w) in protected
                            or (reg, y, w) in region_weeks or draw < compliance)
                out.append((reg, ou_uid, code, wk, received))
    return out


def registrations(manifest):
    """completeDataSetRegistrations for every received report. No completion
    date is set: DHIS2 records the time it receives the registration, so no
    submission time is invented."""
    ds = uid(DS_CODE)
    return [{"dataSet": ds, "period": wk, "organisationUnit": ou, "completed": True}
            for _, ou, _, wk, received in manifest if received]


def put_marker(api, key, payload):
    """Create or replace one dataStore entry (PUT updates, POST creates)."""
    path = f"/api/dataStore/{MARKER_NAMESPACE}/{key}"
    try:
        api._req("PUT", path, body=payload)
    except RuntimeError as e:
        if "-> 404" not in str(e):
            raise
        api._req("POST", path, body=payload)


def load_climate():
    rain, sums, counts = {}, defaultdict(float), defaultdict(int)
    with open(CLIMATE_CSV) as f:
        for r in csv.DictReader(f):
            wnum = int(r["iso_week"].split("-W")[1]); reg = r["region_id"]; mm = float(r["rainfall_mm"])
            rain[(reg, wnum)] = mm; sums[reg] += mm; counts[reg] += 1
    return rain, {reg: sums[reg] / counts[reg] for reg in counts}


def fetch_woredas(api):
    """{region_id: [(ou_uid, code)]} from live DHIS2 level-4 org units."""
    res = api.get("/api/organisationUnits.json", filter="level:eq:4",
                  fields="id,code", paging="false")
    by_region = defaultdict(list)
    for o in res.get("organisationUnits", []):
        code = o.get("code") or ""
        if code.startswith("WOR-"):
            by_region[code.split("-")[1]].append((o["id"], code))
    picked = {}
    for reg, lst in by_region.items():
        lst.sort(key=lambda t: t[1])
        picked[reg] = lst[:N_WOREDAS.get(reg, 3)]
    return picked


def _ou_uid(*parts: str) -> str:
    """Copy of seed_ethiopia.make_uid: the UID that seeder gives each org unit."""
    digest = hashlib.sha256("::".join(parts).encode()).digest()
    n = int.from_bytes(digest[:9], "big")
    alpha = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
    alnum = alpha + "0123456789"
    out = alpha[n % len(alpha)]; n //= len(alpha)
    for _ in range(10):
        out += alnum[n % len(alnum)]; n //= len(alnum)
    return out


def woredas_from_build():
    """Dry-run stand-in for fetch_woredas(): the same level-4 woredas DHIS2 holds
    after seed_ethiopia.py, read from the entity-model build, same selection."""
    build = Path(os.environ.get("NHDW_ENTITY_BUILD", "").strip()
                 or REPO_ROOT / "bundle/seeds/entity-model/_build")
    by_region = defaultdict(list)
    for w in json.loads((build / "woredas.json").read_text()):
        code = w["woreda_id"]
        if code.startswith("WOR-"):
            by_region[code.split("-")[1]].append((_ou_uid("ou", "woreda", code), code))
    picked = {}
    for reg, lst in by_region.items():
        lst.sort(key=lambda t: t[1])
        picked[reg] = lst[:N_WOREDAS.get(reg, 3)]
    return picked


def discover_defaults(api):
    cc = api.get("/api/categoryCombos.json", filter="name:eq:default", fields="id").get("categoryCombos", [])
    coc = api.get("/api/categoryOptionCombos.json", filter="name:eq:default", fields="id").get("categoryOptionCombos", [])
    return (cc[0]["id"] if cc else DEFAULT_CC), (coc[0]["id"] if coc else None)


def build_values(woredas, de_id, scenario=None, manifest=None):
    """Every IDSR dataValue, in push order. Baseline draws come from RNG exactly
    as before; a scenario only ADDS cases/deaths drawn from its own stream.
    With a reporting manifest, a missing report contributes no value and a
    received one writes an explicit 0 for a case element with no case; every
    draw is still taken, so the other values do not move."""
    rain, base_rain = load_climate()
    weeks = iso_weeks()
    week_nums = {wk: int(wk.split("W")[1]) for wk, _ in weeks}
    ob = defaultdict(list)
    for dz, rg, cw, mag in OUTBREAKS:
        ob[(dz, rg)].append((cw, mag))
    wob = woreda_outbreaks(scenario)
    srng = scenario_rng(scenario)
    received = None if manifest is None else {(ou, wk): rec for _, ou, _, wk, rec in manifest}

    values = []
    for reg, (pop_w, malaria, belt, lowland) in REGION_ATTR.items():
        if reg not in woredas:
            continue
        br = base_rain.get(reg, 60.0)
        # NOTE: the per-disease baseline was unpacked into `base`, SHADOWING the
        # function's DHIS2 base URL; the chained seed_population(base, ...) then got
        # a float and crashed. Renamed to base_rate (bug found 2026-07-07).
        for dz, label, prog, field, base_rate, cfr, season_fn, lag, sign in DISEASES:
            rw = region_weight(field, pop_w, malaria, belt, lowland)
            if rw <= 0.01:
                continue
            for (ou_uid, code) in woredas[reg]:
                for wk, mon in weeks:
                    wnum = week_nums[wk]; s = season_fn(wnum)
                    cm = 1.0
                    if sign != 0:
                        prev = rain.get((reg, ((wnum - lag - 1) % 53) + 1), br)
                        cm = max(0.3, 1.0 + sign * 0.6 * (prev - br) / max(br, 1.0))
                    om = 1.0
                    for cwk, mag in ob.get((dz, reg), []):
                        om += mag * _bump(wnum, cwk, 3)
                    lam = base_rate * rw * (pop_w / max(1, len(woredas[reg]))) * 0.6 * s * cm * om
                    cases = int(RNG.gauss(lam, max(1.0, lam ** 0.5)))
                    # deaths are drawn only for a reported week, as before, so
                    # RNG advances exactly as it did without a scenario
                    deaths = _binom(cases, cfr) if cases > 0 else 0
                    cases = max(cases, 0)
                    extra_mean = 0.0
                    for yr, w0, w1, cwk, mag, width in wob.get((dz, code), []):
                        if mon.isocalendar()[0] == yr and w0 <= wnum <= w1:
                            extra_mean += lam * mag * _bump(wnum, cwk, width)
                    if extra_mean > 0:
                        extra = max(0, int(srng.gauss(extra_mean, max(1.0, extra_mean ** 0.5))))
                        cases += extra
                        deaths += _binom(extra, cfr, srng)
                    if received is not None and not received[(ou_uid, wk)]:
                        continue                # missing report: no values at all
                    if cases <= 0:
                        if received is not None:
                            values.append({"dataElement": de_id[(dz, "C")], "period": wk,
                                           "orgUnit": ou_uid, "value": "0"})
                        continue
                    values.append({"dataElement": de_id[(dz, "C")], "period": wk,
                                   "orgUnit": ou_uid, "value": str(cases)})
                    if deaths > 0:
                        values.append({"dataElement": de_id[(dz, "D")], "period": wk,
                                       "orgUnit": ou_uid, "value": str(deaths)})
    return values


def element_ids():
    return {(dz, metric): uid(f"IDSR-{dz}-{metric}")
            for dz, *_ in DISEASES for metric in ("C", "D")}


def build_elements(cc_id, completeness):
    """The IDSR data element payloads. With completeness, the case elements
    carry zeroIsSignificant so DHIS2 stores an explicit 0 instead of dropping
    it; deaths are written only when there is a death, so they keep the
    default."""
    elements = []
    for dz, label, *_ in DISEASES:
        for metric, mname in (("C", "confirmed cases"), ("D", "deaths")):
            code = f"IDSR-{dz}-{metric}"
            e = {
                "id": uid(code), "code": code, "name": f"IDSR {label} — {mname}",
                "shortName": f"IDSR {dz} {metric}"[:50], "valueType": "NUMBER",
                "aggregationType": "SUM", "domainType": "AGGREGATE",
                "categoryCombo": {"id": cc_id},
            }
            if completeness and metric == "C":
                e["zeroIsSignificant"] = True
            elements.append(e)
    return elements


def write_reporting(out, manifest):
    """Dry-run files for the expected reports and the registrations."""
    with open(out / "idsr_reporting_manifest.csv", "w") as f:
        f.write("region,orgUnit,woreda,period,status\n")
        for reg, ou, code, wk, rec in manifest:
            f.write(f"{reg},{ou},{code},{wk},{'received' if rec else 'missing'}\n")
    with open(out / "idsr_registrations.csv", "w") as f:
        f.write("dataSet,period,organisationUnit,completed\n")
        for r in registrations(manifest):
            f.write(f'{r["dataSet"]},{r["period"]},{r["organisationUnit"]},true\n')


def dry_run(out_dir):
    """Write what seed_idsr() would push, without DHIS2."""
    scenario = load_scenario()
    out = Path(out_dir); out.mkdir(parents=True, exist_ok=True)
    woredas = woredas_from_build()
    manifest = reporting_manifest(woredas) if completeness_enabled() else None
    values = build_values(woredas, element_ids(), scenario, manifest)
    with open(out / "idsr_datavalues.csv", "w") as f:
        f.write("dataElement,period,orgUnit,value\n")
        for v in values:
            f.write(f'{v["dataElement"]},{v["period"]},{v["orgUnit"]},{v["value"]}\n')
    (out / "idsr_marker.json").write_text(json.dumps(marker(scenario, manifest), indent=2) + "\n")
    if manifest is not None:
        write_reporting(out, manifest)
    log(f"dry run: {len(values)} dataValues, scenario={marker(scenario)['scenario']} -> {out}")
    return 0


def seed_idsr(base=None, user=None, password=None):
    """Seed IDSR weekly disease surveillance into a live DHIS2. Called as the final
    step of the DHIS2 source seed (seed_ethiopia.py) so IDSR is part of the DHIS2
    seed, not a separate step; also runnable standalone for dev."""
    scenario = load_scenario()
    if scenario:
        log(f"scenario {scenario['name']} enabled")
    base = base or os.environ.get("DHIS2_BASE_URL", "http://localhost:8080")
    user = user or os.environ.get("DHIS2_ADMIN_USER", "admin")
    password = password or os.environ.get("DHIS2_ADMIN_PASSWORD", "district")
    api = Dhis2(base, user, password)

    cc_id, coc_id = discover_defaults(api)
    log(f"defaults: categoryCombo={cc_id} categoryOptionCombo={coc_id}")
    woredas = fetch_woredas(api)
    log(f"woredas: {sum(len(v) for v in woredas.values())} across {len(woredas)} regions")

    # 1) data elements ------------------------------------------------------
    completeness = completeness_enabled()
    de_id = element_ids()
    elements = build_elements(cc_id, completeness)
    api.post("/api/metadata", {"dataElements": elements},
             importStrategy="CREATE_AND_UPDATE")
    log(f"imported {len(elements)} IDSR data elements")

    # 2) weekly dataSet -----------------------------------------------------
    ds_id = uid(DS_CODE)
    all_woreda_uids = [w[0] for lst in woredas.values() for w in lst]
    ds_payload = {
        "id": ds_id, "code": DS_CODE, "name": "IDSR Weekly Surveillance",
        "shortName": "IDSR Weekly", "periodType": "Weekly",
        "categoryCombo": {"id": cc_id},
        # Open the full historical + near-future weekly window so the 53-week
        # backfill imports (default settings reject old/edge weeks with E7644).
        "expiryDays": 0, "openFuturePeriods": 12, "openPeriodsAfterCoEndDate": 1200,
        "dataSetElements": [{"dataElement": {"id": e["id"]}} for e in elements],
        "organisationUnits": [{"id": u} for u in all_woreda_uids],
    }
    api.post("/api/metadata", {"dataSets": [ds_payload]},
             importStrategy="CREATE_AND_UPDATE")
    log(f"imported dataSet {DS_CODE} ({ds_id}) assigned to {len(all_woreda_uids)} woredas")

    # The metadata import records the period fields but does NOT actually open the
    # periods for data entry — only a full-object PUT does. Without this, the 53-week
    # backfill rejects with E7644 ("period does not conform to the open periods").
    full = api.get(f"/api/dataSets/{ds_id}.json", fields=":owner")
    full["expiryDays"] = 0
    full["openFuturePeriods"] = 60
    full["openPeriodsAfterCoEndDate"] = 1200
    api._req("PUT", f"/api/dataSets/{ds_id}", body=full)
    log("opened IDSR dataset periods (full-object PUT)")

    # 3) data values --------------------------------------------------------
    manifest = reporting_manifest(woredas) if completeness else None
    values, total = build_values(woredas, de_id, scenario, manifest), 0

    BATCH = 5000
    imported = ignored = 0
    for i in range(0, len(values), BATCH):
        batch = values[i:i + BATCH]
        summary = api.post_datavalues(batch)
        ic = summary.get("response", summary).get("importCount", {})
        imported += ic.get("imported", 0) + ic.get("updated", 0)
        ignored += ic.get("ignored", 0)
        total += len(batch)
        log(f"  pushed {total}/{len(values)} (imported+updated={imported}, ignored={ignored})...")
    log(f"DONE. {len(elements)} elements, dataSet {DS_CODE}, "
        f"{imported} dataValues imported ({ignored} ignored).")
    if manifest is not None:
        regs = registrations(manifest)
        for i in range(0, len(regs), BATCH):
            summary = api.post_registrations(regs[i:i + BATCH])
            log(f"  registrations {min(i + BATCH, len(regs))}/{len(regs)}: "
                f"{summary.get('response', summary).get('importCount', {})}")
    put_marker(api, "idsr", marker(scenario, manifest))
    log(f"marker {MARKER_NAMESPACE}/idsr: {marker(scenario, manifest)}")

    # 4) annual population denominators — sibling seeder, chained here the same
    # way seed_ethiopia.py chains this file, so one DHIS2 seed entry point
    # covers HMIS + IDSR + population. The ML input mart
    # (bi_idsr.mart_ml_disease_input) reads POP-TOTAL from the vault after the
    # next dataValueSets ingest.
    import importlib.util
    _pop = Path(__file__).resolve().parent / "seed_population_dhis2.py"
    _spec = importlib.util.spec_from_file_location("seed_population_dhis2", _pop)
    _mod = importlib.util.module_from_spec(_spec)
    _spec.loader.exec_module(_mod)
    _mod.seed_population(base, user, password)
    return 0


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description="Seed IDSR weekly surveillance into DHIS2")
    ap.add_argument("--base", default=os.environ.get("DHIS2_BASE_URL", "http://localhost:8080"))
    ap.add_argument("--user", default=os.environ.get("DHIS2_ADMIN_USER", "admin"))
    ap.add_argument("--password", default=os.environ.get("DHIS2_ADMIN_PASSWORD", "district"))
    ap.add_argument("--dry-run", metavar="DIR",
                    help="write the dataValues and marker to DIR; contact nothing")
    a = ap.parse_args()
    if a.dry_run:
        raise SystemExit(dry_run(a.dry_run))
    raise SystemExit(seed_idsr(a.base, a.user, a.password))
