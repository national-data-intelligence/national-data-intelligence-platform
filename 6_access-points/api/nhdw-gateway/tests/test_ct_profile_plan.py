"""The CT route serves a profile's own plan (ct-plan.json) behind the same OPA gate,
masking and region scope as the mart path. Run: pytest tests/test_ct_profile_plan.py"""
from __future__ import annotations

import asyncio
import json
import os
import types
from pathlib import Path

import pytest

from app.routes import ct, profile

ET_BBOX = (32.9, 3.3, 48.0, 15.0)
PLAN = {
    "regions": [{"name": "Oromia"}, {"name": "Tigray"}],
    "regionNames": ["Oromia", "Tigray"],
    "periods": [{"id": "2025-M11", "label": "November 2025"}],
    "currentPeriod": "2025-M11",
    "commodities": [{"key": "c1"}],
    "warehouses": [{"id": "w-ada", "name": "EPSS Adama Hub", "lat": 8.54, "lng": 39.27},
                   {"id": "w-mek", "name": "EPSS Mekelle Hub", "lat": 13.49, "lng": 39.47}],
    "nodes": [{"id": "n1", "name": "Adama Hospital", "region": "Oromia", "regionId": "OR", "lat": 8.55, "lng": 39.28},
              {"id": "n2", "name": "Ayder Hospital", "region": "Tigray", "regionId": "TI", "lat": 13.50, "lng": 39.48}],
    "kpis": [{"regionId": "OR", "kpi": "osa_s8", "category": "c1", "month": "2026-06", "numerator": 8, "denominator": 10, "target": 90},
             {"regionId": "TI", "kpi": "osa_s8", "category": "c1", "month": "2026-06", "numerator": 6, "denominator": 10, "target": 90}],
    "movements": [{"id": "m1", "period": "2025-M11", "fromId": "w-ada", "toId": "n1", "planned": True, "priority": 5, "units": 10},
                  {"id": "m2", "period": "2025-M11", "fromId": "w-mek", "toId": "n2", "planned": True, "priority": 9, "units": 10}],
    "vehicleRuns": [{"id": "r1", "originHubId": "w-ada", "stops": [{"nodeId": "n1", "seq": 1}],
                     "path": [[39.27, 8.54], [39.28, 8.55], [39.27, 8.54]]},
                    {"id": "r2", "originHubId": "w-mek", "stops": [{"nodeId": "n2", "seq": 1}],
                     "path": [[39.47, 13.49], [39.48, 13.50], [39.47, 13.49]]}],
    "selectedId": "m2", "periodStats": [], "summary": {"period": "2025-M11"}, "baseline": {},
}
REFERENCE = {"regions": [{"code": "OR", "id": "ET-OR", "name": "Oromia Region", "geo_name": "Oromia"},
                         {"code": "TI", "id": "ET-TI", "name": "Tigray Region", "geo_name": "Tigray"}]}


class _Pool:
    def acquire(self):
        pool = self
        class _Ctx:
            async def __aenter__(self_inner): return pool
            async def __aexit__(self_inner, *a): return False
        return _Ctx()


@pytest.fixture
def env(tmp_path, monkeypatch):
    d = tmp_path / "et-v3"
    d.mkdir()
    (d / "ct-plan.json").write_text(json.dumps(PLAN))
    (d / "reference.json").write_text(json.dumps(REFERENCE))
    monkeypatch.setattr(profile, "PROFILE_DIR", tmp_path)
    monkeypatch.setattr(profile, "active_key", lambda: "et-v3")
    ct._profile_plan_cache.clear()
    logged = []

    async def ensure_pool(): return _Pool()
    async def log_gateway_query(**kw): logged.append(kw)
    async def scope(_c, _u): return {}
    async def cols(_s, _t): return {}
    monkeypatch.setattr(ct.ops_db, "ensure_pool", ensure_pool)
    monkeypatch.setattr(ct.ops_db, "log_gateway_query", log_gateway_query)
    monkeypatch.setattr(ct.permissions, "effective_user_scope", scope)
    monkeypatch.setattr(ct.mart_attrs, "columns_for_mart", cols)
    monkeypatch.setattr(ct, "_decide_gate", lambda u: types.SimpleNamespace(allow=True))

    async def no_trino(*a, **k): raise AssertionError("profile plan must not query the marts")
    monkeypatch.setattr(ct.trino_client, "query", no_trino)
    return logged


def _decision(allow=True, geo=None, masked=None):
    async def decide(*a, **k):
        return types.SimpleNamespace(allow=allow, reason="test", masked_columns=masked or [],
                                     row_filter={"geography": geo} if geo else {})
    return decide


def _run(monkeypatch, **dec):
    monkeypatch.setattr(ct.opa, "decide", _decision(**dec))
    return asyncio.run(ct.ct_plan(period=None, user=types.SimpleNamespace(username="t")))


def test_serves_profile_plan_without_marts(env, monkeypatch):
    out = _run(monkeypatch)
    assert {n["id"] for n in out["nodes"]} == {"n1", "n2"}
    assert out["canDecide"] is False and len(out["kpis"]) == 2
    assert out["selectedId"] == "m2"
    assert env and env[-1]["mart_scope"] == ["profile:et-v3/ct-plan.json"]
    for r in out["vehicleRuns"]:
        for lng, lat in r["path"]:
            assert ET_BBOX[0] <= lng <= ET_BBOX[2] and ET_BBOX[1] <= lat <= ET_BBOX[3]


def test_region_scope_filters_everything(env, monkeypatch):
    out = _run(monkeypatch, geo=["OR"])
    assert [n["id"] for n in out["nodes"]] == ["n1"]
    assert [m["id"] for m in out["movements"]] == ["m1"]
    assert [w["id"] for w in out["warehouses"]] == ["w-ada"]
    assert [r["id"] for r in out["vehicleRuns"]] == ["r1"] and out["vehicleRuns"][0]["path"] is None
    assert out["selectedId"] == "m1" and out["regionNames"] == ["Oromia"]
    assert [k["regionId"] for k in out["kpis"]] == ["OR"]


def test_unknown_scope_fails_closed(env, monkeypatch):
    out = _run(monkeypatch, geo=["NOPE"])
    assert out["nodes"] == [] and out["movements"] == [] and out["vehicleRuns"] == []
    assert out["kpis"] == []


def test_denied_caller_gets_403(env, monkeypatch):
    with pytest.raises(ct.HTTPException) as e:
        _run(monkeypatch, allow=False)
    assert e.value.status_code == 403


def test_masked_coordinates_drop_exact_paths(env, monkeypatch):
    seen = {}
    def fake_mask(rows, colclass, masked):
        seen["masked"] = masked
        return [{**r, "lat": round(r["lat"], 1), "lng": round(r["lng"], 1)} for r in rows], {}
    monkeypatch.setattr(ct.masking, "apply_masking", fake_mask)
    out = _run(monkeypatch, masked=["lat", "lng"])
    assert seen["masked"] == ["lat", "lng"]
    assert all(r["path"] is None for r in out["vehicleRuns"])
    assert all(round(n["lat"], 1) == n["lat"] for n in out["nodes"])


def test_no_profile_plan_uses_marts(env, monkeypatch, tmp_path):
    (tmp_path / "et-v3" / "ct-plan.json").unlink()
    ct._profile_plan_cache.clear()
    # Falls through to the mart path; the stub refuses, and the route reports it as a 500.
    with pytest.raises(ct.HTTPException) as e:
        _run(monkeypatch)
    assert e.value.status_code == 500 and "must not query the marts" in e.value.detail
