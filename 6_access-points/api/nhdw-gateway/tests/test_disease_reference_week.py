#!/usr/bin/env python3
"""Regression tests: Overview and Disease fetchers anchor on the last complete
week and honour the filters they advertise.

  1. every IDSR-reading Overview and Disease fetcher anchors on
     bi_idsr.mart_idsr_reference_week (never max(week_start) of the feed,
     which is the partial week that runs past the reporting period)
  2. period windows end at the anchor week and have the stated length; the
     comparison window has the same length and ends just before it
  3. dz-woreda-table, dz-region-map, dz-outbreaks-table and dz-kpi-strip apply
     the period (supports.period) and the generated SQL changes with it;
     dz-climate-corr declares period unsupported (fixed analysis weeks)
  4. dz-signal-chart applies the programme (programme_id) and returns
     threshold_k and is_partial_week
  5. dz-kpi-strip's reporting tile is narrowed by region only, never by programme
  6. ov-source-pulse leaves the eLMIS history archive off, reads freshness from
     mart_source_health and never reads the IDSR case column
  7. ov-trust-silent counts facilities without a linked HCMIS record
  8. ov-disease-snapshot and ov-act-first-woredas return the partial week apart
  9. a region or programme filter never lands between a table and its alias
     (every registered fetcher; ov-act-first-woredas failed under a region)

No database or Trino: the SQL is captured from an in-process stand-in.

Run:  python3 tests/test_disease_reference_week.py   (from the gateway root)
"""
from __future__ import annotations

import asyncio
import os
import sys
import re
from typing import Any

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from app import fetchers, trino_client  # noqa: E402

FAILS: list[str] = []
SQL_SEEN: list[str] = []


def check(name: str, cond: bool, detail: str = "") -> None:
    print(("  ok   " if cond else "  FAIL ") + name + (f"  [{detail}]" if detail and not cond else ""))
    if not cond:
        FAILS.append(name)


async def _fake_query(sql: str, *a, **k) -> dict[str, Any]:
    SQL_SEEN.append(sql)
    return {"columns": [], "rows": [], "row_count": 0}


async def sql_for(wid: str, params: dict[str, str] | None = None,
                  ui: dict[str, str] | None = None) -> str:
    SQL_SEEN.clear()
    rf = fetchers.merge_ui_filters({}, ui or {})
    await fetchers.FETCHERS[wid].fetch(params or {}, rf)
    return "\n".join(SQL_SEEN)


REF = "bi_idsr.mart_idsr_reference_week"
FEED_MAX = "max(week_start) FROM bi_idsr.mart_idsr_disease_weekly"
ANCHORED = ("dz-kpi-strip", "dz-outbreaks-table", "dz-woreda-table", "dz-region-map",
            "dz-signal-chart", "ov-brief", "ov-disease-snapshot", "ov-trust-completeness",
            "ov-act-first-woredas", "ov-source-pulse")


async def main() -> None:
    trino_client.query = _fake_query

    print("1. anchored on the reference week")
    for wid in ANCHORED:
        sql = await sql_for(wid)
        check(f"{wid}: reads the reference week", REF in sql)
        check(f"{wid}: no feed-max latest week", FEED_MAX not in sql)
    sql = await sql_for("dz-region-map", {"woreda": "1"}, {"geography": "BG"})
    check("dz-region-map woreda shape: reads the reference week", REF in sql)
    sql = await sql_for("dz-region-map", {"spark": "1"}, {"geography": "BG"})
    check("dz-region-map spark: ends at the anchor week", "week_start <= (SELECT anchor_week_start" in sql)

    print("2. period windows")
    a = "(SELECT anchor_week_start FROM bi_idsr.mart_idsr_reference_week)"
    check("default window: 4 weeks ending at the anchor",
          fetchers._anchor_window_start(None) == f"date_add('day', -7 * 3, {a})")
    check("last_12wk: 12 weeks", fetchers._anchor_window_start("last_12wk") == f"date_add('day', -7 * 11, {a})")
    check("last_6mo: 26 weeks", "-7 * 25" in fetchers._anchor_window_start("last_6mo"))
    check("ytd: from the first Monday of the anchor year",
          "date_trunc('year'" in fetchers._anchor_window_start("ytd"))
    try:
        fetchers._anchor_window_start("last_99wk")
        check("unknown period refused", False)
    except ValueError:
        check("unknown period refused", True)
    prior = fetchers._prior_window_start("S")
    check("prior window: same length, ends before the window",
          prior == f"date_add('day', -(date_diff('day', S, {a}) + 7), S)")

    print("3. period support")
    for wid in ("dz-woreda-table", "dz-region-map", "dz-outbreaks-table", "dz-kpi-strip", "dz-signal-chart"):
        check(f"{wid}: supports.period", fetchers.widget_supports(wid)["period"] is True)
        base = await sql_for(wid, {"model": "ears"} if wid in ("dz-region-map", "dz-signal-chart") else {})
        wins = await sql_for(wid, {"model": "ears"} if wid in ("dz-region-map", "dz-signal-chart") else {},
                             {"period": "last_12wk"})
        check(f"{wid}: the period changes the SQL", base != wins)
    sql = await sql_for("dz-woreda-table", ui={"period": "last_12wk"})
    check("dz-woreda-table: 12-week window and its prior window", "-7 * 11" in sql and "AS prior_start" in sql)
    check("dz-climate-corr: period unsupported (fixed analysis weeks)",
          fetchers.widget_supports("dz-climate-corr")["period"] is False)
    check("dz-climate-corr: reads the correlation mart",
          fetchers.FETCHERS["dz-climate-corr"].table == "mart_idsr_climate_correlation")

    print("4. signal chart")
    check("dz-signal-chart: supports.programme", fetchers.widget_supports("dz-signal-chart")["programme"] is True)
    sql = await sql_for("dz-signal-chart", {"model": "ears"}, {"programme": "MALARIA"})
    check("dz-signal-chart: programme reaches the SQL", "\"programme_id\" IN ('MALARIA')" in sql)
    check("dz-signal-chart: threshold_k and is_partial_week returned",
          "AS threshold_k" in sql and "AS is_partial_week" in sql)

    print("5. reporting tile ignores the programme")
    sql = await sql_for("dz-kpi-strip", ui={"geography": "BG", "programme": "MALARIA"})
    rep = sql[sql.index("FROM bi_idsr.mart_idsr_reporting_completeness"):]
    rep = rep[:rep.index(")")]
    check("dz-kpi-strip: reporting narrowed by region", "'BG'" in rep)
    check("dz-kpi-strip: reporting not narrowed by programme", "MALARIA" not in rep)

    print("6. source strip")
    sql = await sql_for("ov-source-pulse")
    check("ov-source-pulse: eLMIS history and mBrana left off", "source NOT IN ('eLMIS-hist', 'mBrana')" in sql)
    check("ov-source-pulse: freshness from mart_source_health", "mart_source_health" in sql)
    check("ov-source-pulse: never reads the IDSR case column", "cases_reported" not in sql)
    check("ov-source-pulse: exempt for programme only", set(fetchers.SCOPE_EXEMPT["ov-source-pulse"]) == {"programme"})

    print("7. facilities without a linked HCMIS record")
    sql = await sql_for("ov-trust-silent")
    check("ov-trust-silent: counts hcmis_record_linked", "hcmis_record_linked" in sql and "reporting_status" not in sql)

    print("8. partial week apart")
    for wid in ("ov-disease-snapshot", "ov-act-first-woredas", "ov-brief", "dz-kpi-strip"):
        sql = await sql_for(wid, {"model": "ears"} if wid == "ov-disease-snapshot" else {})
        check(f"{wid}: returns the partial week's count", "cases_partial_week" in sql)

    print("9. scope filters keep the SQL valid")
    keywords = {"AND", "OR", "GROUP", "ORDER", "UNION", "LIMIT", "HAVING", "WINDOW", "EXCEPT",
                "INTERSECT", "FETCH", "OFFSET", "THEN", "ELSE", "END", "WHEN", "AS", "IS", "FROM"}
    after_in = re.compile(r"IN \('[^']*'\)\s+([A-Za-z_]\w*)")
    bad = []
    for wid in sorted(fetchers.FETCHERS):
        for ui in ({"geography": "GA"}, {"programme": "MALARIA"}):
            try:
                sql = await sql_for(wid, {}, ui)
            except Exception:   # noqa: BLE001  (a fetcher that needs other params is out of scope here)
                continue
            bad += [f"{wid}/{next(iter(ui))}: {m}" for m in after_in.findall(sql) if m.upper() not in keywords]
    check("no fetcher puts a filter between a table and its alias", not bad, "; ".join(bad[:5]))

    if FAILS:
        print(f"FAIL: {len(FAILS)} check(s)")
        sys.exit(1)
    print("PASS")


if __name__ == "__main__":
    asyncio.run(main())
