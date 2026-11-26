#!/usr/bin/env python3
"""Display-truth contract for the Internal BI fetchers (app/fetchers.py).

Pure-python, no Trino: each check builds the SQL a fetcher would send (empty
row filter, default params) and asserts the shape that keeps the page honest.

  every fetcher   builds SQL with no filter and default params
  alarm score     tables get the score as a 0 to 100 integer, not a 0 to 1
                  fraction printed with a % sign
  act now         every woreda in alarm is listed (no hard row cap) and the
                  latest reported week is returned as the as-of date
  snapshot        new cases = the latest reported week only; no period support
  source pulse    one latest period per source, pooled ratio
  outbreaks       New 7D is a real count for active episodes, active rows first;
                  the KPI strip's active count follows the scope
  region map      burden denominator = population of the reporting woredas
  signal chart    scope threshold rebuilt from the summed mean plus the
                  root-sum-square spread, not a sum of woreda thresholds
  supply          severity names run with duration; hub names; real cold-chain
                  columns; the hero's "of N" denominator

Run:  python3 tests/test_fetchers_display.py   (from the gateway root)
"""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from app import fetchers as f   # noqa: E402

FAILS: list[str] = []


def check(name: str, cond: bool, detail: str = "") -> None:
    print(("  ok   " if cond else "  FAIL ") + name + (f"  [{detail}]" if detail and not cond else ""))
    if not cond:
        FAILS.append(name)


def sql(widget_id: str, **params: str) -> str:
    fx = f.FETCHERS[widget_id]
    fq = f'marts.{fx.schema}."{fx.table}"'
    where = f._where({}, geo_col=fx.geo_col, prog_col=fx.prog_col,
                     commodity_col=fx.commodity_col, period_col=fx.period_col,
                     period_kind=fx.period_kind, fq_table=fq)
    args: list = [fq, where]
    if fx.params_spec:
        args.append({n: s.resolve(n, params.get(n)) for n, s in fx.params_spec.items()})
    return fx.sql(*args, period=None) if fx.period_param else fx.sql(*args)


def main() -> int:
    built = 0
    for wid in sorted(f.FETCHERS):
        try:
            q = sql(wid)
            built += 1 if q.strip().upper().startswith(("SELECT", "WITH")) else 0
        except Exception as e:   # noqa: BLE001
            check(f"{wid} builds", False, repr(e))
    check(f"every fetcher builds a SELECT ({built}/{len(f.FETCHERS)})", built == len(f.FETCHERS))

    q = sql("ov-act-first-woredas")
    check("act now: alarm score as a 0 to 100 integer",
          "CAST(round(100 * r.p_alarm) AS integer) AS p_alarm" in q)
    check("act now: action bands stay on the raw 0 to 1 score",
          "WHEN r.p_alarm >= 0.8 THEN 'Immediate'" in q)
    check("act now: every alarmed woreda listed, no hard LIMIT 8",
          "r.rank <= 8 OR r.p_alarm >= 0.5" in q and "LIMIT 8" not in q)
    check("act now: latest reported week returned as data_through", "AS data_through" in q)
    check("act now: evidence uses the disease label", "COALESCE(lbl.dl, r.top_dis)" in q)

    fx = f.FETCHERS["ov-disease-snapshot"]
    q = sql("ov-disease-snapshot")
    check("snapshot: new cases = latest week only",
          "sum(new_cases) FILTER (WHERE week_start = mx.m)" in q)
    check("snapshot: period honestly unsupported", fx.supports()["period"] is False)
    check("snapshot: as-of week returned", "o.data_through" in q)

    q = sql("ov-source-pulse")
    check("source pulse: one latest period per source",
          "max(period_id) AS m" in q and "b.period_id = lp.m OR lp.m IS NULL" in q)
    check("source pulse: pooled received / expected",
          "sum(reports_received) FILTER (WHERE reports_expected IS NOT NULL) / sum(reports_expected)" in q)
    check("source pulse: weighted by records where no expected count exists",
          "sum(completeness_pct * reports_received)" in q)
    check("source pulse: no unweighted avg of row percentages", "avg(completeness_pct)" not in q)

    q = sql("ov-trust-completeness")
    check("completeness: note names the IDSR woreda denominator", "IDSR woredas, latest week" in q)
    q = sql("ov-trust-silent")
    check("silent: note matches the 60-day HCMIS rule", "No HCMIS stock event in 60 days" in q)

    q = sql("dz-kpi-strip")
    check("kpi strip: active outbreaks follow the scope",
          "o.region_id IN (SELECT DISTINCT region_id FROM b)" in q)
    check("kpi strip: header tile names the alarm score", "'Alarm score '" in q and "P(alarm)" not in q)

    q = sql("dz-outbreaks-table")
    check("outbreaks: New 7D is a real count for active episodes",
          "CAST(NULL AS bigint) AS new_7d" not in q and "THEN COALESCE(lw.c, 0) END AS bigint) AS new_7d" in q)
    check("outbreaks: active episodes sort first",
          "ORDER BY CASE WHEN o.status = 'active' THEN 0 ELSE 1 END" in q)

    q = sql("dz-woreda-table")
    check("hotspot queue: alarm score as a 0 to 100 integer",
          "CAST(round(100 * pr.p_alarm) AS integer) AS p_alarm" in q)

    q = sql("dz-region-map")
    check("region map: burden over reporting-woreda population",
          "FROM bi_idsr.mart_ml_disease_input" in q and "mart_health_workforce" not in q)
    check("region map: spark and woreda shapes still build",
          "ORDER BY week_start" in sql("dz-region-map", spark="1")
          and "woreda_name" in sql("dz-region-map", woreda="1"))

    q = sql("dz-signal-chart")
    check("signal chart: no summed woreda thresholds", "sum(m.alarm_threshold)" not in q)
    check("signal chart: root-sum-square threshold spread",
          "sqrt(sum(power(m.alarm_threshold - m.endemic_mean, 2)))" in q)
    check("signal chart: scope flag is its own test, woreda alarms counted",
          "o.observed > pr.endemic + pr.thr_dev" in q and "AS woredas_in_alarm" in q)

    q = sql("rm-events")
    check("stockout events: severity runs with duration",
          "WHEN months_out >= 3 THEN 'Critical' WHEN months_out = 2 THEN 'High' ELSE 'Moderate'" in q)
    check("stockout events: warehouse name selected", "hub_name" in q)
    q = sql("rm-forecast")
    check("days to stockout: warehouse name and stock date", "e.name AS hub" in q and "f.as_of" in q)
    q = sql("rm-cold-chain")
    check("cold chain: AEFI split and previous month",
          "AS aefi_serious" in q and "AS aefi_mild" in q and "AS prev_excursions" in q)
    q = sql("rm-hero")
    check("stockout headline: total region pairs for the 'of N' line", "AS total_region_pairs" in q)

    print("PASS" if not FAILS else f"FAIL: {FAILS}")
    return 0 if not FAILS else 1


if __name__ == "__main__":
    sys.exit(main())
