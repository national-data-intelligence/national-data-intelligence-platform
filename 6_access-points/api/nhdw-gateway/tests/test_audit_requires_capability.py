#!/usr/bin/env python3
"""Regression test: the gateway access log is readable by operations roles only.

GET /api/audit/events returns usernames, full names, emails and client IPs. It
must refuse (403) callers whose roles grant neither view_audit nor
view_ops_console, including the anonymous public caller, and keep serving the
Security Officer (view_audit) and System Admin (view_ops_console).

No database: the role lookup and the audit query are replaced by stand-ins.
Run:  python3 tests/test_audit_requires_capability.py   (from the gateway root)
"""
from __future__ import annotations

import asyncio
import os
import sys
from contextlib import asynccontextmanager

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fastapi import HTTPException                  # noqa: E402

from app import ops_db, permissions                # noqa: E402
from app.auth import UserCtx                       # noqa: E402
from app.routes import audit                       # noqa: E402

CAPS = {
    "R-PUB-ANON": [],
    "R-DEC": ["assistant:interact"],
    "R-OPS-SEC": ["approve_privileged_action", "view_audit", "view_ops_console"],
    "R-OPS-ADM": ["edit_roles", "manage_users", "view_ops_console"],
}


class _Pool:
    @asynccontextmanager
    async def acquire(self):
        yield None


async def _ensure_pool():
    return _Pool()


async def _resolve_role_ids(conn, user):
    return [user.primary_role]


async def _role_capabilities(conn, rids):
    return [c for r in rids for c in CAPS[r]]


async def _paginated_audit(**kw):
    return {"rows": [{"actor_username": "someone"}], "total": 1}


def _user(role: str) -> UserCtx:
    return UserCtx(kc_sub="00000000-0000-4000-a000-000000000001", username=role.lower(),
                   realm="moh-staff", primary_role=role, roles=[role])


async def _call(role: str):
    return await audit.events(user=_user(role), page=1, page_size=50, q=None, decision=None,
                              method=None, status_class=None, since=None, until=None,
                              actor_sub=None, sort="ts", dir="desc")


def main() -> int:
    ops_db.ensure_pool = _ensure_pool
    ops_db.paginated_audit = _paginated_audit
    permissions._resolve_role_ids = _resolve_role_ids
    permissions._role_capabilities = _role_capabilities
    failures = 0
    for role, allowed in (("R-PUB-ANON", False), ("R-DEC", False), ("R-OPS-SEC", True), ("R-OPS-ADM", True)):
        try:
            res = asyncio.run(_call(role))
            ok = allowed and res.get("total") == 1
        except HTTPException as e:
            ok = (not allowed) and e.status_code == 403
        print(("PASS" if ok else "FAIL"), role, "allowed" if allowed else "refused")
        failures += 0 if ok else 1
    print("OK" if not failures else f"{failures} FAILED")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
