#!/usr/bin/env python3
"""Build bundle/profiles/et-v3/ct-plan.json — the Ethiopian Supply Control Tower plan.

Input : the generated EPSS plan exported from internal-bi/ui/src/ct/data/plan.ts
        (bun ui/scripts/export-plan-et-json.ts > raw.json).
Output: the same payload with realistic geography, served by the gateway's
        /api/ct/plan when the active profile carries ct-plan.json.

Why a pass on top of the generator: the generator scatters facilities around their
region centroid, so a facility named for a town is drawn a median ~120 km from that
town. This pass:
  1. moves every facility whose name names a known town onto that town (a small,
     deterministic offset keeps co-located facilities apart), only when the town lies
     inside the facility's own region per admin1.geojson;
  2. keeps any other facility where it is if it is inside its region, else pulls it
     toward its serving hub until it is;
  3. redraws each vehicle run hub -> stops (in sequence) -> hub through the new points
     and recomputes leg / cumulative / total road km and each movement's lane km
     (road km = great-circle km x ROAD_FACTOR, the usual Ethiopian detour factor).

Town coordinates are public, approximate (to ~2 km) and checked against the region
polygons below; a town that falls outside its claimed region is reported and skipped.

Usage: build-et-ct-plan.py RAW_JSON ADMIN1_GEOJSON OUT_JSON
"""
from __future__ import annotations

import hashlib
import json
import math
import re
import sys

ROAD_FACTOR = 1.3

# name -> (lat, lng, region). Region uses the admin1.geojson names.
TOWNS: dict[str, tuple[float, float, str]] = {
    "Addis Ababa": (9.03, 38.74, "Addis Ababa"),
    "Adama": (8.54, 39.27, "Oromia"), "Bishoftu": (8.75, 38.98, "Oromia"),
    "Mojo": (8.59, 39.12, "Oromia"), "Batu": (7.93, 38.72, "Oromia"),
    "Ziway": (7.93, 38.72, "Oromia"), "Shashemene": (7.20, 38.59, "Oromia"),
    "Asella": (7.95, 39.13, "Oromia"), "Bale Robe": (7.13, 40.00, "Oromia"),
    "Robe": (7.13, 40.00, "Oromia"), "Goba": (7.01, 39.98, "Oromia"),
    "Ginir": (7.13, 40.71, "Oromia"), "Negele": (5.33, 39.58, "Oromia"),
    "Yabelo": (4.88, 38.08, "Oromia"), "Bule Hora": (5.63, 38.24, "Oromia"),
    "Jimma": (7.67, 36.83, "Oromia"), "Agaro": (7.85, 36.65, "Oromia"),
    "Metu": (8.30, 35.58, "Oromia"), "Bedele": (8.45, 36.35, "Oromia"),
    "Nekemte": (9.09, 36.55, "Oromia"), "Gimbi": (9.17, 35.83, "Oromia"),
    "Dembi Dolo": (8.53, 34.80, "Oromia"), "Ambo": (8.98, 37.86, "Oromia"),
    "Woliso": (8.54, 37.97, "Oromia"), "Fiche": (9.80, 38.73, "Oromia"),
    "Chiro": (9.08, 40.87, "Oromia"), "Gelemso": (8.82, 40.52, "Oromia"),
    "Haramaya": (9.40, 42.02, "Oromia"), "Babile": (9.22, 42.33, "Oromia"),
    "Holeta": (9.06, 38.50, "Oromia"), "Sebeta": (8.92, 38.62, "Oromia"),
    "Burayu": (9.07, 38.66, "Oromia"), "Sululta": (9.18, 38.76, "Oromia"),
    "Hawassa": (7.06, 38.48, "Sidama"), "Yirgalem": (6.75, 38.41, "Sidama"),
    "Aleta Wondo": (6.60, 38.42, "Sidama"), "Leku": (6.87, 38.44, "Sidama"),
    "Dilla": (6.41, 38.31, "South Ethiopia"), "Wolaita Sodo": (6.86, 37.76, "South Ethiopia"),
    "Sodo": (6.86, 37.76, "South Ethiopia"), "Arba Minch": (6.03, 37.55, "South Ethiopia"),
    "Jinka": (5.78, 36.56, "South Ethiopia"), "Sawla": (6.30, 36.88, "South Ethiopia"),
    "Konso": (5.25, 37.48, "South Ethiopia"), "Karat": (5.25, 37.48, "South Ethiopia"),
    "Hosaena": (7.55, 37.86, "Central Ethiopia"), "Hossana": (7.55, 37.86, "Central Ethiopia"),
    "Butajira": (8.12, 38.38, "Central Ethiopia"), "Worabe": (7.85, 38.17, "Central Ethiopia"),
    "Wolkite": (8.29, 37.78, "Central Ethiopia"), "Durame": (7.24, 37.89, "Central Ethiopia"),
    "Bonga": (7.27, 36.24, "South West Ethiopia"), "Mizan": (6.98, 35.58, "South West Ethiopia"),
    "Tepi": (7.20, 35.42, "South West Ethiopia"), "Tercha": (7.15, 37.18, "South West Ethiopia"),
    "Dire Dawa": (9.59, 41.86, "Dire Dawa"), "Harar": (9.31, 42.12, "Harari"),
    "Jijiga": (9.35, 42.80, "Somali"), "Degehabur": (8.22, 43.56, "Somali"),
    "Kebri Dahar": (6.74, 44.27, "Somali"), "Gode": (5.95, 43.45, "Somali"),
    "Semera": (11.79, 41.01, "Afar"), "Asaita": (11.57, 41.44, "Afar"),
    "Logiya": (11.73, 40.98, "Afar"), "Awash": (8.98, 40.17, "Afar"),
    "Dubti": (11.73, 41.09, "Afar"),
    "Bahir Dar": (11.59, 37.39, "Amhara"), "Gondar": (12.60, 37.47, "Amhara"),
    "Debre Tabor": (11.85, 38.01, "Amhara"), "Debre Markos": (10.33, 37.73, "Amhara"),
    "Finote Selam": (10.70, 37.27, "Amhara"), "Injibara": (10.95, 36.93, "Amhara"),
    "Woldia": (11.83, 39.60, "Amhara"), "Dessie": (11.13, 39.63, "Amhara"),
    "Kombolcha": (11.08, 39.74, "Amhara"), "Lalibela": (12.03, 39.04, "Amhara"),
    "Debre Birhan": (9.68, 39.53, "Amhara"), "Debre Berhan": (9.68, 39.53, "Amhara"),
    "Kemise": (10.72, 39.87, "Amhara"), "Sekota": (12.63, 39.03, "Amhara"),
    "Metema": (12.95, 36.16, "Amhara"), "Debre Sina": (9.85, 39.76, "Amhara"),
    "Mekelle": (13.50, 39.47, "Tigray"), "Adigrat": (14.28, 39.46, "Tigray"),
    "Axum": (14.12, 38.72, "Tigray"), "Aksum": (14.12, 38.72, "Tigray"),
    "Adwa": (14.16, 38.90, "Tigray"), "Shire": (14.10, 38.28, "Tigray"),
    "Wukro": (13.79, 39.60, "Tigray"), "Alamata": (12.42, 39.56, "Tigray"),
    "Maychew": (12.78, 39.54, "Tigray"), "Humera": (14.30, 36.62, "Tigray"),
    "Assosa": (10.07, 34.53, "Benishangul-Gumuz"), "Bambasi": (9.75, 34.73, "Benishangul-Gumuz"),
    "Gilgel Beles": (11.16, 36.34, "Benishangul-Gumuz"), "Pawe": (11.31, 36.41, "Benishangul-Gumuz"),
    "Gambela": (8.25, 34.59, "Gambela"), "Gambella": (8.25, 34.59, "Gambela"),
    "Gewane": (10.17, 40.65, "Afar"), "Fik": (8.13, 42.28, "Somali"),
    "Shilabo": (6.09, 44.76, "Somali"), "Filtu": (5.11, 40.64, "Somali"),
    "Dollo Ado": (4.17, 42.06, "Somali"), "Endibir": (8.12, 37.93, "Central Ethiopia"),
}
# Well-known facility names that do not contain their town's name.
ALIASES: dict[str, str] = {
    "Ayder": "Mekelle", "Tikur Anbessa": "Addis Ababa", "Black Lion": "Addis Ababa",
    "St. Paul": "Addis Ababa", "St Paul": "Addis Ababa", "Yekatit": "Addis Ababa",
    "Zewditu": "Addis Ababa", "Menelik": "Addis Ababa", "ALERT": "Addis Ababa",
    "St. Peter": "Addis Ababa", "St Peter": "Addis Ababa", "Amanuel": "Addis Ababa",
    "Tirunesh": "Addis Ababa", "Ras Desta": "Addis Ababa", "Gandhi": "Addis Ababa",
    "Addis Ketema": "Addis Ababa", "Kotebe": "Addis Ababa", "Bole": "Addis Ababa",
    "Arada": "Addis Ababa", "Kirkos": "Addis Ababa", "Yeka": "Addis Ababa",
    "Lideta": "Addis Ababa", "Kolfe": "Addis Ababa", "Akaki": "Addis Ababa",
    "Gulele": "Addis Ababa", "Nifas Silk": "Addis Ababa",
    "Felege Hiwot": "Bahir Dar", "Tibebe Ghion": "Bahir Dar",
    "Hiwot Fana": "Harar", "Jugal": "Harar", "Dil Chora": "Dire Dawa", "Sabian": "Dire Dawa",
    "Karamara": "Jijiga", "Adare": "Hawassa", "Boru Meda": "Dessie",
    "Shenen Gibe": "Jimma", "Bishoftu": "Bishoftu", "Debre Zeit": "Bishoftu",
    "Endaselassie": "Shire", "Sheik Hassen Yabare": "Jijiga",
}


def km(a, b) -> float:
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 6371.0 * 2 * math.asin(math.sqrt(h))


def _rings(geom):
    if geom["type"] == "Polygon":
        return [geom["coordinates"]]
    return geom["coordinates"]


def _in_ring(lng, lat, ring) -> bool:
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if (yi > lat) != (yj > lat) and lng < (xj - xi) * (lat - yi) / ((yj - yi) or 1e-12) + xi:
            inside = not inside
        j = i
    return inside


def region_of(lat, lng, regions) -> str | None:
    for name, polys in regions.items():
        for poly in polys:
            if _in_ring(lng, lat, poly[0]) and not any(_in_ring(lng, lat, h) for h in poly[1:]):
                return name
    return None


def in_region_points(region: str, regions, key: str, n: int = 400) -> list[tuple[float, float]]:
    """Deterministic candidate points (lat, lng) strictly inside `region`."""
    polys = regions.get(region) or []
    xs = [p[0] for poly in polys for p in poly[0]]
    ys = [p[1] for poly in polys for p in poly[0]]
    if not xs:
        return []
    out = []
    for i in range(n):
        h = int(hashlib.sha1(f"{key}:{i}".encode()).hexdigest(), 16)
        lng = min(xs) + (h % 10_000) / 10_000 * (max(xs) - min(xs))
        lat = min(ys) + ((h // 10_000) % 10_000) / 10_000 * (max(ys) - min(ys))
        if region_of(lat, lng, {region: polys}) == region:
            out.append((lat, lng))
    return out


def offset(key: str, max_km: float) -> tuple[float, float]:
    """Deterministic small offset (dlat, dlng) up to max_km, from a stable hash."""
    h = int(hashlib.sha1(key.encode()).hexdigest(), 16)
    ang = (h % 3600) / 3600 * 2 * math.pi
    r = 0.6 + ((h // 3600) % 1000) / 1000 * (max_km - 0.6)
    return (r * math.cos(ang) / 111.0, r * math.sin(ang) / 111.0)


def town_for(name: str) -> str | None:
    for alias, town in ALIASES.items():
        if re.search(r"\b" + re.escape(alias) + r"\b", name, re.I):
            return town
    for town in sorted(TOWNS, key=len, reverse=True):          # longest first: "Debre Markos" before "Markos"
        if re.search(r"\b" + re.escape(town) + r"\b", name, re.I):
            return town
    return None


# The plan's six months end where HCMIS ends (as_of 2026-06-30, the Resource and
# Overview pages' latest month), so every page of the dashboard shows the same "now".
PLAN_MONTHS = ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06"]
EOP_MONTHS, MAX_MONTHS = 0.5, 3.0          # emergency order point / max (pct_kpi_definitions)
DAYS = 30


def align_periods(plan) -> None:
    old = [p["id"] for p in plan["periods"]]
    if len(old) != len(PLAN_MONTHS):
        raise SystemExit(f"expected {len(PLAN_MONTHS)} periods, got {len(old)}")
    pid = {o: f"{m[:4]}-M{m[5:]}" for o, m in zip(old, PLAN_MONTHS)}
    tok = {o[-2:]: m[5:] for o, m in zip(old, PLAN_MONTHS)}        # "06" -> "01" in run ids
    label = {o: __import__("datetime").date(int(m[:4]), int(m[5:]), 1).strftime("%B %Y")
             for o, m in zip(old, PLAN_MONTHS)}

    def run_id(rid):
        m = re.match(r"^([A-Z]+)-(\d\d)-(\d\d)$", rid or "")
        return f"{m.group(1)}-{tok.get(m.group(2), m.group(2))}-{m.group(3)}" if m else rid

    for p in plan["periods"]:
        p["label"] = label[p["id"]]
        p["id"] = pid[p["id"]]
    plan["currentPeriod"] = pid[plan["currentPeriod"]]
    for s in plan.get("periodStats") or []:
        s["label"] = label.get(s["period"], s.get("label"))
        s["period"] = pid.get(s["period"], s["period"])
    if plan.get("summary"):
        plan["summary"]["period"] = pid.get(plan["summary"]["period"], plan["summary"]["period"])
    for r in plan["vehicleRuns"]:
        r["period"] = pid[r["period"]]
        r["id"] = run_id(r["id"])
    for m in plan["movements"]:
        m["period"] = pid[m["period"]]
        m["vehicleRunId"] = run_id(m.get("vehicleRunId"))


def add_region_codes(plan, admin1_path) -> None:
    """node.regionId = the profile's region code (OR, AM, ...): the KPI cards map a
    region filter to its code, and region-scoped users are scoped by code."""
    from pathlib import Path
    ref = json.load(open(Path(admin1_path).parent.parent / "reference.json", encoding="utf-8"))
    code = {r["geo_name"]: r["code"] for r in ref["regions"]}
    for n in plan["nodes"]:
        n["regionId"] = code.get(n["region"])
    plan["_regionCodes"] = code


# Facility stock relative to its region's HCMIS months of stock: a deterministic
# log-normal factor per facility x commodity (median FACTOR_MEDIAN, spread FACTOR_SIGMA),
# nudged by facility tier (hospitals hold more buffer than health posts/centres).
FACTOR_MEDIAN, FACTOR_SIGMA = 0.75, 0.75
TIER = {"Referral Hospital": 1.2, "General Hospital": 1.1, "Primary Hospital": 1.0,
        "Health Center": 0.9, "Health Post": 0.8}


def _std_normal(key: str) -> float:
    h = int(hashlib.sha1(key.encode()).hexdigest(), 16)
    u1 = ((h % 1_000_003) + 1) / 1_000_004
    u2 = (((h // 1_000_003) % 1_000_003) + 1) / 1_000_004
    return math.sqrt(-2 * math.log(u1)) * math.cos(2 * math.pi * u2)


def remodel_opening_stock(plan, admin1_path) -> None:
    """The generator's openings are a fraction of a month for nearly every line, which
    makes every stock KPI read like a collapse. Re-model each line's OPENING stock from
    the region's HCMIS months of stock for that commodity and month (the figure the
    Resource page shows), times a per-facility factor. Demand (signal), the shipment
    (inbound / units) and the runs are untouched, so routing, fill and capacity hold;
    the derived stock fields are recomputed from the new opening."""
    from pathlib import Path
    src = json.load(open(Path(admin1_path).parent.parent / "ct-plan-hcmis-mos.json", encoding="utf-8"))["mos"]
    nodes = {n["id"]: n for n in plan["nodes"]}
    for m in plan["movements"]:
        amc = m.get("amc") or 0
        n = nodes.get(m["toId"]) or {}
        rid, mon = n.get("regionId"), m["period"][:4] + "-" + m["period"][-2:]
        reg = src.get(rid) or {}
        mos = (reg.get(m["drugShort"]) or {}).get(mon)
        if mos is None:                                   # commodity absent in HCMIS: region mean
            vals = [c[mon] for c in reg.values() if mon in c]
            mos = sum(vals) / len(vals) if vals else 3.0
        f = FACTOR_MEDIAN * math.exp(FACTOR_SIGMA * _std_normal(f"{m['toId']}:{m['drugShort']}:{mon}"))
        f *= TIER.get(n.get("type"), 1.0)
        w = m["why"]
        opening = round(amc * mos * f)
        w["opening"] = opening
        w["prePlan"] = opening + w["signal"]
        w["postPlan"] = w["prePlan"] + w["inbound"]
        if amc:
            m["mos"] = round(opening / amc, 2)
            m["daysToStockout"] = min(round(DAYS * opening / amc), 365)


def add_stock_health(plan) -> None:
    """At-risk lines and the four stock-health KPIs, from the plan's own lines, using the
    pct_kpi_definitions contracts and the HCMIS stockout-days method.

    Per facility-product line: demand = -signal (this month's consumption), opening =
    stock at the start, period-end stock = prePlan = opening - demand.
      at risk          opening < EOP x amc (under ~15 days; below the emergency order point)
      osa_s8           period-end stock > 0 (per facility x commodity category)
      stockout_exposure  line had stockout days > 0
      stockout_days_rate days_out = DAYS x unmet / demand  (HCMIS: days x (requested-issued)/requested)
      mos_band         period-end MOS in [EOP, MAX]  (within_policy)
    """
    nodes = {n["id"]: n for n in plan["nodes"]}
    for m in plan["movements"]:
        amc = m.get("amc") or 0
        m["atRisk"] = bool(amc) and m["why"]["opening"] < EOP_MONTHS * amc
    rows: dict[tuple, list[float]] = {}

    def add(key, num, den):
        acc = rows.setdefault(key, [0.0, 0.0])
        acc[0] += num
        acc[1] += den

    for m in plan["movements"]:
        n = nodes.get(m["toId"])
        rid = n and n.get("regionId")
        if not rid:
            continue
        w, amc = m["why"], m.get("amc") or 0
        demand = max(-w["signal"], 0)
        end = w["prePlan"]
        unmet = max(demand - w["opening"], 0)
        days_out = DAYS * unmet / demand if demand else 0.0
        mon = m["period"][:4] + "-" + m["period"][-2:]
        add((rid, "osa_s8", m["drugShort"], mon), 1 if end > 0 else 0, 1)
        add((rid, "stockout_exposure", "", mon), 1 if days_out > 0 else 0, 1)
        add((rid, "stockout_days_rate", "", mon), min(days_out, DAYS), DAYS)
        if amc > 0:
            add((rid, "mos_band", "within_policy", mon), 1 if EOP_MONTHS <= end / amc <= MAX_MONTHS else 0, 1)
    # Latest month and the one before, as the mart route returns (the cards' delta is
    # month-on-month: they compare the last and first month they are given).
    keep = set(sorted({mon for (_, _, _, mon) in rows})[-2:])
    plan["kpis"] = [{"regionId": rid, "kpi": k, "category": c, "month": mon,
                     "numerator": round(nd[0], 1), "denominator": round(nd[1], 1),
                     "target": 90.0 if k == "osa_s8" else None}
                    for (rid, k, c, mon), nd in sorted(rows.items()) if mon in keep]

    cur = plan["currentPeriod"]
    risk = [m for m in plan["movements"] if m["period"] == cur and m["atRisk"]]
    if plan.get("summary"):
        plan["summary"]["atRiskFacilities"] = len({m["toId"] for m in risk})
        plan["summary"]["uncoveredNeeds"] = sum(1 for m in risk if not m.get("planned"))


def main(raw_path, admin1_path, out_path) -> None:
    plan = json.load(open(raw_path, encoding="utf-8"))
    gj = json.load(open(admin1_path, encoding="utf-8"))
    regions = {f["properties"]["name"]: _rings(f["geometry"]) for f in gj["features"]
               if f["properties"]["name"] != "Contested"}

    bad_towns = {t: (lat, lng, r, region_of(lat, lng, regions))
                 for t, (lat, lng, r) in TOWNS.items() if region_of(lat, lng, regions) != r}
    for t, v in bad_towns.items():
        print(f"town skipped (claimed {v[2]}, polygon says {v[3]}): {t}", file=sys.stderr)

    wh = {w["id"]: w for w in plan["warehouses"]}
    for w in plan["warehouses"]:
        got = region_of(w["lat"], w["lng"], regions)
        if got is None:
            print(f"WARNING hub outside every region: {w['name']}", file=sys.stderr)

    hub_of: dict[str, str] = {}
    for m in plan["movements"]:
        hub_of.setdefault(m["toId"], m["fromId"])

    moved = kept = pulled = 0
    for n in plan["nodes"]:
        town = town_for(n["name"])
        if town and town not in bad_towns and TOWNS[town][2] == n["region"]:
            lat, lng, _ = TOWNS[town]
            dlat, dlng = offset(n["id"], 4.0 if town == "Addis Ababa" else 2.5)
            cand = (lat + dlat, lng + dlng)
            if region_of(*cand, regions) != n["region"]:
                cand = (lat, lng)
            n["lat"], n["lng"] = round(cand[0], 4), round(cand[1], 4)
            n["locationBasis"] = f"town:{town}"
            moved += 1
            continue
        if region_of(n["lat"], n["lng"], regions) == n["region"]:
            n["locationBasis"] = "generated_in_region"
            kept += 1
            continue
        # Outside its own region: place it at the in-region point nearest its serving
        # hub (deterministic candidates over the region's bounding box), so a facility
        # can never be drawn inside a neighbouring region.
        hub = wh.get(hub_of.get(n["id"], "")) or {"lat": n["lat"], "lng": n["lng"]}
        cands = in_region_points(n["region"], regions, n["id"])
        if cands:
            best = min(cands, key=lambda c: km(c, (hub["lat"], hub["lng"])))
            n["lat"], n["lng"] = round(best[0], 4), round(best[1], 4)
        n["locationBasis"] = "generated_placed_in_region"
        pulled += 1

    nodes = {n["id"]: n for n in plan["nodes"]}

    def tour_km(order, hub_pt):
        seq = [hub_pt] + [(nodes[s["nodeId"]]["lat"], nodes[s["nodeId"]]["lng"]) for s in order] + [hub_pt]
        return sum(km(seq[i], seq[i + 1]) for i in range(len(seq) - 1))

    # Sequence each run's stops the way a dispatcher would: nearest stop next, then
    # 2-opt to remove crossings. The generator's order zig-zagged across the region.
    for r in plan["vehicleRuns"]:
        hub = wh[r["originHubId"]]
        hp = (hub["lat"], hub["lng"])
        left, order, cur = list(r["stops"]), [], hp
        while left:
            nxt = min(left, key=lambda s: km(cur, (nodes[s["nodeId"]]["lat"], nodes[s["nodeId"]]["lng"])))
            order.append(nxt)
            left.remove(nxt)
            cur = (nodes[nxt["nodeId"]]["lat"], nodes[nxt["nodeId"]]["lng"])
        improved = True
        while improved:
            improved = False
            for i in range(len(order) - 1):
                for j in range(i + 1, len(order)):
                    cand = order[:i] + order[i:j + 1][::-1] + order[j + 1:]
                    if tour_km(cand, hp) + 1e-6 < tour_km(order, hp):
                        order, improved = cand, True
        for i, s in enumerate(order, 1):
            s["seq"] = i
        r["stops"] = order

    for r in plan["vehicleRuns"]:
        hub = wh[r["originHubId"]]
        pts = [(hub["lat"], hub["lng"])]
        cum = 0
        for s in sorted(r["stops"], key=lambda s: s["seq"]):
            n = nodes[s["nodeId"]]
            leg = round(km(pts[-1], (n["lat"], n["lng"])) * ROAD_FACTOR)
            cum += leg
            s["legKm"], s["cumKm"] = leg, cum
            pts.append((n["lat"], n["lng"]))
        back = round(km(pts[-1], pts[0]) * ROAD_FACTOR)
        r["totalRoadKm"] = cum + back
        pts.append(pts[0])
        r["path"] = [[round(p[1], 4), round(p[0], 4)] for p in pts]
    def road(a, b) -> int:
        return round(km((a["lat"], a["lng"]), (b["lat"], b["lng"])) * ROAD_FACTOR)

    for m in plan["movements"]:
        a, b = wh.get(m["fromId"]), nodes.get(m["toId"])
        if a and b:
            m["laneKm"] = road(a, b)
        base = wh.get(m.get("baselineHubId") or "")
        if base and b:
            m["baselineKm"] = road(base, b)

    # "Km saved" = one dedicated out-and-back trip per stop, minus the shared route.
    for r in plan["vehicleRuns"]:
        hub = wh[r["originHubId"]]
        naive = sum(2 * road(hub, nodes[s["nodeId"]]) for s in r["stops"])
        r["kmSavedVsBaseline"] = max(naive - r["totalRoadKm"], 0)
    cur = plan.get("currentPeriod")
    cur_runs = [r for r in plan["vehicleRuns"] if r.get("period") == cur]
    if plan.get("baseline") and cur_runs:
        opt = sum(r["totalRoadKm"] for r in cur_runs)
        saved = sum(r["kmSavedVsBaseline"] for r in cur_runs)
        b = plan["baseline"]
        b["optimizedKm"], b["baselineKm"], b["kmSaved"] = opt, opt + saved, saved
        b["kmSavedPct"] = round(100 * saved / (opt + saved)) if opt + saved else 0

    align_periods(plan)
    add_region_codes(plan, admin1_path)
    remodel_opening_stock(plan, admin1_path)
    add_stock_health(plan)

    # Integrity: every node and path point inside Ethiopia's regions; nothing at sea.
    outside = [n["name"] for n in plan["nodes"] if region_of(n["lat"], n["lng"], regions) is None]
    path_out = sum(1 for r in plan["vehicleRuns"] for lng, lat in r["path"]
                   if region_of(lat, lng, regions) is None)
    wrong_region = [n["name"] for n in plan["nodes"]
                    if region_of(n["lat"], n["lng"], regions) not in (n["region"], None)]
    print(f"facilities: moved to named town {moved}, kept in region {kept}, re-placed in own region {pulled}",
          file=sys.stderr)
    print(f"check: nodes outside all regions {len(outside)}, nodes in a different region "
          f"{len(wrong_region)}, run vertices outside all regions {path_out}", file=sys.stderr)
    if outside or path_out:
        print("  outside:", outside[:10], file=sys.stderr)
    plan["source"] = {"kind": "profile_demo_plan", "profile": "et-v3",
                      "note": "Generated EPSS operational plan (synthetic demand); "
                              "geography snapped to real towns. Not warehouse data."}
    json.dump(plan, open(out_path, "w", encoding="utf-8"), separators=(",", ":"))


if __name__ == "__main__":
    main(*sys.argv[1:4])
