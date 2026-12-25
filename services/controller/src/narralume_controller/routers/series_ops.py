"""Series management, three-tier dynamic state ledger, deterministic novel split & Temporal series production control (Stage S1 Modules 2-3)."""
from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any, Literal

from adapters.orchestrator_bridge import OrchestratorUnavailable
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import asc, desc, select
from sqlalchemy.orm import Session
from temporalio.service import RPCError

from .. import production, scheduling, series_activities, series_ledger
from ..config import settings
from ..db import get_db
from ..helpers import emit_event
from ..models import JobModel, ProjectModel, SeriesModel, ShotModel, WorkerModel, WorkflowRunModel

router = APIRouter(prefix="/api/v1/series", tags=["series-ops"])


def _must_series(db: Session, series_id: str) -> SeriesModel:
    s = db.get(SeriesModel, series_id)
    if s is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "剧集不存在"})
    return s


class SeriesUpdateReq(BaseModel):
    title: str | None = Field(default=None, max_length=200)
    logline: str | None = Field(default=None, max_length=4000)
    genre: str | None = Field(default=None, max_length=80)
    world_rules: str | None = None
    glossary: dict[str, Any] | None = None
    replace_glossary: bool = False
    style_lock: dict[str, Any] | None = None
    replace_style_lock: bool = False
    themes: list[str] | None = None
    static_bible: dict[str, Any] | None = None


@router.patch("/{series_id}")
def update_series(series_id: str, req: SeriesUpdateReq, db: Session = Depends(get_db)):
    s = _must_series(db, series_id)
    if req.title is not None and req.title.strip():
        s.title = req.title.strip()
    if req.logline is not None:
        s.logline = req.logline
    if req.genre is not None:
        s.genre = req.genre
    bible = series_ledger.normalize_story_bible(s.story_bible)
    static = dict(bible["static_bible"])
    if req.static_bible:
        static.update(req.static_bible)
    if req.world_rules is not None:
        static["world_rules"] = req.world_rules
    if req.glossary is not None:
        static["glossary"] = dict(req.glossary) if req.replace_glossary else {**dict(static.get("glossary") or {}), **req.glossary}
    if req.style_lock is not None:
        prev_lock = dict(static.get("style_lock") or {})
        if req.replace_style_lock:
            new_lock = dict(req.style_lock)
            if "reference_ids" not in new_lock and "reference_ids" in prev_lock:
                new_lock["reference_ids"] = prev_lock["reference_ids"]
            static["style_lock"] = new_lock
        else:
            static["style_lock"] = {**prev_lock, **req.style_lock}
    if req.themes is not None:
        static["themes"] = list(req.themes)
    bible["static_bible"] = static
    s.story_bible = bible
    emit_event(db, "series.updated", {"series_id": s.id, "title": s.title})
    db.commit()
    return {"id": s.id, "title": s.title, "logline": s.logline, "genre": s.genre, "static_bible": static, "ledger_revision": int(bible["confirmed_state"].get("ledger_revision") or 0)}


@router.get("/{series_id}/ledger")
def get_series_ledger(series_id: str, db: Session = Depends(get_db)):
    s = _must_series(db, series_id)
    bible = series_ledger.normalize_story_bible(s.story_bible)
    confirmed = bible["confirmed_state"]
    return {
        "series_id": s.id, "title": s.title, "ledger_revision": int(confirmed.get("ledger_revision") or 0),
        "static_bible": bible["static_bible"], "confirmed_state": confirmed,
        "draft_updates": bible["draft_updates"], "novel_index": bible.get("novel_index"),
    }


class LedgerCommitReq(BaseModel):
    expected_ledger_revision: int = Field(ge=0)
    episode_number: int = Field(default=1, ge=1)
    foreshadowing: list[dict[str, Any]] | None = None
    character_states: dict[str, Any] | None = None
    prop_ownership: dict[str, Any] | None = None
    truth_vs_reader: list[dict[str, Any]] | None = None
    episode_ending: Any = None
    episode_endings: dict[str, Any] | None = None
    author: str = Field(default="screenwriter", max_length=120)


@router.post("/{series_id}/ledger/commit")
def commit_series_ledger(series_id: str, req: LedgerCommitReq, db: Session = Depends(get_db)):
    delta = {k: getattr(req, k) for k in ("foreshadowing", "character_states", "prop_ownership", "truth_vs_reader", "episode_ending", "episode_endings") if getattr(req, k) is not None}
    return series_ledger.commit_ledger(db, series_id, expected_ledger_revision=req.expected_ledger_revision, episode_number=req.episode_number, delta=delta, author=req.author)


class SplitNovelReq(BaseModel):
    novel_text: str = Field(min_length=1)
    unit_override: str | None = None
    ignore_preamble: bool = True
    max_episodes: int | None = Field(default=None, ge=1, le=500)
    create_projects: bool = True
    aspect: str | None = None
    duration_seconds: int | None = Field(default=None, ge=5, le=3600)


@router.post("/{series_id}/split-novel")
def split_series_novel(series_id: str, req: SplitNovelReq, db: Session = Depends(get_db)):
    s = _must_series(db, series_id)
    return series_ledger.split_novel_to_series(db, s, **req.model_dump())


class SeriesProduceReq(BaseModel):
    episode_numbers: list[int] | None = None
    project_ids: list[str] | None = None
    pilot_gate_after: int = Field(default=0, ge=0, le=500)
    policy_preset: str = Field(default="balanced", max_length=60)
    mode: str = Field(default="auto", max_length=40)
    scope: str | None = Field(default=None, max_length=60)
    source: str | None = Field(default=None, max_length=60)
    strategy: str | None = Field(default=None, max_length=60)
    recipe_id: str | None = Field(default=None, max_length=120)
    reference_ids: list[str] = Field(default_factory=list)
    policy: dict[str, Any] = Field(default_factory=dict)
    budget_cap: dict[str, Any] | float | None = None
    video_queue_watermark: int | None = Field(default=None, ge=1, le=500)
    aux_backlog_limit: int | None = Field(default=None, ge=1, le=500)
    max_active_episodes: int | None = Field(default=None, ge=1, le=100)
    max_history_events: int | None = Field(default=None, ge=50, le=50000)
    queue_series_ids: list[str] = Field(default_factory=list)
    force_rewrite: bool = False


@router.post("/{series_id}/produce")
async def produce_series(series_id: str, req: SeriesProduceReq, db: Session = Depends(get_db)):
    s = _must_series(db, series_id)
    eps = list(db.scalars(select(ProjectModel).where(ProjectModel.series_id == series_id).order_by(asc(ProjectModel.episode_number))))
    if req.project_ids:
        wanted = set(req.project_ids)
        eps = [e for e in eps if e.id in wanted]
    elif req.episode_numbers:
        wanted_nums = set(req.episode_numbers)
        eps = [e for e in eps if int(e.episode_number or 0) in wanted_nums]
    if not eps:
        raise HTTPException(status_code=422, detail={"code": "no_episodes", "message": "该剧集下没有可生产的分集项目，请先拆章或创建分集"})
    for qsid in req.queue_series_ids:
        if db.get(SeriesModel, qsid) is None:
            raise HTTPException(status_code=404, detail={"code": "queued_series_not_found", "message": f"排队的后续剧集不存在：{qsid}"})

    bible = series_ledger.normalize_story_bible(s.story_bible)
    prev_run = dict(bible.get("production_run") or {})
    gen = int(prev_run.get("generation") or 0) + 1
    batch_id = f"series-run-{series_id}-g{gen}"
    policy = {
        **dict(req.policy or {}),
        "policy_preset": req.policy_preset, "mode": req.mode, "pilot_gate_after": req.pilot_gate_after,
        "force_rewrite": req.force_rewrite,
        **({"scope": req.scope} if req.scope else {}),
        **({"source": req.source} if req.source else {}),
        **({"strategy": req.strategy} if req.strategy else {}),
        **({"recipe_id": req.recipe_id} if req.recipe_id else {}),
        **({"reference_ids": list(dict.fromkeys(req.reference_ids))} if req.reference_ids else {}),
        **({"budget_cap": req.budget_cap} if req.budget_cap is not None else {}),
        **({"video_queue_watermark": req.video_queue_watermark} if req.video_queue_watermark is not None else {}),
        **({"aux_backlog_limit": req.aux_backlog_limit} if req.aux_backlog_limit is not None else {}),
        **({"max_active_episodes": req.max_active_episodes} if req.max_active_episodes is not None else {}),
        **({"max_history_events": req.max_history_events} if req.max_history_events is not None else {}),
    }
    state = {
        "series_id": series_id, "batch_id": batch_id, "episode_project_ids": [e.id for e in eps],
        "generation": gen, "completed_ids": [], "failed_ids": [], "skipped_ids": [],
        "paused": False, "approved_gates": [], "policy": policy, "queue_series_ids": list(req.queue_series_ids),
        "continue_as_new_count": 0,
    }
    bible["production_policy"] = policy
    bible["production_run"] = {"workflow_id": batch_id, "batch_id": batch_id, "generation": gen, "state": "RUNNING", "episode_project_ids": [e.id for e in eps], "queued_series_ids": list(req.queue_series_ids), "started_at": datetime.now(UTC).isoformat()}
    s.story_bible = bible
    emit_event(db, "series.production.started", {"series_id": series_id, "workflow_id": batch_id, "generation": gen, "episode_count": len(eps), "queued_series_ids": req.queue_series_ids, "production_policy": policy})
    try:
        await production.orchestrator.start_series_production(batch_id, state)
    except (OrchestratorUnavailable, RPCError) as exc:
        db.rollback()
        raise production.unavailable(exc) from exc
    db.commit()
    return {"series_id": series_id, "workflow_id": batch_id, "batch_id": batch_id, "generation": gen, "episode_count": len(eps), "episode_project_ids": [e.id for e in eps], "queued_series_ids": list(req.queue_series_ids), "policy": policy, "production_policy": policy, "state": "RUNNING"}


@router.get("/{series_id}/production-status")
def series_production_status(series_id: str, db: Session = Depends(get_db)):
    s = _must_series(db, series_id)
    bible = series_ledger.normalize_story_bible(s.story_bible)
    eps = list(db.scalars(select(ProjectModel).where(ProjectModel.series_id == series_id).order_by(asc(ProjectModel.episode_number))))
    ep_ids = [e.id for e in eps]
    jobs = list(db.scalars(select(JobModel).where(JobModel.project_id.in_(ep_ids)))) if ep_ids else []
    jobs_by_ep: dict[str, list[JobModel]] = {pid: [] for pid in ep_ids}
    worker_jobs: dict[str, list[str]] = {}
    wait_reasons: set[str] = set()
    takeover_reasons: list[str] = []
    for j in jobs:
        jobs_by_ep.setdefault(j.project_id, []).append(j)
        if j.worker_id and j.state in {"leased", "running"}:
            worker_jobs.setdefault(j.worker_id, []).append(j.id)
        if j.state in {"WAITING_DISK_QUOTA", "WAITING_BUDGET_CAP", "WAITING_DEVICE"}:
            wait_reasons.add(j.state)
            if j.state in {"WAITING_DISK_QUOTA", "WAITING_BUDGET_CAP"}:
                takeover_reasons.append(f"{j.state}: {j.wait_reason or j.id}")

    ep_rows = []
    for e in eps:
        run = db.scalar(select(WorkflowRunModel).where(WorkflowRunModel.project_id == e.id).order_by(desc(WorkflowRunModel.created_at)).limit(1))
        shots = list(db.scalars(select(ShotModel).where(ShotModel.project_id == e.id)))
        ej = jobs_by_ep.get(e.id, [])
        active_j = [j.id for j in ej if j.state in {"leased", "running"}]
        waiting_j = [j.id for j in ej if j.state in {"queued", "WAITING_DEVICE", "WAITING_DISK_QUOTA", "WAITING_BUDGET_CAP", "retry_wait"}]
        if run and run.state in {"FAILED", "WAITING_APPROVAL", "WAITING_AI_QUOTA"}:
            takeover_reasons.append(f"第{e.episode_number}集 {run.state}")
            if run.state == "WAITING_AI_QUOTA":
                wait_reasons.add("WAITING_AI_QUOTA")
        ep_rows.append({
            "project_id": e.id, "episode_number": int(e.episode_number or 1), "title": e.title,
            "run_id": run.id if run else None, "run_state": run.state if run else "IDLE",
            "shots_total": len(shots), "shots_ready": sum(1 for sh in shots if sh.status == "generated"),
            "shots_locked": sum(1 for sh in shots if sh.locked),
            "active_jobs": len(active_j), "waiting_jobs": len(waiting_j),
            "film_asset_id": (e.settings or {}).get("film", {}).get("asset_id"),
        })

    devices = []
    for wid, jids in worker_jobs.items():
        w = db.get(WorkerModel, wid)
        devices.append({"worker_id": wid, "gpu_name": w.gpu_name if w else wid, "pool": w.pool if w else "", "active_job_ids": jids})
    readiness = series_activities.evaluate_supply_readiness(db, series_id, bible.get("production_policy") or {}, active_episodes=sum(1 for r in ep_rows if r["run_state"] in {"QUEUED", "RUNNING"}))
    if not readiness["ready"] and readiness.get("reason"):
        wait_reasons.add(str(readiness["reason"]))
    run_meta = bible.get("production_run") or {}
    run_state = str(run_meta.get("state") or "")
    run_wait = str(run_meta.get("waiting_reason") or "")
    if run_state.startswith("WAITING_GATE:") or run_wait.startswith("WAITING_GATE:"):
        gate_reason = run_state if run_state.startswith("WAITING_GATE:") else run_wait
        wait_reasons.add(gate_reason)
        if gate_reason not in takeover_reasons:
            takeover_reasons.append(gate_reason)
    elif run_state == "PAUSED_BY_OPERATOR" or run_wait == "PAUSED_BY_OPERATOR":
        wait_reasons.add("PAUSED_BY_OPERATOR")
    elif run_state.startswith("WAITING_") or run_wait.startswith("WAITING_"):
        wait_reasons.add(run_state if run_state.startswith("WAITING_") else run_wait)
    return {
        "series_id": s.id, "title": s.title, "ledger_revision": int(bible["confirmed_state"].get("ledger_revision") or 0),
        "production_run": bible.get("production_run"), "production_policy": bible.get("production_policy") or {},
        "episodes": ep_rows, "active_devices": devices, "waiting_reasons": sorted(wait_reasons),
        "supply_readiness": readiness, "needs_human_takeover": len(takeover_reasons) > 0, "takeover_reasons": takeover_reasons,
    }


class SeriesControlReq(BaseModel):
    action: Literal["pause", "resume", "stop", "update_policy", "approve_gate", "reconcile_change"]
    policy_patch: dict[str, Any] = Field(default_factory=dict)
    gate_id: str = "pilot"
    target_episode_numbers: list[int] | None = None
    estimated_additional_cost: float = Field(default=0.0, ge=0.0)
    confirm_token: str | None = None
    reason: str = ""


@router.post("/{series_id}/control")
async def control_series(series_id: str, req: SeriesControlReq, db: Session = Depends(get_db)):
    s = _must_series(db, series_id)
    bible = series_ledger.normalize_story_bible(s.story_bible)
    run_meta = dict(bible.get("production_run") or {})
    wf_id = run_meta.get("workflow_id")

    if req.action == "reconcile_change":
        eps = list(db.scalars(select(ProjectModel).where(ProjectModel.series_id == series_id).order_by(asc(ProjectModel.episode_number))))
        if req.target_episode_numbers:
            wanted = set(req.target_episode_numbers)
            eps = [e for e in eps if int(e.episode_number or 0) in wanted]
        locked_shots = [sh.id for e in eps for sh in db.scalars(select(ShotModel).where(ShotModel.project_id == e.id, ShotModel.locked.is_(True)))]
        budget_ok, budget_detail = True, {"enforced": False}
        if eps and req.estimated_additional_cost > 0:
            budget_ok, budget_detail = scheduling.check_budget_cap(db, eps[0].id, {"estimated_cost": req.estimated_additional_cost}, {})
        if (locked_shots or not budget_ok) and not req.confirm_token:
            return {
                "series_id": series_id, "action": "reconcile_change", "tier": "T2_HUMAN_CONFIRM_REQUIRED",
                "executed": False, "requires_confirmation": True, "locked_shot_ids": locked_shots,
                "budget_exceeded": not budget_ok, "budget_detail": budget_detail,
                "message": "变更涉及已锁定镜头或将超出剧集预算上限，请传入 confirm_token 人工确认后再执行",
            }
        reconcile_rev = int(bible["confirmed_state"].get("ledger_revision") or 0)
        marked_shot_ids: list[str] = []
        now_iso = datetime.now(UTC).isoformat()
        for ep in eps:
            ep_shots = list(db.scalars(select(ShotModel).where(ShotModel.project_id == ep.id, ShotModel.locked.is_(False))))
            ep_marked: list[str] = []
            ep_scenes: set[str] = set()
            for sh in ep_shots:
                sh.status = "needs_reshoot"
                ep_marked.append(sh.id)
                marked_shot_ids.append(sh.id)
                if sh.scene_id:
                    ep_scenes.add(str(sh.scene_id))
            ep.settings = {**(ep.settings or {}), "reconcile_revision": reconcile_rev, "reconcile_dirty_shot_ids": ep_marked}
            ep_dir_root = settings.resolved_data_dir() / "director" / ep.id
            if ep_dir_root.is_dir():
                dirty_payload = {
                    "series_id": series_id, "project_id": ep.id, "episode_number": int(ep.episode_number or 1),
                    "reconcile_revision": reconcile_rev, "dirty_scenes": sorted(ep_scenes),
                    "marked_shot_ids": ep_marked, "reason": req.reason, "updated_at": now_iso,
                }
                (production.director_dir(ep) / "dirty_scenes.json").write_text(json.dumps(dirty_payload, ensure_ascii=False, indent=2), encoding="utf-8")
        ev = emit_event(db, "series.reconcile.applied", {"series_id": series_id, "episode_ids": [e.id for e in eps], "locked_shot_ids": locked_shots, "marked_shot_ids": marked_shot_ids, "reconcile_revision": reconcile_rev, "confirmed": bool(req.confirm_token), "reason": req.reason})
        db.commit()
        return {"series_id": series_id, "action": "reconcile_change", "tier": "T2_CONFIRMED_EXECUTED" if (locked_shots or not budget_ok) else "T1_AUTO_EXECUTED", "executed": True, "requires_confirmation": False, "affected_episode_ids": [e.id for e in eps], "locked_shot_ids": locked_shots, "marked_shot_ids": marked_shot_ids, "reconcile_revision": reconcile_rev, "audit_event_id": ev.id}

    sig_map = {"pause": ("pause", ()), "resume": ("resume", ()), "stop": ("cancel_series", ()), "update_policy": ("update_policy", (req.policy_patch,)), "approve_gate": ("approve_gate", (req.gate_id,))}
    sig_name, sig_args = sig_map[req.action]
    signaled = False
    if wf_id:
        try:
            await production.orchestrator.signal(wf_id, sig_name, *sig_args)
            signaled = True
        except (OrchestratorUnavailable, RPCError) as exc:
            raise production.unavailable(exc) from exc
    if req.action == "update_policy":
        bible["production_policy"] = {**dict(bible.get("production_policy") or {}), **req.policy_patch}
    elif req.action == "approve_gate":
        gate_key = f"WAITING_GATE:{req.gate_id}"
        if run_meta.get("state") == gate_key or run_meta.get("waiting_reason") == gate_key:
            run_meta["state"] = "RUNNING"
            run_meta["waiting_reason"] = None
            bible["production_run"] = run_meta
    elif req.action in {"pause", "resume", "stop"}:
        run_meta["state"] = {"pause": "PAUSED", "resume": "RUNNING", "stop": "CANCELED"}[req.action]
        run_meta["waiting_reason"] = "PAUSED_BY_OPERATOR" if req.action == "pause" else None
        bible["production_run"] = run_meta
    s.story_bible = bible
    emit_event(db, f"series.control.{req.action}", {"series_id": series_id, "workflow_id": wf_id, "signaled": signaled, "reason": req.reason})
    db.commit()
    return {"series_id": series_id, "action": req.action, "workflow_id": wf_id, "signaled": signaled, "state": run_meta.get("state"), "production_policy": bible.get("production_policy") or {}}
