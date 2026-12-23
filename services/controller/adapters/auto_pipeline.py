"""Real persistent End-to-End Auto-Production DAG pre-production & job dispatcher (P30, P31)."""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from adapters.route_admission import is_gpu_only_task
from adapters.run_progression import advance_runs_on_job_complete, control_run_child_jobs, sync_shots_to_timeline
from adapters.script_storyboard import generate_storyboard_from_script, generate_structured_script
from narralume_controller.helpers import canonical_sha256
from narralume_controller.models import (
    CharacterBibleModel,
    JobModel,
    ProjectModel,
    ProviderConnectionModel,
    ShotModel,
    TakeModel,
    WorkerModel,
    WorkflowRunModel,
)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _aspect_to_dims(aspect: str) -> tuple[int, int]:
    return (480, 832) if aspect == "9:16" else ((640, 640) if aspect == "1:1" else (832, 480))


def _active_provider_dict(db: Session) -> dict[str, Any] | None:
    from narralume_controller.helpers import resolve_active_cognition_provider

    return resolve_active_cognition_provider(db)


def execute_auto_preproduction(db: Session, proj: ProjectModel, run: WorkflowRunModel) -> list[dict[str, Any]]:
    """Run REAL Idea -> AI Script -> AI Storyboard steps and persist real shots & characters."""
    logs = list(run.logs or [])
    active_prov = _active_provider_dict(db)
    s = proj.settings or {}
    genre, mood = str(s.get("genre", "short_drama")), str(s.get("style_mood", "电影质感"))
    duration_s, aspect = int(s.get("duration_seconds", 60) or 60), str(s.get("aspect", "16:9"))
    market, lang = str(s.get("market", "CN")), str(s.get("locale", "zh-CN"))

    brief_digest = canonical_sha256({"title": proj.title, "prompt": proj.prompt, "genre": genre, "mood": mood, "duration": duration_s})
    logs.append({"ts": _now_iso(), "level": "info", "step": "idea", "message": f"创意解析完成（{genre} · {aspect} · {duration_s}s，digest={brief_digest[:10]}）"})

    chars = db.scalars(select(CharacterBibleModel).where(CharacterBibleModel.project_id == proj.id)).all()
    char_dicts = [{"name": c.name, "role": c.role, "appearance": c.appearance, "costume": c.costume} for c in chars]
    script_data = proj.script_data if isinstance(proj.script_data, dict) else {}
    if not script_data.get("scenes") or (run.inputs or {}).get("regenerate_script"):
        script_res = generate_structured_script(proj.title, proj.prompt or proj.title, genre=genre, mood=mood, duration_seconds=duration_s, aspect=aspect, market=market, language=lang, character_bible=char_dicts, active_provider=active_prov)
        proj.script_data = script_res
        if not chars:
            for ch in script_res.get("characters") or []:
                db.add(CharacterBibleModel(project_id=proj.id, series_id=proj.series_id, name=str(ch.get("name", "主角")), role=str(ch.get("role", "主角")), appearance=str(ch.get("appearance", "")), costume=str(ch.get("costume", "")), voice_profile={"note": str(ch.get("voice", ""))}))
            db.flush()
            chars = db.scalars(select(CharacterBibleModel).where(CharacterBibleModel.project_id == proj.id)).all()
            char_dicts = [{"name": c.name, "role": c.role, "appearance": c.appearance, "costume": c.costume} for c in chars]
        logs.append({"ts": _now_iso(), "level": "info", "step": "script", "message": f"AI 编剧完成：{len(script_res['scenes'])} 场剧本（来源：{script_res['route_source']}）"})
    else:
        logs.append({"ts": _now_iso(), "level": "info", "step": "script", "message": f"复用已编辑剧本（{len(script_data.get('scenes', []))} 场）"})

    existing_shots = db.scalars(select(ShotModel).where(ShotModel.project_id == proj.id).order_by(ShotModel.order_index)).all()
    if not existing_shots or (run.inputs or {}).get("regenerate_storyboard"):
        sb = generate_storyboard_from_script(proj.title, proj.prompt or proj.title, proj.script_data or {}, char_dicts, duration_seconds=duration_s, aspect=aspect, mood=mood, active_provider=active_prov)
        locked_shots = [sh for sh in existing_shots if sh.locked]
        unlocked_shots = [sh for sh in existing_shots if not sh.locked]
        for sh in unlocked_shots:
            for tk in db.scalars(select(TakeModel).where(TakeModel.shot_id == sh.id)).all():
                db.delete(tk)
        if unlocked_shots:
            db.flush()
            for sh in unlocked_shots:
                db.delete(sh)
            db.flush()
        for idx, sh_spec in enumerate(sb["shots"], start=1):
            cues = [{"type": "dialogue", "text": sh_spec["dialogue_text"]}] if sh_spec.get("dialogue_text") else []
            db.add(ShotModel(project_id=proj.id, scene_id=sh_spec["scene_id"], order_index=len(locked_shots) + idx, title=sh_spec["title"], duration_frames=sh_spec["duration_frames"], prompt=sh_spec["prompt"], camera={"shot_size": sh_spec["shot_size"], "movement": sh_spec["movement"]}, sound_cues=cues, status="storyboard_ready"))
        db.flush()
        existing_shots = db.scalars(select(ShotModel).where(ShotModel.project_id == proj.id).order_by(ShotModel.order_index)).all()
        sync_shots_to_timeline(proj, existing_shots)
        logs.append({"ts": _now_iso(), "level": "info", "step": "storyboard", "message": f"AI 分镜完成：{len(existing_shots)} 镜头（{sb['total_frames']} 帧，已同步时间线）"})
    else:
        sync_shots_to_timeline(proj, existing_shots)
        logs.append({"ts": _now_iso(), "level": "info", "step": "storyboard", "message": f"复用当前 {len(existing_shots)} 个镜头（其中 {sum(1 for x in existing_shots if x.locked)} 镜已锁）"})

    run.logs = logs
    return [
        {"step_id": "idea", "title": "创意解析", "subtitle": f"{genre} · {duration_s}s", "state": "SUCCEEDED"},
        {"step_id": "script", "title": "剧本生成", "subtitle": f"{len((proj.script_data or {}).get('scenes', []))} 场剧本", "state": "SUCCEEDED"},
        {"step_id": "storyboard", "title": "分镜设计", "subtitle": f"{len(existing_shots)} 镜头就绪", "state": "SUCCEEDED"},
        {"step_id": "video_gen", "title": "视频生成", "subtitle": "待审批/排队", "state": "WAITING_APPROVAL"},
        {"step_id": "qc", "title": "自动质检", "subtitle": "技术+语义校验", "state": "QUEUED"},
        {"step_id": "export", "title": "合成导出", "subtitle": "多轨母版输出", "state": "QUEUED"},
    ]


def dispatch_auto_generation_jobs(db: Session, proj: ProjectModel, run: WorkflowRunModel, capability: str = "video.generate") -> dict[str, Any]:
    """Dispatch real GPU/Aux jobs for EVERY unlocked shot not yet generated (with input_digest reuse)."""
    shots = db.scalars(select(ShotModel).where(ShotModel.project_id == proj.id).order_by(ShotModel.order_index)).all()
    video_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
    w, h = _aspect_to_dims(str((proj.settings or {}).get("aspect", "16:9")))
    cap = str((run.inputs or {}).get("generation_capability") or capability)
    job_ids: list[str] = []
    reused_count = 0

    for sh in shots:
        if sh.locked and sh.status == "generated":
            reused_count += 1
            continue
        params = {"shot_id": sh.id, "workflow_run_id": run.id, "prompt": sh.prompt, "width": w, "height": h, "frames": int((run.inputs or {}).get("frames", 17)), "camera": sh.camera or {}}
        digest = canonical_sha256({"cap": cap, "prompt": sh.prompt, "assets": sh.ref_asset_ids or [], "w": w, "h": h})
        prev_ok = db.scalar(select(JobModel).where(JobModel.project_id == proj.id, JobModel.input_digest == digest, JobModel.state == "succeeded"))
        if prev_ok and prev_ok.outputs:
            reused_count += 1
            job_ids.append(prev_ok.id)
            continue

        state = "queued" if video_workers or not is_gpu_only_task(cap) else "WAITING_DEVICE"
        job = JobModel(project_id=proj.id, kind=cap, input_digest=digest, input_assets=list(sh.ref_asset_ids or []), model_ids=["flux-qwen-image-nvfp4"] if cap.startswith("image.") else ["wan-2.2-14b-nvfp4-lightx2v"], params=params, budget=run.budget or {"gpu_seconds": 300, "retries": 3}, state=state, wait_reason=None if state == "queued" else "等待 6×16GB RTX 50 系算力机上线", idempotency_key=f"auto-{run.id}-{sh.id}-{uuid.uuid4().hex[:6]}", events=[{"seq": 0, "state": state, "ts": _now_iso(), "detail": f"由自动流水线 {run.id[:8]} 派发"}])
        db.add(job)
        db.flush()
        db.add(TakeModel(shot_id=sh.id, job_id=job.id, input_digest=digest, params=params, model_lock_ids=job.model_ids))
        sh.status = "queued" if state == "queued" else "waiting_device"
        job_ids.append(job.id)

    aux_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "aux_cuda", WorkerModel.health == "online")).all()
    if aux_workers and (run.inputs or {}).get("include_audio", True):
        for sh in shots:
            dlg = next((c.get("text") for c in (sh.sound_cues or []) if isinstance(c, dict) and c.get("text")), None)
            if dlg:
                ajob = JobModel(project_id=proj.id, kind="audio.tts", input_digest=canonical_sha256({"tts": dlg, "shot_id": sh.id}), model_ids=["qwen3-tts-0.6b"], params={"shot_id": sh.id, "workflow_run_id": run.id, "text": dlg, "track_id": "A1"}, budget={"retries": 2}, state="queued", idempotency_key=f"auto-tts-{run.id}-{sh.id}-{uuid.uuid4().hex[:6]}")
                db.add(ajob)
                db.flush()
                job_ids.append(ajob.id)

    outputs = dict(run.outputs or {})
    outputs.update({"dispatched_job_ids": job_ids, "reused_shots": reused_count})
    run.outputs = outputs
    new_state = "RUNNING" if video_workers else "WAITING_DEVICE"
    run.state = new_state
    run.steps = [{**st, "state": new_state, "subtitle": f"0/{len(job_ids)} 已完成（复用 {reused_count} 镜）"} if st.get("step_id") == "video_gen" else st for st in (run.steps or [])]
    run.logs = [*(run.logs or []), {"ts": _now_iso(), "level": "info", "step": "video_gen", "message": f"已派发 {len(job_ids)} 个真实生成作业（复用缓存 {reused_count} 镜）-> {new_state}"}]
    return {"job_ids": job_ids, "reused": reused_count, "state": new_state}


__all__ = ["execute_auto_preproduction", "dispatch_auto_generation_jobs", "control_run_child_jobs", "advance_runs_on_job_complete", "sync_shots_to_timeline"]
