#!/usr/bin/env python3
"""Offline contracts for the DHIS2 generators (scripts/seed_ethiopia.py and the
chained IDSR seeder 0_external/sources/IDSR/seed_idsr_dhis2.py).

Nothing is sent anywhere: the live delta paths run against a recorder that
stands in for the DHIS2 REST client and records every request.

  1. With NHDW_PCT_MODEL=legacy and NHDW_IDSR_COMPLETENESS=off the dry-run
     output is byte-identical to the earlier generator (fixed digests).
  2. The bounded percentage model changes only percentage values; none sits
     at 100; each national mean is within half a point of its configured value.
  3. IDSR reporting completeness: values of received reports are unchanged,
     new values are explicit zeros on case elements, a missing report has no
     value, the comparison region, the scenario woreda's outbreak weeks and
     the scenario region's last nineteen weeks never miss, one
     registration per received report, and two runs are identical.
  4. --correction-delta, live path, against the recorder: the exact requests
     and counts, in dependency order; refused when the DHIS2 marker holds a
     different scenario; nothing pushed when the markers show it was applied.
  5. --scenario-delta refuses (before any write) on a DHIS2 whose markers show
     the corrections have not been pushed.
  6. --org-unit-names sends only the units whose name differs, with every
     other field as DHIS2 holds it, as an UPDATE-only atomic import; its dry
     run sends nothing; it refuses when a built unit is missing in DHIS2.

Stdlib only. Run: python3 0_external/sources/DHIS2/tests/test_generators.py
"""
from __future__ import annotations

import contextlib
import csv
import hashlib
import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
SEED = HERE.parent / "scripts" / "seed_ethiopia.py"
IDSR = REPO / "0_external" / "sources" / "IDSR" / "seed_idsr_dhis2.py"
CLIMATE_CSV = REPO / "bundle" / "seeds" / "sources" / "climate" / "weekly.csv"
BUILD = REPO / "bundle" / "seeds" / "entity-model" / "_build"

# Dry-run output of the earlier generator (develop 24807a2), no scenario.
LEGACY_SHA256 = {
    "hmis_datavalues.csv": "a6b79c94602ad4efe52ac2ef00b9a00a5eb8928eab34970f8f003ae140f25352",
    "idsr_datavalues.csv": "1ecaf687f223f3309da444620eacf0a1fe8e4bf454e12fd0938ea372ed1966ad",
    "hmis_marker.json": "3d11b9a5e5bacf580f57a3977c9a4db11280f145877c2c7e7c64ea5e06fd2213",
    "idsr_marker.json": "711e5a3747919d6cae3ab88c954344bf59e1880a611902151116f063615181a5",
}
ENV_KEYS = ("NHDW_SCENARIO", "NHDW_PCT_MODEL", "NHDW_IDSR_COMPLETENESS")


@contextlib.contextmanager
def env(**kv):
    old = {k: os.environ.get(k) for k in ENV_KEYS}
    for k in ENV_KEYS:
        os.environ.pop(k, None)
    os.environ.update({k: v for k, v in kv.items() if v is not None})
    try:
        yield
    finally:
        for k, v in old.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


def load(path: Path, name: str):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def run_main(mod, argv):
    """mod.main() with argv; returns (exit code or SystemExit message, log)."""
    out = io.StringIO()
    old = sys.argv
    sys.argv = ["seed_ethiopia.py", *argv]
    try:
        with contextlib.redirect_stdout(out):
            try:
                rc = mod.main()
            except SystemExit as e:
                rc = e.code
    finally:
        sys.argv = old
    return rc, out.getvalue()


def read_values(path: Path) -> dict:
    with open(path) as f:
        return {(r["dataElement"], r["period"], r["orgUnit"]): r["value"] for r in csv.DictReader(f)}


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


class Recorder:
    """Stands in for both generators' Dhis2 clients. Records every request."""
    calls: list = []
    markers: dict = {}

    def __init__(self, *a, **k):
        pass

    def ping(self, *a, **k):
        Recorder.calls.append(("GET", "/api/ping", None, 0))

    def _req(self, method, path, body=None, params=None):
        Recorder.calls.append((method, path, None, 0))
        if method == "GET" and path.startswith("/api/dataStore/"):
            key = path.rsplit("/", 1)[1]
            if key not in Recorder.markers:
                raise RuntimeError(f"GET {path} -> 404: not found")
            return Recorder.markers[key]
        return {}

    def get(self, path, **params):
        Recorder.calls.append(("GET", path, None, 0))
        if path.startswith("/api/organisationUnits"):
            ws = json.loads((BUILD / "woredas.json").read_text())
            seed = SEED_MOD_FOR_UIDS
            return {"organisationUnits": [{"id": seed.make_uid("ou", "woreda", w["woreda_id"]),
                                           "code": w["woreda_id"]} for w in ws]}
        if path.startswith("/api/categoryCombos"):
            return {"categoryCombos": [{"id": "bjDvmb4bfuf"}]}
        if path.startswith("/api/categoryOptionCombos"):
            return {"categoryOptionCombos": [{"id": "HllvX50cXC0"}]}
        return {}

    def post(self, path, body, **params):
        if path == "/api/metadata":
            Recorder.calls.append(("POST", path, body, len(body.get("dataElements", []))))
        else:
            vals = body.get("dataValues", [])
            Recorder.calls.append(("POST", f"{path} {params.get('importStrategy')}", vals, len(vals)))
        return {}

    def post_datavalues(self, values, strategy="CREATE_AND_UPDATE"):
        Recorder.calls.append(("POST", f"/api/dataValueSets {strategy}", values, len(values)))
        return {"importCount": {}}

    def post_registrations(self, regs):
        Recorder.calls.append(("POST", "/api/completeDataSetRegistrations CREATE_AND_UPDATE", regs, len(regs)))
        return {"importCount": {}}


SEED_MOD_FOR_UIDS = None


def with_recorder(seed_mod):
    """Swap both generators' REST clients for the recorder."""
    global SEED_MOD_FOR_UIDS
    SEED_MOD_FOR_UIDS = seed_mod
    seed_mod.Dhis2 = Recorder
    orig = seed_mod._load_idsr

    def patched():
        m = orig()
        m.Dhis2 = Recorder
        return m
    seed_mod._load_idsr = patched
    Recorder.calls = []


class GeneratorContracts(unittest.TestCase):
    tmp: tempfile.TemporaryDirectory

    @classmethod
    def setUpClass(cls):
        if not CLIMATE_CSV.is_file():      # gitignored; the generator is deterministic
            subprocess.run([sys.executable, str(REPO / "0_external/sources/Climate/generate_climate.py")],
                           check=True, stdout=subprocess.DEVNULL)
        cls.tmp = tempfile.TemporaryDirectory()
        cls.out = Path(cls.tmp.name)
        with env(NHDW_PCT_MODEL="legacy", NHDW_IDSR_COMPLETENESS="off"):
            rc, _ = run_main(load(SEED, "seed_legacy"), ["--dry-run", str(cls.out / "legacy")])
            assert rc == 0, rc
        with env():
            rc, _ = run_main(load(SEED, "seed_new"), ["--dry-run", str(cls.out / "new")])
            assert rc == 0, rc

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_1_legacy_output_is_the_earlier_generator(self):
        for name, digest in LEGACY_SHA256.items():
            self.assertEqual(sha256(self.out / "legacy" / name), digest, name)
        self.assertFalse((self.out / "legacy" / "idsr_registrations.csv").exists())

    def test_2_bounded_percentages(self):
        se = load(SEED, "seed_check")
        inds = json.loads((BUILD / "indicators.json").read_text())
        pct = {se.make_uid("de", i["id"]): i["id"] for i in inds if i["calc"] in ("pct_of", "coverage")}
        old = read_values(self.out / "legacy" / "hmis_datavalues.csv")
        new = read_values(self.out / "new" / "hmis_datavalues.csv")
        self.assertEqual(old.keys(), new.keys())
        changed = [k for k in old if old[k] != new[k]]
        self.assertTrue(changed)
        self.assertTrue(all(k[0] in pct for k in changed), "only percentage values may change")
        by_ind: dict[str, list[float]] = {}
        for k, v in new.items():
            if k[0] in pct:
                by_ind.setdefault(pct[k[0]], []).append(float(v))
        self.assertEqual(set(by_ind), set(pct.values()))
        for iid, vals in by_ind.items():
            self.assertTrue(all(0.0 < v < 100.0 for v in vals), iid)
            mean = sum(vals) / len(vals)
            self.assertLess(abs(mean - se.PCT_MIDPOINT[iid]), 0.5, f"{iid} mean {mean:.2f}")
        marker = json.loads((self.out / "new" / "hmis_marker.json").read_text())
        self.assertEqual((marker["synth_version"], marker["pct_model"]), (3, "bounded"))

    def test_3_idsr_completeness(self):
        idsr = load(IDSR, "idsr_check")
        de = {u: f"IDSR-{dz}-{m}" for (dz, m), u in idsr.element_ids().items()}
        old = read_values(self.out / "legacy" / "idsr_datavalues.csv")
        new = read_values(self.out / "new" / "idsr_datavalues.csv")
        with open(self.out / "new" / "idsr_reporting_manifest.csv") as f:
            man = list(csv.DictReader(f))
        with open(self.out / "new" / "idsr_registrations.csv") as f:
            regs = list(csv.DictReader(f))
        wor = idsr.woredas_from_build()
        self.assertEqual(len(man), sum(len(v) for v in wor.values()) * idsr.N_WEEKS)
        missing = {(r["orgUnit"], r["period"]) for r in man if r["status"] == "missing"}
        received = {(r["orgUnit"], r["period"]) for r in man if r["status"] == "received"}
        self.assertTrue(0 < len(missing) < 0.07 * len(man), len(missing))
        self.assertFalse(any(r["region"] in idsr.PROTECTED_REGIONS for r in man if r["status"] == "missing"))
        code_of = {u: c for lst in wor.values() for u, c in lst}
        region_weeks = idsr.protected_region_weeks()
        self.assertEqual(sorted(w for r, y, w in region_weeks if r == "BG" and y == 2026),
                         list(range(9, 28)))
        for o, p in missing:
            y, w = p.split("W")
            self.assertNotIn((code_of[o], int(y), int(w)), idsr.protected_woreda_weeks())
            self.assertNotIn((code_of[o].split("-")[1], int(y), int(w)), region_weeks)
        for k, v in old.items():
            if (k[2], k[1]) in missing:
                self.assertNotIn(k, new)
            else:
                self.assertEqual(new.get(k), v, k)
        added = [k for k in new if k not in old]
        self.assertTrue(added)
        self.assertTrue(all(new[k] == "0" and de[k[0]].endswith("-C") for k in added))
        self.assertEqual({(r["organisationUnit"], r["period"]) for r in regs}, received)
        with env():
            mod = load(IDSR, "idsr_again")
            self.assertEqual(mod.reporting_manifest(mod.woredas_from_build()),
                             idsr.reporting_manifest(wor))
        marker = json.loads((self.out / "new" / "idsr_marker.json").read_text())
        self.assertEqual(marker["reporting"]["missing"], len(missing))

    def test_4_correction_delta_live_path(self):
        with env():
            se = load(SEED, "seed_cd")
            with_recorder(se)
            Recorder.markers = {"hmis": {"scenario": None, "synth_version": 2},
                                "idsr": {"scenario": None, "synth_version": 2}}
            rc, log = run_main(se, ["--correction-delta", "--base", "http://offline"])
        self.assertEqual(rc, 0, log)
        calls = Recorder.calls
        writes = [c for c in calls if c[0] in ("POST", "PUT")]
        kinds = []
        for c in writes:
            if not kinds or kinds[-1] != c[1]:
                kinds.append(c[1])
        self.assertEqual(kinds, [
            "/api/dataValueSets CREATE_AND_UPDATE",       # HMIS percentages
            "/api/metadata",                              # zeroIsSignificant on IDSR cases
            "/api/dataValueSets CREATE_AND_UPDATE",       # IDSR explicit zeros
            "/api/dataValueSets DELETE",                  # missing reports
            "/api/completeDataSetRegistrations CREATE_AND_UPDATE",
            "/api/dataStore/nhdw-synth/hmis", "/api/dataStore/nhdw-synth/idsr",
        ])
        meta = [c for c in writes if c[1] == "/api/metadata"][0][2]["dataElements"]
        self.assertEqual(sorted(e["code"] for e in meta if e.get("zeroIsSignificant")),
                         sorted(e["code"] for e in meta if e["code"].endswith("-C")))
        self.assertEqual(len(meta), 20)
        old_h = read_values(self.out / "legacy" / "hmis_datavalues.csv")
        new_h = read_values(self.out / "new" / "hmis_datavalues.csv")
        old_i = read_values(self.out / "legacy" / "idsr_datavalues.csv")
        new_i = read_values(self.out / "new" / "idsr_datavalues.csv")
        # Applying what was sent to the earlier output gives this generator's output.
        state_h, state_i = dict(old_h), dict(old_i)
        first_meta = next(i for i, c in enumerate(writes) if c[1] == "/api/metadata")
        for i, c in enumerate(writes):
            if c[1] == "/api/dataValueSets CREATE_AND_UPDATE":
                target = state_h if i < first_meta else state_i
                for v in c[2]:
                    target[(v["dataElement"], v["period"], v["orgUnit"])] = v["value"]
            elif c[1] == "/api/dataValueSets DELETE":
                for v in c[2]:
                    del state_i[(v["dataElement"], v["period"], v["orgUnit"])]
        self.assertNotEqual(old_h, new_h)
        self.assertEqual(state_h, new_h)
        self.assertEqual(state_i, new_i)
        regs = sum(c[3] for c in writes if c[1].startswith("/api/completeDataSetRegistrations"))
        with open(self.out / "new" / "idsr_registrations.csv") as f:
            self.assertEqual(regs, sum(1 for _ in f) - 1)

    def test_4b_correction_delta_refuses_other_scenario(self):
        with env():
            se = load(SEED, "seed_cd_refuse")
            with_recorder(se)
            Recorder.markers = {"hmis": {"scenario": "bg-malaria-2026"}, "idsr": {"scenario": "bg-malaria-2026"}}
            rc, _ = run_main(se, ["--correction-delta", "--base", "http://offline"])
        self.assertIn("set NHDW_SCENARIO to match", str(rc))
        self.assertFalse([c for c in Recorder.calls if c[0] in ("POST", "PUT")])

    def test_4c_correction_delta_skips_when_applied(self):
        with env():
            se = load(SEED, "seed_cd_skip")
            with_recorder(se)
            Recorder.markers = {"hmis": {"scenario": None, "synth_version": 3, "pct_model": "bounded"},
                                "idsr": {"scenario": None, "synth_version": 3, "reporting": {}}}
            rc, log = run_main(se, ["--correction-delta", "--base", "http://offline"])
        self.assertEqual(rc, 0)
        self.assertIn("already applied", log)
        self.assertFalse([c for c in Recorder.calls if c[0] in ("POST", "PUT")])

    def test_5_scenario_delta_refuses_before_corrections(self):
        with env(NHDW_SCENARIO="bg-malaria-2026"):
            se = load(SEED, "seed_sd_guard")
            with_recorder(se)
            Recorder.markers = {"hmis": {"scenario": "bg-malaria-2026", "synth_version": 2},
                                "idsr": {"scenario": "bg-malaria-2026", "synth_version": 2}}
            rc, _ = run_main(se, ["--scenario-delta", "--base", "http://offline"])
        self.assertIn("Run --correction-delta first", str(rc))
        self.assertFalse([c for c in Recorder.calls if c[0] in ("POST", "PUT")])

    def test_6_org_unit_names(self):
        with env():
            se = load(SEED, "seed_ou")
        L = se.load_json
        units, _, _ = se.build_orgunits(L("regions.json"), L("zones.json"), L("woredas.json"),
                                        L("facilities.json"))
        target = next(u for u in units if u["code"] == "WOR-BG-222259")

        class OURecorder(Recorder):
            live: dict = {}
            sent: list = []

            def get(self, path, **params):
                Recorder.calls.append(("GET", path, None, 0))
                rows = list(OURecorder.live.values())
                if params.get("filter", "").startswith("id:in:["):
                    ids = params["filter"][len("id:in:["):-1].split(",")
                    rows = [OURecorder.live[i] for i in ids if i in OURecorder.live]
                return {"organisationUnits": [dict(r) for r in rows]}

            def post(self, path, body, **params):
                OURecorder.sent.append((path, body, params))
                Recorder.calls.append(("POST", path, body, 0))
                return {"status": "OK", "response": {"status": "OK", "stats": {"updated": 1}}}

        def live_copy():
            out = {}
            for u in units:
                o = {"id": u["id"], "code": u["code"], "name": u["name"], "shortName": u["shortName"],
                     "level": 4 if u["code"].startswith("WOR-") else 5, "openingDate": "2026-07-11",
                     "description": "kept as held"}
                if "parent" in u:
                    o["parent"] = {"id": u["parent"]["id"]}
                out[u["id"]] = o
            out[target["id"]]["name"] = out[target["id"]]["shortName"] = "undulu Woreda"
            return out

        se.Dhis2 = OURecorder
        # dry run: reads, writes the list, sends nothing
        OURecorder.live, OURecorder.sent, Recorder.calls = live_copy(), [], []
        rc, log = run_main(se, ["--org-unit-names", "--dry-run", str(self.out / "ou"),
                                "--base", "http://offline"])
        self.assertEqual(rc, 0, log)
        self.assertEqual(OURecorder.sent, [])
        with open(self.out / "ou" / "org_unit_names.csv") as f:
            rows = list(csv.DictReader(f))
        self.assertEqual([(r["code"], r["old_name"], r["new_name"]) for r in rows],
                         [("WOR-BG-222259", "undulu Woreda", target["name"])])
        # live: one atomic UPDATE of that unit, only name and shortName changed
        OURecorder.live, OURecorder.sent, Recorder.calls = live_copy(), [], []
        rc, log = run_main(se, ["--org-unit-names", "--base", "http://offline"])
        self.assertEqual(rc, 0, log)
        self.assertEqual(len(OURecorder.sent), 1)
        path, body, params = OURecorder.sent[0]
        self.assertEqual(path, "/api/metadata")
        self.assertEqual((params.get("importStrategy"), params.get("atomicMode")), ("UPDATE", "ALL"))
        (sent,) = body["organisationUnits"]
        held = OURecorder.live[target["id"]]
        self.assertEqual({k for k in sent if sent[k] != held.get(k)}, {"name", "shortName"})
        self.assertEqual((sent["name"], sent["openingDate"], sent["description"]),
                         (target["name"], "2026-07-11", "kept as held"))
        self.assertIn("pushed 1 org units:", log)
        # a second run finds nothing to rename
        OURecorder.live[target["id"]].update(name=target["name"], shortName=target["shortName"])
        OURecorder.sent = []
        rc, log = run_main(se, ["--org-unit-names", "--base", "http://offline"])
        self.assertEqual((rc, OURecorder.sent), (0, []))
        self.assertIn("already match", log)
        # a unit missing in DHIS2: refused, nothing sent
        OURecorder.live = live_copy()
        del OURecorder.live[target["id"]]
        rc, _ = run_main(se, ["--org-unit-names", "--base", "http://offline"])
        self.assertIn("needs a full seed", str(rc))
        self.assertEqual(OURecorder.sent, [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
