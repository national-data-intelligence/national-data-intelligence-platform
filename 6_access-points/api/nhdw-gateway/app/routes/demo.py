"""demo.py — the demo-control contract.

WHAT THIS IS. Five endpoints that let an external console drive this deployment
during a demo: is it up, which country is it showing, switch country, run a
scripted action, how is that going. NHDW implements them here; any other
Palladium project implements the same five however it likes. The console stays
ignorant of what is behind them, which is the whole point — adding a project
becomes a database row rather than an integration.

    GET   /api/demo/health      up? degraded? which components
    GET   /api/demo/profile     active profile + what else is installed
    POST  /api/demo/profile     switch → job id
    POST  /api/demo/action/{id} run a scripted action → job id
    GET   /api/demo/job/{id}    stage-by-stage progress for either of those

AUTHORISATION. Everything that mutates requires the demo-control service token
(`DEMO_CONTROL_TOKEN`), the same shared-secret pattern the DQ detector uses. An
absent token disables the mutating half entirely rather than falling back to
something weaker — a console that cannot swap a profile is an inconvenience, an
open endpoint that can is not. `/health` stays open so the console can show a
status tile before anyone signs in.

WHAT A SWAP ACTUALLY COSTS. A profile has three layers and they are not
comparable:

    presentation   copy, geography, branding   seconds — done here, in-process
    appsec         people, roles, policy       ~a minute — seed script
    data           source replicas → pipeline  a full pipeline run

Only `presentation` is applied in this process. The other two are long-running
host operations that need kubectl and the seed scripts, so this route records
the request as a job and reports honestly that an operator path has to run it.
Pretending otherwise would let the console show a green tick over a warehouse
that never changed.
"""
from __future__ import annotations

import asyncio
import logging
import time
import uuid
from typing import Any, Literal

import httpx
from fastapi import APIRouter, Body, Header, HTTPException
from pydantic import BaseModel, Field

from . import profile as profile_route
from .. import demo_overlay, mailer
from ..settings import settings

log = logging.getLogger("gateway.demo")
router = APIRouter(prefix="/api/demo", tags=["demo"])

Layer = Literal["presentation", "appsec", "data"]

# ── jobs ────────────────────────────────────────────────────────────────────
# In-memory and deliberately so: a job describes one demo operation that lasts
# seconds to minutes, and a gateway restart mid-swap is itself the answer to
# "did it finish". Durable history belongs in the console's activity log, which
# is the thing anyone actually audits.
_JOBS: dict[str, dict[str, Any]] = {}
_JOB_CAP = 200


def _new_job(kind: str, detail: str, stages: list[str]) -> dict[str, Any]:
    if len(_JOBS) >= _JOB_CAP:
        for key in sorted(_JOBS, key=lambda k: _JOBS[k]["started_at"])[: _JOB_CAP // 4]:
            _JOBS.pop(key, None)
    job = {
        "id": uuid.uuid4().hex[:12],
        "kind": kind,
        "detail": detail,
        "state": "running",
        "started_at": time.time(),
        "finished_at": None,
        "stages": [{"name": s, "state": "waiting", "note": None,
                    "started_at": None, "finished_at": None} for s in stages],
        "error": None,
    }
    _JOBS[job["id"]] = job
    return job


def _stage(job: dict[str, Any], name: str, state: str, note: str | None = None) -> None:
    for s in job["stages"]:
        if s["name"] == name:
            if state == "running" and s["started_at"] is None:
                s["started_at"] = time.time()
            if state in ("done", "failed", "skipped"):
                s["finished_at"] = time.time()
            s["state"] = state
            if note:
                s["note"] = note
            return


def _finish(job: dict[str, Any], state: str, error: str | None = None) -> None:
    job["state"] = state
    job["error"] = error
    job["finished_at"] = time.time()


def _job_view(job: dict[str, Any]) -> dict[str, Any]:
    now = time.time()
    return {
        **{k: v for k, v in job.items() if k != "stages"},
        "elapsed_s": round((job["finished_at"] or now) - job["started_at"], 1),
        "stages": [
            {**s, "elapsed_s": round(((s["finished_at"] or now) - s["started_at"]), 1)
                    if s["started_at"] else None}
            for s in job["stages"]
        ],
    }


# ── auth ────────────────────────────────────────────────────────────────────

def _require_control(token: str | None) -> None:
    configured = getattr(settings, "DEMO_CONTROL_TOKEN", "") or ""
    if not configured:
        raise HTTPException(
            503, "demo control is disabled on this deployment "
                 "(no DEMO_CONTROL_TOKEN configured)")
    if token != configured:
        raise HTTPException(403, "bad demo-control token")


# ── health ──────────────────────────────────────────────────────────────────

@router.get("/health")
async def health() -> dict[str, Any]:
    """Is this deployment demo-ready?

    Deliberately more than a ping. A gateway that answers while the warehouse is
    empty is not something you want to walk into a meeting with, so this reports
    the components a demo actually depends on and lets the console decide what
    to show."""
    components: list[dict[str, Any]] = []

    async def probe(name: str, coro, detail: str = "") -> None:
        started = time.perf_counter()
        try:
            ok = bool(await asyncio.wait_for(coro, timeout=5))
            components.append({"name": name, "ok": ok, "detail": detail,
                               "ms": int((time.perf_counter() - started) * 1000)})
        except Exception as exc:                                # noqa: BLE001
            components.append({"name": name, "ok": False, "detail": str(exc)[:120],
                               "ms": int((time.perf_counter() - started) * 1000)})

    async def ops_db_ok() -> bool:
        from .. import ops_db
        pool = await ops_db.ensure_pool()
        async with pool.acquire() as conn:
            return await conn.fetchval("SELECT 1") == 1

    async def marts_ok() -> bool:
        from .. import trino_client
        res = await trino_client.query(
            "SELECT count(*) AS n FROM marts.bi_quality.mart_data_quality")
        rows = res.get("rows") or []
        return bool(rows) and int(rows[0].get("n") or 0) > 0

    await probe("operations database", ops_db_ok())
    await probe("marts", marts_ok(), "the numbers every dashboard reads")

    profile_ok = True
    try:
        installed = profile_route.list_profiles()
    except Exception:                                           # noqa: BLE001
        installed, profile_ok = [], False
    components.append({"name": "country profiles", "ok": profile_ok and bool(installed),
                       "detail": f"{len(installed)} installed", "ms": 0})

    healthy = all(c["ok"] for c in components)
    return {
        "ok": healthy,
        "state": "live" if healthy else "degraded",
        "components": components,
        "active_profile": profile_route.active_key(),
        "checked_at": time.time(),
    }


# ── profile ─────────────────────────────────────────────────────────────────

@router.get("/profile")
async def get_profile() -> dict[str, Any]:
    return {"active": profile_route.active_key(),
            "installed": profile_route.list_profiles()}


class SwapRequest(BaseModel):
    profile: str = Field(min_length=1, max_length=64)
    # Which layers to apply. Presentation alone is the fast path and covers
    # "show this as another country" — the case a colleague preparing a demo
    # actually wants. Including `data` means a pipeline run.
    layers: list[Layer] = Field(default_factory=lambda: ["presentation"])


@router.post("/profile")
async def swap_profile(body: SwapRequest = Body(...),
                       x_demo_token: str | None = Header(default=None,
                                                         alias="X-Demo-Token")) -> dict[str, Any]:
    """Switch the active profile.

    Returns a job immediately. The presentation layer is applied synchronously
    because it is a pointer write and a cache drop; the heavier layers are
    reported as requiring an operator path rather than silently skipped."""
    _require_control(x_demo_token)

    available = {p["key"] for p in profile_route.list_profiles()}
    if body.profile not in available:
        raise HTTPException(404, f"no profile '{body.profile}' installed on this host "
                                 f"(have: {', '.join(sorted(available)) or 'none'})")

    ordered = [l for l in ("presentation", "appsec", "data") if l in body.layers]
    if not ordered:
        raise HTTPException(400, "no layers requested")

    job = _new_job("profile-swap", f"{profile_route.active_key()} → {body.profile}",
                   ordered + ["verify"])

    try:
        if "presentation" in ordered:
            _stage(job, "presentation", "running")
            profile_route.set_active(body.profile)
            _stage(job, "presentation", "done",
                   "copy, geography and branding now serve the new profile")

        heavy = [l for l in ("appsec", "data") if l in ordered]
        if heavy:
            # The gateway cannot run these (no cluster shell, no docker socket)
            # and is not supposed to — but it CAN write its one host mount. The
            # request lands in swap-requests/, the host worker executes the same
            # canonical scripts a cold boot runs, and progress comes back through
            # swap-status/<job>.json, which _job_view merges. One orchestration
            # path; the button just presses it.
            _enqueue_swap(job["id"], body.profile, heavy)
            for l in heavy:
                _stage(job, l, "waiting", "queued for the host worker")
            _stage(job, "verify", "running")
            active = profile_route.active_key()
            if active != body.profile:
                raise RuntimeError(f"pointer says '{active}' after writing '{body.profile}'")
            _stage(job, "verify", "done",
                   f"presentation serves {active}; heavier layers run behind this job")
            # deliberately NOT finished: the worker's status file completes it
        else:
            _stage(job, "verify", "running")
            active = profile_route.active_key()
            if active != body.profile:
                raise RuntimeError(f"pointer says '{active}' after writing '{body.profile}'")
            _stage(job, "verify", "done", f"serving {active}")
            _finish(job, "succeeded")
    except Exception as exc:                                    # noqa: BLE001
        log.exception("demo: profile swap failed")
        _finish(job, "failed", str(exc)[:300])

    return _job_view(job)


def _swap_dirs():
    from .profile import STATE_DIR
    req = STATE_DIR / "swap-requests"; st = STATE_DIR / "swap-status"
    req.mkdir(parents=True, exist_ok=True); st.mkdir(parents=True, exist_ok=True)
    return req, st


def _enqueue_swap(job_id: str, profile: str, layers: list[str]) -> None:
    import json as _json
    req, st = _swap_dirs()
    # one swap at a time: two concurrent pipeline runs interleave writes to the
    # same warehouse, so a second request is refused rather than queued blind
    for f in st.glob("*.json"):
        try:
            doc = _json.loads(f.read_text())
        except Exception:                                       # noqa: BLE001
            continue
        if doc.get("state") == "running":
            raise HTTPException(409, f"a profile swap is already running "
                                     f"(job {doc.get('job_id')}) — wait for it")
    payload = {"job_id": job_id, "profile": profile,
               "layers": ",".join(layers), "requested_at": time.time()}
    tmp = req / f".{job_id}.tmp"
    tmp.write_text(_json.dumps(payload))
    tmp.rename(req / f"{job_id}.json")


_WORKER_STAGES = ("appsec", "keycloak-cast", "gateway-restart", "sources", "pipeline")


def _merge_worker_status(job_id: str, view: dict[str, Any]) -> dict[str, Any]:
    """Fold the host worker's status file into a job view. Works on a live job
    AND with no in-memory job at all — the worker restarts this gateway during
    the appsec stage, so the file is the durable record and the memory copy is
    the cache."""
    import json as _json
    _, st = _swap_dirs()
    f = st / f"{job_id}.json"
    if not f.is_file():
        return view
    try:
        doc = _json.loads(f.read_text())
    except Exception:                                           # noqa: BLE001
        return view
    wstages = doc.get("stages") or {}
    have = {s["name"] for s in view.get("stages", [])}
    for name in _WORKER_STAGES:
        w = wstages.get(name)
        if not w:
            continue
        entry = {"name": name, "state": w.get("state"), "note": w.get("note"),
                 "started_at": None, "finished_at": None}
        if name in have:
            view["stages"] = [entry if s["name"] == name else s for s in view["stages"]]
        else:  # insert before the trailing verify stage
            idx = next((i for i, s in enumerate(view["stages"]) if s["name"] == "verify"),
                       len(view["stages"]))
            view["stages"].insert(idx, entry)
            have.add(name)
    if doc.get("state") in ("succeeded", "failed"):
        view["state"] = doc["state"]
        view["note"] = doc.get("note") or view.get("note")
        view["finished_at"] = doc.get("updated_at")
    return view


_HEAVY_NOTE = {
    "appsec": "not applied here — people, roles and policy are reseeded by "
              "seed-app-security.sh, which needs cluster access the gateway does not have",
    "data": "not applied here — swapping source replicas means re-running the "
            "pipeline end to end (sources-up.sh then seed-realistic.sh); it is a "
            "scheduled operation, not a request/response",
}


# ── actions ─────────────────────────────────────────────────────────────────
# A demo action is a named, reversible-where-possible thing a presenter can fire
# from the console, with a deep link to the page that shows its effect. They are
# declared rather than free-form so the console can render them and so the blast
# radius of each is written down.

ACTIONS: list[dict[str, Any]] = [
    {
        "id": "reset-profile",
        "label": "Reset to the default profile",
        "description": "Switches presentation back to the profile this deployment ships with.",
        "deep_link": "/",
        "reversible": True,
        "blast_radius": "presentation only — no data is written",
    },
    {
        "id": "refresh-dq",
        "label": "Re-run quality detection",
        "description": "Runs the data-quality detector so the incident queue reflects "
                       "the warehouse as it stands right now.",
        "deep_link": "/admin/quality",
        "reversible": True,
        "blast_radius": "writes incident rows; deduped by fingerprint, so a re-run "
                        "updates rather than accumulates",
    },
    {
        "id": "scenario-outbreak",
        "label": "Inject a disease-outbreak event",
        "description": "Raises a live outbreak signal (default: Cholera in Oromia) that "
                       "appears on the Disease Surveillance page and fires an alert email. "
                       "Optional body: {disease_code, disease_label, region_id, region_name, "
                       "magnitude, email}.",
        "deep_link": "/#disease",
        "reversible": True,
        "blast_radius": "read-layer overlay only (ops_workspace.demo_scenario); the real "
                        "marts are untouched. 'Clear demo scenarios' removes it. Sends one "
                        "alert email to the on-box mock inbox (Mailpit).",
    },
    {
        "id": "scenario-infra",
        "label": "Inject an infrastructure event",
        "description": "Takes a non-critical platform component offline (scales it to 0) so "
                       "the admin Topology lights it up as down and an infra alert email is "
                       "sent. Optional body: {target, component, email}.",
        "deep_link": "/admin/topology",
        "reversible": True,
        "blast_radius": "scales ONE deployment to 0 (default dbt-docs — a docs viewer, not a "
                        "data-path service). 'Clear demo scenarios' scales it back up. Sends "
                        "one alert email to the on-box mock inbox (Mailpit).",
    },
    {
        "id": "scenario-clear",
        "label": "Clear demo scenarios",
        "description": "Removes every active demo scenario overlay and scales any downed "
                       "infra component back up — the dashboards snap back to the true "
                       "warehouse.",
        "deep_link": "/",
        "reversible": True,
        "blast_radius": "deletes demo_scenario rows and restores replica counts; no real "
                        "data is affected either way.",
    },
]


# Default alert recipients (overridable per-call via the action body). Mail is
# redirected to the on-box Mailpit sink on the demo cluster, so these never reach
# a real inbox — they are the "to" line shown on screen.
_DEF_OUTBREAK_EMAIL = getattr(settings, "DEMO_ALERT_EMAIL", "") or "idsr-duty@moh.gov.et"
_DEF_INFRA_EMAIL = getattr(settings, "DEMO_ALERT_EMAIL", "") or "platform-ops@moh.gov.et"
# Infra target: a deliberately non-critical deployment to take offline for the demo.
_DEF_INFRA_TARGET = getattr(settings, "DEMO_INFRA_TARGET", "") or "dbt-docs"


async def _scale(name: str, replicas: int, ns: str | None = None) -> bool:
    """Set replicas on a Deployment via the gateway's in-cluster ServiceAccount
    (reuses topology's kube helpers). Best-effort: a failure is logged, never
    raised, so the rest of the demo action still runs."""
    try:
        from . import topology
        api = topology._kube_api()
        token = topology._kube_token()
        if not api or not token:
            return False
        ns = ns or topology._kube_ns()
        url = f"{api}/apis/apps/v1/namespaces/{ns}/deployments/{name}/scale"
        patch = {"spec": {"replicas": max(0, min(20, int(replicas)))}}
        headers = {"Authorization": f"Bearer {token}",
                   "Content-Type": "application/strategic-merge-patch+json"}
        async with httpx.AsyncClient(timeout=8, verify=topology._kube_ca()) as c:
            r = await c.patch(url, json=patch, headers=headers)
        if r.status_code >= 400:
            log.warning("demo scale %s->%s rejected: %s", name, replicas, r.text[:200])
            return False
        return True
    except Exception:                                           # noqa: BLE001
        log.warning("demo scale %s->%s failed", name, replicas, exc_info=True)
        return False


@router.get("/actions")
async def list_actions() -> dict[str, Any]:
    return {"actions": ACTIONS}


@router.post("/action/{action_id}")
async def run_action(action_id: str,
                     body: dict[str, Any] | None = Body(default=None),
                     x_demo_token: str | None = Header(default=None,
                                                       alias="X-Demo-Token")) -> dict[str, Any]:
    _require_control(x_demo_token)
    action = next((a for a in ACTIONS if a["id"] == action_id), None)
    if action is None:
        raise HTTPException(404, f"no demo action '{action_id}'")

    job = _new_job("demo-action", action["label"], ["run"])
    _stage(job, "run", "running")
    try:
        if action_id == "reset-profile":
            import os as _os
            default = _os.environ.get("NHDW_PROFILE", "et-v3")
            profile_route.set_active(default)
            _stage(job, "run", "done", f"serving {default}")
        elif action_id == "refresh-dq":
            from . import dq
            summary = await dq._run_detection()
            _stage(job, "run", "done",
                   f"{summary.get('findings', 0)} findings · "
                   f"{summary.get('open_flags', 0)} open")
        elif action_id == "scenario-outbreak":
            b = body or {}
            disease = str(b.get("disease_code") or "CHOL")
            dlabel = str(b.get("disease_label") or "Cholera")
            region = str(b.get("region_id") or "OR")
            region_name = str(b.get("region_name") or {
                "OR": "Oromia", "SO": "Somali", "AM": "Amhara", "TI": "Tigray",
                "AF": "Afar", "AA": "Addis Ababa", "DD": "Dire Dawa",
                "SN": "SNNPR", "BG": "Benishangul-Gumuz", "GA": "Gambela",
                "HA": "Harari", "SW": "South West"}.get(region, region))
            magnitude = int(b.get("magnitude") or 1200)
            recipient = str(b.get("email") or _DEF_OUTBREAK_EMAIL).strip()
            await demo_overlay.set_scenario(
                demo_overlay.KIND_DISEASE, f"{disease}:{region}",
                {"disease_code": disease, "disease_label": dlabel, "region_id": region,
                 "region_name": region_name, "magnitude": magnitude,
                 "weeks": int(b.get("weeks") or 2), "cfr_pct": float(b.get("cfr_pct") or 1.8)},
                label=f"{dlabel} outbreak — {region_name}", by="demo-console")
            subject = f"IDSR ALERT: {dlabel} outbreak signal — {region_name}"
            text = (f"An IDSR outbreak signal has crossed the alert threshold.\n\n"
                    f"Disease:   {dlabel} ({disease})\n"
                    f"Region:    {region_name} ({region})\n"
                    f"New cases (latest week): ~{magnitude}\n"
                    f"Status:    ACTIVE — field investigation recommended.\n\n"
                    f"View: https://internal-bi.20.84.70.78.nip.io/#disease\n"
                    f"— NHDW disease-surveillance alerting")
            sent = await mailer.send(recipient, subject, text)
            _stage(job, "run", "done",
                   f"outbreak overlay live ({dlabel} / {region_name}); alert email → "
                   f"{recipient} ({'sent' if sent else 'send failed'})")
        elif action_id == "scenario-infra":
            b = body or {}
            target = str(b.get("target") or _DEF_INFRA_TARGET)
            component = str(b.get("component") or target)
            recipient = str(b.get("email") or _DEF_INFRA_EMAIL).strip()
            scaled = await _scale(target, 0)
            await demo_overlay.set_scenario(
                demo_overlay.KIND_INFRA, target,
                {"target": target, "component": component, "prev_replicas": 1},
                label=f"Infrastructure event — {component} offline", by="demo-console")
            subject = f"INFRASTRUCTURE ALERT: {component} is DOWN"
            text = (f"A platform component has gone unreachable.\n\n"
                    f"Component:  {component}\n"
                    f"Deployment: {target}\n"
                    f"State:      0 replicas available\n"
                    f"The topology view shows the component offline; operator action or "
                    f"auto-recovery required.\n\n"
                    f"View: https://admin.20.84.70.78.nip.io/#topology\n"
                    f"— NHDW platform monitoring")
            sent = await mailer.send(recipient, subject, text)
            _stage(job, "run", "done",
                   f"{component} scaled to 0 ({'ok' if scaled else 'scale failed'}); "
                   f"alert email → {recipient} ({'sent' if sent else 'send failed'})")
        elif action_id == "scenario-clear":
            cleared = await demo_overlay.clear()
            restored: list[str] = []
            for s in cleared:
                if s.get("kind") == demo_overlay.KIND_INFRA:
                    tgt = (s.get("params") or {}).get("target")
                    if tgt:
                        if await _scale(tgt, int((s.get("params") or {}).get("prev_replicas", 1))):
                            restored.append(tgt)
            _stage(job, "run", "done",
                   f"cleared {len(cleared)} scenario(s)"
                   + (f"; restored {', '.join(restored)}" if restored else ""))
        _finish(job, "succeeded")
    except Exception as exc:                                    # noqa: BLE001
        log.exception("demo: action %s failed", action_id)
        _stage(job, "run", "failed", str(exc)[:200])
        _finish(job, "failed", str(exc)[:300])

    return {**_job_view(job), "deep_link": action["deep_link"]}


# ── jobs ────────────────────────────────────────────────────────────────────

@router.get("/job/{job_id}")
async def get_job(job_id: str) -> dict[str, Any]:
    job = _JOBS.get(job_id)
    if job is not None:
        return _merge_worker_status(job_id, _job_view(job))
    # Not in memory — the worker restarts this gateway mid-swap, and the
    # console keeps polling the same id. The status file is the durable record;
    # rebuild an honest view from it alone.
    skeleton = {"id": job_id, "kind": "profile-swap", "detail": "",
                "state": "running", "note": "gateway restarted during the swap; "
                "progress reconstructed from the host worker", "stages": [
                    {"name": "verify", "state": "done", "note": None,
                     "started_at": None, "finished_at": None}]}
    merged = _merge_worker_status(job_id, skeleton)
    if merged is skeleton and len(skeleton["stages"]) == 1 and \
            skeleton["stages"][0]["name"] == "verify" and not (
            _swap_dirs()[1] / f"{job_id}.json").is_file():
        raise HTTPException(404, "no such job (jobs are kept in memory and do not "
                                 "survive a gateway restart)")
    return merged
