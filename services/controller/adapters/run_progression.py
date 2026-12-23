"""Automatic progression, real QC validation & failed-shot auto-regeneration hook for WorkflowRun & ProductionRun."""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from adapters.asset_vault import AssetVault
from adapters.media_engine import render_timeline_headless, technical_qc
from narralume_controller.config import settings
from narralume_controller.helpers import canonical_sha256, default_timeline, emit_event
from narralume_controller.models import (
    AssetModel,
    JobModel,
    ProductionRunModel,
    ProjectModel,
    ShotModel,
    TakeModel,
    WorkerModel,
    WorkflowRunModel,
)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def sync_shots_to_timeline(proj: ProjectModel, shots: list[ShotModel]) -> dict[str, Any]:
    """Keep ProjectModel.timeline_data V1 & T1 tracks synchronized with current shots while preserving A1/A2/A3."""
    base = default_timeline(proj.id, proj.current_revision, proj.title, shots)
    existing = proj.timeline_data if isinstance(proj.timeline_data, dict) else {}
    if existing.get("color_config"):
        base["color_config"] = existing["color_config"]
    old_audio = {t["id"]: t for t in existing.get("tracks", []) if t.get("kind") == "audio"}
    for trk in base["tracks"]:
        if trk["kind"] == "audio" and trk["id"] in old_audio and old_audio[trk["id"]].get("clips"):
            trk["clips"] = old_audio[trk["id"]]["clips"]
        elif trk["kind"] == "subtitle":
            cursor = 0
            sub_clips: list[dict[str, Any]] = []
            for idx, s in enumerate(shots, start=1):
                dlg = next((c.get("text") for c in (s.sound_cues or []) if isinstance(c, dict) and c.get("type", "dialogue") != "sfx" and c.get("text")), None)
                if dlg:
                    sub_clips.append({"id": f"sub-{idx:02d}", "shot_id": s.id, "asset_id": f"sub-{idx:02d}", "label": str(dlg), "text": str(dlg), "timeline_start_frame": cursor, "timeline_duration_frames": s.duration_frames, "source_pts": 0, "effects": [], "transitions": [], "keyframes": []})
                cursor += s.duration_frames
            if sub_clips:
                trk["clips"] = sub_clips
    base["render_hash"] = canonical_sha256(base)
    proj.timeline_data = base
    return base


def control_run_child_jobs(db: Session, job_ids: list[str], action: str) -> int:
    """Propagate pause / resume / cancel to uncompleted child jobs (P05, P30, X06)."""
    touched = 0
    for jid in job_ids:
        j = db.get(JobModel, jid)
        if not j or j.state in {"succeeded", "cancelled"}:
            continue
        if action == "pause" and j.state in {"queued", "WAITING_DEVICE"}:
            j.state = "paused"
            j.wait_reason = "流水线已人工暂停"
            touched += 1
        elif action == "resume" and j.state == "paused":
            j.state = "queued"
            j.wait_reason = None
            touched += 1
        elif action == "cancel":
            j.state = "cancelled"
            j.wait_reason = "流水线已取消"
            touched += 1
    return touched


def _queue_shot_regeneration(
    db: Session,
    run: WorkflowRunModel,
    failed_job: JobModel,
    reason: str,
    attempt_no: int,
    retune_prompt_hint: str | None = None,
    triage_action: str = "REGENERATE_RETUNE",
    source_asset_id: str | None = None,
) -> JobModel:
    """Autonomous good/bad video dispatch: localized retake for minor flaws, full retuned regeneration for bad takes, or post-production 2x GPU upscale for approved draft videos!"""
    params = dict(failed_job.params or {})
    new_seed = (int(params.get("seed") or 42) + attempt_no * 9973 + uuid.uuid4().int) % 2_000_000_000
    if retune_prompt_hint and params.get("prompt"):
        params["prompt"] = f"{params['prompt']}, {retune_prompt_hint}"
    params.update({"seed": new_seed, "qc_retry_attempt": attempt_no, "qc_retry_reason": reason, "triage_action": triage_action})
    video_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
    is_audio = failed_job.kind.startswith("audio.")
    aux_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "aux_cuda", WorkerModel.health == "online")).all() if is_audio else []
    ready = bool(aux_workers) if is_audio else bool(video_workers)
    j_state = "queued" if ready else "WAITING_DEVICE"

    next_kind = failed_job.kind
    next_inputs = list(failed_job.input_assets or [])
    if triage_action == "LOCAL_RETAKE" and source_asset_id and not is_audio:
        next_kind = "video.retake"
        next_inputs = [source_asset_id]
        params["edit_mode"] = "localized_qc_repair"
    elif triage_action == "PROMOTE_UPSCALE" and source_asset_id and not is_audio:
        next_kind = "enhance.video"
        next_inputs = [source_asset_id]
        params.update({"mode": "upscale", "upscaled_from_draft": True})

    retry_job = JobModel(
        project_id=failed_job.project_id,
        kind=next_kind,
        input_digest=canonical_sha256({"triage": triage_action, "retry_of": failed_job.id, "attempt": attempt_no, "seed": new_seed}),
        input_assets=next_inputs,
        model_ids=list(failed_job.model_ids or []),
        params=params,
        budget=failed_job.budget or {"gpu_seconds": 600, "retries": 2},
        state=j_state,
        wait_reason=None if ready else f"自动调度({triage_action})等待对应算力机上线",
        idempotency_key=f"qc-{triage_action.lower()}-{run.id[:8]}-{failed_job.id[:8]}-{attempt_no}-{uuid.uuid4().hex[:4]}",
        events=[{"seq": 0, "state": j_state, "ts": _now_iso(), "detail": f"自动好坏片分流调度 {triage_action} #{attempt_no}：{reason}"}],
    )
    db.add(retry_job)
    db.flush()
    shot_id = params.get("shot_id")
    if shot_id and not is_audio:
        db.add(TakeModel(shot_id=shot_id, job_id=retry_job.id, input_digest=retry_job.input_digest, params=params, actual_seed=new_seed, model_lock_ids=retry_job.model_ids))
        sh = db.get(ShotModel, shot_id)
        if sh:
            sh.status = "queued" if ready else "waiting_device"
    return retry_job


def _active_run_jobs(db: Session, run: WorkflowRunModel) -> list[JobModel]:
    """Return only the active (latest per-shot + non-superseded) jobs for a WorkflowRun."""
    outs = run.outputs or {}
    superseded = set(outs.get("superseded_job_ids") or [])
    jids = [jid for jid in (outs.get("dispatched_job_ids") or []) if jid not in superseded]
    return [j for jid in jids if (j := db.get(JobModel, jid)) is not None]


def external_ai_multimodal_qc(
    db: Session,
    media_path: Any,
    shot_prompt: str,
    ref_paths: list[Any] | None = None,
) -> tuple[list[dict[str, Any]], str | None]:
    """Delegate heavy semantic/visual/character QC to External Third-Party AI Brain when connected & online.

    Avoids requiring heavy local 70B VLMs or custom trained classifiers on local GPUs.
    Returns (qc_findings, optional_retune_prompt_hint).
    """
    from pathlib import Path
    import tempfile

    from adapters.character_consistency import _sample_bgr_frames
    from adapters.cognition_router import invoke_cognition_json
    from narralume_controller import config as ctrl_config
    from narralume_controller.helpers import resolve_active_cognition_provider

    if ctrl_config.settings.offline_mode:
        return [], None
    ai_prov = resolve_active_cognition_provider(db, role="qc_inspector")
    if not ai_prov:
        return [], None

    p = Path(media_path)
    frames = _sample_bgr_frames(p, max_frames=2)
    if not frames:
        return [], None

    import cv2

    tmp_imgs: list[Path] = []
    try:
        for fr in frames[:2]:
            with tempfile.NamedTemporaryFile(suffix=".jpg", delete=False) as tf:
                tp = Path(tf.name)
            cv2.imwrite(str(tp), fr)
            tmp_imgs.append(tp)
        from adapters.agent_registry import run_specialist_agent

        attach = [*tmp_imgs, *[Path(rp) for rp in (ref_paths or [])[:1] if Path(rp).is_file()]]
        res = run_specialist_agent(
            "qc_inspector",
            f"镜头剧本与提示词：{shot_prompt}",
            db=db,
            active_provider=ai_prov,
            image_paths=attach,
            required_keys=["verdict", "score"],
            validator=lambda d: (["判定 FAIL 时必须给出可执行 retune_prompt_hint"] if str(d.get("verdict", "")).upper() == "FAIL" and not str(d.get("retune_prompt_hint") or "").strip() else []),
            timeout_s=20.0,
        )
        if not res.get("ok") or not isinstance(res.get("data"), dict):
            return [], None
        d = res["data"]
        verdict = str(d.get("verdict") or "PASS").upper()
        if verdict not in {"PASS", "WARN", "FAIL"}:
            verdict = "WARN"
        triage_action = str(d.get("triage_action") or ("PROMOTE_UPSCALE" if verdict == "PASS" else ("REGENERATE_RETUNE" if verdict == "FAIL" else "KEEP_WITH_WARN"))).upper()
        issues = [str(x) for x in (d.get("issues") or []) if x]
        hint = str(d.get("retune_prompt_hint") or "").strip() or None
        finding = {
            "check": "ai.external_multimodal_qc",
            "status": verdict,
            "triage_action": triage_action,
            "score": d.get("score"),
            "detail": "；".join(issues) if issues else f"外接AI质检通过（{res.get('route_source')} · 调度建议={triage_action}）",
            "engine_lock": str(res.get("route_source") or "external-ai-qc"),
        }
        return [finding], (hint if verdict == "FAIL" or triage_action == "LOCAL_RETAKE" else None)
    finally:
        for tp in tmp_imgs:
            tp.unlink(missing_ok=True)


def external_ai_batch_contact_sheet_qc(
    db: Session,
    video_items: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Tile up to 9 shot keyframes onto a single labeled JPEG contact sheet so 1 External AI call audits 4–9 shots (cuts CLI quota & latency by ~80%!)."""
    from pathlib import Path
    import math
    import tempfile

    from adapters.agent_registry import run_specialist_agent
    from adapters.character_consistency import _sample_bgr_frames
    from narralume_controller import config as ctrl_config
    from narralume_controller.helpers import resolve_active_cognition_provider

    if ctrl_config.settings.offline_mode or not video_items:
        return []
    ai_prov = resolve_active_cognition_provider(db, role="qc_inspector")
    if not ai_prov:
        return []

    import cv2
    import numpy as np

    tiles: list[tuple[dict[str, Any], Any]] = []
    for item in video_items[:9]:
        frames = _sample_bgr_frames(Path(item["path"]), max_frames=1)
        if frames:
            tile = cv2.resize(frames[0], (480, 270), interpolation=cv2.INTER_AREA)
            label = f"#{len(tiles)+1} {str(item.get('shot_id') or item.get('job_id') or '')[:10]}"
            cv2.rectangle(tile, (0, 0), (260, 28), (15, 18, 25), -1)
            cv2.putText(tile, label, (8, 20), cv2.FONT_HERSHEY_SIMPLEX, 0.58, (255, 255, 255), 1, cv2.LINE_AA)
            tiles.append((item, tile))
    if not tiles:
        return []

    cols = 2 if len(tiles) <= 4 else 3
    rows = math.ceil(len(tiles) / cols)
    canvas = np.zeros((rows * 270, cols * 480, 3), dtype=np.uint8)
    for idx, (_, tile) in enumerate(tiles):
        r, c = divmod(idx, cols)
        canvas[r * 270 : (r + 1) * 270, c * 480 : (c + 1) * 480] = tile

    with tempfile.NamedTemporaryFile(suffix=".jpg", delete=False) as tf:
        sheet_path = Path(tf.name)
    try:
        cv2.imwrite(str(sheet_path), canvas, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
        manifest = "\n".join(f"#{i+1} (job={it.get('job_id')}, shot={it.get('shot_id')}): {str(it.get('prompt') or '')[:120]}" for i, (it, _) in enumerate(tiles))
        res = run_specialist_agent(
            "qc_inspector",
            f"这是一张包含 {len(tiles)} 个镜头的编号联审拼图（#1..#{len(tiles)}）。请逐格审核并返回严格JSON："
            '{"items":[{"index":1,"verdict":"PASS|WARN|FAIL","triage_action":"PROMOTE_UPSCALE|LOCAL_RETAKE|REGENERATE_RETUNE","score":0.85,"issues":[]}]}\n\n'
            f"各格剧本提示词：\n{manifest}",
            db=db,
            active_provider=ai_prov,
            image_paths=[sheet_path],
            required_keys=["items"],
            timeout_s=30.0,
        )
        if not res.get("ok") or not isinstance((res.get("data") or {}).get("items"), list):
            return []
        findings: list[dict[str, Any]] = []
        by_idx = {int(x.get("index", 0)): x for x in res["data"]["items"] if isinstance(x, dict)}
        for i, (it, _) in enumerate(tiles, start=1):
            row = by_idx.get(i)
            if not row:
                continue
            verdict = str(row.get("verdict") or "PASS").upper()
            if verdict not in {"PASS", "WARN", "FAIL"}:
                verdict = "WARN"
            findings.append({
                "job_id": it.get("job_id"),
                "shot_id": it.get("shot_id"),
                "asset_id": it.get("asset_id"),
                "check": "ai.external_batch_contact_sheet_qc",
                "status": verdict,
                "triage_action": str(row.get("triage_action") or ("PROMOTE_UPSCALE" if verdict == "PASS" else "REGENERATE_RETUNE")).upper(),
                "score": row.get("score"),
                "detail": "；".join(str(x) for x in (row.get("issues") or []) if x) or f"九宫格联审通过（单次调用审 {len(tiles)} 镜，{res.get('route_source')}）",
                "engine_lock": str(res.get("route_source") or "external-ai-contact-sheet"),
            })
        return findings
    finally:
        sheet_path.unlink(missing_ok=True)


def _project_character_ref_paths(db: Session, project_id: str, vault: AssetVault) -> list[Any]:
    from narralume_controller.models import CharacterBibleModel

    out: list[Any] = []
    for ch in db.scalars(select(CharacterBibleModel).where(CharacterBibleModel.project_id == project_id)).all():
        for aid in ch.ref_asset_ids or []:
            a = db.get(AssetModel, aid)
            if a and (rp := vault.object_path(a.sha256)).is_file():
                out.append(rp)
                if len(out) >= 2:
                    return out
    return out


def _maybe_retry_single_job(db: Session, run: WorkflowRunModel, job: JobModel, vault: AssetVault) -> bool:
    """Evaluate a just-finished job; if failed or hard-QC FAIL (technical OR External AI Brain QC) and retries remain, enqueue regeneration."""
    outs = dict(run.outputs or {})
    max_retries = int((run.budget or {}).get("retries", 2))
    shot_retries = dict(outs.get("shot_retries") or {})
    retry_key = str((job.params or {}).get("shot_id") or job.id)
    used = int(shot_retries.get(retry_key, 0))

    fail_reasons: list[str] = []
    retune_hint: str | None = None
    chosen_triage = "REGENERATE_RETUNE"
    primary_asset_id: str | None = None
    ref_paths = _project_character_ref_paths(db, run.project_id, vault)
    if job.state == "failed":
        fail_reasons.append(job.wait_reason or "算力机推理执行失败")
    elif job.state == "succeeded" and job.outputs:
        exp_dur = (job.params or {}).get("target_duration_seconds")
        # Only enforce duration match when caller did not explicitly force a short smoke override
        exp_arg = float(exp_dur) if (exp_dur and not (run.inputs or {}).get("frames")) else None
        for aid in job.outputs:
            primary_asset_id = primary_asset_id or aid
            asset = db.get(AssetModel, aid)
            if asset and (p := vault.object_path(asset.sha256)).is_file():
                for f in technical_qc(p, expected_duration_s=exp_arg):
                    if f.get("status") == "FAIL":
                        fail_reasons.append(f"{f['check']}: {f['detail']}")
                if not fail_reasons and asset.mime.startswith("video/"):
                    ai_findings, hint = external_ai_multimodal_qc(db, p, str((job.params or {}).get("prompt") or ""), ref_paths=ref_paths)
                    if hint:
                        retune_hint = hint
                    for f in ai_findings:
                        t_act = str(f.get("triage_action") or "").upper()
                        if f.get("status") == "FAIL":
                            fail_reasons.append(f"{f['check']}: {f['detail']}")
                            chosen_triage = "REGENERATE_RETUNE"
                        elif t_act == "LOCAL_RETAKE":
                            fail_reasons.append(f"{f['check']}: {f['detail']}")
                            chosen_triage = "LOCAL_RETAKE"

    # Good draft video autonomous promotion -> auto-enqueue 2x GPU upscale when studio `auto_upscale_after_qc` is enabled!
    if (
        not fail_reasons
        and job.state == "succeeded"
        and primary_asset_id
        and job.kind == "video.generate"
        and not (job.params or {}).get("upscaled_from_draft")
        and bool((run.inputs or {}).get("auto_upscale_after_qc", False))
        and (outs.get("generation_resolution_mode") == "fast_draft_then_upscale")
    ):
        up_job = _queue_shot_regeneration(
            db, run, job, "低清样片质检合格，自动晋级后期 2× GPU 神经超分", 1, triage_action="PROMOTE_UPSCALE", source_asset_id=primary_asset_id
        )
        superseded = list(outs.get("superseded_job_ids") or [])
        if job.id not in superseded:
            superseded.append(job.id)
        dispatched = list(outs.get("dispatched_job_ids") or [])
        dispatched.append(up_job.id)
        shot_latest = dict(outs.get("shot_latest_job") or {})
        if (job.params or {}).get("shot_id"):
            shot_latest[str(job.params["shot_id"])] = up_job.id
        outs.update({"superseded_job_ids": superseded, "dispatched_job_ids": dispatched, "shot_latest_job": shot_latest})
        run.outputs = outs
        run.state = "RUNNING" if up_job.state == "queued" else "WAITING_DEVICE"
        run.logs = [*(run.logs or []), {"ts": _now_iso(), "level": "info", "step": "qc", "message": f"好片 {job.id[:8]} 通过质检，已自动派发 2× GPU 神经超分 -> {up_job.id[:8]}"}]
        emit_event(db, "workflow.shot.promoted_upscale", {"run_id": run.id, "draft_job_id": job.id, "upscale_job_id": up_job.id}, project_id=run.project_id)
        return True

    if not fail_reasons or used >= max_retries:
        return False

    # Respect human non_auto_redo lock before regenerating bad shots!
    shot_id = (job.params or {}).get("shot_id")
    if shot_id:
        sh = db.get(ShotModel, shot_id)
        if sh and (sh.locked or (sh.camera or {}).get("non_auto_redo")):
            return False

    new_job = _queue_shot_regeneration(
        db,
        run,
        job,
        "; ".join(fail_reasons),
        used + 1,
        retune_prompt_hint=retune_hint,
        triage_action=chosen_triage,
        source_asset_id=primary_asset_id,
    )
    shot_retries[retry_key] = used + 1
    superseded = list(outs.get("superseded_job_ids") or [])
    if job.id not in superseded:
        superseded.append(job.id)
    dispatched = list(outs.get("dispatched_job_ids") or [])
    dispatched.append(new_job.id)
    shot_latest = dict(outs.get("shot_latest_job") or {})
    if (job.params or {}).get("shot_id") and not job.kind.startswith("audio."):
        shot_latest[str(job.params["shot_id"])] = new_job.id
    outs.update({"shot_retries": shot_retries, "superseded_job_ids": superseded, "dispatched_job_ids": dispatched, "shot_latest_job": shot_latest})
    run.outputs = outs
    run.state = "RUNNING" if new_job.state == "queued" else "WAITING_DEVICE"
    run.steps = [{**st, "state": "RETRYING", "subtitle": f"自动重拍第 {used + 1}/{max_retries} 次"} if st.get("step_id") == "qc" else st for st in (run.steps or [])]
    run.logs = [*(run.logs or []), {"ts": _now_iso(), "level": "warn", "step": "qc", "message": f"作业 {job.id[:8]} 未通过质检（{'; '.join(fail_reasons)}），已自动触发第 {used + 1} 次重拍 -> {new_job.id[:8]}"}]
    emit_event(db, "workflow.shot.qc_retry", {"run_id": run.id, "failed_job_id": job.id, "retry_job_id": new_job.id, "reasons": fail_reasons}, project_id=run.project_id)
    return True


def _maybe_dispatch_lipsync(db: Session, run: WorkflowRunModel, job: JobModel) -> bool:
    """Auto-chain `audio.lip` (MuseTalk) once BOTH a shot's video and its `lipsync_required` TTS dialogue succeed."""
    outs = dict(run.outputs or {})
    lip_shots = list(outs.get("lipsync_shot_ids") or [])
    if not lip_shots:
        return False
    shot_id = str((job.params or {}).get("shot_id") or "")
    if not shot_id or shot_id not in lip_shots:
        return False
    dispatched_lip = list(outs.get("lipsync_dispatched_shots") or [])
    if shot_id in dispatched_lip or job.kind == "audio.lip":
        return False

    active = _active_run_jobs(db, run)
    v_job = next(
        (
            j for j in reversed(active)
            if str((j.params or {}).get("shot_id") or "") == shot_id
            and j.kind in {"video.generate", "enhance.video", "video.retake"}
            and j.state == "succeeded"
            and j.outputs
        ),
        None,
    )
    a_job = next(
        (
            j for j in active
            if str((j.params or {}).get("shot_id") or "") == shot_id
            and j.kind == "audio.tts"
            and bool((j.params or {}).get("lipsync_required", False))
            and j.state == "succeeded"
            and j.outputs
        ),
        None,
    )
    if not v_job or not a_job:
        return False

    from adapters.capability_registry import resolve_capability_engine

    proj = db.get(ProjectModel, run.project_id)
    lip_resolved = resolve_capability_engine(
        "audio.lip",
        project_settings=(proj.settings if proj else None),
        run_inputs=(run.inputs or {}),
    )
    lip_spec = lip_resolved["engine_spec"]
    lip_pool = str(lip_spec.get("pool") or "aux_cuda")
    target_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == lip_pool, WorkerModel.health == "online")).all()
    if not target_workers and lip_pool != "aux_cuda":
        target_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "aux_cuda", WorkerModel.health == "online")).all()
    require_lip = bool((run.inputs or {}).get("require_aux_lipsync", False))
    if not target_workers and not require_lip:
        return False

    j_state = "queued" if target_workers else "WAITING_DEVICE"
    lip_params = {
        **(lip_spec.get("default_params") or {}),
        "shot_id": shot_id,
        "workflow_run_id": run.id,
        "lipsync_from_video_job": v_job.id,
        "lipsync_from_audio_job": a_job.id,
        "timeline_start_frame": (v_job.params or {}).get("timeline_start_frame", 0),
        "target_duration_seconds": (v_job.params or {}).get("target_duration_seconds"),
        "track_id": "V1",
        "engine_spec": lip_spec,
        "engine_resolution_source": lip_resolved["resolution_source"],
    }
    lip_job = JobModel(
        project_id=run.project_id,
        kind="audio.lip",
        input_digest=canonical_sha256({"lipsync": shot_id, "v": v_job.outputs[0], "a": a_job.outputs[0], "engine": lip_resolved["model_id"]}),
        input_assets=[v_job.outputs[0], a_job.outputs[0]],
        model_ids=lip_resolved["model_ids"],
        params=lip_params,
        budget=run.budget or {"retries": 2},
        state=j_state,
        wait_reason=None if target_workers else f"等待 {lip_pool} 算力机执行动态口型同步 ({lip_spec.get('name') or lip_resolved['model_id']})",
        idempotency_key=f"auto-lip-{run.id[:8]}-{shot_id[:8]}-{uuid.uuid4().hex[:4]}",
        events=[{"seq": 0, "state": j_state, "ts": _now_iso(), "detail": f"视频 {v_job.id[:8]} + 配音 {a_job.id[:8]} 就绪，按动态配置 `{lip_resolved['model_id']}` 自动衔接口型同步"}],
    )
    db.add(lip_job)
    db.flush()

    superseded = list(outs.get("superseded_job_ids") or [])
    if v_job.id not in superseded:
        superseded.append(v_job.id)
    dispatched = list(outs.get("dispatched_job_ids") or [])
    dispatched.append(lip_job.id)
    shot_latest = dict(outs.get("shot_latest_job") or {})
    shot_latest[shot_id] = lip_job.id
    dispatched_lip.append(shot_id)
    outs.update({
        "superseded_job_ids": superseded,
        "dispatched_job_ids": dispatched,
        "shot_latest_job": shot_latest,
        "lipsync_dispatched_shots": dispatched_lip,
    })
    run.outputs = outs
    run.state = "RUNNING" if target_workers else "WAITING_DEVICE"
    run.logs = [*(run.logs or []), {"ts": _now_iso(), "level": "info", "step": "audio_post", "message": f"镜头 {shot_id[:8]} 音画双就绪，已自动衔接口型同步作业 -> {lip_job.id[:8]}"}]
    emit_event(db, "workflow.shot.lipsync_dispatched", {"run_id": run.id, "shot_id": shot_id, "lipsync_job_id": lip_job.id}, project_id=run.project_id)
    return True


def advance_runs_on_job_complete(db: Session, job: JobModel) -> None:
    """Automatically progress WorkflowRun & ProductionRun when any child job finishes or fails."""
    vault = AssetVault(settings.resolved_data_dir() / "vault")

    wf_run_id = (job.params or {}).get("workflow_run_id")
    if wf_run_id:
        run = db.get(WorkflowRunModel, wf_run_id)
        if run and run.state not in {"CANCELED", "SUCCEEDED"}:
            if (run.outputs or {}).get("dag_mode"):
                from adapters.dag_engine import resume_dag_on_job_event

                if resume_dag_on_job_event(db, run, job):
                    return
            if _maybe_retry_single_job(db, run, job, vault):
                return
            if _maybe_dispatch_lipsync(db, run, job):
                return
            jobs = _active_run_jobs(db, run)
            terminal_states = {"succeeded", "failed", "cancelled"}
            done_cnt = sum(1 for j in jobs if j.state == "succeeded")
            fail_jobs = [j for j in jobs if j.state == "failed"]
            still_running = [j for j in jobs if j.state not in terminal_states]
            total = max(1, len(jobs))
            if still_running:
                run.steps = [{**st, "state": "RUNNING", "subtitle": f"{done_cnt}/{total} 作业已完成（失败 {len(fail_jobs)}）"} if st.get("step_id") == "video_gen" else st for st in (run.steps or [])]
            else:
                proj = db.get(ProjectModel, run.project_id)
                qc_findings: list[dict[str, Any]] = []
                batch_video_qc_items: list[dict[str, Any]] = []
                for j in jobs:
                    if j.state != "succeeded":
                        qc_findings.append({"job_id": j.id, "shot_id": (j.params or {}).get("shot_id"), "check": "job.execution", "status": "FAIL", "detail": j.wait_reason or "任务执行失败且重试耗尽", "engine_lock": "narralume-qc"})
                        continue
                    exp_dur = (j.params or {}).get("target_duration_seconds")
                    exp_arg = float(exp_dur) if (exp_dur and not (run.inputs or {}).get("frames") and not j.kind.startswith("audio.")) else None
                    for aid in j.outputs or []:
                        asset = db.get(AssetModel, aid)
                        if asset and (p := vault.object_path(asset.sha256)).is_file():
                            tech_items = technical_qc(p, expected_duration_s=exp_arg)
                            for item in tech_items:
                                qc_findings.append({**item, "job_id": j.id, "shot_id": (j.params or {}).get("shot_id"), "asset_id": asset.id})
                            # Short-circuit: only send technically valid videos to batched contact-sheet External AI QC (saves ~80% quota!)
                            if asset.mime.startswith("video/") and not any(t.get("status") == "FAIL" for t in tech_items):
                                batch_video_qc_items.append({"job_id": j.id, "shot_id": (j.params or {}).get("shot_id"), "asset_id": asset.id, "path": p, "prompt": str((j.params or {}).get("prompt") or "")})
                for b_start in range(0, len(batch_video_qc_items), 9):
                    qc_findings.extend(external_ai_batch_contact_sheet_qc(db, batch_video_qc_items[b_start : b_start + 9]))

                if (run.outputs or {}).get("audio_pipeline_status") == "MISSING_AUX_WORKER_DIALOGUE_UNSYNTHESIZED":
                    qc_findings.append({
                        "job_id": None,
                        "shot_id": None,
                        "check": "audio.dialogue_completeness",
                        "status": "WARN",
                        "detail": "分镜包含对白台词但 3050 辅助机离线未完成配音合成，需补录/上线辅助机复跑后终审",
                        "engine_lock": "narralume-audio-audit",
                    })
                req_lip = set((run.outputs or {}).get("lipsync_shot_ids") or [])
                done_lip = {
                    str((j.params or {}).get("shot_id") or "")
                    for j in jobs
                    if j.kind == "audio.lip" and j.state == "succeeded"
                }
                missing_lip = sorted(req_lip - done_lip)
                if missing_lip and not bool((run.inputs or {}).get("skip_lipsync_warn", False)):
                    qc_findings.append({
                        "job_id": None,
                        "shot_id": missing_lip[0],
                        "check": "video.lipsync_completeness",
                        "status": "WARN",
                        "detail": f"{len(missing_lip)} 个近/中景对白镜头尚未执行 MuseTalk 口型同步（辅助机离线或未配置权重）",
                        "engine_lock": "narralume-lipsync-audit",
                    })

                has_hard_fail = bool(fail_jobs) or any(f.get("status") == "FAIL" for f in qc_findings)
                has_warn = any(f.get("status") == "WARN" for f in qc_findings)
                export_state, master_asset_id, master_qc = "BLOCKED_BY_QC", None, []

                if not has_hard_fail and proj:
                    assets = db.scalars(select(AssetModel).where(AssetModel.project_id == proj.id)).all()
                    resolver = {a.id: vault.object_path(a.sha256) for a in assets}
                    out_mp4 = vault.exports_dir / f"auto_{run.id[:8]}.mp4"
                    preset = f"{(proj.settings or {}).get('aspect', '16:9').replace(':', 'x')}_1080p"
                    res = render_timeline_headless(proj.timeline_data or {}, out_mp4, resolver, preset=preset)
                    if res.get("status") == "SUCCEEDED" and out_mp4.is_file():
                        _, fsize, fsha = vault.store_bytes(out_mp4.read_bytes())
                        tl_v1 = next((t.get("clips") or [] for t in ((proj.timeline_data or {}).get("tracks") or []) if t.get("id") == "V1"), [])
                        tl_fps_obj = (proj.timeline_data or {}).get("fps") or {"num": 24, "den": 1}
                        tl_fps = float(tl_fps_obj.get("num", 24)) / max(1.0, float(tl_fps_obj.get("den", 1))) if isinstance(tl_fps_obj, dict) else 24.0
                        exp_master_s = sum(int(c.get("timeline_duration_frames") or 0) for c in tl_v1 if str(c.get("asset_id", "")) in resolver) / max(1.0, tl_fps)
                        master_qc = technical_qc(
                            out_mp4,
                            expected_duration_s=exp_master_s if exp_master_s > 0.2 else None,
                            strict_frame_tolerance=True,
                        )
                        m_asset = AssetModel(project_id=proj.id, sha256=fsha, size=fsize, mime="video/mp4", original_name=out_mp4.name, media_info=res.get("probe") or {}, source={"origin": "auto_film_master", "workflow_run_id": run.id, "engine": res.get("engine")})
                        db.add(m_asset)
                        db.flush()
                        master_asset_id = m_asset.id
                        export_state = "SUCCEEDED"
                    else:
                        export_state = "WAITING_MEDIA"

                master_hard_fail = any(f.get("status") == "FAIL" for f in master_qc)
                master_warn = any(f.get("status") == "WARN" for f in master_qc)
                final_hard_fail = has_hard_fail or master_hard_fail
                final_warn = has_warn or master_warn

                outs = dict(run.outputs or {})
                outs.update({"qc_findings": qc_findings, "master_qc_findings": master_qc, "qc_passed": not final_hard_fail and not final_warn, "master_asset_id": master_asset_id, "download_url": f"/api/v1/assets/{master_asset_id}/content" if master_asset_id else None})
                run.outputs = outs
                if final_hard_fail:
                    run.state = "FAILED"
                elif not master_asset_id:
                    run.state = "PARTIAL_COMPLETED"
                elif final_warn:
                    run.state = "NEEDS_REVIEW"
                else:
                    run.state = "SUCCEEDED"

                qc_step_state = "FAILED" if final_hard_fail else ("WARNING" if final_warn else "SUCCEEDED")
                run.steps = [
                    {**st, "state": "FAILED" if fail_jobs else "SUCCEEDED", "subtitle": f"{done_cnt}/{total} 作业完成"} if st.get("step_id") == "video_gen" else (
                        {**st, "state": "SUCCEEDED" if outs.get("audio_jobs") else st.get("state", "SKIPPED")} if st.get("step_id") == "audio_post" else (
                            {**st, "state": qc_step_state, "subtitle": f"{sum(1 for x in qc_findings if x.get('status')=='PASS')}/{len(qc_findings)} 项通过"} if st.get("step_id") == "qc" else (
                                {**st, "state": export_state, "subtitle": "母版 MP4 已生成" if master_asset_id else ("质检未过已阻断导出" if has_hard_fail else "等待媒体")} if st.get("step_id") == "export" else st
                            )
                        )
                    )
                    for st in (run.steps or [])
                ]
                run.logs = [*(run.logs or []), {"ts": _now_iso(), "level": "error" if final_hard_fail else ("warn" if final_warn else "info"), "step": "export", "message": f"自动制片闭环结束（state={run.state}）：镜头QC {len(qc_findings)} 项，母版QC {len(master_qc)} 项，母版资产={master_asset_id}"}]
                emit_event(db, "workflow.run.completed", {"run_id": run.id, "state": run.state, "master_asset_id": master_asset_id, "qc_passed": outs["qc_passed"]}, project_id=run.project_id)

    prod_run_id = (job.params or {}).get("production_run_id")
    if prod_run_id:
        prun = db.get(ProductionRunModel, prod_run_id)
        if prun:
            arts, findings = list(prun.artifacts or []), list(prun.quality_findings or [])
            for aid in job.outputs or []:
                asset = db.get(AssetModel, aid)
                if asset:
                    arts.append({"asset_id": asset.id, "sha256": asset.sha256, "mime": asset.mime, "variant_id": (job.params or {}).get("variant_id"), "shot_key": (job.params or {}).get("shot_key"), "download_url": f"/api/v1/assets/{asset.id}/content"})
                    if (p := vault.object_path(asset.sha256)).is_file():
                        for qc in technical_qc(p):
                            findings.append({"finding_id": f"qc-{uuid.uuid4().hex[:8]}", "revision_id": str(prun.revision), "artifact_sha256": asset.sha256, "shot_id": (job.params or {}).get("shot_id"), "check": qc["check"], "status": qc["status"], "detail": qc["detail"], "evidence_ids": [asset.id], "reviewer_kind": "technical", "engine_lock": qc.get("engine_lock")})
            prun.artifacts, prun.quality_findings = arts, findings
            all_jobs = [j for jid in (prun.job_ids or []) if (j := db.get(JobModel, jid)) is not None]
            if all_jobs and all(j.state in {"succeeded", "failed", "cancelled"} for j in all_jobs):
                if not any(j.state == "failed" for j in all_jobs):
                    from adapters.viral_factory_exec import compile_variant_masters_on_complete

                    compile_variant_masters_on_complete(db, prun, vault)
                has_fail_qc = any(f.get("status") == "FAIL" for f in (prun.quality_findings or []))
                if any(j.state == "failed" for j in all_jobs) or has_fail_qc:
                    prun.state = "PARTIAL_FAILED"
                else:
                    prun.state = "SUCCEEDED"
            else:
                prun.state = "RUNNING"
