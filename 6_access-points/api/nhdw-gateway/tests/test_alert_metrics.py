#!/usr/bin/env python3
# ─────────────────────────────────────────────────────────────────────────
# Unit test — generalized alert metric registry (app/alert_metrics.py).
#
# The other tests in this directory are live-cluster E2E bash scripts. The
# alert matcher + rule validation are PURE functions (no DB / no Trino), so
# they get a fast, dependency-free unit test that pins the three behaviours the
# generalization MUST keep true:
#
#   (a) a supply stockout_rate subscription FIRES when the region's rate breaks
#       its threshold (and does NOT fire below it);
#   (b) an existing DISEASE subscription (legacy trigger_spec, no `scope` key)
#       still fires and produces the ORIGINAL notification message + slots;
#   (c) an invalid/unknown metric (and an out-of-bounds threshold / unknown
#       scope dim / invalid scope value) is REJECTED by validate_rule.
#
# Runs standalone with the system python (no pydantic/pytest needed):
#     python3 tests/test_alert_metrics.py
# and is also collected by pytest if available. alert_metrics imports only the
# stdlib at import time (trino_client/fetchers are lazy, inside the signal
# resolvers, which this test does not call — it fabricates Signals directly).
# ─────────────────────────────────────────────────────────────────────────
import os
import sys

# Make `app` importable whether run from the repo root, the gateway dir, or here.
_GW = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _GW not in sys.path:
    sys.path.insert(0, _GW)

from app import alert_metrics as am  # noqa: E402

Signal = am.Signal


def _supply_signal(rate_by_region):
    return Signal(cells={(r,): (v, 202607) for r, v in rate_by_region.items()},
                  present={"region": set(rate_by_region)})


def _disease_signal(prob_by_cell):
    cells = {k: (v, 202631) for k, v in prob_by_cell.items()}
    present = {"disease": {k[0] for k in cells}, "geography": {k[1] for k in cells}}
    return Signal(cells=cells, present=present)


# ── (a) supply stockout_rate fires on breach, not below ──────────────────────
def test_supply_stockout_fires_on_breach():
    sig = {"stockout_rate": _supply_signal({"OR": 0.24, "AM": 0.05})}
    spec = {"metric": "stockout_rate", "scope": {"region": "OR"},
            "op": ">=", "threshold": 0.2, "cadence": "realtime"}
    hits = am.match_subscription(spec, sig)
    assert len(hits) == 1, hits
    h = hits[0]
    # single scope dim ⇒ the disease notif slot MUST be non-null (metric key)
    # or the (sub,disease,geo,period) dedup index would let duplicates through.
    assert h["disease_slot"] == "stockout_rate"
    assert h["geography_slot"] == "OR"
    assert h["metric"] == "stockout_rate"
    assert abs(h["value"] - 0.24) < 1e-9
    assert "Oromia" in h["message"] and "24%" in h["message"]
    print("ok  (a) supply stockout fires on breach")


def test_supply_stockout_no_fire_below_threshold():
    sig = {"stockout_rate": _supply_signal({"OR": 0.24})}
    spec = {"metric": "stockout_rate", "scope": {"region": "OR"},
            "op": ">=", "threshold": 0.30}
    assert am.match_subscription(spec, sig) == []
    print("ok  (a) supply stockout stays quiet below threshold")


def test_months_of_supply_less_than_fires():
    sig = {"months_of_supply": Signal(
        cells={("ORS sachet", "OR"): (0.4, 202607)},
        present={"commodity": {"ORS sachet"}, "region": {"OR"}})}
    spec = {"metric": "months_of_supply",
            "scope": {"commodity": "ORS sachet", "region": "OR"},
            "op": "<", "threshold": 1.0}
    hits = am.match_subscription(spec, sig)
    assert len(hits) == 1, hits
    assert hits[0]["disease_slot"] == "ORS sachet"
    assert hits[0]["geography_slot"] == "OR"
    assert "months of supply" in hits[0]["message"]
    print("ok  (a) months-of-supply '<' comparator fires")


# ── (b) legacy disease subscription still fires, message unchanged ───────────
def test_disease_legacy_spec_still_fires():
    sig = {"alarm_probability": _disease_signal({("CHOL", "OR"): 0.72})}
    # NOTE: legacy shape — disease/geography at top level, NO `scope` key.
    spec = {"metric": "alarm_probability", "disease": "cholera",
            "geography": "OR", "op": ">=", "threshold": 0.6}
    hits = am.match_subscription(spec, sig)
    assert len(hits) == 1, hits
    h = hits[0]
    assert h["disease_slot"] == "CHOL" and h["geography_slot"] == "OR"
    assert h["message"] == ("Cholera (AWD) alarm probability reached 72% in "
                            "Oromia (threshold >= 60%), forecast week 2026-W31.")
    print("ok  (b) legacy disease subscription fires with original message")


def test_disease_all_fan_out():
    sig = {"alarm_probability": _disease_signal(
        {("CHOL", "OR"): 0.72, ("MAL", "AM"): 0.80, ("MEA", "OR"): 0.30})}
    spec = {"metric": "alarm_probability", "disease": "all",
            "geography": "all", "op": ">=", "threshold": 0.6}
    hits = am.match_subscription(spec, sig)
    cells = {(h["disease_slot"], h["geography_slot"]) for h in hits}
    assert cells == {("CHOL", "OR"), ("MAL", "AM")}, cells  # MEA 0.30 excluded
    print("ok  (b) 'all' disease/geography fans out to every breaching cell")


# ── (c) invalid rules are rejected by validate_rule ──────────────────────────
def _rejects(label, **kw):
    try:
        am.validate_rule(kw["metric"], kw.get("scope"), kw.get("op"),
                         kw["threshold"])
    except ValueError:
        print(f"ok  (c) rejected: {label}")
        return
    raise AssertionError(f"expected ValueError for {label}")


def test_invalid_rules_rejected():
    _rejects("unknown metric", metric="bogus_metric", threshold=0.5)
    _rejects("probability threshold > 1",
             metric="alarm_probability", threshold=1.5)
    _rejects("rate threshold < 0", metric="stockout_rate", threshold=-0.1)
    _rejects("unknown scope dim",
             metric="stockout_rate", scope={"nope": "x"}, threshold=0.2)
    _rejects("invalid region value",
             metric="stockout_rate", scope={"region": "ZZ"}, threshold=0.2)


def test_valid_rule_canonicalizes_scope():
    metric, scope, op, thr = am.validate_rule(
        "stockout_rate", {"region": "OR"}, None, 0.2)
    assert metric == "stockout_rate"
    assert scope == {"region": "OR"}          # dims defaulted/kept
    assert op == ">="                          # default op applied
    assert thr == 0.2
    # months_of_supply count threshold has no upper bound → a big floor is OK.
    _m, _s, _o, _t = am.validate_rule("months_of_supply", {}, "<", 6)
    assert _s == {"commodity": "all", "region": "all"} and _t == 6.0
    print("ok  (c) valid rule canonicalizes scope + applies default op")


def test_catalogue_shape():
    cat = {m["key"]: m for m in am.catalogue()}
    assert {"alarm_probability", "stockout_rate", "months_of_supply"} <= set(cat)
    sr = cat["stockout_rate"]
    assert sr["threshold"]["display"] == "percent"
    assert [d["key"] for d in sr["scope_dims"]] == ["region"]
    assert cat["months_of_supply"]["threshold"]["max"] is None
    print("ok  catalogue exposes every metric with scope + threshold metadata")


def _main():
    fns = [v for k, v in sorted(globals().items())
           if k.startswith("test_") and callable(v)]
    for fn in fns:
        fn()
    print(f"\nall {len(fns)} alert-metric checks passed")


if __name__ == "__main__":
    _main()
