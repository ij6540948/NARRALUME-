"""任务与成片流程的数据库读写：建任务、交给 Temporal、把结果写回。"""
from __future__ import annotations

import json
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session
from temporalio import activity
from temporalio.service import RPCError, RPCStatusCode

from adapters.mlt_project import MltProject, TimelineNotReady
from adapters.orchestrator_bridge import POOL_QUEUES, Orchestrator, OrchestratorUnavailable
from adapters.route_admission import allowed_pools_for_task

from . import db as dbm
from .config import settings
from .helpers import canonical_sha256, emit_event
from .models import AssetModel, JobModel, ProjectModel, ShotModel, TakeModel, WorkerModel, WorkflowRunModel
from .paths import find_resource

orchestrator = Orchestrator(settings.temporal_address, settings.temporal_namespace)
ACTIVE_JOB_STATES = {"queued", "WAITING_DEVICE", "leased", "running", "retry_wait", "paused"}
OFFLINE_AFTER = timedelta(seconds=45)


def is_online(worker: WorkerModel) -> bool:
    seen = worker.last_seen
    if seen is None:
        return False
    if seen.tzinfo is None:
        seen = seen.replace(tzinfo=timezone.utc)
    return datetime.now(timezone.utc) - seen < OFFLINE_AFTER


def online_workers(db: Session, pools: list[str]) -> list[WorkerModel]:
    return [w for w in db.scalars(select(WorkerModel).where(WorkerModel.pool.in_(pools))) if is_online(w)]


def _event(job: JobModel, state: str, detail: str) -> None:
    job.state = state
    job.events = [*(job.events or []), {"seq": len(job.events or []), "state": state, "ts": datetime.now(timezone.utc).isoformat(), "detail": detail}]


def add_job(
    db: Session,
    project_id: str,
    capability: str,
    params: dict[str, Any],
    *,
    asset_ids: list[str] | None = None,
    model_ids: list[str] | None = None,
    budget: dict[str, Any] | None = None,
    priority: int = 0,
    idempotency_key: str | None = None,
) -> JobModel:
    pools = allowed_pools_for_task(capability)
    if not pools:
        raise HTTPException(status_code=422, detail={"code": "unsupported_capability", "message": f"还没有登记这种任务：{capability}"})
    job = JobModel(
        project_id=project_id,
        kind=capability,
        input_digest=canonical_sha256({"params": params, "assets": asset_ids or []}),
        input_assets=asset_ids or [],
        model_ids=model_ids or ["default"],
        params=params,
        budget=budget or {},
        priority=priority,
        idempotency_key=idempotency_key or str(uuid.uuid4()),
        events=[],
    )
    db.add(job)
    queue_job(db, job, "已入队")
    db.flush()
    emit_event(db, "job.created", {"job_id": job.id, "kind": job.kind, "state": job.state}, project_id=project_id)
    return job


def queue_job(db: Session, job: JobModel, detail: str) -> None:
    waiting = not online_workers(db, allowed_pools_for_task(job.kind))
    job.wait_reason = "还没有能做这项任务的电脑在线，上线后自动开始" if waiting else None
    job.progress = None
    _event(job, "WAITING_DEVICE" if waiting else "queued", job.wait_reason or detail)


def add_render_job(db: Session, project_id: str, preset: str, idempotency_key: str | None = None) -> JobModel:
    project = db.get(ProjectModel, project_id)
    config = json.loads(find_resource("config", "render.json").read_text(encoding="utf-8"))
    if preset not in config["presets"]:
        raise HTTPException(status_code=422, detail={"code": "unknown_preset", "message": f"没有这种成片规格：{preset}"})
    known = {a.id: a.mime for a in db.scalars(select(AssetModel))}
    try:
        plan = MltProject(project.timeline_data or {"tracks": []}, config, preset, known).build()
    except TimelineNotReady as exc:
        raise HTTPException(status_code=409, detail={"code": "timeline_not_ready", "message": str(exc)}) from exc
    return add_job(db, project_id, "render.final", {"preset": preset, "plan": plan}, asset_ids=plan["asset_ids"], idempotency_key=idempotency_key)


def job_spec(db: Session, job: JobModel) -> dict[str, Any]:
    pools = allowed_pools_for_task(job.kind)
    online = online_workers(db, pools)
    pool = online[0].pool if online else pools[0]
    budget = job.budget or {}
    return {
        "job_id": job.id,
        "task_queue": POOL_QUEUES[pool],
        "timeout_seconds": int(budget.get("gpu_seconds") or settings.job_timeout_seconds),
        "max_attempts": int(budget.get("retries") or 3),
        "priority_key": max(1, min(5, 3 - (job.priority or 0))),
    }


async def launch_job(db: Session, job: JobModel) -> None:
    try:
        await orchestrator.start_job(job_spec(db, job))
    except (OrchestratorUnavailable, RPCError) as exc:
        _event(job, "failed", f"没有交给调度服务：{exc}")
        job.wait_reason = str(exc)
        db.commit()
        raise unavailable(exc) from exc


def unavailable(exc: Exception) -> HTTPException:
    return HTTPException(status_code=503, detail={"code": "orchestrator_unavailable", "message": f"任务调度服务没有运行：{exc}"})


async def cancel_job(db: Session, job: JobModel, reason: str) -> None:
    if job.state not in ACTIVE_JOB_STATES:
        return
    try:
        await orchestrator.cancel(job.id)
    except RPCError as exc:
        if exc.status != RPCStatusCode.NOT_FOUND:
            raise unavailable(exc) from exc
    except OrchestratorUnavailable as exc:
        raise unavailable(exc) from exc
    job.fence = (job.fence or 0) + 1  # 旧的执行从此不能再提交结果
    job.wait_reason = reason
    _event(job, "cancelled", reason)
    emit_event(db, "job.cancelled", {"job_id": job.id, "reason": reason}, project_id=job.project_id)


def run_jobs(db: Session, run_id: str) -> list[JobModel]:
    return [j for j in db.scalars(select(JobModel).where(JobModel.idempotency_key.startswith(f"{run_id}:")))]


async def pause_jobs(db: Session, jobs: list[JobModel], paused: bool) -> None:
    for job in jobs:
        if job.state in ACTIVE_JOB_STATES:
            try:
                await orchestrator.set_job_paused(job.id, paused)
            except (OrchestratorUnavailable, RPCError) as exc:
                raise unavailable(exc) from exc
            if paused:
                _event(job, "paused", "已暂停")
            else:
                queue_job(db, job, "已继续")


def set_step(run: WorkflowRunModel, step_id: str, state: str, detail: str = "") -> None:
    run.steps = [{**s, "state": state} if s["step_id"] == step_id else s for s in run.steps or []]
    if state == "SUCCEEDED" and all(s["state"] == "SUCCEEDED" for s in run.steps):
        run.state = "SUCCEEDED"
    elif state != "SUCCEEDED":
        run.state = state
    title = next((s.get("title") for s in run.steps if s["step_id"] == step_id), step_id)
    run.logs = [*(run.logs or []), {"ts": datetime.now(timezone.utc).isoformat(), "level": "error" if state == "FAILED" else "info", "message": f"{title}：{state} {detail}".strip()}]


@activity.defn(name="record_job_end")
def record_job_end(job_id: str, state: str, detail: str) -> None:
    with dbm.SessionLocal() as db:
        job = db.get(JobModel, job_id)
        if job is None or job.state in {"cancelled", "succeeded"}:
            return
        job.wait_reason = detail[:250]
        _event(job, state, detail)
        emit_event(db, f"job.{state}", {"job_id": job_id, "detail": detail[:500]}, project_id=job.project_id)
        db.commit()


@activity.defn(name="record_step")
def record_step(run_id: str, step_id: str, state: str, detail: str) -> None:
    with dbm.SessionLocal() as db:
        run = db.get(WorkflowRunModel, run_id)
        set_step(run, step_id, state, detail)
        if step_id == "export" and state == "SUCCEEDED":
            run.outputs = next(j.outputs for j in run_jobs(db, run_id) if j.idempotency_key == f"{run_id}:export")
        emit_event(db, "workflow.run.step", {"run_id": run_id, "step_id": step_id, "state": state}, project_id=run.project_id)
        db.commit()


@activity.defn(name="prepare_step")
def prepare_step(run_id: str, step_id: str) -> list[dict[str, Any]]:
    with dbm.SessionLocal() as db:
        run = db.get(WorkflowRunModel, run_id)
        if step_id == "export":
            key = f"{run_id}:export"
            old = next((j for j in run_jobs(db, run_id) if j.idempotency_key == key), None)
            if old is not None:
                db.delete(old)
                db.flush()
            job = add_render_job(db, run.project_id, (run.inputs or {}).get("render_preset", "1080p_h264"), key)
            db.commit()
            return [job_spec(db, job)]
        if step_id != "video_gen":
            raise RuntimeError(f"步骤 {step_id} 没有接上执行者")
        existing = {j.idempotency_key: j for j in run_jobs(db, run_id)}
        specs = []
        for shot in db.scalars(select(ShotModel).where(ShotModel.project_id == run.project_id).order_by(ShotModel.order_index)):
            if shot.locked or shot.selected_take_id:
                continue
            key = f"{run_id}:{shot.id}"
            job = existing.get(key)
            if job is None:
                params = {"shot_id": shot.id, "prompt": shot.prompt, **(run.inputs or {})}
                job = add_job(db, run.project_id, "video.generate", params, asset_ids=shot.ref_asset_ids, budget=run.budget, idempotency_key=key)
                db.add(TakeModel(shot_id=shot.id, job_id=job.id, input_digest=job.input_digest, params=params, model_lock_ids=job.model_ids))
            elif job.state == "succeeded":
                continue
            else:
                queue_job(db, job, "重新执行")
            specs.append(job_spec(db, job))
        db.commit()
        return specs


ACTIVITIES = [record_job_end, record_step, prepare_step]
