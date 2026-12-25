"""Shared on-demand professional post-production hooks (deduplicated against Phase 1 upscale/SFX/lipsync)."""
from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from adapters.asset_vault import AssetVault
from adapters.capability_registry import resolve_capability_engine
from adapters.media_engine import technical_qc
from adapters.route_admission import allowed_pools_for_task
from adapters.series_continuity import authorized_asset_ids_for_project
from narralume_controller.config import settings as ctrl_settings
from narralume_controller.helpers import canonical_sha256, emit_event
from narralume_controller.models import AssetModel, BrandKitModel, JobModel, ProductionPlanModel, ProductionRunModel, ProjectModel, QualificationModel, WorkerModel, WorkflowRunModel


def _wants_rife_interpolation(proj: ProjectModel | None, run: WorkflowRunModel | None) -> bool:
    run_in = (run.inputs or {}) if run else {}
    proj_cfg = (proj.settings or {}) if proj else {}
    if bool(run_in.get("auto_interpolate_rife", proj_cfg.get("auto_interpolate_rife", False))):
        return True
    if bool(run_in.get("cinematic_rife", proj_cfg.get("cinematic_rife", False))):
        return True
    rife_mode = str(run_in.get("rife_mode") or proj_cfg.get("rife_mode") or "").strip().lower()
    if rife_mode in {"cinematic", "on", "enabled", "auto", "high_fps", "smooth"}:
        return True
    try:
        target_fps = float(run_in.get("target_fps") or proj_cfg.get("target_fps") or 0)
    except (TypeError, ValueError):
        target_fps = 0.0
    return target_fps >= 48.0


def maybe_dispatch_rife_interpolate(
    db: Session,
    run: WorkflowRunModel,
    job: JobModel,
    primary_asset_id: str | None,
) -> JobModel | None:
    """On-demand RIFE frame interpolation (worker `visual_enhance.py` `mode=interpolate`) when high-fps or RIFE mode enabled."""
    if not primary_asset_id or (job.params or {}).get("rife_interpolated"):
        return None
    if job.kind not in {"video.generate", "enhance.video", "audio.lip", "video.retake"}:
        return None
    proj = db.get(ProjectModel, run.project_id)
    if not _wants_rife_interpolation(proj, run):
        return None
    run_in, proj_cfg = (run.inputs or {}), ((proj.settings or {}) if proj else {})
    explicit_cap = str((run_in.get("capability_overrides") or {}).get("enhance.video") or (proj_cfg.get("capability_overrides") or {}).get("enhance.video") or "").strip()
    amd_rife = bool(db.scalar(select(QualificationModel.id).join(WorkerModel, WorkerModel.gpu_uuid == QualificationModel.device_uuid).where(WorkerModel.pool == "aux_amd", WorkerModel.health == "online", QualificationModel.pool == "aux_amd", QualificationModel.task_type == "enhance.video", QualificationModel.model_lock == "rife-ncnn-vulkan", QualificationModel.enabled.is_(True)).limit(1)))
    rife_override = explicit_cap if (explicit_cap and "rife" in explicit_cap.lower()) else ("rife-ncnn-vulkan" if amd_rife else "rife-v4.26")
    try:
        enh_res = resolve_capability_engine("enhance.video", override_id=rife_override, project_settings=proj_cfg, run_inputs=run_in)
    except ValueError:
        enh_res = resolve_capability_engine("enhance.video", override_id="rife-v4.26", project_settings=proj_cfg, run_inputs=run_in)
    pools = allowed_pools_for_task("enhance.video") or ["video"]
    ready = bool(db.scalars(select(WorkerModel).where(WorkerModel.pool.in_(pools), WorkerModel.health == "online")).all())
    j_state = "queued" if ready else "WAITING_DEVICE"
    target_fps = (run.inputs or {}).get("target_fps") or ((proj.settings or {}).get("target_fps") if proj else None) or 60
    params = {
        **(enh_res["engine_spec"].get("default_params") or {}),
        "shot_id": (job.params or {}).get("shot_id"),
        "workflow_run_id": run.id,
        "dag_node_id": (job.params or {}).get("dag_node_id"),
        "mode": "interpolate",
        "rife_interpolated": True,
        "target_fps": target_fps,
        "upscaled_from_draft": True,
        "timeline_start_frame": (job.params or {}).get("timeline_start_frame", 0),
        "target_duration_seconds": (job.params or {}).get("target_duration_seconds"),
        "engine_spec": enh_res["engine_spec"],
    }
    rife_job = JobModel(
        project_id=job.project_id,
        kind="enhance.video",
        input_digest=canonical_sha256({"rife": primary_asset_id, "model": enh_res["model_id"], "target_fps": target_fps}),
        input_assets=[primary_asset_id],
        model_ids=enh_res["model_ids"],
        params=params,
        budget=job.budget or {"gpu_seconds": 300, "retries": 2},
        state=j_state,
        wait_reason=None if ready else "等待主力算力机执行 RIFE 智能补帧",
        idempotency_key=f"rife-{run.id[:8]}-{job.id[:8]}-{uuid.uuid4().hex[:4]}",
    )
    db.add(rife_job)
    db.flush()
    return rife_job


def apply_brand_overlay_to_timeline(db: Session, proj: ProjectModel, vault: AssetVault | None = None) -> bool:
    """Attach project BrandKit V2 logo onto V2 track before automated MLT/FFmpeg export when enabled."""
    if not bool((proj.settings or {}).get("include_brand_overlay", True)):
        return False
    resolved_vault = vault or AssetVault(ctrl_settings.resolved_data_dir() / "vault")
    kit = db.scalar(select(BrandKitModel).where(BrandKitModel.project_id == proj.id))
    if not kit or not kit.logo_asset_id:
        return False
    la = db.get(AssetModel, kit.logo_asset_id)
    if not la or not resolved_vault.object_path(la.sha256).is_file():
        return False
    tl = dict(proj.timeline_data or {})
    tracks = [dict(t) for t in (tl.get("tracks") or [])]
    v1 = next((t for t in tracks if t.get("id") == "V1"), None)
    if not v1:
        return False
    v2 = next((t for t in tracks if t.get("id") == "V2"), None)
    if v2 is None:
        v2 = {"id": "V2", "name": "叠加轨", "kind": "graphic", "order": 0, "locked": False, "muted": False, "clips": []}
        tracks.insert(0, v2)
    if any(c.get("asset_id") == la.id for c in (v2.get("clips") or [])):
        return False
    total_f = max(24, sum(int(c.get("timeline_duration_frames") or 0) for c in (v1.get("clips") or [])))
    v2["clips"] = [*list(v2.get("clips") or []), {"id": f"brand-{kit.id[:6]}", "asset_id": la.id, "label": kit.name, "timeline_start_frame": 0, "timeline_duration_frames": total_f, "source_pts": 0, "pip": "pip_tr", "transform": {"scale": 0.16, "opacity": 0.9}}]
    proj.timeline_data = {**tl, "tracks": tracks}
    flag_modified(proj, "timeline_data")
    return True


def apply_openreel_auto_assembly(
    proj_or_db: ProjectModel | Session,
    run_or_proj: WorkflowRunModel | ProjectModel | None = None,
    run: WorkflowRunModel | None = None,
) -> dict[str, Any]:
    """Remove V1 timeline gaps through unmodified upstream `@openreel/core` bridge (`openreel_bridge.py`)."""
    if isinstance(proj_or_db, Session):
        proj = run_or_proj if isinstance(run_or_proj, ProjectModel) else None
        wf_run = run
    else:
        proj = proj_or_db
        wf_run = run_or_proj if isinstance(run_or_proj, WorkflowRunModel) else run
    if proj is None:
        return {"applied": False, "engine": "openreel", "error": "missing_project"}
    run_in = (wf_run.inputs or {}) if wf_run else {}
    proj_cfg = proj.settings or {}
    if not bool(run_in.get("use_openreel_auto_edit", proj_cfg.get("use_openreel_auto_edit", True))):
        return {"applied": False, "reason": "not_requested"}
    tl = dict(proj.timeline_data or {})
    tracks = list(tl.get("tracks") or [])
    v1 = next((t for t in tracks if t.get("id") == "V1"), None)
    if not v1 or not (v1.get("clips") or []):
        return {"applied": False, "reason": "empty_v1"}
    fps_obj = tl.get("fps")
    fps_val = float(fps_obj.get("num", 24)) / max(1.0, float(fps_obj.get("den", 1))) if isinstance(fps_obj, dict) else float(fps_obj or 24.0)
    try:
        from adapters.openreel_bridge import apply_openreel_timeline_command

        updated_tracks, meta = apply_openreel_timeline_command("remove_gaps", tracks, {"track_id": "V1"}, fps=fps_val)
        proj.timeline_data = {**tl, "tracks": updated_tracks}
        flag_modified(proj, "timeline_data")
        return {"applied": True, "engine": "openreel", "meta": meta}
    except Exception as exc:
        return {"applied": False, "engine": "openreel", "error": str(exc)}


def compute_expected_v1_seconds(timeline_data: dict[str, Any], resolver: dict[str, Any]) -> float:
    tl_v1 = next((t.get("clips") or [] for t in (timeline_data.get("tracks") or []) if t.get("id") == "V1"), [])
    tl_fps_obj = timeline_data.get("fps") or {"num": 24, "den": 1}
    tl_fps = float(tl_fps_obj.get("num", 24)) / max(1.0, float(tl_fps_obj.get("den", 1))) if isinstance(tl_fps_obj, dict) else 24.0
    return sum(int(c.get("timeline_duration_frames") or 0) for c in tl_v1 if str(c.get("asset_id", "")) in resolver) / max(1.0, tl_fps)


def prepare_master_timeline_before_export(
    db: Session,
    proj: ProjectModel,
    run: WorkflowRunModel,
    vault: AssetVault | None = None,
) -> dict[str, Any]:
    """Run OpenReel gap removal, BrandKit V2 overlay & optional RIFE interpolation BEFORE final MP4 render."""
    resolved_vault = vault or AssetVault(ctrl_settings.resolved_data_dir() / "vault")
    openreel_res = apply_openreel_auto_assembly(db, proj, run)
    brand_applied = apply_brand_overlay_to_timeline(db, proj, resolved_vault)
    rife_job_ids: list[str] = []
    if _wants_rife_interpolation(proj, run):
        outs = dict(run.outputs or {})
        superseded = list(outs.get("superseded_job_ids") or [])
        dispatched = list(outs.get("dispatched_job_ids") or [])
        shot_latest = dict(outs.get("shot_latest_job") or {})
        for jid in list(dispatched):
            if jid in superseded:
                continue
            j = db.get(JobModel, jid)
            if j is None or j.state != "succeeded" or not j.outputs:
                continue
            rife_job = maybe_dispatch_rife_interpolate(db, run, j, j.outputs[0])
            if rife_job is not None:
                rife_job_ids.append(rife_job.id)
                superseded.append(j.id)
                dispatched.append(rife_job.id)
                if (sid := (j.params or {}).get("shot_id")):
                    shot_latest[str(sid)] = rife_job.id
        if rife_job_ids:
            outs.update({
                "superseded_job_ids": superseded,
                "dispatched_job_ids": dispatched,
                "shot_latest_job": shot_latest,
                "rife_job_ids": [*list(outs.get("rife_job_ids") or []), *rife_job_ids],
            })
            run.outputs = outs
            any_queued = any((rj := db.get(JobModel, rid)) and rj.state == "queued" for rid in rife_job_ids)
            run.state = "RUNNING" if any_queued else "WAITING_DEVICE"
            emit_event(db, "workflow.rife.dispatched", {"run_id": run.id, "rife_job_ids": rife_job_ids}, project_id=run.project_id)
    run.outputs = {
        **(run.outputs or {}),
        "openreel_assembly": openreel_res,
        "brand_overlay_applied": bool(brand_applied or (run.outputs or {}).get("brand_overlay_applied")),
    }
    return {"openreel": openreel_res, "brand_overlay_applied": brand_applied, "rife_job_ids": rife_job_ids}


def run_auto_consistency_audit(db: Session, proj: ProjectModel, threshold: float = 0.55) -> list[dict[str, Any]]:
    """Run real YuNet+SFace cross-shot identity check (`character_consistency.py`) and return structured QC findings."""
    from adapters.character_consistency import run_cross_shot_consistency_check

    try:
        cc = run_cross_shot_consistency_check(db, proj, threshold=threshold, auto_fix=False)
    except Exception:
        return []
    findings: list[dict[str, Any]] = []
    for item in cc.get("shots") or []:
        if item.get("drifted") or item.get("status") == "DRIFT_DETECTED":
            findings.append({
                "job_id": None,
                "shot_id": item.get("shot_id"),
                "check": "character.consistency",
                "status": "WARN",
                "detail": f"跨镜角色一致度偏低 ({item.get('score')})，建议启用角色参考图重拍或锁定满意镜",
                "engine_lock": "opencv-yunet-sface",
            })
    return findings


def build_project_asset_resolver(db: Session, proj: ProjectModel, vault: AssetVault) -> dict[str, Any]:
    auth_ids = authorized_asset_ids_for_project(db, proj)
    assets = db.scalars(select(AssetModel).where(AssetModel.id.in_(list(auth_ids)))).all() if auth_ids else []
    return {a.id: vault.object_path(a.sha256) for a in assets}


def should_auto_export_master(proj: ProjectModel | None, run: WorkflowRunModel) -> bool:
    run_in = run.inputs or {}
    if "auto_export_master" in run_in:
        return bool(run_in["auto_export_master"])
    if proj and "auto_export_master" in (proj.settings or {}):
        return bool((proj.settings or {})["auto_export_master"])
    return True


def export_master_for_run(db: Session, proj: ProjectModel, run: WorkflowRunModel, vault: AssetVault, render_fn: Any) -> dict[str, Any]:
    """Run pre-export OpenReel+BrandKit+RIFE prep, resolve project+global+series assets & render master MP4."""
    if prepare_master_timeline_before_export(db, proj, run, vault=vault).get("rife_job_ids"):
        return {"deferred_rife": True}
    resolver = build_project_asset_resolver(db, proj, vault)
    out_mp4 = vault.exports_dir / f"auto_{run.id[:8]}.mp4"
    export_q = str((proj.settings or {}).get("export_quality") or "1080p")
    res = render_fn(proj.timeline_data or {}, out_mp4, resolver, preset=f"{(proj.settings or {}).get('aspect', '16:9').replace(':', 'x')}_{export_q}")
    export_degraded = (res.get("status") == "DEGRADED_PREVIEW") or bool(res.get("degraded"))
    if res.get("status") in {"SUCCEEDED", "DEGRADED_PREVIEW"} and out_mp4.is_file():
        _, fsize, fsha = vault.store_bytes(out_mp4.read_bytes())
        exp_s = compute_expected_v1_seconds(proj.timeline_data or {}, resolver)
        master_qc = technical_qc(out_mp4, expected_duration_s=exp_s if exp_s > 0.2 else None, strict_frame_tolerance=True)
        m_asset = AssetModel(project_id=proj.id, sha256=fsha, size=fsize, mime="video/mp4", original_name=out_mp4.name, media_info=res.get("probe") or {}, source={"origin": "auto_film_degraded_preview" if export_degraded else "auto_film_master", "workflow_run_id": run.id, "engine": res.get("engine"), "degraded": export_degraded})
        db.add(m_asset)
        db.flush()
        return {"deferred_rife": False, "export_state": "DEGRADED_PREVIEW" if export_degraded else "SUCCEEDED", "master_asset_id": None if export_degraded else m_asset.id, "preview_asset_id": m_asset.id if export_degraded else None, "master_qc": master_qc, "export_degraded": export_degraded}
    return {"deferred_rife": False, "export_state": "WAITING_MEDIA", "master_asset_id": None, "preview_asset_id": None, "master_qc": [], "export_degraded": export_degraded}


def maybe_rework_production_slot(db: Session, prun: ProductionRunModel, job: JobModel, vault: AssetVault) -> bool:
    """Auto-rework failed or technical-QC-failed Viral/SVML `ProductionRunModel` slots if retry budget remains."""
    params = dict(job.params or {})
    max_retries = int((job.budget or {}).get("retries", 1))
    attempt_no = int(params.get("qc_retry_attempt") or 0)
    locked_set = set(prun.locked_shots or [])
    slot_refs = {str(params.get(k) or "") for k in ("shot_id", "scene_id", "slot_key") if params.get(k)}
    if attempt_no >= max_retries or params.get("locked") or bool(locked_set & slot_refs):
        return False
    fail_reason: str | None = None
    if job.state == "failed":
        fail_reason = job.wait_reason or "变体槽位推理失败"
    elif job.state == "succeeded" and job.kind == "video.generate":
        valid = [vault.object_path(a.sha256) for aid in (job.outputs or []) if (a := db.get(AssetModel, aid)) and vault.object_path(a.sha256).is_file()]
        if not valid:
            fail_reason = "artifact.missing: 变体任务完成但无可用产物"
        elif (hard := [f for f in technical_qc(valid[0]) if f.get("status") == "FAIL"]):
            fail_reason = f"{hard[0]['check']}: {hard[0]['detail']}"
    if not fail_reason:
        return False
    new_seed = (int(job.seed or 42) + (attempt_no + 1) * 7919 + uuid.uuid4().int) % 2_000_000_000
    pools = allowed_pools_for_task(job.kind) or ["video"]
    ready = bool(db.scalars(select(WorkerModel).where(WorkerModel.pool.in_(pools), WorkerModel.health == "online")).all())
    rjob = JobModel(project_id=job.project_id, kind=job.kind, input_digest=canonical_sha256({"prun_retry": prun.id, "of": job.id, "attempt": attempt_no + 1, "seed": new_seed}), input_assets=list(job.input_assets or []), model_ids=list(job.model_ids or []), seed=new_seed, params={**params, "seed": new_seed, "qc_retry_attempt": attempt_no + 1, "qc_retry_reason": fail_reason}, budget=job.budget or {"retries": max_retries}, state="queued" if ready else "WAITING_DEVICE", wait_reason=None if ready else f"变体槽位自动重试 #{attempt_no + 1} 等待算力机", idempotency_key=f"prun-retry-{prun.id[:6]}-{job.id[:6]}-{attempt_no + 1}-{uuid.uuid4().hex[:4]}")
    db.add(rjob)
    db.flush()
    prun.job_ids = [rjob.id if jid == job.id else jid for jid in (prun.job_ids or [])]
    if rjob.id not in prun.job_ids:
        prun.job_ids = [*prun.job_ids, rjob.id]
    if (plan := db.get(ProductionPlanModel, prun.plan_id)) and isinstance(plan.cost_estimate, dict) and plan.cost_estimate.get("variant_manifest"):
        manifest = [dict(vm, slots=[{**sl, **({"video_job_id": rjob.id} if sl.get("video_job_id") == job.id else {}), **({"tts_job_id": rjob.id} if sl.get("tts_job_id") == job.id else {})} for sl in (vm.get("slots") or [])]) for vm in plan.cost_estimate["variant_manifest"]]
        plan.cost_estimate = {**plan.cost_estimate, "variant_manifest": manifest}
    prun.state = "RUNNING" if ready else "WAITING_DEVICE"
    emit_event(db, "production.slot_auto_retry", {"production_run_id": prun.id, "old_job_id": job.id, "new_job_id": rjob.id, "reason": fail_reason}, project_id=prun.project_id)
    return True
