"""Automatic progression, QC validation, lipsync chaining & failed-shot auto-regeneration for WorkflowRun & ProductionRun."""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from adapters.ai_qc_triage import external_ai_batch_contact_sheet_qc, external_ai_multimodal_qc, project_character_ref_paths
from adapters.asset_vault import AssetVault
from adapters.auto_quality_post import export_master_for_run, maybe_rework_production_slot, run_auto_consistency_audit, should_auto_export_master
from adapters.capability_registry import resolve_capability_engine
from adapters.media_engine import render_timeline_headless, technical_qc
from adapters.route_admission import allowed_pools_for_task
from narralume_controller.config import settings
from narralume_controller.helpers import canonical_sha256, default_timeline, emit_event
from narralume_controller.models import AssetModel, JobModel, ProductionRunModel, ProjectModel, QualificationModel, ShotModel, TakeModel, WorkerModel, WorkflowRunModel


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def sync_shots_to_timeline(proj: ProjectModel, shots: list[ShotModel]) -> dict[str, Any]:
    base, existing = default_timeline(proj.id, proj.current_revision, proj.title, shots), (proj.timeline_data if isinstance(proj.timeline_data, dict) else {})
    base.update({k: existing[k] for k in ("color_config", "audio_config", "markers", "compound_clips", "subtitle_font_name", "subtitle_font_size", "fps") if existing.get(k) is not None})
    old_by_id = {str(t.get("id")): t for t in existing.get("tracks", []) if isinstance(t, dict) and t.get("id")}
    old_v1 = {str(c.get("shot_id")): c for c in (old_by_id.get("V1") or {}).get("clips", []) if isinstance(c, dict) and c.get("shot_id")}
    for trk in base["tracks"]:
        if (old_t := old_by_id.get(str(trk.get("id")))):
            trk.update({k: old_t[k] for k in ("muted", "locked", "gain") if k in old_t})
        if trk["kind"] in {"audio", "graphic"} and old_t and old_t.get("clips"):
            trk["clips"] = old_t["clips"]
        elif trk["id"] == "V1" and old_v1:
            for c in trk.get("clips", []):
                if (oc := old_v1.get(str(c.get("shot_id") or ""))):
                    c.update({k: oc[k] for k in ("effects", "transitions", "keyframes", "transform", "pip", "color_config", "speed") if oc.get(k)})
                    if str(c.get("asset_id") or "").startswith("shot-asset-") and oc.get("asset_id") and not str(oc["asset_id"]).startswith("shot-asset-"):
                        c["asset_id"], c["preview_url"] = oc["asset_id"], oc.get("preview_url") or c.get("preview_url")
        elif trk["kind"] == "subtitle":
            cursor, sub_clips = 0, []
            for idx, s in enumerate(shots, start=1):
                cues = [c for c in (s.sound_cues or []) if isinstance(c, dict) and c.get("type", "dialogue") != "sfx" and c.get("text")]
                wts = [max(0.5, float(c.get("est_seconds") or 0) or len(str(c["text"])) / 4.5) for c in cues]
                off = 0
                for k, c in enumerate(cues):
                    dur = max(1, s.duration_frames - off) if k == len(cues) - 1 else max(12, int(round(s.duration_frames * wts[k] / sum(wts))))
                    sub_clips.append({"id": f"sub-{idx:02d}" if k == 0 else f"sub-{idx:02d}-{k + 1}", "shot_id": s.id, "asset_id": f"sub-{idx:02d}-{k + 1}", "label": str(c["text"]), "text": str(c["text"]), "speaker": c.get("speaker"), "timeline_start_frame": cursor + off, "timeline_duration_frames": dur, "source_pts": 0, "effects": [], "transitions": [], "keyframes": []})
                    off += dur
                cursor += s.duration_frames
            trk["clips"] = sub_clips if sub_clips else (old_t["clips"] if old_t and old_t.get("clips") else trk["clips"])
    base["render_hash"] = canonical_sha256(base)
    proj.timeline_data = base
    return base


def control_run_child_jobs(db: Session, job_ids: list[str], action: str, *, locked_shots: list[str] | None = None) -> int:
    touched = 0
    locked_set = set(locked_shots or [])
    for jid in job_ids:
        if not (j := db.get(JobModel, jid)) or j.state in {"succeeded", "cancelled"}:
            if not (action == "retry" and j is not None and j.state in {"failed", "cancelled"}):
                continue
        shot_ref = str((j.params or {}).get("shot_id") or (j.params or {}).get("scene_id") or "")
        if locked_set and shot_ref and shot_ref in locked_set and action in {"cancel", "retry"}:
            continue
        if action == "pause":
            if j.state in {"queued", "WAITING_DEVICE"}:
                j.state, j.wait_reason, touched = "paused", "流水线已人工暂停", touched + 1
            elif j.state in {"leased", "running"}:
                j.params = {**(j.params or {}), "pause_requested": True}
                j.state, j.wait_reason, j.fence, touched = "paused", "已请求算力机暂停当前镜头", int(j.fence or 0) + 1, touched + 1
        elif action == "resume" and j.state == "paused":
            pools = allowed_pools_for_task(j.kind) or ["video"]
            ready = bool(db.scalars(select(WorkerModel).where(WorkerModel.pool.in_(pools), WorkerModel.health == "online")).all())
            j.params = {k: v for k, v in (j.params or {}).items() if k != "pause_requested"}
            j.state, j.wait_reason, touched = ("queued" if ready else "WAITING_DEVICE"), (None if ready else f"等待 {pools} 算力机恢复执行"), touched + 1
        elif action == "retry" and j.state in {"failed", "cancelled", "paused"}:
            pools = allowed_pools_for_task(j.kind) or ["video"]
            ready = bool(db.scalars(select(WorkerModel).where(WorkerModel.pool.in_(pools), WorkerModel.health == "online")).all())
            j.state, j.wait_reason, j.attempt_id, j.worker_id, j.fence, touched = ("queued" if ready else "WAITING_DEVICE"), (None if ready else f"重试等待 {pools} 算力机"), None, None, int(j.fence or 0) + 1, touched + 1
        elif action == "cancel":
            j.state, j.wait_reason, j.fence, touched = "cancelled", "流水线已取消", int(j.fence or 0) + 1, touched + 1
    return touched


def _queue_shot_regeneration(db: Session, run: WorkflowRunModel, failed_job: JobModel, reason: str, attempt_no: int, retune_prompt_hint: str | None = None, triage_action: str = "REGENERATE_RETUNE", source_asset_id: str | None = None) -> JobModel:
    params = dict(failed_job.params or {})
    new_seed = (int(params.get("seed") or 42) + attempt_no * 9973 + uuid.uuid4().int) % 2_000_000_000
    if retune_prompt_hint and params.get("prompt"):
        params["prompt"] = f"{params['prompt']}, {retune_prompt_hint}"
    params.update({"seed": new_seed, "qc_retry_attempt": attempt_no, "qc_retry_reason": reason, "triage_action": triage_action})
    is_audio = failed_job.kind.startswith("audio.")
    next_kind, next_inputs, next_models = failed_job.kind, list(failed_job.input_assets or []), list(failed_job.model_ids or [])
    if triage_action == "LOCAL_RETAKE" and source_asset_id and not is_audio:
        next_kind, next_inputs, params["edit_mode"] = "video.retake", [source_asset_id], "localized_qc_repair"
    elif triage_action == "PROMOTE_UPSCALE" and source_asset_id and not is_audio:
        proj = db.get(ProjectModel, run.project_id)
        up_res = resolve_capability_engine("enhance.video", project_settings=(proj.settings if proj else None), run_inputs=(run.inputs or {}))
        next_kind, next_inputs, next_models = "enhance.video", [source_asset_id], list(up_res["model_ids"])
        params.update({**(up_res["engine_spec"].get("default_params") or {}), "mode": "upscale", "upscaled_from_draft": True, "engine_spec": up_res["engine_spec"]})
    pools = allowed_pools_for_task(next_kind) or (["aux_cuda"] if is_audio else ["video"])
    ready = bool(db.scalars(select(WorkerModel).where(WorkerModel.pool.in_(pools), WorkerModel.health == "online")).all())
    j_state = "queued" if ready else "WAITING_DEVICE"
    retry_job = JobModel(project_id=failed_job.project_id, kind=next_kind, input_digest=canonical_sha256({"triage": triage_action, "retry_of": failed_job.id, "attempt": attempt_no, "seed": new_seed, "models": next_models}), input_assets=next_inputs, model_ids=next_models, params=params, budget=failed_job.budget or {"gpu_seconds": 600, "retries": 2}, state=j_state, wait_reason=None if ready else f"自动调度({triage_action})等待对应算力机上线", idempotency_key=f"qc-{triage_action.lower()}-{run.id[:8]}-{failed_job.id[:8]}-{attempt_no}-{uuid.uuid4().hex[:4]}", events=[{"seq": 0, "state": j_state, "ts": _now_iso(), "detail": f"自动好坏片分流调度 {triage_action} #{attempt_no}：{reason}"}])
    db.add(retry_job)
    db.flush()
    if (shot_id := params.get("shot_id")) and not is_audio:
        db.add(TakeModel(shot_id=shot_id, job_id=retry_job.id, input_digest=retry_job.input_digest, params=params, actual_seed=new_seed, model_lock_ids=retry_job.model_ids))
        if (sh := db.get(ShotModel, shot_id)) is not None:
            sh.status = "queued" if ready else "waiting_device"
    return retry_job


def _active_run_jobs(db: Session, run: WorkflowRunModel) -> list[JobModel]:
    outs = run.outputs or {}
    superseded = set(outs.get("superseded_job_ids") or [])
    return [j for jid in (outs.get("dispatched_job_ids") or []) if jid not in superseded and (j := db.get(JobModel, jid)) is not None]


def _supersede_and_track(run: WorkflowRunModel, old_job_id: str, new_job: JobModel, shot_id: str | None = None, extra_outs: dict[str, Any] | None = None) -> None:
    outs = dict(run.outputs or {})
    superseded = list(outs.get("superseded_job_ids") or [])
    if old_job_id not in superseded:
        superseded.append(old_job_id)
    dispatched = [*list(outs.get("dispatched_job_ids") or []), new_job.id]
    shot_latest = dict(outs.get("shot_latest_job") or {})
    if shot_id:
        shot_latest[shot_id] = new_job.id
    outs.update({"superseded_job_ids": superseded, "dispatched_job_ids": dispatched, "shot_latest_job": shot_latest, **(extra_outs or {})})
    run.outputs = outs
    run.state = "RUNNING" if new_job.state == "queued" else "WAITING_DEVICE"


def _maybe_retry_single_job(db: Session, run: WorkflowRunModel, job: JobModel, vault: AssetVault) -> bool:
    outs = dict(run.outputs or {})
    max_retries = int((run.budget or {}).get("retries", 2))
    shot_retries = dict(outs.get("shot_retries") or {})
    retry_key = str((job.params or {}).get("shot_id") or job.id)
    used = int(shot_retries.get(retry_key, 0))
    fail_reasons, retune_hint, chosen_triage, primary_asset_id = [], None, "REGENERATE_RETUNE", None
    ref_paths = project_character_ref_paths(db, run.project_id, vault)

    if job.state == "failed":
        fail_reasons.append(job.wait_reason or "算力机推理执行失败")
    elif job.state == "succeeded" and not any((a := db.get(AssetModel, aid)) and vault.object_path(a.sha256).is_file() for aid in (job.outputs or [])):
        fail_reasons.append("artifact.missing: 任务标记完成但没有可用产物文件")
    elif job.state == "succeeded" and job.outputs:
        exp_dur = (job.params or {}).get("target_duration_seconds")
        exp_arg = float(exp_dur) if (exp_dur and not (run.inputs or {}).get("frames")) else None
        for aid in job.outputs:
            primary_asset_id = primary_asset_id or aid
            if (asset := db.get(AssetModel, aid)) and (p := vault.object_path(asset.sha256)).is_file():
                for f in technical_qc(p, expected_duration_s=exp_arg):
                    if f.get("status") == "FAIL":
                        fail_reasons.append(f"{f['check']}: {f['detail']}")
                if not fail_reasons and (asset.mime.startswith("video/") or asset.mime.startswith("audio/")):
                    ai_f, hint = external_ai_multimodal_qc(db, p, str((job.params or {}).get("prompt") or ""), ref_paths=ref_paths if asset.mime.startswith("video/") else None, mime=asset.mime)
                    retune_hint = hint or retune_hint
                    for f in ai_f:
                        t_act = str(f.get("triage_action") or "").upper()
                        if f.get("status") == "FAIL" or t_act == "LOCAL_RETAKE":
                            fail_reasons.append(f"{f['check']}: {f['detail']}")
                            chosen_triage = "LOCAL_RETAKE" if t_act == "LOCAL_RETAKE" else "REGENERATE_RETUNE"

    if not fail_reasons and job.state == "succeeded" and primary_asset_id and job.kind == "video.generate" and not (job.params or {}).get("upscaled_from_draft") and (outs.get("generation_resolution_mode") == "fast_draft_then_upscale") and (bool((run.inputs or {}).get("auto_upscale_after_qc", False)) or (bool(outs.get("post_upscale_recommended", False)) and bool(db.scalar(select(QualificationModel).where(QualificationModel.task_type == "enhance.video", QualificationModel.enabled.is_(True)))))):
        up_job = _queue_shot_regeneration(db, run, job, "低清样片质检合格，自动晋级后期 2× GPU 神经超分", 1, triage_action="PROMOTE_UPSCALE", source_asset_id=primary_asset_id)
        _supersede_and_track(run, job.id, up_job, shot_id=(job.params or {}).get("shot_id"))
        run.logs = [*(run.logs or []), {"ts": _now_iso(), "level": "info", "step": "qc", "message": f"好片 {job.id[:8]} 通过质检，已自动派发 2× GPU 神经超分 -> {up_job.id[:8]}"}]
        emit_event(db, "workflow.shot.promoted_upscale", {"run_id": run.id, "draft_job_id": job.id, "upscale_job_id": up_job.id}, project_id=run.project_id)
        return True

    if not fail_reasons or used >= max_retries:
        return False
    if (shot_id := (job.params or {}).get("shot_id")) and (sh := db.get(ShotModel, shot_id)) and (sh.locked or (sh.camera or {}).get("non_auto_redo")):
        return False
    new_job = _queue_shot_regeneration(db, run, job, "; ".join(fail_reasons), used + 1, retune_prompt_hint=retune_hint, triage_action=chosen_triage, source_asset_id=primary_asset_id)
    shot_retries[retry_key] = used + 1
    _supersede_and_track(run, job.id, new_job, shot_id=shot_id if not job.kind.startswith("audio.") else None, extra_outs={"shot_retries": shot_retries})
    run.steps = [{**st, "state": "RETRYING", "subtitle": f"自动重拍第 {used + 1}/{max_retries} 次"} if st.get("step_id") == "qc" else st for st in (run.steps or [])]
    run.logs = [*(run.logs or []), {"ts": _now_iso(), "level": "warn", "step": "qc", "message": f"作业 {job.id[:8]} 未通过质检（{'; '.join(fail_reasons)}），已自动触发第 {used + 1} 次重拍 -> {new_job.id[:8]}"}]
    emit_event(db, "workflow.shot.qc_retry", {"run_id": run.id, "failed_job_id": job.id, "retry_job_id": new_job.id, "reasons": fail_reasons}, project_id=run.project_id)
    return True


def _maybe_dispatch_lipsync(db: Session, run: WorkflowRunModel, job: JobModel) -> bool:
    outs = dict(run.outputs or {})
    shot_id = str((job.params or {}).get("shot_id") or "")
    dispatched_lip = list(outs.get("lipsync_dispatched_shots") or [])
    if not shot_id or shot_id not in (outs.get("lipsync_shot_ids") or []) or shot_id in dispatched_lip or job.kind == "audio.lip":
        return False
    active = _active_run_jobs(db, run)
    v_job = next((j for j in reversed(active) if str((j.params or {}).get("shot_id") or "") == shot_id and j.kind in {"video.generate", "enhance.video", "video.retake"} and j.state == "succeeded" and j.outputs), None)
    a_job = next((j for j in active if str((j.params or {}).get("shot_id") or "") == shot_id and j.kind == "audio.tts" and bool((j.params or {}).get("lipsync_required", False)) and j.state == "succeeded" and j.outputs), None)
    if not v_job or not a_job:
        return False
    proj = db.get(ProjectModel, run.project_id)
    lip_res = resolve_capability_engine("audio.lip", project_settings=(proj.settings if proj else None), run_inputs=(run.inputs or {}))
    lip_spec = lip_res["engine_spec"]
    lip_pool = str(lip_spec.get("pool") or "aux_cuda")
    workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == lip_pool, WorkerModel.health == "online")).all() or (db.scalars(select(WorkerModel).where(WorkerModel.pool == "aux_cuda", WorkerModel.health == "online")).all() if lip_pool != "aux_cuda" else [])
    if not workers and not bool((run.inputs or {}).get("require_aux_lipsync", False)):
        return False
    j_state = "queued" if workers else "WAITING_DEVICE"
    lip_job = JobModel(project_id=run.project_id, kind="audio.lip", input_digest=canonical_sha256({"lipsync": shot_id, "v": v_job.outputs[0], "a": a_job.outputs[0], "engine": lip_res["model_id"]}), input_assets=[v_job.outputs[0], a_job.outputs[0]], model_ids=lip_res["model_ids"], params={**(lip_spec.get("default_params") or {}), "shot_id": shot_id, "workflow_run_id": run.id, "lipsync_from_video_job": v_job.id, "lipsync_from_audio_job": a_job.id, "timeline_start_frame": (v_job.params or {}).get("timeline_start_frame", 0), "target_duration_seconds": (v_job.params or {}).get("target_duration_seconds"), "track_id": "V1", "engine_spec": lip_spec, "engine_resolution_source": lip_res["resolution_source"]}, budget=run.budget or {"retries": 2}, state=j_state, wait_reason=None if workers else f"等待 {lip_pool} 算力机执行动态口型同步 ({lip_spec.get('name') or lip_res['model_id']})", idempotency_key=f"auto-lip-{run.id[:8]}-{shot_id[:8]}-{uuid.uuid4().hex[:4]}")
    db.add(lip_job)
    db.flush()
    _supersede_and_track(run, v_job.id, lip_job, shot_id=shot_id, extra_outs={"lipsync_dispatched_shots": [*dispatched_lip, shot_id]})
    run.logs = [*(run.logs or []), {"ts": _now_iso(), "level": "info", "step": "audio_post", "message": f"镜头 {shot_id[:8]} 音画双就绪，已自动衔接口型同步作业 -> {lip_job.id[:8]}"}]
    emit_event(db, "workflow.shot.lipsync_dispatched", {"run_id": run.id, "shot_id": shot_id, "lipsync_job_id": lip_job.id}, project_id=run.project_id)
    return True


def _unlock_chained_lipsync_on_tts(db: Session, job: JobModel) -> None:
    lip_id = str((job.params or {}).get("downstream_lipsync_job_id") or "").strip()
    if not lip_id or job.kind != "audio.tts" or not (lip := db.get(JobModel, lip_id)) or lip.state != "WAITING_DEPENDENCY":
        return
    st_low = str(job.state or "").lower()
    if st_low == "succeeded" and job.outputs:
        aid, pools = str(job.outputs[0]), (allowed_pools_for_task("audio.lip") or ["aux_cuda"])
        lip.input_assets, lip.params = list(dict.fromkeys([*(lip.input_assets or []), aid])), {**(lip.params or {}), "audio_asset_id": aid}
        ready = bool(db.scalars(select(WorkerModel).where(WorkerModel.pool.in_(pools), WorkerModel.health == "online")).all())
        lip.state, lip.wait_reason = ("queued" if ready else "WAITING_DEVICE"), (None if ready else f"前置配音完成，等待 {pools} 执行口型同步")
        emit_event(db, "audio_lip.tts_unlocked", {"tts_job_id": job.id, "lipsync_job_id": lip.id, "audio_asset_id": aid, "state": lip.state}, project_id=lip.project_id)
    elif st_low in {"failed", "cancelled", "canceled"}:
        lip.state, lip.wait_reason = "failed", f"前置配音任务 {job.id[:8]} 未成功（{job.wait_reason or job.state}）"


def advance_runs_on_job_complete(db: Session, job: JobModel) -> None:
    if (job.params or {}).get("downstream_digital_human_job_id"):
        from narralume_controller.routers.previs_reinforce_v6 import unlock_downstream_digital_human_on_tts
        unlock_downstream_digital_human_on_tts(db, job)
    if (job.params or {}).get("downstream_lipsync_job_id"):
        _unlock_chained_lipsync_on_tts(db, job)
    vault = AssetVault(settings.resolved_data_dir() / "vault")
    if (wf_run_id := (job.params or {}).get("workflow_run_id")) and (run := db.get(WorkflowRunModel, wf_run_id)) and run.state not in {"CANCELED", "CANCELLED", "SUCCEEDED", "WAITING_MANUAL", "PAUSED"}:
        if job.id in set((run.outputs or {}).get("superseded_job_ids") or []):
            return
        from adapters.auto_audio_dispatch import dispatch_deferred_sfx_for_shot
        if _maybe_retry_single_job(db, run, job, vault) or _maybe_dispatch_lipsync(db, run, job) or bool(dispatch_deferred_sfx_for_shot(db, run, job)):
            return
        if (run.outputs or {}).get("dag_mode"):
            from adapters.dag_engine import resume_dag_on_job_event

            if resume_dag_on_job_event(db, run, job):
                return
        jobs = _active_run_jobs(db, run)
        done_cnt = sum(1 for j in jobs if j.state == "succeeded")
        fail_jobs = [j for j in jobs if j.state == "failed"]
        if any(j.state not in {"succeeded", "failed", "cancelled"} for j in jobs):
            run.steps = [{**st, "state": "RUNNING", "subtitle": f"{done_cnt}/{max(1, len(jobs))} 作业已完成（失败 {len(fail_jobs)}）"} if st.get("step_id") == "video_gen" else st for st in (run.steps or [])]
        else:
            proj = db.get(ProjectModel, run.project_id)
            qc_findings, batch_items = [], []
            for j in jobs:
                if j.state != "succeeded":
                    qc_findings.append({"job_id": j.id, "shot_id": (j.params or {}).get("shot_id"), "check": "job.execution", "status": "FAIL", "detail": j.wait_reason or "任务执行失败且重试耗尽", "engine_lock": "narralume-qc"})
                    continue
                exp_dur = (j.params or {}).get("target_duration_seconds")
                exp_arg = float(exp_dur) if (exp_dur and not (run.inputs or {}).get("frames") and not j.kind.startswith("audio.")) else None
                valid_out = [(a, vault.object_path(a.sha256)) for aid in (j.outputs or []) if (a := db.get(AssetModel, aid)) and vault.object_path(a.sha256).is_file()]
                if not valid_out:
                    qc_findings.append({"job_id": j.id, "shot_id": (j.params or {}).get("shot_id"), "check": "artifact.missing", "status": "FAIL", "detail": "任务标记完成但没有可用产物文件", "engine_lock": "narralume-qc"})
                if (dn := ((j.params or {}).get("commit_metrics") or {}).get("oom_resolution_downscale")):
                    qc_findings.append({"job_id": j.id, "shot_id": (j.params or {}).get("shot_id"), "check": "render.oom_downscale", "status": "WARN", "detail": f"显存不足自动降分辨率至 {dn}（模型与时长未改变），建议后期超分或重拍", "engine_lock": "narralume-qc"})
                for asset, p in valid_out:
                        t_items = technical_qc(p, expected_duration_s=exp_arg)
                        qc_findings.extend({**it, "job_id": j.id, "shot_id": (j.params or {}).get("shot_id"), "asset_id": asset.id} for it in t_items)
                        if asset.mime.startswith("video/") and not any(t.get("status") == "FAIL" for t in t_items):
                            batch_items.append({"job_id": j.id, "shot_id": (j.params or {}).get("shot_id"), "asset_id": asset.id, "path": p, "prompt": str((j.params or {}).get("prompt") or "")})
            for b0 in range(0, len(batch_items), 9):
                qc_findings.extend(external_ai_batch_contact_sheet_qc(db, batch_items[b0 : b0 + 9]))
            if proj and not all(j.state == "cancelled" for j in jobs):
                qc_findings.extend(run_auto_consistency_audit(db, proj))
            if (run.outputs or {}).get("audio_pipeline_status") == "MISSING_AUX_WORKER_DIALOGUE_UNSYNTHESIZED":
                qc_findings.append({"job_id": None, "shot_id": None, "check": "audio.dialogue_completeness", "status": "WARN", "detail": "分镜包含对白台词但 3050 辅助机离线未完成配音合成", "engine_lock": "narralume-audio-audit"})
            missing_lip = sorted(set((run.outputs or {}).get("lipsync_shot_ids") or []) - {str((j.params or {}).get("shot_id") or "") for j in jobs if j.kind == "audio.lip" and j.state == "succeeded"})
            if missing_lip and not bool((run.inputs or {}).get("skip_lipsync_warn", False)):
                qc_findings.append({"job_id": None, "shot_id": missing_lip[0], "check": "video.lipsync_completeness", "status": "WARN", "detail": f"{len(missing_lip)} 个近/中景对白镜头尚未执行口型同步", "engine_lock": "narralume-lipsync-audit"})
            has_hard_fail, has_warn = bool(fail_jobs) or any(f.get("status") == "FAIL" for f in qc_findings), any(f.get("status") == "WARN" for f in qc_findings)
            all_cancelled, want_export = bool(jobs) and all(j.state == "cancelled" for j in jobs), should_auto_export_master(proj, run)
            export_state, master_asset_id, preview_asset_id, master_qc, export_degraded = ("SKIPPED" if not want_export else "BLOCKED_BY_QC"), None, None, [], False
            if not has_hard_fail and not all_cancelled and proj and want_export:
                exp = export_master_for_run(db, proj, run, vault, render_timeline_headless)
                if exp.get("deferred_rife"):
                    return
                export_state, master_asset_id, preview_asset_id, master_qc, export_degraded = exp["export_state"], exp["master_asset_id"], exp["preview_asset_id"], exp["master_qc"], exp["export_degraded"]
            final_fail, final_warn = has_hard_fail or any(f.get("status") == "FAIL" for f in master_qc), has_warn or any(f.get("status") == "WARN" for f in master_qc)
            run.outputs = {**(run.outputs or {}), "qc_findings": qc_findings, "master_qc_findings": master_qc, "qc_passed": not final_fail and not final_warn and not export_degraded, "degraded_export": export_degraded, "auto_export_master": want_export, "master_asset_id": master_asset_id, "preview_asset_id": preview_asset_id or master_asset_id, "download_url": f"/api/v1/assets/{master_asset_id}/content" if master_asset_id else None, "preview_url": f"/api/v1/assets/{preview_asset_id or master_asset_id}/content" if (preview_asset_id or master_asset_id) else None}
            run.state = "CANCELLED" if all_cancelled else ("FAILED" if final_fail else ("DEGRADED_PREVIEW" if export_degraded else ("PARTIAL_COMPLETED" if (want_export and not master_asset_id) else ("NEEDS_REVIEW" if final_warn else "SUCCEEDED"))))
            qc_step = "FAILED" if final_fail else ("WARNING" if final_warn else "SUCCEEDED")
            run.steps = [{**st, "state": "FAILED" if fail_jobs else ("CANCELLED" if all_cancelled else "SUCCEEDED"), "subtitle": f"{done_cnt}/{max(1, len(jobs))} 作业完成"} if st.get("step_id") == "video_gen" else ({**st, "state": "SUCCEEDED" if (run.outputs or {}).get("audio_jobs") else st.get("state", "SKIPPED")} if st.get("step_id") == "audio_post" else ({**st, "state": qc_step, "subtitle": f"{sum(1 for x in qc_findings if x.get('status')=='PASS')}/{len(qc_findings)} 项通过"} if st.get("step_id") == "qc" else ({**st, "state": export_state, "subtitle": "已按配置跳过自动母版导出" if not want_export else ("母版 MP4 已生成" if master_asset_id else ("MLT 降级预览（不可作正式母版）" if export_degraded else ("质检未过已阻断导出" if has_hard_fail else "等待媒体")))} if st.get("step_id") == "export" else st))) for st in (run.steps or [])]
            run.logs = [*(run.logs or []), {"ts": _now_iso(), "level": "error" if final_fail else ("warn" if (final_warn or export_degraded) else "info"), "step": "export", "message": f"自动制片闭环结束（state={run.state}）：镜头QC {len(qc_findings)} 项，母版QC {len(master_qc)} 项，母版资产={master_asset_id}"}]
            emit_event(db, "workflow.run.completed", {"run_id": run.id, "state": run.state, "master_asset_id": master_asset_id, "qc_passed": run.outputs["qc_passed"]}, project_id=run.project_id)

    if (prod_run_id := (job.params or {}).get("production_run_id")) and (prun := db.get(ProductionRunModel, prod_run_id)):
        arts, findings = list(prun.artifacts or []), list(prun.quality_findings or [])
        slot_k, scene_k, exp_dur = (job.params or {}).get("slot_key") or (job.params or {}).get("shot_key"), (job.params or {}).get("scene_id") or (job.params or {}).get("shot_id"), (job.params or {}).get("target_duration_seconds")
        for aid in job.outputs or []:
            if (asset := db.get(AssetModel, aid)):
                arts.append({"asset_id": asset.id, "sha256": asset.sha256, "mime": asset.mime, "variant_id": (job.params or {}).get("variant_id"), "slot_key": slot_k, "shot_key": slot_k, "scene_id": scene_k, "download_url": f"/api/v1/assets/{asset.id}/content"})
                if (p := vault.object_path(asset.sha256)).is_file():
                    findings.extend({"finding_id": f"qc-{uuid.uuid4().hex[:8]}", "revision_id": str(prun.revision), "artifact_sha256": asset.sha256, "shot_id": scene_k, "check": qc["check"], "status": qc["status"], "detail": qc["detail"], "evidence_ids": [asset.id], "reviewer_kind": "technical", "engine_lock": qc.get("engine_lock")} for qc in technical_qc(p, expected_duration_s=float(exp_dur) if exp_dur and not job.kind.startswith("audio.") else None))
        prun.artifacts, prun.quality_findings = arts, findings
        from adapters.viral_factory_exec import maybe_chain_production_lipsync
        if maybe_rework_production_slot(db, prun, job, vault) or maybe_chain_production_lipsync(db, prun, job):
            return
        all_jobs = [j for jid in (prun.job_ids or []) if (j := db.get(JobModel, jid)) is not None]
        if all_jobs and all(j.state in {"succeeded", "failed", "cancelled"} for j in all_jobs):
            if all(j.state == "cancelled" for j in all_jobs):
                prun.state = "CANCELLED"
                return
            from adapters.viral_master_compiler import compile_variant_masters_on_complete
            comp_res = compile_variant_masters_on_complete(db, prun, vault) if not any(j.state == "failed" for j in all_jobs) else {}
            has_fail, expected_v = any(j.state in {"failed", "cancelled"} for j in all_jobs) or any(f.get("status") == "FAIL" for f in (prun.quality_findings or [])), int(comp_res.get("expected_variants") or 0)
            prun.state = "PARTIAL_FAILED" if has_fail else ("WAITING_LOCALIZATION" if int(comp_res.get("localization_blocked_count") or 0) > 0 else ("DEGRADED_PREVIEW" if int(comp_res.get("degraded_count") or 0) > 0 else ("PARTIAL_FAILED" if (int(comp_res.get("blocked_count") or 0) > 0 or (expected_v > 0 and int(comp_res.get("deliverable_count") or 0) < expected_v)) else ("NEEDS_REVIEW" if (int(comp_res.get("qc_warn_count") or 0) > 0 or any(f.get("status") == "WARN" for f in (prun.quality_findings or []))) else "SUCCEEDED"))))
        else:
            prun.state = "RUNNING"
