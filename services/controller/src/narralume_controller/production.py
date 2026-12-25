"""任务与成片流程的数据库读写：建任务、交给 Temporal、把结果写回。"""
from __future__ import annotations

import asyncio
import json
import random
import math
import re
import shutil
import subprocess
import tempfile
import threading
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import jsonschema
from fastapi import HTTPException
from slugify import slugify
from sqlalchemy import select
from sqlalchemy.orm import Session, object_session
from temporalio import activity
from temporalio.exceptions import ApplicationError
from temporalio.service import RPCError, RPCStatusCode

from adapters.ai_client import AIQuotaError, resolve_provider_slot
from adapters.ai_director import Director, DirectorError
from adapters.asset_vault import AssetVault
from adapters.media_engine import probe_media
from adapters.mlt_project import MltProject, TimelineNotReady
from adapters.orchestrator_bridge import Orchestrator, OrchestratorUnavailable
from adapters.temporal_tokens import TemporalTokens
from adapters.route_admission import allowed_pools_for_task, is_maintenance
from adapters.timeline_exchange import chapter_frame_range

from . import db as dbm
from . import backup, edited, lineage, live, loras, quality, review, scheduling, series_ledger, sound, storage_gc, toolbox, variants, viral_adaptation
from .config import settings
from .helpers import canonical_sha256, default_timeline, drop_shot, emit_event, load_config, project_fps, record_revision
from .models import AssetModel, CharacterBibleModel, JobModel, ProjectModel, QualificationModel, RecipeModel, ReferenceModel, ShotModel, TakeModel, WorkerModel, WorkflowRunModel
from .paths import find_resource

orchestrator = Orchestrator(settings.temporal_address, settings.temporal_namespace, TemporalTokens(settings.resolved_data_dir() / "temporal-signing-key.pem"))
ACTIVE_JOB_STATES = {"queued", "WAITING_DEVICE", "WAITING_DISK_QUOTA", "WAITING_BUDGET_CAP", "leased", "running", "retry_wait", "paused"}
RUN_ENDED = {"SUCCEEDED", "FAILED", "CANCELED"}
OFFLINE_AFTER = timedelta(seconds=45)


def vault() -> AssetVault:
    return storage_gc.configured_vault()


def shape(asset: AssetModel) -> str:
    """最接近原来画幅的那个比例。"""
    v = (asset.media_info or {}).get("video") or probe_media(vault().object_path(asset.sha256)).get("video") or {}
    options = list(load_config("platform.json")["aspects"])
    if not v.get("width"):
        return options[0]
    return min(options, key=lambda a: abs(int(a.split(":")[0]) / int(a.split(":")[1]) - v["width"] / v["height"]))


def can_do(db: Session, kind: str) -> bool:
    """这会儿有没有在线的电脑做得了这件事。"""
    now = datetime.now(timezone.utc)
    able = select(QualificationModel.device_uuid).where(
        QualificationModel.task_type == kind,
        QualificationModel.enabled.is_(True),
        QualificationModel.expiry.is_(None) | (QualificationModel.expiry > now),
    )
    return any(is_online(w) for w in db.scalars(select(WorkerModel).where(WorkerModel.gpu_uuid.in_(able))))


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


def frame(ratio: str, megapixels: float) -> dict[str, Any]:
    """画幅和清晰度换成出图要的宽高。"""
    w, h = (int(n) for n in ratio.split(":"))
    width = math.sqrt(megapixels * 1_000_000 * w / h)
    return {"aspect_ratio": ratio, "megapixels": megapixels, "width": round(width / 16) * 16, "height": round(width * h / w / 16) * 16}


def shot_frame(project: ProjectModel, camera: dict[str, Any] | None = None) -> dict[str, Any]:
    """画幅和清晰度：新项目默认、这部片子选的、这个镜头自己选的，后面的盖住前面的。"""
    platform = load_config("platform.json")
    own = {name: camera[k] for k, name in (("aspect_ratio", "aspect"), ("size", "shot_size")) if camera and camera.get(k)}
    chosen = {**platform["project_defaults"], **project.settings, **own}
    return frame(chosen["aspect"], {s["id"]: s["megapixels"] for s in platform["shot_sizes"]}[chosen["shot_size"]])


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
    as_is: bool = False,
    kept: dict[str, Any] | None = None,
    explicit_model: bool | None = None,
    extra_lora_ids: list[str] | None = None,
) -> JobModel:
    """as_is：用户当场指定好了怎么做，不再套这个环节平时的设置。kept：照以前存下来的选法做。"""
    pools = allowed_pools_for_task(capability)
    if not pools:
        raise HTTPException(status_code=422, detail={"code": "unsupported_capability", "message": f"还没有登记这种任务：{capability}"})
    model_ids = model_ids or ["default"]
    if not as_is:
        params, model_ids = toolbox.dress(
            db, project_id, capability, params, model_ids, kept, explicit_model=explicit_model, extra_lora_ids=extra_lora_ids
        )
    model_ids = toolbox.engine(db, project_id, capability, params, model_ids, as_is, kept)
    if capability.startswith("image.") and params.get("aspect_ratio") and not params.get("width"):  # 有的出图模型只认宽高
        params = {**params, **{k: v for k, v in frame(params["aspect_ratio"], params.get("megapixels") or load_config("platform.json")["sheet_megapixels"]).items() if k in {"width", "height"}}}
    scheduling.validate_resolution_for_hardware(capability, params, model_ids)
    scheduling.validate_quant_loader_for_dispatch(capability, params, model_ids)
    quota_reason = ""
    budget_reason = ""
    budget_detail: dict[str, Any] = {}
    if not is_maintenance({"kind": capability, "params": params}, str(params.get("worker_id") or "")):
        quota_ok, quota_detail = storage_gc.check_disk_quota()
        if not quota_ok:
            quota_reason = str(quota_detail.get("message") or "磁盘预留空间不足，已暂停新任务派发")
        budget_ok, budget_detail = scheduling.check_budget_cap(db, project_id, budget, params)
        if not budget_ok:
            budget_reason = str(budget_detail.get("message") or "任务超出预算上限，已暂停派发")
    job = JobModel(
        project_id=project_id,
        kind=capability,
        input_digest=canonical_sha256({"params": params, "assets": asset_ids or []}),
        input_assets=asset_ids or [],
        model_ids=model_ids,
        params=params,
        budget=budget or {},
        priority=priority,
        idempotency_key=idempotency_key or str(uuid.uuid4()),
        events=[],
    )
    db.add(job)
    if quota_reason:
        job.wait_reason = quota_reason
        job.progress = None
        _event(job, "WAITING_DISK_QUOTA", quota_reason)
    elif budget_reason:
        job.wait_reason = budget_reason
        job.progress = None
        _event(job, "WAITING_BUDGET_CAP", budget_reason)
    else:
        queue_job(db, job, "已入队")
    db.flush()
    if budget_reason and not quota_reason:
        emit_event(db, "job.budget_blocked", {"job_id": job.id, "kind": job.kind, "budget": budget_detail}, project_id=project_id)
    emit_event(db, "job.created", {"job_id": job.id, "kind": job.kind, "state": job.state}, project_id=project_id)
    return job


def queue_job(db: Session, job: JobModel, detail: str) -> None:
    job.wait_reason = scheduling.nobody(db, job)
    job.progress = None
    _event(job, "WAITING_DEVICE" if job.wait_reason else "queued", job.wait_reason or detail)


def project_setting(db: Session, project_id: str, key: str) -> Any:
    return {**load_config("platform.json")["project_defaults"], **(db.get(ProjectModel, project_id).settings or {})}[key]


def _safe_file_token(text: str, fallback: str = "untitled") -> str:
    """Sanitize filename tokens via python-slugify (allow_unicode=True) and prevent path traversal."""
    raw = (text or "").replace("/", " ").replace("\\", " ").replace("..", " ").strip()
    cleaned = slugify(raw, allow_unicode=True, separator="_", max_length=80)
    return cleaned.strip("._") or fallback


def render_naming_template(
    project: ProjectModel,
    aspect: str,
    preset: str,
    naming_template: str | None,
    default_stem: str,
) -> str:
    """Render optional delivery naming_template with python-slugify sanitization (zero path traversal)."""
    if not naming_template or not naming_template.strip():
        return default_stem
    title = _safe_file_token(project.title)
    rev = f"v{project.current_revision[:8]}" if project.current_revision else "v0"
    rendered = naming_template.strip()
    for placeholder, val in (
        ("{project}", title),
        ("{version}", rev),
        ("{aspect}", aspect.replace(":", "x")),
        ("{preset}", _safe_file_token(preset, "export")),
        ("{date}", datetime.now(timezone.utc).strftime("%Y%m%d")),
    ):
        rendered = rendered.replace(placeholder, val)
    return _safe_file_token(rendered, default_stem)


def _delivery_filename(
    db: Session,
    project: ProjectModel,
    aspect: str,
    preset: str,
    ext: str,
    chapter_name: str = "",
    naming_template: str | None = None,
) -> str:
    """Generate a versioned, overwrite-safe delivery filename supporting optional naming_template."""
    title = _safe_file_token(project.title)
    rev = f"v{project.current_revision[:8]}" if project.current_revision else "v0"
    chapter_part = f"_{_safe_file_token(chapter_name, 'chapter')}" if chapter_name else ""
    default_stem = f"{title}_{rev}{chapter_part}_{aspect.replace(':', 'x')}_{_safe_file_token(preset, 'export')}"
    stem = render_naming_template(project, aspect, preset, naming_template, default_stem)
    existing = set(db.scalars(select(AssetModel.original_name).where(AssetModel.project_id == project.id)))
    for prev in db.scalars(select(JobModel).where(JobModel.project_id == project.id, JobModel.kind == "render.final")):
        if name := (prev.params or {}).get("delivery_filename"):
            existing.add(str(name))
    exports_dir = vault().exports_dir
    if exports_dir.is_dir():
        existing.update(p.name for p in exports_dir.iterdir() if p.is_file())
    candidate = f"{stem}.{ext}"
    if candidate not in existing:
        return candidate
    seq = 2
    while f"{stem}_v{seq:03d}.{ext}" in existing:
        seq += 1
    return f"{stem}_v{seq:03d}.{ext}"


def add_render_job(
    db: Session,
    project_id: str,
    preset: str,
    idempotency_key: str | None = None,
    aspect: str | None = None,
    loudness: str | None = None,
    fast: bool = False,
    at: float | None = None,
    chapter_shot_id: str | None = None,
    naming_template: str | None = None,
) -> JobModel:
    project = db.get(ProjectModel, project_id)
    config = load_config("render.json")
    if preset not in config["presets"]:
        raise HTTPException(status_code=422, detail={"code": "unknown_preset", "message": f"没有这种成片规格：{preset}"})
    known = {a.id: a.mime for a in db.scalars(select(AssetModel))}
    aspects = load_config("platform.json")["aspects"]
    aspect = aspect or project.settings["aspect"]
    if aspect not in aspects:
        raise HTTPException(status_code=422, detail={"code": "unknown_aspect", "message": f"不支持的画幅：{aspect}"})
    config["subtitle"].update((project.settings or {}).get("subtitle") or {})
    if loudness:
        config["loudness"]["target_loudness"] = loudness
    try:
        scale = config["presets"][preset]["scale"]
        width, height = (n * scale for n in aspects[aspect])
        config["presets"][preset] = {"width": width, "height": height, **config["presets"][preset]}
        config |= {k: v for k, v in load_config("sound.json").items() if k.startswith("duck_")}
        timeline = project.timeline_data or {"tracks": []}
        if cp := (project.settings or {}).get("color_pipeline"):
            config["color_pipeline"] = cp
        plan = MltProject(timeline, config, preset, known).build()
    except TimelineNotReady as exc:
        raise HTTPException(status_code=409, detail={"code": "timeline_not_ready", "message": str(exc)}) from exc
    chapter_name = ""
    if chapter_shot_id:
        chapters = (project.settings or {}).get("chapters") or []
        found_chapter = next((c for c in chapters if c.get("shot_id") == chapter_shot_id), None)
        if found_chapter is None:
            raise HTTPException(status_code=404, detail={"code": "chapter_not_found", "message": f"找不到对应章节：{chapter_shot_id}"})
        try:
            start_f, end_f = chapter_frame_range(timeline, chapters, chapter_shot_id)
        except ValueError as exc:
            raise HTTPException(status_code=409, detail={"code": "chapter_range_invalid", "message": str(exc)}) from exc
        plan["range_frames"] = {"in": start_f, "out": max(start_f, end_f - 1)}
        chapter_name = str(found_chapter.get("name") or "")
    chosen = config["presets"][preset]
    if chosen.get("kind") == "picture":
        plan["frame"] = min(max(0, round((at or 0) * project_fps(project))), max(0, plan["total_frames"] - 1))
    elif fast:
        plan["faster"] = config["faster"].get(chosen["consumer"].get("vcodec"), [])
    delivery_filename = _delivery_filename(db, project, aspect, preset, plan["ext"], chapter_name, naming_template=naming_template)
    fps_val = project_fps(project)
    params: dict[str, Any] = {
        "preset": preset,
        "aspect": aspect,
        "kind": chosen.get("kind", "film"),
        "revision": project.current_revision,
        "delivery_filename": delivery_filename,
        "fps": round(float(fps_val), 3),
        "fps_conversion": {"target_fps": round(float(fps_val), 3), "method": "mlt_profile"},
        **({"chapter_shot_id": chapter_shot_id, "chapter_name": chapter_name} if chapter_shot_id else {}),
    }
    inputs = plan["asset_ids"]
    if timeline.get("editor"):  # 在剪辑台里剪过，关键帧、文字动画、特效只有剪辑器自己画得全
        plan, params["edited"] = edited.as_edited(timeline, config, preset, plan, aspects[aspect])
        inputs = []
    return add_job(db, project_id, "render.final", {**params, "plan": plan}, asset_ids=inputs, idempotency_key=idempotency_key)


def job_spec(db: Session, job: JobModel) -> dict[str, Any]:
    budget = job.budget or {}
    return {
        "job_id": job.id,
        "timeout_seconds": int(budget.get("gpu_seconds") or settings.job_timeout_seconds),
        "max_attempts": int(budget.get("retries") or 3),
        "edited": bool((job.params or {}).get("edited")),    }


async def launch_job(db: Session, job: JobModel, *same: JobModel) -> None:
    """same：和它用同一份译文的另外几个画幅，一起交。任务里还带着 translate 的，从翻译那一步开始。"""
    if all(j.state in {"WAITING_DISK_QUOTA", "WAITING_BUDGET_CAP"} for j in (job, *same)):
        return  # Deferred until disk quota or budget cap clears (prevents wasted retries)
    try:
        if rule := (job.params or {}).get("translate"):
            await orchestrator.start_subtitled([job_spec(db, j) for j in (job, *same)], rule)
        else:
            await orchestrator.start_job(job_spec(db, job))
    except (OrchestratorUnavailable, RPCError) as exc:
        for j in (job, *same):
            _event(j, "failed", f"没有交给调度服务：{exc}")
            j.wait_reason = str(exc)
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


async def set_urgency(db: Session, project: ProjectModel) -> None:
    for job in db.scalars(select(JobModel).where(JobModel.project_id == project.id, JobModel.state.in_(scheduling.WAITING))):
        try:
            await orchestrator.set_urgency(job.id, scheduling.urgency(project, job))
        except RPCError as exc:
            if exc.status != RPCStatusCode.NOT_FOUND:  # 刚好做完了的，不用管
                raise unavailable(exc) from exc
        except OrchestratorUnavailable as exc:
            raise unavailable(exc) from exc


def current_job(db: Session, run: WorkflowRunModel, key: str) -> JobModel | None:
    return db.scalar(select(JobModel).where(JobModel.idempotency_key == f"{run.id}:{key}"))


async def settle(db: Session, project_id: str, key: str) -> None:
    """用户自己处理了某个镜头或设定图（换素材、选旧版本、删掉）。流程里还在做的那一份让位，流程接着往下走。"""
    run = db.scalar(select(WorkflowRunModel).where(WorkflowRunModel.project_id == project_id).order_by(WorkflowRunModel.created_at.desc()).limit(1))
    job = current_job(db, run, key) if run and run.state not in RUN_ENDED else None
    if job is None or job.state == "succeeded":
        return
    await cancel_job(db, job, "你已经自己处理了这一个")
    db.commit()
    await redo_job(db, job)


def run_workflow_id(run: WorkflowRunModel) -> str:
    return str((run.orchestrator_meta or {}).get("workflow_id") or run.id)


async def redo_job(db: Session, job: JobModel) -> None:
    """重新做一个。属于正在跑的流程就交回流程，不然单独开始。"""
    run = db.get(WorkflowRunModel, (job.idempotency_key or "").split(":")[0])
    if run is None or run.state in RUN_ENDED or job.state == "succeeded":
        queue_job(db, job, "重新做")
        db.commit()
        await launch_job(db, job)
        return
    try:
        await orchestrator.signal(run_workflow_id(run), "settle", job.id)
    except (OrchestratorUnavailable, RPCError) as exc:
        raise unavailable(exc) from exc


@activity.defn(name="reopen_job")
def reopen_job(job_id: str) -> dict[str, Any] | None:
    """用户处理完之后看还要不要做：已经换成别的或删掉了就不做，不然按最新的提示词和参考图重新做。"""
    with dbm.SessionLocal() as db:
        job = db.get(JobModel, job_id)
        run_id, key = job.idempotency_key.split(":", 1)
        run = db.get(WorkflowRunModel, run_id)
        project = db.get(ProjectModel, run.project_id)
        if key.startswith("sheet:"):
            sheet = (project.script_data or {}).get("sheets", {}).get(job.params["sheet"])
            if sheet is None or sheet.get("asset_id"):
                return None
            spec = sheet_job(project, job.params["sheet"])
            job.kind, job.params, job.input_assets = spec["kind"], {**job.params, **spec["params"]}, spec["asset_ids"]
        else:
            shot = db.get(ShotModel, key)
            if shot is None or shot.locked or shot.selected_take_id:
                return None
            spec = shot_job(project, shot)
            merged_params = {**job.params, **spec["params"], **(run.inputs or {}).get("video", {})}
            dressed_params, dressed_models = toolbox.dress(
                db,
                project.id,
                job.kind,
                merged_params,
                spec["model_ids"],
                explicit_model=spec.get("explicit_model", False),
                extra_lora_ids=spec.get("extra_lora_ids"),
            )
            job.params = dressed_params
            job.input_assets = spec["asset_ids"]
            job.model_ids = toolbox.engine(db, project.id, job.kind, job.params, dressed_models)
        queue_job(db, job, "重新做")
        db.commit()
        return {**job_spec(db, job), "wait_for_user": True}


def set_step(run: WorkflowRunModel, step_id: str, state: str, detail: str = "") -> None:
    run.steps = [{**s, "state": state} if s["step_id"] == step_id else s for s in run.steps or []]
    if state == "SUCCEEDED" and all(s["state"] == "SUCCEEDED" for s in run.steps):
        run.state = "SUCCEEDED"
    elif state != "SUCCEEDED":
        run.state = state
    title = next((s.get("title") for s in run.steps if s["step_id"] == step_id), step_id)
    run.logs = [*(run.logs or []), {"ts": datetime.now(timezone.utc).isoformat(), "level": "error" if state == "FAILED" else "info", "step_id": step_id, "state": state, "message": f"{title}：{state} {detail}".strip()}]


def create_project(db: Session, title: str, prompt: str = "", active_mode: str = "auto", series_id: str | None = None, episode_number: int = 1, settings: dict[str, Any] | None = None) -> ProjectModel:
    platform = load_config("platform.json")
    chosen = {**platform["project_defaults"], **(settings or {})}
    if chosen["aspect"] not in platform["aspects"]:
        raise HTTPException(status_code=422, detail={"code": "unknown_aspect", "message": f"不支持的画幅：{chosen['aspect']}"})
    width, height = platform["aspects"][chosen["aspect"]]
    chosen = {"width": width, "height": height, **chosen}
    proj = ProjectModel(
        title=title.strip() or "未命名作品",
        prompt=prompt,
        active_mode=active_mode,
        series_id=series_id,
        episode_number=episode_number,
        current_revision="",
        settings=chosen,
        script_data={
            "logline": prompt or title,
            "outline": [],
        },
    )
    db.add(proj)
    db.flush()
    proj.timeline_data = default_timeline(proj, [])

    record_revision(db, proj, "project.create", {"title": proj.title, "prompt": proj.prompt})
    emit_event(db, "project.created", {"project_id": proj.id, "title": proj.title}, project_id=proj.id)
    return proj


async def launch_run(db: Session, run: WorkflowRunModel) -> None:
    try:
        await orchestrator.start_production(run.id, run.steps, workflow_id=run_workflow_id(run))
    except (OrchestratorUnavailable, RPCError) as exc:
        run.state = "FAILED"
        db.commit()
        raise unavailable(exc) from exc


async def start_run(db: Session, proj: ProjectModel, inputs: dict[str, Any], *, workflow_id: str = "auto-produce", version: str = "1.0.0", budget: dict[str, Any] | None = None) -> WorkflowRunModel:
    run = open_run(db, proj, inputs, workflow_id=workflow_id, version=version, budget=budget)
    db.commit()
    await launch_run(db, run)
    return run


async def start_batch(db: Session, batch_id: str, runs: list[WorkflowRunModel]) -> None:
    """一批流程记录都存好了，整批交给 Temporal 去开。"""
    try:
        await orchestrator.start_batch(batch_id, [{"run_id": r.id, "steps": r.steps} for r in runs])
    except (OrchestratorUnavailable, RPCError) as exc:
        for run in runs:
            run.state = "FAILED"
        db.commit()
        raise unavailable(exc) from exc


def open_run(db: Session, proj: ProjectModel, inputs: dict[str, Any], *, workflow_id: str = "auto-produce", version: str = "1.0.0", budget: dict[str, Any] | None = None) -> WorkflowRunModel:
    """只建流程记录，不提交、不启动。"""
    has_shots = db.scalar(select(ShotModel.id).where(ShotModel.project_id == proj.id).limit(1)) is not None
    cfg = load_config("director.json")
    mode = inputs.get("mode", "auto")
    if mode not in cfg["approvals"]:
        raise HTTPException(status_code=422, detail={"code": "unknown_mode", "message": f"没有这种做法：{mode}"})
    approvals = cfg["approvals"][mode] if mode != "auto" or proj.settings.get("confirm_storyboard_before_generate", True) else []
    keep = has_shots and not inputs.get("rewrite")
    # 已经有分镜（自己排的或导入的）就从出图开始；用户明确要重写时才重写，锁定的镜头也保留
    steps = [
        {**s, "state": "SUCCEEDED" if keep and s.get("ai") and s["step_id"] != review.STEP else "QUEUED", "needs_approval": s["step_id"] in approvals and s["step_id"] not in inputs.get("confirmed", [])}
        for s in (load_config("hypit.json")["steps"] if workflow_id == variants.WORKFLOW else cfg["steps"])
    ]
    run = WorkflowRunModel(
        workflow_id=workflow_id, project_id=proj.id, version=version, state="QUEUED", inputs=inputs, budget=budget or {}, steps=steps, logs=[], orchestrator_meta={"engine": "temporal"}
    )
    db.add(run)
    emit_event(db, "workflow.run.started", {"workflow_id": workflow_id}, project_id=proj.id)
    return run


def director(writing: str = "", project_id: str = "") -> Director:
    """writing：正在写的内容挂在哪个项目名下给界面看。用这个项目各环节选好的模型、提示词和技能。"""
    with dbm.SessionLocal() as db:
        config = toolbox.apply_writing(db, project_id or writing, load_config("director.json"))
        project = db.get(ProjectModel, project_id or writing)
        wishes = (project.settings or {}) if project else {}
    client = config["clients"][config["active"]]
    client["extra"] = client.get("depth", {}).get(wishes.get("depth", "normal"), [])
    if wishes.get("always"):  # 这部片子的长期要求，每一次写都带上；别的片子看不到
        config["common"] += f"\n这部片子一直要遵守的要求：{wishes['always']}"
    return Director(
        config,
        find_resource("vendor", "shuohao-skills", "skills"),
        find_resource("vendor", "adcraft", *config["styles"]["path"].split("/")),
        find_resource("vendor", "openmontage"),
        live.watcher(writing),
    )


def director_dir(project: ProjectModel) -> Path:
    """导演成果的存放处。按需求内容分开存，改了创意就重写，不会误用旧成果；只改标题不算。"""
    s = {**load_config("platform.json")["project_defaults"], **(project.settings or {})}
    request = {
        "idea": project.prompt or project.title,
        "type": s["production_type"],
        "style": s.get("style", ""),
        "style_skill": s.get("style_skill", ""),
        "aspect_ratio": s["aspect"],
        "episodes": s["episodes"],
        "episode_seconds": s["duration_seconds"],
        "language": s["locale"],
    }
    sess = object_session(project)
    prod_setup = dict(s.get("production_setup") or {})
    recipe_id = str(s.get("recipe_id") or prod_setup.get("recipe_id") or "").strip() or None
    ref_ids = list(dict.fromkeys([*(s.get("reference_ids") or []), *(prod_setup.get("reference_ids") or [])]))
    if sess is not None and recipe_id and (rec_row := sess.get(RecipeModel, recipe_id)) is not None:
        ref_ids = list(dict.fromkeys([*ref_ids, *(rec_row.analysis_revision_ids or [])]))
    references = [r for i in ref_ids if sess is not None and (r := sess.get(ReferenceModel, i)) is not None and (r.video_md or (r.analysis_data or {}).get("study"))]
    if references:
        request["references"] = [r.id for r in references]
    if recipe_id:
        request["recipe_id"] = recipe_id
    if s.get("adaptation_blueprint"):
        request["adaptation_blueprint_sha"] = canonical_sha256(s["adaptation_blueprint"])[:12]
    if project.series_id:
        request["series_id"] = project.series_id
        request["episode_number"] = int(project.episode_number or 1)
    cwd = settings.resolved_data_dir() / "director" / project.id / canonical_sha256(request)[:12]
    (cwd / "images").mkdir(parents=True, exist_ok=True)
    (cwd / "request.json").write_text(json.dumps({"title": project.title, **request}, ensure_ascii=False, indent=1), encoding="utf-8")
    if project.series_id and sess is not None:
        if snapshot := series_ledger.build_episode_ledger_snapshot(sess, project):
            (cwd / "series_bible.json").write_text(json.dumps(snapshot, ensure_ascii=False, indent=2), encoding="utf-8")
    contract = viral_adaptation.build_adaptation_contract(sess, project, references) if sess is not None else None
    if contract:
        (cwd / "adaptation_contract.json").write_text(json.dumps(contract, ensure_ascii=False, indent=2), encoding="utf-8")
    if references:
        if ref_md := viral_adaptation.render_reference_md(references, contract):
            (cwd / "reference.md").write_text(ref_md, encoding="utf-8")
    # 用户自己选定的，就不再让 AI 挑
    for name, chosen in (("production", request["type"]), ("style", request["style_skill"])):
        if chosen and chosen != "auto":
            (cwd / f"{name}.json").write_text(json.dumps({"id": chosen}), encoding="utf-8")
    return cwd


def apply_storyboard(db: Session, project: ProjectModel) -> list[ShotModel]:
    """把验收过的导演成果写进项目：角色、设定图、镜头、字幕和时间线。锁定的镜头保留。"""
    result = director().result(director_dir(project))
    old_sheets = (project.script_data or {}).get("sheets", {})
    # 描述没变的设定图接着用，变了的重画；同剧集共享角色已有设定图时自动继承
    inherited_chars = {c.name: c for c in series_ledger.series_characters(db, project)}
    sheets = {
        name: {
            **s,
            "asset_id": (
                old_sheets[name].get("asset_id")
                if old_sheets.get(name, {}).get("prompt") == s["prompt"] and old_sheets[name].get("asset_id")
                else ((inherited_chars[name].ref_asset_ids or [None])[0] if name in inherited_chars else None)
            ),
        }
        for name, s in result["sheets"].items()
    }
    known = set(inherited_chars)
    for c in result["characters"]:
        if c["name"] not in known:
            db.add(CharacterBibleModel(project_id=project.id, series_id=project.series_id, **c))
    kept = {}
    for shot in db.scalars(select(ShotModel).where(ShotModel.project_id == project.id)).all():
        if shot.locked:
            kept[shot.camera.get("code") or shot.title] = shot
        else:
            drop_shot(db, shot)
    shots = []
    for i, spec in enumerate(result["shots"], 1):
        shot = kept.get(spec["id"])
        if shot is None:
            camera = {k: spec.get(k) for k in ("summary", "cuts", "references", "aspect_ratio", "source", "place", "people")} | {"code": spec["id"]}
            shot = ShotModel(
                project_id=project.id, scene_id=spec["scene"], title=spec["title"], duration_frames=round(spec["seconds"] * project_fps(project)),
                prompt=spec["prompt"], camera=camera, sound_cues=spec["lines"],
                status={"own": "needs_media", "design": "needs_design"}.get(spec["source"], "storyboard_ready"),
            )
            db.add(shot)
        shot.order_index = i
        shots.append(shot)
    db.flush()
    project.script_data = {"logline": result["logline"] or project.prompt, "outline": result["outline"], "sheets": sheets}
    project.timeline_data = default_timeline(project, shots)
    record_revision(db, project, "director.storyboard", {"shots": len(shots)})
    return shots


def set_sheet(db: Session, project: ProjectModel, name: str, asset_id: str) -> None:
    data = json.loads(json.dumps(project.script_data or {}))
    if name not in data.get("sheets", {}):
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": f"项目里没有叫“{name}”的角色、场景或道具"})
    old_asset_id = data["sheets"][name].get("asset_id")
    data["sheets"][name]["asset_id"] = asset_id
    project.script_data = data
    bible = db.scalar(select(CharacterBibleModel).where(CharacterBibleModel.project_id == project.id, CharacterBibleModel.name == name))
    if bible:
        bible.ref_asset_ids = [asset_id]
    if project.series_id:
        series_bible = db.scalar(select(CharacterBibleModel).where(CharacterBibleModel.series_id == project.series_id, CharacterBibleModel.name == name, CharacterBibleModel.project_id.is_(None)))
        if series_bible:
            series_bible.ref_asset_ids = [asset_id]
        elif bible is None:
            any_series_char = db.scalar(select(CharacterBibleModel).where(CharacterBibleModel.series_id == project.series_id, CharacterBibleModel.name == name).limit(1))
            if any_series_char:
                any_series_char.ref_asset_ids = [asset_id]
    if old_asset_id and old_asset_id != asset_id:
        lineage.mark_downstream_stale(db, old_asset_id, asset_id, f"设定图“{name}”已更新", project_id=project.id)


def show_on_shot(db: Session, shot: ShotModel, asset_id: str) -> None:
    """镜头换上选中的画面，时间线上同一镜头的片段跟着换。"""
    old_asset_id = shot.preview_url.split("/")[-2] if shot.preview_url and "/assets/" in shot.preview_url else None
    shot.preview_url = f"/api/v1/assets/{asset_id}/content"
    shot.status = "generated"
    project = db.get(ProjectModel, shot.project_id)
    timeline = json.loads(json.dumps(project.timeline_data or {}))
    for track in timeline.get("tracks", []):
        for clip in track["clips"]:
            if track["kind"] == "video" and clip.get("shot_id") == shot.id:
                clip.update(asset_id=asset_id, preview_url=shot.preview_url)
    timeline["render_hash"] = canonical_sha256(timeline)
    project.timeline_data = timeline
    project.cover_url = project.cover_url or shot.preview_url
    if old_asset_id and old_asset_id != asset_id:
        lineage.mark_downstream_stale(db, old_asset_id, asset_id, f"镜头“{shot.title}”已替换画面", project_id=shot.project_id)


def shot_models(project: ProjectModel, shot: ShotModel) -> str:
    """这个镜头默认用哪个模型：项目里选过的优先，没选过按有没有参考图。"""
    model_id, _explicit = toolbox.resolve_shot_model(object_session(project), project.id, shot_way(shot))
    return model_id


def shot_way(shot: ShotModel) -> str:
    return "with_references" if shot.camera.get("references") or shot.ref_asset_ids else "plain"


def job_of(db: Session, take: TakeModel) -> JobModel | None:
    return db.get(JobModel, take.job_id) if take.job_id else None


def named_in(project: ProjectModel, text: str) -> list[str]:
    """这段话里提到了哪些人物、场景和道具；名字互相包含时认长的。"""
    names = sorted((project.script_data or {}).get("sheets", {}), key=len, reverse=True)
    return list(dict.fromkeys(re.findall("|".join(map(re.escape, names)), text))) if names else []


def write_shot(project: ProjectModel, shot: ShotModel, prompt: str) -> None:
    """换上新描述，新提到的人物、场景、道具自动带上参考图；以前就写着、用户拿掉过的不再加回来。"""
    fresh = [n for n in named_in(project, prompt) if n not in named_in(project, shot.prompt or "")]
    refs = shot.camera.get("references", [])
    if fresh := [n for n in fresh if n not in refs]:
        shot.camera = {**shot.camera, "references": [*refs, *fresh]}
    shot.prompt = prompt


def film_look(project: ProjectModel) -> str | None:
    """全片跟着走的那张画面。"""
    asset = object_session(project).get(AssetModel, project.settings.get("look") or "")
    return asset.id if asset else None


def sheet_job(project: ProjectModel, name: str) -> dict[str, Any]:
    """一张设定图怎么画；选了全片气质就照那张的颜色和质感画。"""
    platform, look = load_config("platform.json"), film_look(project)
    prompt = project.script_data["sheets"][name]["prompt"]
    params = {"prompt": prompt, "aspect_ratio": platform["sheet_aspect_ratio"], "sheet": name}
    if not look:
        return {"kind": "image.generate", "params": params, "asset_ids": []}
    return {"kind": "image.edit", "params": {**params, "prompt": platform["film_look"]["sheet"].format(prompt=prompt)}, "asset_ids": [look]}


def continuity(project: ProjectModel, shot: ShotModel) -> dict[str, Any]:
    """这个镜头要接上的状态，和要原字带上的锁定词。哪条用在哪个镜头是外接 AI 定的，这里照着取。"""
    locks = (project.settings.get("continuity") or {}).get("locks", [])
    return {
        "states": [{k: s[k] for k in ("who", "kind", "now")} for s in shot.character_states or []],
        "locks": [x["phrase"] for x in locks if shot.id in x["shot_ids"]],
    }


def continuity_words(project: ProjectModel, shot: ShotModel) -> str:
    note, now = load_config("platform.json")["continuity_note"], continuity(project, shot)
    said = {"states": "; ".join(note["state"].format(**s) for s in now["states"]), "locks": "; ".join(now["locks"])}
    return " ".join(note[k].format(**{k: words}) for k, words in said.items() if words)


def most_pictures(model: str) -> int | None:
    """这个模型一次最多吃几张参考图，写在做法登记里；没登记的不限。"""
    known = [e["more_inputs"]["image"]["max"] for e in toolbox.flows("video.generate") if e["model"] == model and "image" in e.get("more_inputs", {})]
    return min(known, default=None)


def clip_rule() -> dict[str, Any]:
    """参考视频一段几秒、每秒几帧、最多几段，都照做法登记里写的。"""
    way = load_config("platform.json")["video_models"]["with_clips"]
    entry = next(e for e in toolbox.flows("video.generate") if e["model"] == way)
    return {**entry["clip"], "max": entry["more_inputs"]["video"]["max"]}


def style_pack(project: ProjectModel) -> dict[str, str] | None:
    """这部片子现在用的风格包和它的版本；还没定风格就是空的。"""
    chosen = director_dir(project) / "style.json"
    if not chosen.is_file():
        return None
    style = json.loads(chosen.read_text(encoding="utf-8"))["id"]
    return next(({"id": s["id"], "version": s["version"]} for s in director().styles() if s["id"] == style), None)


def basis(project: ProjectModel, shot: ShotModel, style: dict[str, str] | None) -> dict[str, Any]:
    """这个镜头现在照什么拍：用到的参考图、片段、描述、风格包和全片气质。出片时记一份，以后对照。style 是 style_pack 读出来的，一部片子读一次。"""
    sheets = (project.script_data or {}).get("sheets", {})
    db = object_session(project)
    # 参考可以是设定图的名字，也可以是用户点名的素材
    known = {n: sheets[n].get("asset_id") if n in sheets else db.get(AssetModel, n) and n for n in shot.camera.get("references", [])}
    return {"references": known, "prompt": shot.prompt, "look": film_look(project), "style": style, "clips": shot.camera.get("clips", []), **continuity(project, shot)}


def out_of_date(db: Session, project: ProjectModel) -> list[dict[str, Any]]:
    """设定图、全片气质或描述改过之后，哪些已经出好的镜头还是照旧的拍的。用户自己放的画面不算。"""
    sheets, out, style = (project.script_data or {}).get("sheets", {}), [], style_pack(project)
    for shot in db.scalars(select(ShotModel).where(ShotModel.project_id == project.id).order_by(ShotModel.order_index)):
        take = db.get(TakeModel, shot.selected_take_id) if shot.selected_take_id else None
        job = db.get(JobModel, take.job_id) if take and take.job_id else None
        if job is None or "made_from" not in job.params:
            continue
        was, now = job.params["made_from"], basis(project, shot, style)
        why = [f"“{n}”换了样子" if n in was["references"] else f"加了“{n if n in sheets else '一张参考图'}”" for n, asset in now["references"].items() if was["references"].get(n) != asset]
        why += [f"去掉了“{n if n in sheets else '一张参考图'}”" for n in was["references"] if n not in now["references"]]
        changed = (("prompt", "画面描述改过"), ("look", "全片气质换了"), ("states", "前后要接上的状态改过"), ("locks", "锁定的外观改过"), ("style", "风格包换了"), ("clips", "照着拍的片段改过"))
        why += [text for key, text in changed if key in was and was[key] != now[key]]  # 以前拍的没记状态，不算改过
        if why:
            out.append({"shot_id": shot.id, "number": shot.order_index, "title": shot.title, "locked": shot.locked, "why": why})
    return out


def fine_as_is(db: Session, project: ProjectModel, shots: list[ShotModel]) -> None:
    """用户看过，说不用重拍：从现在算起，再改才提醒。"""
    style = style_pack(project)
    for shot in shots:
        take = db.get(TakeModel, shot.selected_take_id) if shot.selected_take_id else None
        if job := db.get(JobModel, take.job_id) if take and take.job_id else None:
            job.params = {**job.params, "made_from": basis(project, shot, style)}


def shot_job(project: ProjectModel, shot: ShotModel) -> dict[str, Any]:
    """一个镜头出片要用的提示词、时长、画幅、参考图和模型。整片出片和单镜重拍都用这一份。"""
    db, made_from = object_session(project), basis(project, shot, style_pack(project))
    known, look = made_from["references"], made_from["look"]
    missing = [n for n, asset in known.items() if not asset]
    if missing:
        raise HTTPException(status_code=409, detail={"code": "missing_sheet", "message": f"先做好这些设定图再出这个镜头：{'、'.join(missing)}"})
    refs, prompt = list(known.values()) or shot.ref_asset_ids, shot.prompt
    platform = load_config("platform.json")
    resolved_model, is_explicit = toolbox.resolve_shot_model(db, project.id, shot_way(shot))
    models = [resolved_model]
    previz = shot.camera.get("previz")
    clips = made_from["clips"]
    toolbox.check_explicit_compatibility(db, project.id, models[0], is_explicit=is_explicit, has_previz=bool(previz), has_clips=bool(clips))
    if look:
        if not is_explicit and models[0].partition("@")[0] in {"default", *(m.partition("@")[0] for way in platform["blind"]["models"].values() for m in way)}:
            refs, models = [*refs, look], [models[0] if shot_way(shot) == "with_references" else platform["video_models"]["with_references"]]
        elif is_explicit and shot_way(shot) == "with_references":
            refs = [*refs, look]
    if previz:  # 有预演小样：机位、走位和节奏照它，人和场景照设定图。只有第二引擎会做
        refs = [previz, *(r for r in refs if (a := db.get(AssetModel, r)) and a.mime.startswith("image/"))]
        if not is_explicit:
            models = [platform["video_models"]["with_previz"]]
    elif models[0].partition("@")[0] == platform["video_models"]["with_references"]:  # 只有这个模型吃声音样本，样本不能比参考图多
        voices, note = sound.voices_for(db, project, shot, len(refs))
        refs, prompt = [*refs, *voices], f"{prompt}\n\n{note}".strip()
    pictures = [r for r in refs if (a := db.get(AssetModel, r)) and a.mime.startswith("image/")]
    most = most_pictures(models[0].partition("@")[0])
    if most is not None and len(pictures) > most:
        raise HTTPException(status_code=409, detail={"code": "too_many_references", "message": f"“{shot.title}”挂了 {len(pictures)} 张参考图，这个模型一次最多 {most} 张，去掉几张再出"})
    names, notes = {asset: name for name, asset in known.items()}, []
    for n, r in enumerate(pictures, 1):  # 描述里没写明是谁的图，这里补一句
        if r == look:
            notes.append(platform["film_look"]["note"].format(n=n))
        elif f"Picture {n}" not in prompt and r in names and names[r] != r:
            notes.append(platform["picture_note"].format(n=n, name=names[r]))
    if notes and models != [platform["video_models"]["plain"]]:
        prompt = "\n\n".join(filter(None, (prompt, " ".join(notes))))
    if clips:  # 照着片段拍：截好的几段接在最后一起交
        rule = platform["clips"]
        if len(pictures) < rule["least_pictures"] or any(shot.camera.get(k) for k in rule["not_with"]):
            raise HTTPException(status_code=409, detail={"code": "clips_not_ready", "message": rule["refuse"].format(title=shot.title)})
        refs = [*refs, *(c["asset"] for c in clips)]
        if not is_explicit:
            models = [platform["video_models"]["with_clips"]]
        prompt = "\n\n".join((prompt, " ".join(rule["note"].format(n=n) for n in range(1, len(clips) + 1))))
    prompt = "\n\n".join(filter(None, (prompt, continuity_words(project, shot))))
    fps_val = project_fps(project)
    params = {
        "made_from": made_from,
        "shot_id": shot.id,
        "seed": random.randrange(2**31),
        "prompt": prompt,
        "duration_s": float(shot.duration_frames / fps_val),
        "fps": round(float(fps_val)),
        **shot_frame(project, shot.camera),
    }
    extra_lora_ids = loras.character_lora_ids(db, project, shot)
    return {
        "params": params,
        "asset_ids": refs,
        "model_ids": models,
        "explicit_model": is_explicit,
        "extra_lora_ids": extra_lora_ids,
    }


def review_error(project: ProjectModel) -> str:
    return (project.settings.get("review") or {}).get("error", "")


def egress_allowed(
    project: ProjectModel | None,
    provider_id: str | None = None,
    *,
    asset_ids: list[str] | None = None,
    require_full_media: bool = False,
    strict_opt_in: bool = False,
) -> tuple[bool, str]:
    """Check project-level external egress consent (X02-08 / A23-05).

    - Offline mode always blocks external egress.
    - Full-media transfer or strict_opt_in (e.g. V3 cognition auto-dispatch) always requires explicit allow_external=True.
    - Once project.settings['egress_consent'] is explicitly configured, it is strictly enforced across all V1/V3 AI entries.
    """
    if settings.is_offline_mode():
        return False, "当前处于完全离线模式，已阻断外部 AI 外发并走本地或人工交接"
    proj_settings = (project.settings or {}) if project is not None else {}
    has_explicit = "egress_consent" in proj_settings and isinstance(proj_settings.get("egress_consent"), dict)
    if not has_explicit and not strict_opt_in and not require_full_media:
        return True, ""
    consent = proj_settings.get("egress_consent") or {}
    mode = str(consent.get("mode") or "local_only")
    if not consent.get("allow_external") or mode == "local_only":
        return False, "项目未开启外部 AI 数据出境授权（默认 local_only），已阻断外发并走本地或人工交接"
    approved_providers = set(consent.get("approved_providers") or [])
    if provider_id and provider_id not in approved_providers:
        return False, f"项目出境授权未包含服务商 {provider_id}，已阻断外发并走人工交接"
    if mode == "text_only" and asset_ids:
        return False, "项目出境模式为 text_only，禁止外发媒体素材，请走本地或人工交接"
    if require_full_media and mode != "full_media":
        return False, f"项目出境模式为 {mode}，不允许外发完整媒体素材，请走本地或人工交接"
    if mode == "full_media" and asset_ids:
        approved_assets = set(consent.get("approved_asset_ids") or [])
        unapproved = [aid for aid in asset_ids if aid not in approved_assets]
        if unapproved:
            return False, f"素材 {unapproved[:3]} 未在项目出境授权白名单中，已阻断外发"
    return True, ""


def director_ready(
    project: ProjectModel | None = None,
    *,
    role: str = "",
    asset_ids: list[str] | None = None,
    strict_egress: bool = False,
    db: Session | None = None,
) -> dict[str, Any]:
    """Check whether an authorized AI CLI client is configured, installed, off-cooldown, and egress-permitted (审06)."""
    if settings.is_offline_mode():
        return {"ready": False, "provider_id": None, "installed": False, "egress_allowed": False, "needs_handoff": True, "reason": "当前处于完全离线模式，转入人工交接"}
    cfg = load_config("director.json")
    if (sess := db or (object_session(project) if project is not None else None)) is not None:
        cfg = toolbox.apply_writing(sess, project.id if project is not None else "", cfg)
    try:
        pid, _slot, _stickiness, client = resolve_provider_slot(cfg, role)
    except AIQuotaError as exc:
        return {"ready": False, "provider_id": exc.provider_id or None, "installed": True, "egress_allowed": True, "needs_handoff": True, "reason": str(exc)}
    installed = bool(client.get("command") and shutil.which(client["command"][0]))
    if not installed:
        return {"ready": False, "provider_id": pid, "installed": False, "egress_allowed": False, "needs_handoff": True, "reason": f"主控电脑尚未安装 {client.get('name', pid)} 官方客户端"}
    ok_egress, egress_why = egress_allowed(project, pid, asset_ids=asset_ids, strict_opt_in=strict_egress)
    if not ok_egress:
        return {"ready": False, "provider_id": pid, "installed": True, "egress_allowed": False, "needs_handoff": True, "reason": egress_why}
    return {"ready": True, "provider_id": pid, "installed": True, "egress_allowed": True, "needs_handoff": False, "reason": ""}


def judged_by_ai(db: Session, project: ProjectModel) -> bool:
    """合不合格是不是由外接 AI 来判：没关掉、授权客户端已就绪且项目允许出境。"""
    return bool(project_setting(db, project.id, "auto_review")) and director_ready(project, role="review")["ready"]


def has_film(db: Session, project_id: str) -> bool:
    """有没有自动做出来的镜头可看。"""
    return db.scalar(select(TakeModel.id).join(ShotModel, ShotModel.selected_take_id == TakeModel.id).where(ShotModel.project_id == project_id, TakeModel.job_id.is_not(None)).limit(1)) is not None


@activity.defn(name="next_ai_stage")
def next_ai_stage(run_id: str, step_id: str, done: list[str]) -> str:
    with dbm.SessionLocal() as db:
        project = db.get(ProjectModel, db.get(WorkflowRunModel, run_id).project_id)
        if step_id == review.STEP:
            broken = done and review_error(project)
            return review.STEP if judged_by_ai(db, project) and not broken and has_film(db, project.id) and review.unseen(db, project.id) else ""  # 重拍出来的新版本也要看
        cwd = director_dir(project)
    return next((n for n, s in director().stages(cwd).items() if s["step"] == step_id and n not in done), "")


async def _alive(work: Any, stop: threading.Event) -> Any:
    """等外接 AI 的时候一直报平安；用户叫停就让它停干净。"""
    task = asyncio.create_task(work)
    try:
        while not (await asyncio.wait({task}, timeout=5))[0]:
            activity.heartbeat()
        return task.result()
    except asyncio.CancelledError:
        stop.set()
        await asyncio.wait({task})
        raise


@activity.defn(name="run_ai_stage")
async def run_ai_stage(run_id: str, stage: str) -> bool:
    """写一个岗位的成果；已经有了、不用写的返回 False。"""
    with dbm.SessionLocal() as db:
        project_id = db.get(WorkflowRunModel, run_id).project_id
        cwd = director_dir(db.get(ProjectModel, project_id))
    stop = threading.Event()
    if stage == review.STEP:
        await _alive(asyncio.to_thread(review.in_run, run_id, project_id, stop), stop)
        return False
    d = director(project_id)
    with dbm.SessionLocal() as db:
        proj = db.get(ProjectModel, project_id)
        ok_egress, egress_reason = egress_allowed(proj, d.cfg["active"])
        if not ok_egress:
            emit_event(db, "egress.blocked", {"entry": "run_ai_stage", "stage": stage, "provider_id": d.cfg["active"], "reason": egress_reason}, project_id=project_id)
            db.commit()
            raise ApplicationError(f"egress_blocked: {egress_reason}", type="EgressBlockedError", non_retryable=True)
    output = cwd / d.stages(cwd)[stage]["output"]
    if output.is_file() and not await asyncio.to_thread(d.problems, stage, cwd):
        return False  # 已有且通过检查的成果不重写
    try:
        await _alive(asyncio.to_thread(d.run_stage, stage, cwd, stop), stop)
    except AIQuotaError as exc:
        with dbm.SessionLocal() as db:
            run = db.get(WorkflowRunModel, run_id)
            if run is not None:
                step_id = d.stages(cwd).get(stage, {}).get("step") or stage
                set_step(run, step_id, "WAITING_AI_QUOTA", str(exc))
            emit_event(db, "ai.quota.waiting", {"run_id": run_id, "stage": stage, "provider_id": exc.provider_id, "account_slot": exc.account_slot, "retry_after_s": exc.retry_after_s, "stickiness": exc.stickiness, "state": "WAITING_AI_QUOTA"}, project_id=project_id)
            db.commit()
        raise ApplicationError(str(exc), type="AIQuotaError", non_retryable=False, next_retry_delay=timedelta(seconds=exc.retry_after_s)) from exc
    except DirectorError as exc:
        raise ApplicationError(str(exc), type="DirectorNonRetryableError", non_retryable=True) from exc
    return True


@activity.defn(name="chief_check")
async def chief_check(run_id: str, step_id: str, wrote: list[str]) -> list[str]:
    """总导演验收这一关，返回要重写的岗位。退回有上限，超了就放行并写明；没登录或没审成也不耽误往下做。"""
    with dbm.SessionLocal() as db:
        run = db.get(WorkflowRunModel, run_id)
        project, step = db.get(ProjectModel, run.project_id), next(s for s in run.steps if s["step_id"] == step_id)
        rounds, said, cwd, film = project_setting(db, project.id, "chief_rounds"), step.get("chief_said") or [], director_dir(project), None
        if step_id == "export":
            film = db.get(AssetModel, (project.settings.get("film") or {}).get("asset_id", ""))
        facts = quality.found(project.settings.get("film") or {}) if film else []
        project_id = project.id
    if not rounds or not (wrote or film):
        return []
    d, stop, again = director(project_id), threading.Event(), []
    with dbm.SessionLocal() as db:
        ok_egress, egress_reason = egress_allowed(db.get(ProjectModel, project_id), d.cfg["active"])
        if not ok_egress:
            emit_event(db, "egress.blocked", {"entry": "chief_check", "step_id": step_id, "provider_id": d.cfg["active"], "reason": egress_reason}, project_id=project_id)
            db.commit()
            return []
    with tempfile.TemporaryDirectory(prefix="narralume-chief-") as tmp:
        try:
            pictures = [await asyncio.to_thread(review.moments, film, Path(tmp) / "film.jpg", d.cfg["chief"])] if film else None
            verdict = await _alive(asyncio.to_thread(d.chief, step_id, wrote, said, cwd, pictures, stop, facts), stop)
        except (DirectorError, ValueError, jsonschema.ValidationError, subprocess.SubprocessError) as exc:
            verdict = {"pass": None, "say": f"这一关总导演没有看成：{exc}"[:300], "back_to": "", "change": ""}
    if verdict["pass"] is False and verdict["back_to"] in wrote and sum(bool(v["back_to"]) for v in said) < rounds:
        again = d.send_back(verdict["back_to"], verdict["change"], wrote, cwd)
    names = {n: s["title"] for n, s in d.stages(cwd).items()}
    with dbm.SessionLocal() as db:
        run = db.get(WorkflowRunModel, run_id)
        note = {**verdict, **({"film": film.id} if film else {}), "back_to": names[again[0]] if again else "", "at": datetime.now(timezone.utc).isoformat()}
        run.steps = [{**s, "chief_said": [*said, note]} if s["step_id"] == step_id else s for s in run.steps]
        emit_event(db, "workflow.run.step", {"run_id": run_id, "step_id": step_id, "chief": note["say"]}, project_id=project_id)
        db.commit()
    return again


def new_shot_frames(project: ProjectModel) -> int:
    return round(load_config("platform.json")["new_shot_seconds"] * project_fps(project))


def director_context(db: Session, project: ProjectModel) -> dict[str, Any]:
    """给导演看的项目现状（自动继承同剧集共享角色与状态账本摘要）。"""
    chars = series_ledger.series_characters(db, project)
    shots = db.scalars(select(ShotModel).where(ShotModel.project_id == project.id).order_by(ShotModel.order_index)).all()
    ctx: dict[str, Any] = {
        "title": project.title,
        "idea": project.prompt,
        "characters": [{"name": c.name, "appearance": c.appearance, "inherited": c.inherited} for c in chars],
        "sheets": {n: x["kind"] for n, x in (project.script_data or {}).get("sheets", {}).items()},
        "shots": [{"number": i, "title": s.title, "locked": s.locked, "has_picture": bool(s.preview_url), "content": s.camera.get("summary") or s.prompt, "prompt": s.prompt, "references": s.camera.get("references", []), "seconds": float(s.duration_frames / project_fps(project))} for i, s in enumerate(shots, 1)],
    }
    if project.series_id and (snap := series_ledger.build_episode_ledger_snapshot(db, project)):
        ctx["series_ledger"] = {"ledger_revision": snap["ledger_revision"], "previous_episode_ending": snap["previous_episode_ending"], "confirmed_state": snap["confirmed_state"]}
    return ctx


def redo_media(db: Session, run: WorkflowRunModel, step_id: str) -> None:
    """用户要求从某一步重做。文字步骤重新写；出图出片时旧任务让位，没锁定、也不是用户自己素材的重新生成，旧版本留着可以换回。"""
    project = db.get(ProjectModel, run.project_id)
    order = [s["step_id"] for s in run.steps]
    if next(s for s in run.steps if s["step_id"] == step_id).get("ai"):
        cwd = director_dir(project)
        for stage in director().stages(cwd).values():
            if order.index(stage["step"]) >= order.index(step_id):
                (cwd / stage["output"]).unlink(missing_ok=True)
        return
    if step_id not in ("references", "video_gen", "sound"):
        return
    for job in run_jobs(db, run.id):
        if job.kind != "render.final" and (step_id != "sound" or job.kind.startswith("audio.")):
            job.idempotency_key = f"{run.id}:replaced:{job.id}"
    if step_id == "sound":
        return
    if step_id == "references" and (project.script_data or {}).get("sheets"):
        sheets = {n: {**s, "asset_id": None} for n, s in project.script_data["sheets"].items()}
        project.script_data = {**project.script_data, "sheets": sheets}
    for shot in db.scalars(select(ShotModel).where(ShotModel.project_id == project.id, ShotModel.locked.is_(False))):
        take = db.get(TakeModel, shot.selected_take_id) if shot.selected_take_id else None
        if take and (take.params or {}).get("source") != "own_media":
            shot.selected_take_id = None


def _step_job(db: Session, run: WorkflowRunModel, existing: dict[str, JobModel], key: str, capability: str, params: dict[str, Any], **extra: Any) -> JobModel | None:
    """同一步重跑时沿用原任务：做完的不重做，没做完的重新排队。"""
    job = existing.get(f"{run.id}:{key}")
    if job is None:
        return add_job(db, run.project_id, capability, params, budget=run.budget, idempotency_key=f"{run.id}:{key}", **extra)
    if job.state == "succeeded":
        return None
    queue_job(db, job, "重新执行")
    return job


@activity.defn(name="find_place")
def find_place(job_id: str) -> dict[str, Any]:
    """这件活排哪条队、多急、是哪部片子的。没有电脑在线也先排上，谁先谁后由 Temporal 一次排好。"""
    with dbm.SessionLocal() as db:
        job = db.get(JobModel, job_id)
        return {"queue": scheduling.queue_of(job), "priority_key": scheduling.urgency(db.get(ProjectModel, job.project_id), job), "project_id": job.project_id}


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
            run.outputs = next((j.outputs for j in run_jobs(db, run_id) if j.idempotency_key == f"{run_id}:export"), run.outputs or [])
        emit_event(db, "workflow.run.step", {"run_id": run_id, "step_id": step_id, "state": state}, project_id=run.project_id)
        db.commit()


@activity.defn(name="prepare_step")
def prepare_step(run_id: str, step_id: str, again: bool = False) -> list[dict[str, Any]]:
    with dbm.SessionLocal() as db:
        run = db.get(WorkflowRunModel, run_id)
        if step_id == "export" and again:
            jobs = quality.film_round(db, db.get(ProjectModel, run.project_id), run_id, {j.idempotency_key: j for j in run_jobs(db, run_id)})
            db.commit()
            return [{**job_spec(db, j), "optional": True} for j in jobs]
        if step_id == "export":
            key = f"{run_id}:export"
            old = next((j for j in run_jobs(db, run_id) if j.idempotency_key == key), None)
            if old is not None:
                db.delete(old)
                db.flush()
            if run.workflow_id == variants.WORKFLOW:
                job = add_job(db, run.project_id, "variant.build", variants.job(run), idempotency_key=key)
                db.commit()
                return [job_spec(db, job)]
            job = add_render_job(db, run.project_id, (run.inputs or {}).get("render_preset") or project_setting(db, run.project_id, "render_preset"), key)
            db.commit()
            return [job_spec(db, job)]
        project = db.get(ProjectModel, run.project_id)
        existing = {j.idempotency_key: j for j in run_jobs(db, run_id)}
        sheets = (project.script_data or {}).get("sheets", {})
        jobs: list[JobModel | None] = []
        extras: list[JobModel] = []  # 锦上添花的活，没做成不拦着往下走

        def film(shot: ShotModel, key: str) -> JobModel | None:
            spec = shot_job(project, shot)
            spec["params"].update((run.inputs or {}).get("video", {}))
            job = _step_job(db, run, existing, key, "video.generate", spec["params"], asset_ids=spec["asset_ids"], model_ids=spec["model_ids"])
            if job is not None and job.idempotency_key not in existing:
                db.add(TakeModel(shot_id=shot.id, job_id=job.id, input_digest=job.input_digest, params=job.params, model_lock_ids=job.model_ids))
            return job

        if step_id == "storyboard":
            apply_storyboard(db, project)
        elif step_id == "references":
            for name, sheet in sheets.items():
                if not sheet.get("asset_id"):
                    spec = sheet_job(project, name)
                    jobs.append(_step_job(db, run, existing, f"sheet:{name}", spec["kind"], spec["params"], asset_ids=spec["asset_ids"]))
            extras = sound.cast_voices(db, project, run_id, existing)
        elif step_id == review.STEP:  # 它说不行的，照它改好的再拍
            extras = quality.next_round(db, project, run_id, existing, film, by_ai=judged_by_ai(db, project) and not review_error(project))
        elif step_id == "sound":
            extras = sound.finish(db, project, run_id, existing) or quality.next_round(db, project, run_id, existing)
        elif step_id == "video_gen":
            for shot in db.scalars(select(ShotModel).where(ShotModel.project_id == project.id).order_by(ShotModel.order_index)):
                if shot.locked or shot.selected_take_id or shot.status in ("needs_media", "needs_design"):
                    continue
                jobs.append(film(shot, shot.id))
            if not any(jobs):  # 都出完了：检查、不合格的重拍
                extras = quality.next_round(db, project, run_id, existing, None if judged_by_ai(db, project) else film)  # 有 AI 就留给它看过再说
        specs = [*({**job_spec(db, j), "wait_for_user": True} for j in jobs if j is not None), *({**job_spec(db, j), "optional": True} for j in extras)]
        db.commit()
        return specs


ACTIVITIES = [backup.make_backup, edited.draw_edited, chief_check, find_place, reopen_job, record_job_end, record_step, prepare_step, next_ai_stage, run_ai_stage]
