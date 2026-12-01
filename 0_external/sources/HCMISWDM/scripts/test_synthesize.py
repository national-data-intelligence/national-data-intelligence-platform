#!/usr/bin/env python3
"""Contract tests for the HCMIS WDM generators (no docker, no database).

  1. StandardQuantityRequested carries the generator's demand: summed over the
     supply modes, 30 x (requested - issued) / requested gives the days the hub
     was without stock, equal to the scenario's own stock balance, and the day
     the stock ran out follows from it. Every month the scenario leaves alone
     has requested equal to issued.
  2. The analytics output is the same on every run.
  3. synthesize.py writes no vaccine row dated after the periods.json reference
     period, and its purchase orders are placed by the last day of it.
  4. Wastage (expired + damaged over received, the rate the Resource page
     shows, banded High at 10 percent and Low under 3) spreads by commodity
     class: at least three commodities in each band over the last 12 months.

Run: python3 0_external/sources/HCMISWDM/scripts/test_synthesize.py
"""
from __future__ import annotations

import calendar
import importlib.util
import math
import os
import random
import re
import sys
from collections import defaultdict
from datetime import date
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCENARIO = "bg-malaria-2026"
FAILS: list[str] = []


def check(cond: bool, msg: str) -> None:
    print(("  ok    " if cond else "  FAIL  ") + msg)
    if not cond:
        FAILS.append(msg)


def load(name: str, scenario: str | None):
    """Import a generator fresh, with NHDW_SCENARIO set as given."""
    if scenario:
        os.environ["NHDW_SCENARIO"] = scenario
    else:
        os.environ.pop("NHDW_SCENARIO", None)
    os.environ.setdefault("NHDW_PROFILE", "et-v3")
    spec = importlib.util.spec_from_file_location(f"{name}_{scenario}", HERE / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


FACT_COLS = ["item", "env", "mode", "date", "mos12", "amc12", "soh", "soh_amount",
             "issued", "amt_issued", "fac_issued", "amt_fac_issued", "ch_issued",
             "amt_ch_issued", "expired", "amt_expired", "damaged", "amt_damaged",
             "received", "amt_received", "status", "requested", "fy"]


def fact_rows(mod) -> list[str]:
    random.seed(int(mod.SEED))
    mod.SCENARIO_CHECK.clear()
    return [ln for ln in mod.gen_fact_data() if ln.startswith("INSERT INTO Fact.DailyRecord ")]


def by_hub_month(mod, lines: list[str]) -> dict:
    """{(hub, commodity, YYYY-MM): {requested, issued}} summed over the modes."""
    agg: dict = defaultdict(lambda: {"requested": 0, "issued": 0})
    for ln in lines:
        v = dict(zip(FACT_COLS, re.search(r"VALUES \((.*)\);$", ln).group(1).split(", ")))
        hub = mod.EPSS_HUBS[int(v["env"]) - 1]["id"]
        cid = mod.ALL_COMMODITIES[int(v["item"]) - 1]["id"]
        d = v["date"]
        a = agg[(hub, cid, f"{d[:4]}-{d[4:6]}")]
        a["requested"] += int(v["requested"])
        a["issued"] += int(v["issued"])
    return agg


def test_requested_gives_days_without_stock() -> None:
    print("requested carries demand (scenario on)")
    mod = load("synthesize_analytics", SCENARIO)
    lines = fact_rows(mod)
    check_ = dict(mod.SCENARIO_CHECK)
    agg = by_hub_month(mod, lines)
    stockouts = {k: v for k, v in check_.items() if v["days_without_stock"] > 0}
    check(len(stockouts) > 0, f"the scenario leaves a hub without stock ({sorted(stockouts)})")
    for key, sc in stockouts.items():
        hub, cid, month = key.split("|")
        a = agg[(hub, cid, month)]
        check(a["requested"] == sc["demand"],
              f"{key}: requested over the modes {a['requested']} = scenario demand {sc['demand']}")
        check(a["issued"] == sc["issued"], f"{key}: issued {a['issued']} = scenario issued {sc['issued']}")
        days = round(30 * (a["requested"] - a["issued"]) / a["requested"], 1)
        check(days == sc["days_without_stock"],
              f"{key}: 30 x (requested - issued) / requested = {days} days, as the stock balance gives")
        y, m = int(month[:4]), int(month[5:])
        out_day = math.ceil(calendar.monthrange(y, m)[1] - days)
        print(f"        {key}: stock ran out on {date(y, m, out_day).isoformat()}")
    unmet = [k for k, a in agg.items() if a["requested"] > a["issued"]
             and "|".join(k) not in stockouts]
    check(not unmet, f"no other hub x commodity x month has requested above issued ({len(unmet)} found)")


def test_baseline_requested_equals_issued() -> None:
    print("requested carries demand (scenario off)")
    mod = load("synthesize_analytics", None)
    agg = by_hub_month(mod, fact_rows(mod))
    diff = [k for k, a in agg.items() if a["requested"] != a["issued"]]
    check(not diff, f"without a scenario every month has requested = issued ({len(diff)} differ)")


def test_same_output_every_run() -> None:
    print("same output on every run")
    mod = load("synthesize_analytics", SCENARIO)
    a = fact_rows(mod)
    b = fact_rows(mod)
    check(a == b, f"two runs give the same {len(a)} Fact.DailyRecord rows")


def test_vaccine_history_ends_with_reference_period() -> None:
    print("vaccine history ends with periods.json")
    mod = load("synthesize", None)
    end = mod._history_end()
    last_day = max(d["day_id"] for d in mod.PERIODS["days"])
    check(end.isoformat() > last_day, f"history end {end} is the day after the last periods.json day {last_day}")
    random.seed(int(mod.SEED))
    lines = (mod.gen_environments() + mod.gen_units() + mod.gen_items() + mod.gen_institutions()
             + mod.gen_daily_records() + mod.gen_movements() + mod.gen_purchase_orders())
    pos = {"DailyRecord": 1, "Received": 1, "Issued": 1, "Expired": 1, "PurchaseOrder": 7}
    late: dict = defaultdict(int)
    seen: dict = defaultdict(int)
    for ln in lines:
        m = re.match(r"INSERT INTO \[Vaccine\]\.\[(\w+)\].*VALUES \((.*)\);", ln.strip())
        if m and m.group(1) in pos:
            seen[m.group(1)] += 1
            d = m.group(2).split(",")[pos[m.group(1)]].strip().strip("'")
            if d > last_day:
                late[m.group(1)] += 1
    for t in pos:
        check(seen[t] > 0 and late[t] == 0, f"Vaccine.{t}: {seen[t]} rows, none dated after {last_day}")


def test_wastage_spread_by_class() -> None:
    print("wastage spreads by commodity class")
    mod = load("synthesize_analytics", SCENARIO)
    rows = [dict(zip(FACT_COLS, re.search(r"VALUES \((.*)\);$", ln).group(1).split(", ")))
            for ln in fact_rows(mod)]
    last12 = sorted({v["date"][:6] for v in rows})[-12:]
    waste: dict = defaultdict(int)
    recv: dict = defaultdict(int)
    for v in rows:
        if v["date"][:6] in last12:
            waste[v["item"]] += int(v["expired"]) + int(v["damaged"])
            recv[v["item"]] += int(v["received"])
    bands: dict = defaultdict(int)
    for item, rc in recv.items():
        rate = 100.0 * waste[item] / rc
        bands["High" if rate >= 10 else "Moderate" if rate >= 3 else "Low"] += 1
    for band in ("High", "Moderate", "Low"):
        check(bands[band] >= 3, f"{bands[band]} commodities in the {band} wastage band")


if __name__ == "__main__":
    test_requested_gives_days_without_stock()
    test_baseline_requested_equals_issued()
    test_same_output_every_run()
    test_vaccine_history_ends_with_reference_period()
    test_wastage_spread_by_class()
    print(f"\n{'FAILED: ' + str(len(FAILS)) if FAILS else 'all passed'}")
    sys.exit(1 if FAILS else 0)
