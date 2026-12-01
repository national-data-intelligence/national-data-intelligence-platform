#!/usr/bin/env python3
"""Regression tests: the gateway fails CLOSED when it cannot apply a scope.

OPA returns the caller's data scope as the row_filter obligation. A widget,
report or export that has no column for one of those dimensions must refuse
the request (403) instead of returning unscoped rows, unless the widget holds
a reviewed exemption (fetchers.SCOPE_EXEMPT) or its SQL is locked to a value
inside the scope (fetchers.SCOPE_FIXED).

  1. every registered fetcher x every scope dimension: the scope literal
     reaches the SQL, or the request is refused, or the widget is exempt
  2. the widget data route refuses ov-benchmarks to a programme-scoped
     caller and still serves it to an unscoped caller; dz-signal-chart
     (programme_id) and the exempt ov-source-pulse are served to the
     programme-scoped caller; rm-hero / rm-statboard (region support since
     the Resource page step) are served to a region-scoped caller with the
     region in the SQL
  3. the dashboard spec leaves refused widgets out for the scoped caller only
  4. reports and exports refuse a mart with no column for the caller's scope
     and still serve unscoped callers and marts that carry the column

No database, Trino or OPA: those calls are replaced by in-process stand-ins.
OPA's row_filter is simulated from opa.context_scope exactly as common.rego's
scope_row_filter builds it (every non-empty context dimension).

Run:  python3 tests/test_scope_fail_closed.py   (from the gateway root)
"""
from __future__ import annotations

import asyncio
import os
import sys
from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import Any

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fastapi import HTTPException                  # noqa: E402
from starlette.requests import Request            # noqa: E402

from app import (fetchers, mart_attrs, minio_client, ops_db, opa,  # noqa: E402
                 permissions, trino_client)
from app.auth import UserCtx                      # noqa: E402
from app.dimensions import DIMENSIONS, SCOPE_REFUSAL_MESSAGE_MART  # noqa: E402
from app.routes import exports as exports_route   # noqa: E402
from app.routes import permissions as perm_route  # noqa: E402
from app.routes import reports as reports_route   # noqa: E402

FAILS: list[str] = []


def check(name: str, cond: bool, detail: str = "") -> None:
    print(("  ok   " if cond else "  FAIL ") + name + (f"  [{detail}]" if detail and not cond else ""))
    if not cond:
        FAILS.append(name)


# Stand-ins
SQL_SEEN: list[str] = []


async def _fake_query(sql: str, *a, **k) -> dict[str, Any]:
    SQL_SEEN.append(sql)
    return {"columns": [], "rows": [], "row_count": 0}


class _Conn:
    """Answers the few ops-store reads the code under test makes."""

    def __init__(self, widget_rows=None, template=None):
        self.widget_rows = widget_rows or []
        self.template = template

    async def fetch(self, sql: str, *args):
        if "ops_perm.role_widget" in sql:
            return self.widget_rows
        if "FROM ops_perm.page" in sql:
            return [{"id": "internal-bi/test", "title": "Test", "ordering": 1}]
        return []

    async def fetchrow(self, sql: str, *args):
        if "ops_perm.dashboard" in sql:
            return {"id": "internal-bi", "title": "BI", "description": ""}
        if "report_template" in sql:
            return self.template
        return None


class _Pool:
    def __init__(self, conn: _Conn):
        self.conn = conn

    @asynccontextmanager
    async def _acq(self):
        yield self.conn

    def acquire(self):
        return self._acq()


def _user(name: str, role: str) -> UserCtx:
    return UserCtx(kc_sub="00000000-0000-4000-a000-000000000001", username=name,
                   realm="nhdw", primary_role=role, roles=[role])


OROMIA = ("R-RHB-OROMIA", {"geography": {"OR"}})
HIV = ("R-PD-HIV", {"programme": {"HIV"}})
NATIONAL = ("R-DEC", {})


def _install(scope: dict[str, set[str]], conn: _Conn | None = None) -> None:
    """Point the gateway's external calls at the stand-ins for one caller."""
    pool = _Pool(conn or _Conn())

    async def ensure_pool():
        return pool

    async def effective_user_scope(_c, _u):
        return {k: set(v) for k, v in scope.items()}

    async def decide(user, *, action, resource, attributes=None, scope=None, columns=None):
        ctx = opa.context_scope(user, scope)
        rf = {d: v for d, v in ctx.items() if v}
        return opa.Decision(allow=True, reason="test", row_filter=rf,
                            obligations={"row_filter": rf})

    async def check_widget_access(*a, **k):
        return SimpleNamespace(permitted=True, reason="", allowed_filter_values={})

    async def columns_for_mart(*a, **k):
        return {}

    async def _noop(*a, **k):
        return None

    ops_db.ensure_pool = ensure_pool
    ops_db.log_policy_decision = _noop
    ops_db.log_gateway_query = _noop
    ops_db.log_data_event = _noop
    ops_db.finalize_export = _noop
    permissions.effective_user_scope = effective_user_scope
    permissions.check_widget_access = check_widget_access
    mart_attrs.columns_for_mart = columns_for_mart
    opa.decide = decide
    trino_client.query = _fake_query


def _request(query: str) -> Request:
    return Request({"type": "http", "method": "GET", "path": "/", "headers": [],
                    "query_string": query.encode()})


# 1. every fetcher x every scope dimension
# Literals that appear in no fetcher's SQL, so finding one proves the scope
# reached the query.
_PROBE = {"geography": "ZQGEO", "programme": "ZQPROG", "facility": "ZQFAC"}


async def _sql_for(fx: fetchers.Fetcher, row_filter: dict[str, Any]) -> str:
    SQL_SEEN.clear()
    await fx.fetch({}, row_filter)
    return "\n".join(SQL_SEEN)


async def test_every_fetcher() -> None:
    print("1. every fetcher x every scope dimension")
    trino_client.query = _fake_query
    for wid, fx in sorted(fetchers.FETCHERS.items()):
        for dim in DIMENSIONS:
            lit = _PROBE[dim]
            rf = {dim: [lit]}
            gaps = fetchers.unapplied_scope(wid, rf)
            if dim in gaps:
                try:
                    fetchers.require_scope_applied(wid, rf)
                    check(f"{wid}/{dim}: refused", False, "no exception")
                except fetchers.ScopeNotApplicable:
                    pass
                continue
            if dim in fetchers.SCOPE_EXEMPT.get(wid, {}):
                continue
            sql = await _sql_for(fx, rf)
            check(f"{wid}/{dim}: scope literal reaches the SQL", f"'{lit}'" in sql)
    # fixed-value widgets: served only when the fixed value is in scope
    for wid, dims in fetchers.SCOPE_FIXED.items():
        for dim, val in dims.items():
            check(f"{wid}/{dim}={val}: in-scope value served",
                  fetchers.unapplied_scope(wid, {dim: [val]}) == [])
            sql = await _sql_for(fetchers.FETCHERS[wid], {dim: [val]})
            check(f"{wid}/{dim}={val}: fixed literal is in the SQL", f"'{val}'" in sql)
            check(f"{wid}/{dim}: other value refused",
                  fetchers.unapplied_scope(wid, {dim: [_PROBE[dim]]}) == [dim])
    # the exemption list only names real widgets and dimensions they lack
    for wid, dims in fetchers.SCOPE_EXEMPT.items():
        fx = fetchers.FETCHERS.get(wid)
        check(f"exemption {wid} names a registered fetcher", fx is not None)
        for dim, reason in dims.items():
            check(f"exemption {wid}/{dim} is a scope dimension", dim in DIMENSIONS)
            check(f"exemption {wid}/{dim} has a reason", bool(reason and reason.strip()))
            if fx is not None:
                check(f"exemption {wid}/{dim} is for a dimension the widget cannot apply",
                      fetchers._scope_column(fx, dim) is None)
    # no scope, no refusal: unscoped callers are never affected
    unscoped_refused = [w for w in fetchers.FETCHERS if fetchers.unapplied_scope(w, {})]
    check("an empty row_filter refuses nothing", unscoped_refused == [], str(unscoped_refused))
    # the confirmed leaks are refused for the matching scope
    for wid, rf in (("ov-benchmarks", {"programme": ["HIV"]}),
                    ("ov-brief", {"geography": ["OR"]}),
                    ("ov-brief", {"programme": ["HIV"]}),
                    ("ov-national-kpis", {"geography": ["OR"]})):
        check(f"{wid} refused for {rf}", fetchers.unapplied_scope(wid, rf) != [])
    # the Resource headline cards now apply the region (no longer refused)
    for wid in ("rm-hero", "rm-statboard", "ov-resource-status"):
        check(f"{wid} applies a region scope", fetchers.unapplied_scope(wid, {"geography": ["OR"]}) == [])


# 2. widget data route
async def _widget(wid: str, caller) -> tuple[int, Any]:
    role, scope = caller
    _install(scope)
    SQL_SEEN.clear()
    try:
        out = await perm_route.widget_data(
            wid, _request("dashboard_id=internal-bi"), dashboard_id="internal-bi",
            page_id=None, user=_user("tester", role))
        return 200, out
    except HTTPException as e:
        return e.status_code, e.detail


async def test_widget_route() -> None:
    print("2. widget data route")
    for wid, caller, label in (("ov-benchmarks", HIV, "programme"),):
        code, detail = await _widget(wid, caller)
        check(f"{wid}: 403 for the {label}-scoped caller", code == 403, f"{code} {detail}")
        check(f"{wid}: refusal names no dimension or mart",
              detail == fetchers.SCOPE_REFUSAL_MESSAGE, str(detail))
        check(f"{wid}: no query ran for the refused caller", SQL_SEEN == [])
        code, out = await _widget(wid, NATIONAL)
        check(f"{wid}: served to the unscoped caller", code == 200 and bool(SQL_SEEN), f"{code}")
    # controls: widgets that do apply the scope keep working for scoped callers
    code, out = await _widget("rm-hotspots", OROMIA)
    check("rm-hotspots: served to the region-scoped caller with the region in the SQL",
          code == 200 and any("'OR'" in s for s in SQL_SEEN))
    for wid in ("rm-hero", "rm-statboard"):
        code, out = await _widget(wid, OROMIA)
        check(f"{wid}: served to the region-scoped caller with the region in the SQL",
              code == 200 and any("'OR'" in s for s in SQL_SEEN))
    code, out = await _widget("rm-hero", HIV)
    check("rm-hero: served to the programme-scoped caller with the programme in the SQL",
          code == 200 and any("'HIV'" in s for s in SQL_SEEN))
    code, out = await _widget("sv-cascade-hiv", HIV)
    check("sv-cascade-hiv: served to the HIV-scoped caller", code == 200)
    code, _ = await _widget("sv-cascade-tb", HIV)
    check("sv-cascade-tb: refused to the HIV-scoped caller", code == 403)
    code, _ = await _widget("ov-trust-mapping", HIV)
    check("ov-trust-mapping: exempt for programme, served", code == 200)
    code, _ = await _widget("dz-signal-chart", HIV)
    check("dz-signal-chart: served to the programme-scoped caller with the programme in the SQL",
          code == 200 and any("'HIV'" in s for s in SQL_SEEN))
    code, _ = await _widget("ov-source-pulse", HIV)
    check("ov-source-pulse: exempt for programme, served", code == 200)
    check("ov-source-pulse: reads report counts only, never the IDSR case column",
          bool(SQL_SEEN) and not any("cases_reported" in s for s in SQL_SEEN))
    code, _ = await _widget("ov-trust-completeness", HIV)
    check("ov-trust-completeness: exempt for programme, served", code == 200)


# 3. dashboard spec
def _row(wid: str) -> dict[str, Any]:
    return {"id": wid, "title": wid, "kind": "card", "placement": "page.section",
            "requires": None, "source": None, "component_type": None, "reacts_to": None,
            "section_id": None, "col_span": 6, "row_span": 1, "pw_ordering": 1}


async def _spec_ids(caller, wids: list[str]) -> tuple[set[str], set[str]]:
    role, scope = caller
    conn = _Conn(widget_rows=[_row(w) for w in wids])
    _install(scope, conn)

    async def ret(v):
        return v

    saved = {n: getattr(permissions, n) for n in (
        "_resolve_role_ids", "_dashboard_accessible", "_load_role_scope",
        "_load_user_scope", "_load_catalog_overrides", "_resolve_widget_filters",
        "_resolve_page_filters", "_role_capabilities", "_role_codes")}
    permissions._resolve_role_ids = lambda *a, **k: ret([1])
    permissions._dashboard_accessible = lambda *a, **k: ret(True)
    permissions._load_role_scope = lambda *a, **k: ret({})
    permissions._load_user_scope = lambda *a, **k: ret({k: set(v) for k, v in scope.items()})
    permissions._load_catalog_overrides = lambda *a, **k: ret({})
    permissions._resolve_widget_filters = lambda *a, **k: ret([])
    permissions._resolve_page_filters = lambda *a, **k: ret([])
    permissions._role_capabilities = lambda *a, **k: ret([])
    permissions._role_codes = lambda *a, **k: ret([role])
    try:
        spec = await permissions.resolve_dashboard("internal-bi", _user("tester", role),
                                                   await ops_db.ensure_pool())
    finally:
        for n, f in saved.items():
            setattr(permissions, n, f)
    dash = {w.id for w in spec.widgets}
    page = {w.id for p in spec.pages for w in p.widgets}
    return dash, page


async def test_spec() -> None:
    print("3. dashboard spec")
    wids = ["rm-hero", "rm-statboard", "rm-hotspots", "dz-signal-chart", "ov-trust-silent", "ov-benchmarks"]
    dash, page = await _spec_ids(OROMIA, wids)
    check("spec (region): scopable widgets kept, rm-hero and rm-statboard included",
          set(wids) <= dash and set(wids) <= page, str(sorted(dash | page)))
    dash, page = await _spec_ids(HIV, wids)
    check("spec (programme): ov-benchmarks left out",
          "ov-benchmarks" not in (dash | page), str(sorted(dash | page)))
    check("spec (programme): rm-hero, rm-statboard, dz-signal-chart and exempt ov-trust-silent kept",
          {"rm-hero", "rm-statboard", "dz-signal-chart", "ov-trust-silent"} <= dash and
          {"rm-hero", "rm-statboard", "dz-signal-chart", "ov-trust-silent"} <= page)
    dash, page = await _spec_ids(NATIONAL, wids)
    check("spec (unscoped): every widget kept", set(wids) == dash == page, str(sorted(dash)))


# 4. reports and exports
# Column sets as information_schema reports them for the seeded report marts.
_MART_COLS = {
    ("bi_supply", "mart_resource_allocation"): ["month_id", "commodity_name", "programme_id", "mos"],
    ("bi_facility", "mart_facility_capacity"): ["facility_id", "region_id", "facility_tier"],
    ("bi_idsr", "mart_idsr_disease_weekly"): ["region_id", "woreda_uid", "programme_id", "new_cases"],
}
FETCH_MART: list[dict[str, Any]] = []


def _install_marts(schema: str, table: str) -> None:
    async def query(sql: str, *a, **k):
        if "information_schema.columns" in sql:
            return {"rows": [{"column_name": c} for c in _MART_COLS[(schema, table)]]}
        return await _fake_query(sql)

    async def lookup(s, t):
        return mart_attrs.MartAttrs(schema=s, table=t, subject="PRD", data_class="DC.STK",
                                    granularity="aggregate", sensitivity="default")

    async def fetch_mart(**kw):
        FETCH_MART.append(kw)
        return {"columns": ["x"], "rows": [], "row_count": 0}

    async def register_export(**kw):
        return "00000000-0000-4000-a000-0000000000e1"

    async def write_export(**kw):
        return "etag", "sha", 0

    async def presign_get(**kw):
        return "https://example.invalid/x"

    trino_client.query = query
    trino_client.fetch_mart = fetch_mart
    mart_attrs.lookup = lookup
    ops_db.register_export = register_export
    minio_client.write_export = write_export
    minio_client.presign_get = presign_get


async def _report(caller, schema: str, table: str) -> tuple[int, Any]:
    role, scope = caller
    template = {"id": "11111111-0000-4000-a000-000000000074", "owner": None, "name": "t",
                "schema_name": schema, "table_name": table, "columns": None,
                "filters": "{}", "order_by": None, "row_limit": 10, "default_format": "csv"}
    _install(scope, _Conn(template=template))
    _install_marts(schema, table)
    FETCH_MART.clear()
    try:
        out = await reports_route.generate_report(
            user=_user("tester", role),
            body=reports_route.GenerateIn(template_id=template["id"], format="csv"))
        return 200, out
    except HTTPException as e:
        return e.status_code, e.detail


async def _export(caller, schema: str, table: str) -> tuple[int, Any]:
    role, scope = caller
    _install(scope)
    _install_marts(schema, table)
    FETCH_MART.clear()
    try:
        out = await exports_route.export_mart(
            schema, table, _request("format=csv"), user=_user("tester", role),
            format="csv", retention_days=30)
        return 200, out
    except HTTPException as e:
        return e.status_code, e.detail


async def test_reports_exports() -> None:
    print("4. reports and exports")
    for name, call in (("report", _report), ("export", _export)):
        code, detail = await call(OROMIA, "bi_supply", "mart_resource_allocation")
        check(f"{name}: national supply mart refused to the region-scoped caller",
              code == 403 and detail == SCOPE_REFUSAL_MESSAGE_MART and FETCH_MART == [],
              f"{code} {detail}")
        code, _ = await call(NATIONAL, "bi_supply", "mart_resource_allocation")
        check(f"{name}: national supply mart served to the unscoped caller",
              code == 200 and len(FETCH_MART) == 1)
        code, _ = await call(HIV, "bi_supply", "mart_resource_allocation")
        where = FETCH_MART[0]["where"] if FETCH_MART else {}
        check(f"{name}: supply mart served to the programme-scoped caller, filtered",
              code == 200 and where.get("programme_id") == ["HIV"], str(where))
        code, _ = await call(HIV, "bi_facility", "mart_facility_capacity")
        check(f"{name}: facility mart (no programme column) refused to the programme-scoped caller",
              code == 403 and FETCH_MART == [])
        code, _ = await call(OROMIA, "bi_idsr", "mart_idsr_disease_weekly")
        where = FETCH_MART[0]["where"] if FETCH_MART else {}
        check(f"{name}: IDSR mart served to the region-scoped caller, filtered",
              code == 200 and where.get("region_id") == ["OR"], str(where))


async def main() -> int:
    await test_every_fetcher()
    await test_widget_route()
    await test_spec()
    await test_reports_exports()
    print("PASS" if not FAILS else f"FAIL: {len(FAILS)} check(s)")
    return 0 if not FAILS else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
