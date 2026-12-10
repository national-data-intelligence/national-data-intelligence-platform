"""/api/alerts — admin alert surface.

Wires the Admin dashboard's "Alert routing" section. Two sources:
  GET /api/alerts/active   active alerts from Prometheus' /api/v1/alerts
                            endpoint (firing + pending).
  GET/POST/PATCH/DELETE /api/alerts/routing  admin-managed routing rules
                            (severity + match_label → channel/recipient),
                            backed by ops_governance.alert_routing.

Admin OPA-gated; every read goes through ops_audit.gateway_log.
"""
from __future__ import annotations

import logging
import os
import time
from typing import Any

import httpx
from asyncpg.exceptions import UndefinedTableError
from fastapi import APIRouter, Body, Depends, Header, HTTPException, Query, Request
from pydantic import BaseModel, Field

from ..auth import UserCtx, get_user
from ..settings import settings
from .. import ops_db, mailer, alert_metrics
# Admin surfaces gated by RBAC capability, NOT opa.decide (no rego rule for
# admin.* verbs → denies under OPA_ENFORCE). opa.decide stays imported for any
# data-plane use.
from .perm_admin import _require_capability

log = logging.getLogger("gateway.alerts")
router = APIRouter(prefix="/api/alerts", tags=["alerts"])

PROMETHEUS_URL = os.environ.get("PROMETHEUS_URL", "http://prometheus:9090")
ALERTMANAGER_URL = os.environ.get("ALERTMANAGER_URL", "")

# Alert-routing CRUD → ops_governance.alert_routing (see 29_alert_routing.sql).
# A rule maps an alert SELECTOR (severity + a match_label like `service=gateway`
# or `kind=dq.test`, matched against an alert's labels) to a delivery CHANNEL +
# recipient. Reads are ops-console-gated; writes require the same view_ops_console
# capability (alert routing is an ops-platform power held by R-OPS-ADM/SEC/SUPER)
# and stamp managed_by='runtime' so a cold-boot re-seed of the six platform
# defaults never clobbers an operator's edit.

class RoutingRuleIn(BaseModel):
    severity:    str = Field(pattern="^(critical|warning|info)$")
    match_label: str = Field(min_length=1, max_length=120)
    channel:     str = Field(min_length=1, max_length=120)
    recipient:   str = Field(min_length=1, max_length=200)
    note:        str = Field(default="", max_length=400)
    enabled:     bool = True


class RoutingRulePatch(BaseModel):
    severity:    str | None = Field(default=None, pattern="^(critical|warning|info)$")
    match_label: str | None = Field(default=None, min_length=1, max_length=120)
    channel:     str | None = Field(default=None, min_length=1, max_length=120)
    recipient:   str | None = Field(default=None, min_length=1, max_length=200)
    note:        str | None = Field(default=None, max_length=400)
    enabled:     bool | None = None


def _shape_routing(r: dict[str, Any]) -> dict[str, Any]:
    return {
        "id":          r["id"],
        "severity":    r["severity"],
        "match_label": r["match_label"],
        "channel":     r["channel"],
        "recipient":   r["recipient"],
        "note":        r["note"],
        "enabled":     r["enabled"],
        "managed_by":  r["managed_by"],
        "updated_at":  r["updated_at"].isoformat() if r.get("updated_at") else None,
    }


@router.get("/active")
async def active_alerts(user: UserCtx = Depends(get_user),
                        limit: int = Query(default=50, ge=1, le=500)
                        ) -> dict[str, Any]:
    """Pull active alerts from Prometheus's /api/v1/alerts. Returns the
    raw shape (group/labels/annotations/state/firing-since) plus a
    short summary table the admin UI renders directly."""
    await _require_capability(user, "view_ops_console")

    alerts: list[dict[str, Any]] = []
    err: str | None = None
    t0 = time.perf_counter()
    try:
        async with httpx.AsyncClient(timeout=5.0) as c:
            r = await c.get(f"{PROMETHEUS_URL}/api/v1/alerts")
        if r.status_code == 200:
            data = (r.json() or {}).get("data") or {}
            alerts = data.get("alerts") or []
    except httpx.RequestError as e:
        err = str(e)

    summary = []
    for a in alerts[:limit]:
        labels = a.get("labels") or {}
        ann = a.get("annotations") or {}
        summary.append({
            "name":          labels.get("alertname") or "(unknown)",
            "severity":      labels.get("severity") or "info",
            "service":       labels.get("service") or labels.get("job") or "",
            "state":         a.get("state"),
            "active_since":  a.get("activeAt") or a.get("startsAt"),
            "summary":       ann.get("summary") or ann.get("description") or "",
        })

    await ops_db.log_gateway_query(
        user=user, method="GET", path="/api/alerts/active",
        mart_scope=["prometheus.alerts"], filters={},
        row_count=len(summary), byte_count=None,
        latency_ms=int((time.perf_counter() - t0) * 1000),
        http_status=200 if err is None else 502,
        policy_decision="allow", denied_reason=err)
    return {"alerts": summary, "raw_count": len(alerts),
            "source": PROMETHEUS_URL, "error": err}


@router.get("/routing")
async def routing_rules(user: UserCtx = Depends(get_user)
                        ) -> list[dict[str, Any]]:
    """All alert-routing rules from ops_governance.alert_routing, ordered by
    severity (critical→warning→info) then id. Admin dashboard renders + edits."""
    await _require_capability(user, "view_ops_console")
    try:
        pool = await ops_db.ensure_pool()
        async with pool.acquire() as conn:
            rows = await conn.fetch("""
                SELECT id, severity, match_label, channel, recipient, note,
                       enabled, managed_by, updated_at
                FROM ops_governance.alert_routing
                ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1
                                       ELSE 2 END, id;
            """)
    except UndefinedTableError:
        # Cold-boot init gap: 29_alert_routing.sql not applied yet. Degrade to an
        # empty rule set (the widget shows "no rules" instead of a 500 banner)
        # rather than surfacing a raw stack trace to the operator.
        log.warning("ops_governance.alert_routing missing — returning empty routing set")
        return []
    return [_shape_routing(dict(r)) for r in rows]


@router.post("/routing")
async def create_routing_rule(
        user: UserCtx = Depends(get_user),
        body: RoutingRuleIn = Body(...)) -> dict[str, Any]:
    """Create an operator-authored routing rule (managed_by='runtime')."""
    await _require_capability(user, "view_ops_console")
    pool = await ops_db.ensure_pool()
    async with pool.acquire() as conn:
        row = await conn.fetchrow("""
            INSERT INTO ops_governance.alert_routing
                (severity, match_label, channel, recipient, note, enabled, managed_by)
            VALUES ($1, $2, $3, $4, $5, $6, 'runtime')
            RETURNING id, severity, match_label, channel, recipient, note,
                      enabled, managed_by, updated_at;
        """, body.severity, body.match_label, body.channel, body.recipient,
             body.note, body.enabled)
    return _shape_routing(dict(row))


@router.patch("/routing/{rule_id}")
async def update_routing_rule(
        rule_id: str, user: UserCtx = Depends(get_user),
        body: RoutingRulePatch = Body(...)) -> dict[str, Any]:
    """Edit a routing rule. Any edit stamps managed_by='runtime' so the row is
    protected from the cold-boot seed upsert."""
    await _require_capability(user, "view_ops_console")
    fields = body.model_dump(exclude_none=True)
    if not fields:
        raise HTTPException(400, "no fields to update")
    cols = list(fields.keys())
    set_sql = ", ".join(f"{c} = ${i+2}" for i, c in enumerate(cols))
    pool = await ops_db.ensure_pool()
    async with pool.acquire() as conn:
        row = await conn.fetchrow(f"""
            UPDATE ops_governance.alert_routing
               SET {set_sql}, managed_by = 'runtime', updated_at = now()
             WHERE id = $1
            RETURNING id, severity, match_label, channel, recipient, note,
                      enabled, managed_by, updated_at;
        """, rule_id, *[fields[c] for c in cols])
    if row is None:
        raise HTTPException(404, "routing rule not found")
    return _shape_routing(dict(row))


@router.delete("/routing/{rule_id}")
async def delete_routing_rule(
        rule_id: str, user: UserCtx = Depends(get_user)) -> dict[str, Any]:
    """Delete a routing rule (seed or runtime)."""
    await _require_capability(user, "view_ops_console")
    pool = await ops_db.ensure_pool()
    async with pool.acquire() as conn:
        gone = await conn.fetchval("""
            DELETE FROM ops_governance.alert_routing WHERE id = $1 RETURNING id;
        """, rule_id)
    if gone is None:
        raise HTTPException(404, "routing rule not found")
    return {"id": gone, "deleted": True}


# ─── Alert subscriptions (per-user CRUD → ops_workspace.subscription) ────────
# A subscription is owner-scoped SELF-subscription: "notify ME when <metric> on
# <disease × geography> crosses <threshold>". Recipient = the owner's own email
# (looked up by the evaluator), NOT arbitrary addresses — that keeps it secure
# (no unverified-recipient spam vector) and honest (you can only subscribe
# yourself). The disease-widget "Subscribe" button and the Settings alert
# manager (st-alert-subs) both drive these. Fired notifications land in
# ops_workspace.alert_notification (evaluator DAG, P3.1 slice 2).

# A subscription is now authored over ANY alertable metric (see
# app/alert_metrics.py), not just disease. The firing rule is
# {metric, scope:{dim:value,…}, op, threshold, cadence}. The legacy
# disease/geography top-level fields stay accepted (the disease widgets +
# older clients still send them) and are folded into `scope` on write, so
# existing disease subscriptions validate + fire unchanged.
class AlertSubIn(BaseModel):
    metric:    str   = Field(default="alarm_probability", max_length=60)
    scope:     dict[str, str] = Field(default_factory=dict)
    op:        str | None = Field(default=None, pattern=r"^(>=|>|<=|<)$")
    threshold: float
    cadence:   str   = Field(default="realtime",
                             pattern="^(realtime|daily|weekly)$")
    # legacy fields (disease-widget Subscribe button / older callers)
    disease:   str | None = Field(default=None, max_length=60)
    geography: str | None = Field(default=None, max_length=80)


class AlertSubPatch(BaseModel):
    status: str = Field(pattern="^(active|paused)$")


def _signature(metric: str, scope: dict[str, str]) -> str:
    """Stable identity for dedup: one subscription per (owner, metric, scope).
    Re-subscribing the same scope updates it rather than duplicating. The
    disease metric keeps its ORIGINAL signature format so already-stored disease
    rows upsert in place rather than forking a duplicate."""
    if metric == "alarm_probability":
        return (f"disease:{scope.get('disease', 'all')}"
                f"|geo:{scope.get('geography', 'all')}|metric:{metric}")
    md = alert_metrics.get(metric)
    dims = md.scope_dims if md else ()
    parts = "|".join(f"{d.key}:{scope.get(d.key, 'all')}" for d in dims)
    return f"metric:{metric}|{parts}"


def _parse_spec(r: dict[str, Any]) -> dict[str, Any]:
    import json as _json
    spec = r.get("trigger_spec")
    if isinstance(spec, str):
        try: spec = _json.loads(spec)
        except Exception: spec = {}
    return spec or {}


def _shape_sub(r: dict[str, Any]) -> dict[str, Any]:
    spec = _parse_spec(r)
    metric = spec.get("metric", "alarm_probability")
    md = alert_metrics.get(metric)
    scope = alert_metrics.effective_scope(spec, md) if md else dict(spec.get("scope") or {})
    return {
        "id":            str(r["id"]),
        "metric":        metric,
        "metric_label":  md.label if md else metric,
        "unit":          md.unit if md else "",
        "scope":         scope,
        "op":            spec.get("op", md.default_op if md else ">="),
        "threshold":     spec.get("threshold"),
        "cadence":       spec.get("cadence", "realtime"),
        "channels":      list(r.get("channels") or ["email"]),
        "status":        r["status"],
        "created_at":    r["created_at"].isoformat() if r.get("created_at") else None,
        "last_fired_at": r["last_fired_at"].isoformat() if r.get("last_fired_at") else None,
        "fire_count":    r.get("fire_count", 0),
        # legacy keys — the disease modal + st-alert-subs still read these.
        "disease":       scope.get("disease", "all"),
        "geography":     scope.get("geography", scope.get("region", "all")),
    }


@router.get("/metrics")
async def alert_metric_catalogue(
        user: UserCtx = Depends(get_user)) -> dict[str, Any]:
    """The declarative catalogue of alertable metrics (app/alert_metrics.py):
    key, label, unit, the mart it reads, the scope dimensions it supports (with
    option lists), the default comparator and the threshold bounds/kind. Drives
    the internal-bi + admin alert-authoring surfaces and the assistant chip.
    Authenticated-only; it is catalogue metadata, not data."""
    return {"metrics": alert_metrics.catalogue()}


@router.get("/subscriptions")
async def list_my_subscriptions(
        user: UserCtx = Depends(get_user),
        limit: int = Query(default=100, ge=1, le=500)) -> list[dict[str, Any]]:
    """The caller's own alert subscriptions (owner = kc_sub). Never another
    user's — returns [] for an unauthenticated session rather than 401 so the
    Settings widget renders an honest empty state."""
    if not user.kc_sub:
        return []
    pool = await ops_db.ensure_pool()
    async with pool.acquire() as conn:
        rows = await conn.fetch("""
            SELECT id, trigger_spec, channels, status,
                   created_at, last_fired_at, fire_count
            FROM ops_workspace.subscription
            WHERE owner = $1::uuid
            ORDER BY created_at DESC
            LIMIT $2;
        """, user.kc_sub, limit)
    return [_shape_sub(dict(r)) for r in rows]


@router.post("/subscriptions")
async def create_subscription(
        user: UserCtx = Depends(get_user),
        body: AlertSubIn = Body(...)) -> dict[str, Any]:
    if not user.kc_sub:
        raise HTTPException(401, "authenticated session required")
    import json as _json
    # Fold any legacy disease/geography fields into the generic scope, then
    # validate the whole rule against the metric registry (unknown metric,
    # out-of-bounds threshold, unknown/invalid scope dim → 400).
    scope_in = dict(body.scope or {})
    if body.disease is not None and "disease" not in scope_in:
        scope_in["disease"] = body.disease
    if body.geography is not None and "geography" not in scope_in:
        scope_in["geography"] = body.geography
    try:
        metric, scope, op, threshold = alert_metrics.validate_rule(
            body.metric, scope_in, body.op, body.threshold)
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    sig = _signature(metric, scope)
    trigger: dict[str, Any] = {"metric": metric, "scope": scope, "op": op,
                               "threshold": threshold, "cadence": body.cadence}
    # Keep the pre-generalization top-level disease/geography keys for the
    # disease metric so any older reader still finds them.
    if metric == "alarm_probability":
        trigger["disease"] = scope.get("disease", "all")
        trigger["geography"] = scope.get("geography", "all")
    pool = await ops_db.ensure_pool()
    async with pool.acquire() as conn:
        # Upsert on (owner, widget_signature): re-subscribing the same scope
        # updates the threshold/cadence + reactivates, never duplicates.
        row = await conn.fetchrow("""
            INSERT INTO ops_workspace.subscription
                (owner, widget_signature, trigger_spec, channels, status, created_at)
            VALUES ($1::uuid, $2, $3::jsonb, '{email}', 'active', now())
            ON CONFLICT (owner, widget_signature) DO UPDATE
              SET trigger_spec = EXCLUDED.trigger_spec, status = 'active'
            RETURNING id, trigger_spec, channels, status,
                      created_at, last_fired_at, fire_count;
        """, user.kc_sub, sig, _json.dumps(trigger))
    return _shape_sub(dict(row))


@router.patch("/subscriptions/{sub_id}")
async def set_subscription_status(
        sub_id: str, user: UserCtx = Depends(get_user),
        body: AlertSubPatch = Body(...)) -> dict[str, Any]:
    """Pause / resume an alert (owner-scoped)."""
    if not user.kc_sub:
        raise HTTPException(401, "authenticated session required")
    pool = await ops_db.ensure_pool()
    async with pool.acquire() as conn:
        st = await conn.fetchval("""
            UPDATE ops_workspace.subscription
               SET status = $3
             WHERE id = $1::uuid AND owner = $2::uuid
             RETURNING status;
        """, sub_id, user.kc_sub, body.status)
    if st is None:
        raise HTTPException(404, "not found or not yours")
    return {"id": sub_id, "status": st}


@router.delete("/subscriptions/{sub_id}")
async def delete_subscription(
        sub_id: str, user: UserCtx = Depends(get_user)) -> dict[str, Any]:
    if not user.kc_sub:
        raise HTTPException(401, "authenticated session required")
    pool = await ops_db.ensure_pool()
    async with pool.acquire() as conn:
        n = await conn.fetchval("""
            DELETE FROM ops_workspace.subscription
             WHERE id = $1::uuid AND owner = $2::uuid
             RETURNING 1;
        """, sub_id, user.kc_sub)
    if n is None:
        raise HTTPException(404, "not found or not yours")
    return {"id": sub_id, "deleted": True}


# ─── Alert evaluation + fired notifications (P3.1 slice 2, generalized) ──────
# Each active subscription names a METRIC (app/alert_metrics.py). The evaluator
# resolves each metric's live signal ONCE per run (the per-metric signal
# resolver reads the right mart through Trino — disease alarm probability, the
# supply stockout rate, months-of-supply, …), then matches every subscription's
# scope + comparator against it (alert_metrics.match_subscription). A crossing
# fires an owner-scoped ops_workspace.alert_notification (idempotent per period
# via the uq_alert_notification_dedup unique index) and best-effort emails the
# owner. Scheduling = the alert_evaluation Airflow DAG; admins can also trigger
# it on demand. The disease path is byte-identical to before — it is just one
# entry in the registry now.


def _email_for(md, hit: dict, s) -> tuple[str, str]:
    """Subject + body for a fired alert's owner email. The disease metric keeps
    its ORIGINAL wording; every other metric gets a generic (but honest) note."""
    name = s["full_name"] or ""
    if md.key == "alarm_probability":
        code = hit["scope"].get("disease")
        reg = hit["scope"].get("geography")
        dlabel = alert_metrics._CODE_LABEL.get(code, code)
        rname = alert_metrics._REGION_NAME.get(reg, reg)
        return (f"[NHDW alert] {dlabel} — {rname}",
                f"Hello {name},\n\n{hit['message']}\n\n"
                f"You are receiving this because you subscribed to "
                f"disease-surveillance alerts on the NHDW dashboard.\n")
    return (f"[NHDW alert] {md.label}",
            f"Hello {name},\n\n{hit['message']}\n\n"
            f"You are receiving this because you subscribed to NHDW "
            f"{md.label} alerts on the dashboard.\n")


async def _run_evaluation() -> dict[str, Any]:
    """Match every active subscription against its metric's latest signal + fire
    idempotent notifications (per signal period). Best-effort email per firing.
    Each metric's signal is resolved at most ONCE per run and cached."""
    evaluated = fired = emailed = 0
    signals: dict[str, alert_metrics.Signal] = {}
    pool = await ops_db.ensure_pool()
    async with pool.acquire() as conn:
        subs = await conn.fetch("""
            SELECT s.id, s.owner, s.trigger_spec, s.channels,
                   u.email, u.full_name
            FROM ops_workspace.subscription s
            JOIN ops_identity."user" u ON u.kc_sub = s.owner
            WHERE s.status = 'active';
        """)
        for s in subs:
            evaluated += 1
            spec = _parse_spec(s)
            metric = spec.get("metric") or "alarm_probability"
            md = alert_metrics.get(metric)
            if md is None:
                continue                                # unknown metric ⇒ no signal
            if metric not in signals:
                try:
                    signals[metric] = await md.signal()
                except Exception as exc:                # noqa: BLE001
                    log.warning("alert signal for metric %s failed: %s", metric, exc)
                    signals[metric] = alert_metrics.Signal(cells={}, present={})
            hits = alert_metrics.match_subscription(spec, signals)
            if not hits:
                continue
            want_email = "email" in list(s["channels"] or ["email"])
            any_new = False
            for h in hits:
                row = await conn.fetchrow("""
                    INSERT INTO ops_workspace.alert_notification
                      (subscription_id, owner, disease, geography, metric,
                       metric_value, threshold, signal_period, message)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
                    ON CONFLICT (subscription_id, disease, geography, signal_period)
                    DO NOTHING
                    RETURNING id;
                """, s["id"], s["owner"], h["disease_slot"], h["geography_slot"],
                     h["metric"], h["value"], h["threshold"], h["period"],
                     h["message"])
                if row is None:
                    continue                            # already fired this period
                fired += 1
                any_new = True
                if want_email and s["email"]:
                    subject, bodytext = _email_for(md, h, s)
                    ok = await mailer.send(s["email"], subject, bodytext)
                    if ok:
                        emailed += 1
                        await conn.execute(
                            "UPDATE ops_workspace.alert_notification "
                            "SET emailed = true WHERE id = $1;", row["id"])
            if any_new:
                await conn.execute("""
                    UPDATE ops_workspace.subscription
                       SET fire_count = fire_count + 1, last_fired_at = now()
                     WHERE id = $1;
                """, s["id"])
    return {"subscriptions_evaluated": evaluated,
            "signals": {k: len(v.cells) for k, v in signals.items()},
            "notifications_fired": fired, "emails_sent": emailed}


def _service_authorized(x_eval_token: str | None) -> bool:
    tok = settings.ALERT_EVAL_TOKEN
    return bool(tok) and x_eval_token == tok


@router.post("/evaluate")
async def evaluate_alerts(
        request: Request,
        x_eval_token: str | None = Header(default=None, alias="X-Eval-Token")
        ) -> dict[str, Any]:
    """Evaluate every active subscription against the latest forecast and fire
    notifications. Authorized either by the service token (Airflow
    alert_evaluation DAG — no bearer) or by an admin on demand (OPA-gated).
    Idempotent per forecast week — safe to call repeatedly."""
    if not _service_authorized(x_eval_token):
        # No service token → require an admin bearer with the ops-console
        # capability. get_user 401s on a missing bearer and _require_capability
        # 403s without the cap; both translate to one combined 403.
        try:
            user = await get_user(
                request,
                authorization=request.headers.get("authorization"),
                x_mock_user=request.headers.get("x-mock-user"),
                x_mock_role=request.headers.get("x-mock-role"))
            await _require_capability(user, "view_ops_console")
        except HTTPException:
            raise HTTPException(403, "admin or valid service token required")
    t0 = time.perf_counter()
    summary = await _run_evaluation()
    log.info("alert evaluation %s", summary)
    return {**summary, "latency_ms": int((time.perf_counter() - t0) * 1000)}


def _shape_notif(r: dict[str, Any]) -> dict[str, Any]:
    metric = r.get("metric") or "alarm_probability"
    md = alert_metrics.get(metric)
    dis_label, region_name = alert_metrics.notif_labels(
        metric, r.get("disease"), r.get("geography"))
    return {
        "id":            str(r["id"]),
        "disease":       r.get("disease"),
        "disease_label": dis_label,
        "geography":     r.get("geography"),
        "region_name":   region_name,
        "metric":        metric,
        "metric_label":  md.label if md else metric,
        "unit":          md.unit if md else "",
        "value":         float(r["metric_value"]) if r.get("metric_value") is not None else None,
        "threshold":     float(r["threshold"]) if r.get("threshold") is not None else None,
        "signal_period": r.get("signal_period"),
        "message":       r.get("message"),
        "fired_at":      r["fired_at"].isoformat() if r.get("fired_at") else None,
        "read_at":       r["read_at"].isoformat() if r.get("read_at") else None,
        "read":          r.get("read_at") is not None,
        "emailed":       r.get("emailed", False),
    }


@router.get("/notifications")
async def list_notifications(
        user: UserCtx = Depends(get_user),
        unread_only: bool = Query(default=False),
        limit: int = Query(default=50, ge=1, le=200)) -> dict[str, Any]:
    """The caller's fired alert notifications (owner = kc_sub) + unread count
    for the topbar bell badge. Honest empty state for anon sessions."""
    if not user.kc_sub:
        return {"notifications": [], "unread_count": 0}
    pool = await ops_db.ensure_pool()
    async with pool.acquire() as conn:
        unread = await conn.fetchval(
            "SELECT count(*) FROM ops_workspace.alert_notification "
            "WHERE owner = $1::uuid AND read_at IS NULL;", user.kc_sub)
        q = ("SELECT id, disease, geography, metric, metric_value, threshold, "
             "signal_period, message, fired_at, read_at, emailed "
             "FROM ops_workspace.alert_notification WHERE owner = $1::uuid ")
        if unread_only:
            q += "AND read_at IS NULL "
        q += "ORDER BY fired_at DESC LIMIT $2;"
        rows = await conn.fetch(q, user.kc_sub, limit)
    return {"notifications": [_shape_notif(dict(r)) for r in rows],
            "unread_count": int(unread or 0)}


@router.post("/notifications/{notif_id}/read")
async def mark_notification_read(
        notif_id: str, user: UserCtx = Depends(get_user)) -> dict[str, Any]:
    if not user.kc_sub:
        raise HTTPException(401, "authenticated session required")
    pool = await ops_db.ensure_pool()
    async with pool.acquire() as conn:
        n = await conn.fetchval("""
            UPDATE ops_workspace.alert_notification
               SET read_at = now()
             WHERE id = $1::uuid AND owner = $2::uuid AND read_at IS NULL
             RETURNING 1;
        """, notif_id, user.kc_sub)
    return {"id": notif_id, "read": True, "changed": n is not None}


@router.post("/notifications/read-all")
async def mark_all_notifications_read(
        user: UserCtx = Depends(get_user)) -> dict[str, Any]:
    if not user.kc_sub:
        raise HTTPException(401, "authenticated session required")
    pool = await ops_db.ensure_pool()
    async with pool.acquire() as conn:
        status = await conn.execute("""
            UPDATE ops_workspace.alert_notification
               SET read_at = now()
             WHERE owner = $1::uuid AND read_at IS NULL;
        """, user.kc_sub)
    marked = int(status.split()[-1]) if status else 0
    return {"marked": marked}
