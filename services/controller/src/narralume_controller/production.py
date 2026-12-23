"""任务与成片流程的数据库读写：建任务、交给 Temporal、把结果写回。"""
from __future__ import annotations

import asyncio
import json
import threading
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session
from temporalio import activity
from temporalio.service import RPCError, RPCStatusCode

from adapters.ai_director import Director
from adapters.mlt_project import MltProject, TimelineNotReady
from adapters.orchestrator_bridge import POOL_QUEUES, Orchestrator, OrchestratorUnavailable
from adapters.route_admission import allowed_pools_for_task

from . import db as dbm
from .config import settings
from .helpers import canonical_sha256, default_timeline, emit_event, load_config, project_fps, record_revision
from .models import AssetModel, CharacterBibleModel, JobModel, ProjectModel, ShotModel, TakeModel, WorkerModel, WorkflowRunModel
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
    config = load_config("render.json")
    if preset not in config["presets"]:
        raise HTTPException(status_code=422, detail={"code": "unknown_preset", "message": f"没有这种成片规格：{preset}"})
    known = {a.id: a.mime for a in db.scalars(select(AssetModel))}
    try:
        width, height = load_config("platform.json")["aspects"][project.settings["aspect"]]
        config["presets"][preset] = {"width": width, "height": height, **config["presets"][preset]}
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


def director() -> Director:
    config = load_config("director.json")
    return Director(config, find_resource("vendor", "shuohao-skills", "skills"), find_resource("vendor", "adcraft", *config["styles"]["path"].split("/")))


def director_dir(project_id: str) -> Path:
    path = settings.resolved_data_dir() / "director" / project_id
    (path / "images").mkdir(parents=True, exist_ok=True)
    return path


def write_brief(project: ProjectModel) -> Path:
    cwd, s = director_dir(project.id), {**load_config("platform.json")["project_defaults"], **(project.settings or {})}
    brief = {
        "idea": project.prompt or project.title,
        "title": project.title,
        "type": s["production_type"],
        "style": s.get("style", ""),
        "aspect_ratio": s["aspect"],
        "episodes": s["episodes"],
        "episode_seconds": s["duration_seconds"],
        "language": s["locale"],
    }
    (cwd / "brief.json").write_text(json.dumps(brief, ensure_ascii=False, indent=1), encoding="utf-8")
    if s.get("style_skill"):  # 用户自己选了风格，就不再让 AI 挑
        (cwd / "style.json").write_text(json.dumps({"skill_id": s["style_skill"]}), encoding="utf-8")
    return cwd


def _drop_shot(db: Session, shot: ShotModel) -> None:
    for take in db.scalars(select(TakeModel).where(TakeModel.shot_id == shot.id)).all():
        db.delete(take)
    db.flush()
    db.delete(shot)


def apply_storyboard(db: Session, project: ProjectModel) -> list[ShotModel]:
    """把验收过的导演成果写进项目：角色、设定图、镜头、字幕和时间线。锁定的镜头保留。"""
    d, cwd = director(), director_dir(project.id)
    cast, outline = (json.loads((cwd / f).read_text(encoding="utf-8")) for f in ("cast.json", "outline.json"))
    old_sheets = (project.script_data or {}).get("sheets", {})
    sheets = {name: {**s, "asset_id": old_sheets.get(name, {}).get("asset_id")} for name, s in d.sheets(cwd).items()}
    known = {c.name for c in db.scalars(select(CharacterBibleModel).where(CharacterBibleModel.project_id == project.id))}
    for c in cast["characters"]:
        if c["name"] not in known:
            db.add(CharacterBibleModel(project_id=project.id, series_id=project.series_id, name=c["name"], role=c["importance"], appearance=c["persona"]["appearance"], voice_profile=c["voice"]))
    kept = {}
    for shot in db.scalars(select(ShotModel).where(ShotModel.project_id == project.id)).all():
        if shot.locked:
            kept[shot.title] = shot
        else:
            _drop_shot(db, shot)
    shots = []
    for i, spec in enumerate(d.shots(cwd), 1):
        shot = kept.get(spec["id"])
        if shot is None:
            camera = {k: spec[k] for k in ("summary", "cuts", "references", "aspect_ratio")}
            shot = ShotModel(
                project_id=project.id, scene_id=spec["scene"], title=spec["id"], duration_frames=round(spec["seconds"] * project_fps(project)),
                prompt=spec["prompt"], camera=camera, sound_cues=spec["lines"], status="storyboard_ready",
            )
            db.add(shot)
        shot.order_index = i
        shots.append(shot)
    db.flush()
    project.script_data = {
        "logline": outline.get("adaptation", {}).get("core") or project.prompt,
        "outline": [{"scene_id": f"E{e['ep']:02d}", "title": e.get("hook", ""), "summary": e["synopsis"]} for e in outline["episodes"]],
        "sheets": sheets,
    }
    project.timeline_data = default_timeline(project, shots)
    record_revision(db, project, "director.storyboard", {"shots": len(shots)})
    return shots


def set_sheet(db: Session, project: ProjectModel, name: str, asset_id: str) -> None:
    data = json.loads(json.dumps(project.script_data or {}))
    if name not in data.get("sheets", {}):
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": f"项目里没有叫“{name}”的角色、场景或道具"})
    data["sheets"][name]["asset_id"] = asset_id
    project.script_data = data
    bible = db.scalar(select(CharacterBibleModel).where(CharacterBibleModel.project_id == project.id, CharacterBibleModel.name == name))
    if bible:
        bible.ref_asset_ids = [asset_id]


def show_on_shot(db: Session, shot: ShotModel, asset_id: str) -> None:
    """镜头换上选中的画面，时间线上同一镜头的片段跟着换。"""
    shot.preview_url = f"/api/v1/assets/{asset_id}/content"
    shot.status = "generated"
    project = db.get(ProjectModel, shot.project_id)
    timeline = json.loads(json.dumps(project.timeline_data or {}))
    for track in timeline.get("tracks", []):
        for clip in track["clips"]:
            if clip.get("shot_id") == shot.id:
                clip.update(asset_id=asset_id, preview_url=shot.preview_url)
    timeline["render_hash"] = canonical_sha256(timeline)
    project.timeline_data = timeline
    project.cover_url = project.cover_url or shot.preview_url


@activity.defn(name="run_ai_stage")
async def run_ai_stage(run_id: str, stage: str) -> None:
    with dbm.SessionLocal() as db:
        cwd = write_brief(db.get(ProjectModel, db.get(WorkflowRunModel, run_id).project_id))
    d = director()
    output = cwd / d.cfg["stages"][stage]["output"]
    if output.is_file() and not await asyncio.to_thread(d.problems, stage, cwd):
        return  # 已有且通过检查的成果不重写
    stop = threading.Event()
    task = asyncio.create_task(asyncio.to_thread(d.run_stage, stage, cwd, stop))
    try:
        while not (await asyncio.wait({task}, timeout=5))[0]:
            activity.heartbeat()
        task.result()
    except asyncio.CancelledError:
        stop.set()
        await asyncio.wait({task})
        raise


def _step_job(db: Session, run: WorkflowRunModel, existing: dict[str, JobModel], key: str, capability: str, params: dict[str, Any], **extra: Any) -> JobModel | None:
    """同一步重跑时沿用原任务：做完的不重做，没做完的重新排队。"""
    job = existing.get(f"{run.id}:{key}")
    if job is None:
        return add_job(db, run.project_id, capability, params, budget=run.budget, idempotency_key=f"{run.id}:{key}", **extra)
    if job.state == "succeeded":
        return None
    queue_job(db, job, "重新执行")
    return job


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
            job = add_render_job(db, run.project_id, (run.inputs or {}).get("render_preset") or load_config("platform.json")["project_defaults"]["render_preset"], key)
            db.commit()
            return [job_spec(db, job)]
        project = db.get(ProjectModel, run.project_id)
        existing = {j.idempotency_key: j for j in run_jobs(db, run_id)}
        sheets = (project.script_data or {}).get("sheets", {})
        platform = load_config("platform.json")
        jobs: list[JobModel | None] = []
        if step_id == "storyboard":
            apply_storyboard(db, project)
        elif step_id == "references":
            for name, sheet in sheets.items():
                if not sheet.get("asset_id"):
                    params = {"prompt": sheet["prompt"], "aspect_ratio": platform["sheet_aspect_ratio"], "sheet": name}
                    jobs.append(_step_job(db, run, existing, f"sheet:{name}", "image.generate", params))
        elif step_id == "video_gen":
            for shot in db.scalars(select(ShotModel).where(ShotModel.project_id == project.id).order_by(ShotModel.order_index)):
                if shot.locked or shot.selected_take_id:
                    continue
                names = shot.camera.get("references", [])
                refs = [sheets[n]["asset_id"] for n in names] or shot.ref_asset_ids
                params = {"shot_id": shot.id, "prompt": shot.prompt, "duration_s": float(shot.duration_frames / project_fps(project)), "aspect_ratio": shot.camera.get("aspect_ratio") or project.settings["aspect"], **(run.inputs or {}).get("video", {})}
                model = project.settings.get("video_model") or platform["video_models"]["with_references" if refs else "plain"]
                job = _step_job(db, run, existing, shot.id, "video.generate", params, asset_ids=refs, model_ids=[model])
                if job is not None and job.idempotency_key not in existing:
                    db.add(TakeModel(shot_id=shot.id, job_id=job.id, input_digest=job.input_digest, params=params, model_lock_ids=job.model_ids))
                jobs.append(job)
        specs = [job_spec(db, j) for j in jobs if j is not None]
        db.commit()
        return specs


ACTIVITIES = [record_job_end, record_step, prepare_step, run_ai_stage]
