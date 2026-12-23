"""Cross-shot character consistency scoring, threshold enforcement, auto-fix & LoRA training dispatch."""
from __future__ import annotations

import uuid
from pathlib import Path
from typing import Any

import numpy as np
from sqlalchemy import select
from sqlalchemy.orm import Session

from adapters.asset_vault import AssetVault
from adapters.auto_pipeline import plan_video_generation_frames
from narralume_controller.config import settings
from narralume_controller.helpers import canonical_sha256, emit_event
from narralume_controller.models import AssetModel, CharacterBibleModel, JobModel, ProjectModel, ShotModel, TakeModel, WorkerModel


def _extract_rgb_hist_and_dhash(media_path: Path) -> tuple[np.ndarray, str] | None:
    """Decode representative frame via PyAV and compute normalized RGB color histogram + 64-bit dHash."""
    try:
        import av

        with av.open(str(media_path)) as c:
            frame = next(c.decode(video=0))
            rgb = frame.reformat(width=128, height=128, format="rgb24").to_ndarray()
            gray = frame.reformat(width=9, height=8, format="gray").to_ndarray()
        hists = [np.histogram(rgb[:, :, ch], bins=16, range=(0, 256))[0].astype(np.float32) for ch in range(3)]
        vec = np.concatenate(hists)
        norm = float(np.linalg.norm(vec))
        vec = vec / norm if norm > 1e-6 else vec
        diff = gray[:, 1:] > gray[:, :-1]
        bits = "".join("1" if b else "0" for b in diff.flatten())
        return vec, f"{int(bits, 2):016x}"
    except Exception:
        return None


def _visual_consistency_score(sig_a: tuple[np.ndarray, str], sig_b: tuple[np.ndarray, str]) -> float:
    """Combine cosine color/costume palette similarity (0.65) + structural dHash similarity (0.35)."""
    v1, h1 = sig_a
    v2, h2 = sig_b
    color_sim = float(np.clip(np.dot(v1, v2), 0.0, 1.0))
    xor = int(h1, 16) ^ int(h2, 16)
    dhash_sim = 1.0 - xor.bit_count() / 64.0
    return round(0.65 * color_sim + 0.35 * dhash_sim, 4)


def run_cross_shot_consistency_check(
    db: Session,
    proj: ProjectModel,
    *,
    threshold: float = 0.55,
    auto_fix: bool = False,
) -> dict[str, Any]:
    """Measure real visual consistency across shots against character reference images; optionally auto-requeue drifts."""
    vault = AssetVault(settings.resolved_data_dir() / "vault")
    chars = db.scalars(select(CharacterBibleModel).where(CharacterBibleModel.project_id == proj.id)).all()
    shots = db.scalars(select(ShotModel).where(ShotModel.project_id == proj.id).order_by(ShotModel.order_index)).all()

    ref_sigs: list[tuple[str, tuple[np.ndarray, str]]] = []
    for ch in chars:
        for aid in ch.ref_asset_ids or []:
            a = db.get(AssetModel, aid)
            if a and (p := vault.object_path(a.sha256)).is_file():
                sig = _extract_rgb_hist_and_dhash(p)
                if sig:
                    ref_sigs.append((ch.name, sig))

    # Fallback anchor: if no character ref asset uploaded yet, anchor to first generated shot
    if not ref_sigs:
        for sh in shots:
            for aid in sh.ref_asset_ids or []:
                a = db.get(AssetModel, aid)
                if a and (p := vault.object_path(a.sha256)).is_file():
                    sig = _extract_rgb_hist_and_dhash(p)
                    if sig:
                        ref_sigs.append((f"anchor:{sh.title}", sig))
                        break
            if ref_sigs:
                break

    if not ref_sigs:
        return {"project_id": proj.id, "status": "NOT_RUN", "reason": "缺少可解码的角色参考图或已生成镜头媒体", "threshold": threshold, "shots": [], "auto_fix_jobs": []}

    video_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
    lora_lock = next((c.lora_lock_id for c in chars if c.lora_lock_id), None)
    results: list[dict[str, Any]] = []
    fix_jobs: list[str] = []

    for sh in shots:
        shot_sig = None
        shot_aid = None
        for aid in sh.ref_asset_ids or []:
            a = db.get(AssetModel, aid)
            if a and (p := vault.object_path(a.sha256)).is_file():
                shot_sig = _extract_rgb_hist_and_dhash(p)
                if shot_sig:
                    shot_aid = aid
                    break
        if not shot_sig:
            results.append({"shot_id": sh.id, "title": sh.title, "score": None, "status": "UNOBSERVED"})
            continue

        best_score = max(_visual_consistency_score(rs, shot_sig) for _, rs in ref_sigs)
        passed = best_score >= threshold
        entry: dict[str, Any] = {"shot_id": sh.id, "title": sh.title, "asset_id": shot_aid, "score": best_score, "threshold": threshold, "status": "PASS" if passed else "DRIFT_DETECTED"}

        if not passed and auto_fix and not sh.locked:
            fplan = plan_video_generation_frames(sh.duration_frames)
            j_state = "queued" if video_workers else "WAITING_DEVICE"
            params = {"shot_id": sh.id, "prompt": f"{sh.prompt} | 强一致性修复（参考基准相似度阈值 {threshold}）", "frames": fplan["frames"], "target_frames": fplan["target_frames"], "extend_segments": fplan["extend_segments"], "consistency_autofix": True, **({"lora_name": lora_lock} if lora_lock else {})}
            fj = JobModel(project_id=proj.id, kind="video.retake" if shot_aid else "video.generate", input_digest=canonical_sha256({"fix": sh.id, "score": best_score}), input_assets=[shot_aid] if shot_aid else [], model_ids=["wan-2.2-14b-nvfp4-lightx2v"], params=params, budget={"retries": 2}, state=j_state, wait_reason=None if video_workers else "角色一致性自动修复等待 50 系显卡上线", idempotency_key=f"ccfix-{sh.id}-{uuid.uuid4().hex[:6]}")
            db.add(fj)
            db.flush()
            db.add(TakeModel(shot_id=sh.id, job_id=fj.id, input_digest=fj.input_digest, params=params, model_lock_ids=fj.model_ids))
            fix_jobs.append(fj.id)
            entry["auto_fix_job_id"] = fj.id
        results.append(entry)

    all_pass = all(r["status"] in {"PASS", "UNOBSERVED"} for r in results)
    emit_event(db, "consistency.checked", {"project_id": proj.id, "passed": all_pass, "auto_fix_jobs": fix_jobs}, project_id=proj.id)
    return {"project_id": proj.id, "status": "PASS" if all_pass else "DRIFT_DETECTED", "threshold": threshold, "shots": results, "auto_fix_jobs": fix_jobs}


def dispatch_character_lora_training(db: Session, char: CharacterBibleModel, steps: int = 500) -> dict[str, Any]:
    """Validate reference assets and enqueue real `lora.train` (`ostris/ai-toolkit`) job on 50xx video pool."""
    if not char.ref_asset_ids:
        raise ValueError("角色尚未绑定参考图素材（ref_asset_ids 为空），无法启动专属 LoRA 训练")
    workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
    trigger = f"nrlm_char_{char.id[:8]}"
    j_state = "queued" if workers else "WAITING_DEVICE"
    job = JobModel(
        project_id=char.project_id or "global",
        kind="lora.train",
        input_digest=canonical_sha256({"char_id": char.id, "refs": char.ref_asset_ids, "steps": steps}),
        input_assets=list(char.ref_asset_ids),
        model_ids=["flux-qwen-image-nvfp4"],
        params={"character_id": char.id, "trigger_word": trigger, "steps": max(100, min(4000, steps)), "engine": "ostris/ai-toolkit"},
        budget={"gpu_seconds": 1800, "retries": 1},
        state=j_state,
        wait_reason=None if workers else "等待 16GB RTX 50 系显卡节点执行角色专属 LoRA 训练",
        idempotency_key=f"lora-{char.id}-{uuid.uuid4().hex[:6]}",
    )
    db.add(job)
    db.flush()
    return {"job_id": job.id, "character_id": char.id, "trigger_word": trigger, "state": j_state}
