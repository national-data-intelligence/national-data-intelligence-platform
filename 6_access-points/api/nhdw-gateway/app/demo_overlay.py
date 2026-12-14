"""demo_overlay.py — reversible, clearly-tagged demo SCENARIO overlays.

A demo scenario (a disease outbreak, an infrastructure event) has to show up LIVE
on the dashboards within seconds — far faster than a source-level seed + a full
pipeline run could manage. For the demo ONLY, the owner authorised injecting the
scenario at the gateway READ layer instead of at the source (this is the sanctioned
exception to the CLAUDE.md "seed sources only" rule). It is kept deliberately SAFE:

  * scenarios live in their own table `ops_workspace.demo_scenario`;
  * the real marts are NEVER mutated — overlay rows are appended to query results
    at the read layer (routes/marts.py get_mart) on their way to the browser;
  * a single clear() removes every overlay row, so the dashboards snap straight
    back to the true warehouse. Nothing persists past a "clear scenario".

The overlay rows are built to match each mart's real column list exactly (shapes
captured from the live marts) so a widget renders them identically to real rows.
"""
from __future__ import annotations

import json
import logging
import uuid
from datetime import date, datetime, timedelta
from typing import Any

from . import ops_db

log = logging.getLogger("gateway.demo_overlay")

KIND_DISEASE = "disease_outbreak"
KIND_INFRA = "infra_event"

_ensured = False


async def _ensure() -> None:
    """Make sure ops_workspace.demo_scenario exists. The gateway role (ops_gateway)
    holds only DML grants on ops_workspace — it has NO CREATE on the schema, and
    `CREATE TABLE IF NOT EXISTS` is refused on privilege grounds even when the table
    already exists. So in a seeded system the table is created by the DB owner in
    05_ops_schemas.sql and this becomes a no-op; the DDL branch only runs in a dev
    DB where the connecting role can create it."""
    global _ensured
    if _ensured:
        return
    pool = await ops_db.ensure_pool()
    async with pool.acquire() as c:
        exists = await c.fetchval(
            "SELECT to_regclass('ops_workspace.demo_scenario') IS NOT NULL")
        if not exists:
            await c.execute(
                """
                CREATE TABLE IF NOT EXISTS ops_workspace.demo_scenario (
                    id          text        PRIMARY KEY,
                    kind        text        NOT NULL,
                    scope_key   text        NOT NULL,
                    params      jsonb       NOT NULL DEFAULT '{}'::jsonb,
                    label       text,
                    active      boolean     NOT NULL DEFAULT true,
                    created_by  text,
                    created_at  timestamptz NOT NULL DEFAULT now()
                )
                """
            )
            await c.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS uq_demo_scenario_active "
                "ON ops_workspace.demo_scenario (kind, scope_key) WHERE active"
            )
    _ensured = True


async def set_scenario(kind: str, scope_key: str, params: dict[str, Any],
                       label: str, by: str | None) -> str:
    await _ensure()
    pool = await ops_db.ensure_pool()
    sid = uuid.uuid4().hex[:12]
    async with pool.acquire() as c:
        async with c.transaction():
            await c.execute(
                "DELETE FROM ops_workspace.demo_scenario WHERE kind=$1 AND scope_key=$2",
                kind, scope_key)
            await c.execute(
                "INSERT INTO ops_workspace.demo_scenario "
                "(id, kind, scope_key, params, label, active, created_by) "
                "VALUES ($1,$2,$3,$4::jsonb,$5,true,$6)",
                sid, kind, scope_key, json.dumps(params), label, by)
    return sid


async def clear(kind: str | None = None) -> list[dict[str, Any]]:
    """Deactivate+remove scenarios. Returns the rows that were cleared (so the
    caller can reverse side effects, e.g. scale an infra target back up)."""
    await _ensure()
    pool = await ops_db.ensure_pool()
    async with pool.acquire() as c:
        if kind:
            rows = await c.fetch(
                "DELETE FROM ops_workspace.demo_scenario WHERE kind=$1 RETURNING *", kind)
        else:
            rows = await c.fetch("DELETE FROM ops_workspace.demo_scenario RETURNING *")
    return [_row(r) for r in rows]


async def active(kind: str | None = None) -> list[dict[str, Any]]:
    """Active scenarios. Never raises — a read-layer overlay must fail OPEN to the
    real data (an overlay error must never blank a real dashboard)."""
    try:
        await _ensure()
        pool = await ops_db.ensure_pool()
        async with pool.acquire() as c:
            if kind:
                rows = await c.fetch(
                    "SELECT * FROM ops_workspace.demo_scenario WHERE active AND kind=$1", kind)
            else:
                rows = await c.fetch("SELECT * FROM ops_workspace.demo_scenario WHERE active")
        return [_row(r) for r in rows]
    except Exception as exc:  # noqa: BLE001
        log.warning("demo_overlay.active(%s) failed, serving real data only: %s", kind, exc)
        return []


def _row(r: Any) -> dict[str, Any]:
    d = dict(r)
    p = d.get("params")
    d["params"] = p if isinstance(p, dict) else json.loads(p or "{}")
    return d


# ── disease-outbreak read-layer overlay ──────────────────────────────────────
# Column shapes captured live from marts.bi_idsr.* so overlay rows render exactly
# like real ones.

def _latest(rows: list[dict], key: str) -> str | None:
    vals = [r.get(key) for r in rows if r.get(key)]
    return max(vals) if vals else None


def _isoweek_to_date(wk: str | None) -> date:
    """'2026-W26' → the Monday of that ISO week; fall back to today."""
    try:
        y, w = wk.split("-W")
        return date.fromisocalendar(int(y), int(w), 1)
    except Exception:  # noqa: BLE001
        return date.today()


def _dec(v: float) -> str:
    return f"{float(v):.4f}"


def disease_overlay_rows(table: str, real_rows: list[dict[str, Any]],
                         scenarios: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Synthetic rows to APPEND to a bi_idsr mart result for active outbreak
    scenarios. `real_rows` are used as templates for identifier columns so the
    rows carry valid woreda ids/geography."""
    out: list[dict[str, Any]] = []
    for s in scenarios:
        p = s.get("params") or {}
        dz = p.get("disease_code", "CHOL")
        dzl = p.get("disease_label", "Cholera")
        reg = p.get("region_id", "OR")
        mag = float(p.get("magnitude", 1200))
        cfr = float(p.get("cfr_pct", 1.8))
        weeks = max(1, int(p.get("weeks", 2)))

        if table == "mart_idsr_outbreaks":
            wk = _latest(real_rows, "declared_week") or _latest(real_rows, "last_flagged_week")
            d0 = _isoweek_to_date(wk) if wk else date.today()
            deaths = round(mag * cfr / 100.0)
            out.append({
                "outbreak_id": f"{reg}-{dz}-{(wk or d0.strftime('%Y-W%V'))}-DEMO",
                "region_id": reg,
                "disease_code": dz,
                "disease_label": dzl,
                "declared_week": wk or d0.strftime("%G-W%V"),
                "declared_date": d0.isoformat(),
                "last_flagged_week": wk or d0.strftime("%G-W%V"),
                "last_flagged_date": d0.isoformat(),
                "weeks_active": weeks,
                "cases_total": _dec(mag),
                "deaths_total": _dec(deaths),
                "cfr_pct": _dec(cfr),
                "peak_week_cases": _dec(mag),
                "avg_threshold": _dec(max(10.0, mag * 0.15)),
                "status": "active",
                "duration_days": weeks * 7,
                "last_week_cases": _dec(mag),
                "anchor_week_cases": _dec(mag),
                "partial_week_cases": _dec(mag * 0.6),
                "anchor_week_start": d0.isoformat(),
                "partial_week_start": (d0 + timedelta(days=7)).isoformat(),
                "reference_period_end": (d0 + timedelta(days=7)).isoformat(),
            })

        elif table == "mart_idsr_disease_weekly":
            wk = _latest(real_rows, "iso_week")
            d0 = _isoweek_to_date(wk) if wk else date.today()
            tmpl = next((r for r in real_rows if r.get("region_id") == reg),
                        real_rows[0] if real_rows else None)
            for n in range(weeks):
                wstart = d0 - timedelta(days=7 * n)
                iso = wstart.strftime("%G-W%V")
                row = dict(tmpl) if tmpl else {}
                row.update({
                    "iso_week": iso,
                    "week_start": wstart.isoformat(),
                    "week_end": (wstart + timedelta(days=6)).isoformat(),
                    "region_id": reg,
                    "disease_code": dz,
                    "disease_label": dzl,
                    "new_cases": int(mag * (1.0 - 0.25 * n)),
                    "deaths": int(mag * cfr / 100.0 * (1.0 - 0.25 * n)),
                    "is_partial_week": False,
                    "days_in_reference_period": 7,
                })
                if not tmpl:
                    row.setdefault("woreda_uid", f"WOR-{reg}-DEMO")
                    row.setdefault("woreda_dhis2_uid", f"DEMO{reg}00")
                    row.setdefault("woreda_name", f"{reg} · Outbreak Woreda")
                    row.setdefault("programme_id", "IDSR")
                else:
                    row["woreda_name"] = f"{row.get('woreda_name', reg)}"
                out.append(row)
    return out
