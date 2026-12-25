"""Shared on-demand professional post-production hooks (deduplicated against Phase 1 upscale/SFX/lipsync)."""
from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from adapters.asset_vault import AssetVault
from adapters.capability_registry import resolve_capability_engine
from adapters.media_engine import technical_qc
from adapters.route_admission import allowed_pools_for_task
from narralume_controller.helpers import canonical_sha256, emit_event
from narralume_controller.models import (
    AssetModel,
    BrandKitModel,
    JobModel,
    ProductionRunModel,
    ProjectModel,
    WorkerModel,
    WorkflowRunModel,
)


def maybe_dispatch_rife_interpolate(
    db: Session,
    run: WorkflowRunModel,
    job: JobModel,
    primary_asset_id: str | None,
) -> JobModel | None:
    """On-demand RIFE frame interpolation (worker `visual_enhance.py` `mode=interpolate`) when explicitly requested."""
    if not primary_asset_id or (job.params or {}).get("rife_interpolated"):
        return None
    if job.kind not in {"video.generate", "enhance.video", "audio.lip"}:
        return None
    proj = db.get(ProjectModel, run.project_id)
    want_rife = bool((run.inputs or {}).get("auto_interpolate_rife", (proj.settings or {}).get("auto_interpolate_rife", False) if proj else False))
    if not want_rife:
        return None
    enh_res = resolve_capability_engine("enhance.video", project_settings=(proj.settings if proj else None), run_inputs=(run.inputs or {}))
    pools = allowed_pools_for_task("enhance.video") or ["video"]
    ready = bool(db.scalars(select(WorkerModel).where(WorkerModel.pool.in_(pools), WorkerModel.health == "online")).all())
    j_state = "queued" if ready else "WAITING_DEVICE"
    params = {
        **(enh_res["engine_spec"].get("default_params") or {}),
        "shot_id": (job.params or {}).get("shot_id"),
        "workflow_run_id": run.id,
        "dag_node_id": (job.params or {}).get("dag_node_id"),
        "mode": "interpolate",
        "rife_interpolated": True,
        "upscaled_from_draft": True,
        "timeline_start_frame": (job.params or {}).get("timeline_start_frame", 0),
        "target_duration_seconds": (job.params or {}).get("target_duration_seconds"),
        "engine_spec": enh_res["engine_spec"],
    }
    rife_job = JobModel(
        project_id=job.project_id,
        kind="enhance.video",
        input_digest=canonical_sha256({"rife": primary_asset_id, "model": enh_res["model_id"]}),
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


def apply_brand_overlay_to_timeline(db: Session, proj: ProjectModel, vault: AssetVault) -> bool:
    """Attach project BrandKit V2 logo onto V2 track before automated MLT export when enabled."""
    if not bool((proj.settings or {}).get("include_brand_overlay", True)):
        return False
    kit = db.scalar(select(BrandKitModel).where(BrandKitModel.project_id == proj.id))
    if not kit or not kit.logo_asset_id:
        return False
    la = db.get(AssetModel, kit.logo_asset_id)
    if not la or not vault.object_path(la.sha256).is_file():
        return False
    tl = dict(proj.timeline_data or {})
    tracks = list(tl.get("tracks") or [])
    v1 = next((t for t in tracks if t.get("id") == "V1"), None)
    v2 = next((t for t in tracks if t.get("id") == "V2"), None)
    if not v1 or not v2 or any(c.get("asset_id") == la.id for c in (v2.get("clips") or [])):
        return False
    total_f = max(24, sum(int(c.get("timeline_duration_frames") or 0) for c in (v1.get("clips") or [])))
    v2["clips"] = [*list(v2.get("clips") or []), {"id": f"brand-{kit.id[:6]}", "asset_id": la.id, "label": kit.name, "timeline_start_frame": 0, "timeline_duration_frames": total_f, "source_pts": 0, "pip": "pip_tr", "transform": {"scale": 0.16, "opacity": 0.9}}]
    proj.timeline_data = {**tl, "tracks": tracks}
    return True


def apply_openreel_auto_assembly(proj: ProjectModel, run: WorkflowRunModel) -> dict[str, Any]:
    """Validate/normalize timeline through unmodified upstream `@openreel/core` bridge (`openreel_bridge.py`) when requested."""
    if not bool((run.inputs or {}).get("use_openreel_auto_edit", (proj.settings or {}).get("use_openreel_auto_edit", False))):
        return {"applied": False, "reason": "not_requested"}
    try:
        from adapters.openreel_bridge import apply_openreel_timeline_command

        v1 = next((t for t in ((proj.timeline_data or {}).get("tracks") or []) if t.get("id") == "V1"), None)
        first_clip = (v1.get("clips") or [None])[0] if v1 else None
        if not first_clip:
            return {"applied": False, "reason": "empty_v1"}
        res = apply_openreel_timeline_command(proj.timeline_data or {}, "normalize_timeline", {"clip_id": first_clip.get("id")})
        return {"applied": True, "engine": "@openreel/core", "detail": res.get("engine") if isinstance(res, dict) else "ok"}
    except Exception as exc:
        return {"applied": False, "reason": str(exc)[:160]}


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


def maybe_rework_production_slot(
    db: Session,
    prun: ProductionRunModel,
    job: JobModel,
    vault: AssetVault,
) -> bool:
    """Auto-rework failed or technical-QC-failed Viral/SVML `ProductionRunModel` slots if retry budget remains."""
    params = dict(job.params or {})
    max_retries = int((job.budget or {}).get("retries", 1))
    attempt_no = int(params.get("qc_retry_attempt") or 0)
    if attempt_no >= max_retries or params.get("locked"):
        return False

    fail_reason: str | None = None
    if job.state == "failed":
        fail_reason = job.wait_reason or "变体槽位推理失败"
    elif job.state == "succeeded" and job.kind == "video.generate":
        valid = [vault.object_path(a.sha256) for aid in (job.outputs or []) if (a := db.get(AssetModel, aid)) and vault.object_path(a.sha256).is_file()]
        if not valid:
            fail_reason = "artifact.missing: 变体任务完成但无可用产物"
        else:
            hard = [f for f in technical_qc(valid[0]) if f.get("status") == "FAIL"]
            if hard:
                fail_reason = f"{hard[0]['check']}: {hard[0]['detail']}"
    if not fail_reason:
        return False

    new_seed = (int(job.seed or 42) + (attempt_no + 1) * 7919 + uuid.uuid4().int) % 2_000_000_000
    pools = allowed_pools_for_task(job.kind) or ["video"]
    ready = bool(db.scalars(select(WorkerModel).where(WorkerModel.pool.in_(pools), WorkerModel.health == "online")).all())
    rjob = JobModel(
        project_id=job.project_id,
        kind=job.kind,
        input_digest=canonical_sha256({"prun_retry": prun.id, "of": job.id, "attempt": attempt_no + 1, "seed": new_seed}),
        input_assets=list(job.input_assets or []),
        model_ids=list(job.model_ids or []),
        seed=new_seed,
        params={**params, "seed": new_seed, "qc_retry_attempt": attempt_no + 1, "qc_retry_reason": fail_reason},
        budget=job.budget or {"retries": max_retries},
        state="queued" if ready else "WAITING_DEVICE",
        wait_reason=None if ready else f"变体槽位自动重试 #{attempt_no + 1} 等待算力机",
        idempotency_key=f"prun-retry-{prun.id[:6]}-{job.id[:6]}-{attempt_no + 1}-{uuid.uuid4().hex[:4]}",
    )
    db.add(rjob)
    db.flush()
    prun.job_ids = [rjob.id if jid == job.id else jid for jid in (prun.job_ids or [])]
    if rjob.id not in prun.job_ids:
        prun.job_ids = [*prun.job_ids, rjob.id]
    prun.state = "RUNNING" if ready else "WAITING_DEVICE"
    emit_event(db, "production.slot_auto_retry", {"production_run_id": prun.id, "old_job_id": job.id, "new_job_id": rjob.id, "reason": fail_reason}, project_id=prun.project_id)
    return True
