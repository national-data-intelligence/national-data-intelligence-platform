"""/api/audit — server-side paginated, filterable gateway access log for the
Admin Audit page. Only one page of rows crosses the wire per request; the KPI
aggregates are computed over the whole filtered set inside the same query."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query

from ..auth import UserCtx, get_user
from .. import ops_db, permissions

router = APIRouter(prefix="/api/audit", tags=["audit"])

# The access log names people (username, full name, email, client IP), so only
# operations roles may read it: Security Officer and Super-User hold view_audit,
# System Admin and the other ops roles reach it through the Admin console
# (view_ops_console). Anonymous and every non-ops role get 403.
_AUDIT_CAPABILITIES = {"view_audit", "view_ops_console"}


async def _require_audit_reader(user: UserCtx) -> None:
    pool = await ops_db.ensure_pool()
    async with pool.acquire() as conn:
        rids = await permissions._resolve_role_ids(conn, user)
        caps = await permissions._role_capabilities(conn, rids)
    if not _AUDIT_CAPABILITIES & set(caps):
        raise HTTPException(403, "missing capability: view_audit")


@router.get("/events")
async def events(
    user: UserCtx = Depends(get_user),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
    q: str | None = Query(None, description="free-text: path/method/actor/mart/filters"),
    decision: str | None = Query(None, pattern="^(allow|deny|error)$"),
    method: str | None = Query(None),
    status_class: str | None = Query(None, pattern="^([2345]xx)$"),
    since: str | None = Query(None, description="ISO timestamp lower bound (inclusive)"),
    until: str | None = Query(None, description="ISO timestamp upper bound (inclusive)"),
    actor_sub: str | None = Query(None, description="restrict to one actor kc_sub"),
    sort: str = Query("ts"),
    dir: str = Query("desc", pattern="^(asc|desc)$"),
) -> dict:
    await _require_audit_reader(user)
    return await ops_db.paginated_audit(
        q=(q.strip() or None) if q else None,
        decision=decision, method=method, status_class=status_class,
        since=since, until=until, actor_sub=actor_sub,
        sort=sort, direction=dir, page=page, page_size=page_size)
