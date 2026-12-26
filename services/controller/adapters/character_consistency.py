"""Cross-shot character identity & costume consistency audit + `ostris/ai-toolkit` LoRA job dispatcher."""
from __future__ import annotations

import tempfile
import uuid
from pathlib import Path
from typing import Any

import cv2
from sqlalchemy import select
from sqlalchemy.orm import Session

from adapters.asset_vault import AssetVault
from adapters.auto_pipeline import plan_video_generation_frames
from adapters.capability_registry import resolve_capability_engine
from adapters.face_identity_bridge import (
    extract_face_descriptors as _extract_face_descriptors,
    load_face_engines as _load_face_engines,
    sample_bgr_frames as _sample_bgr_frames,
    score_descriptor_pair as _score_pair,
)
from adapters.studio_config import load_studio_settings
from narralume_controller.config import settings
from narralume_controller.helpers import canonical_sha256, emit_event
from narralume_controller.models import AssetModel, CharacterBibleModel, JobModel, ProjectModel, ShotModel, TakeModel, WorkerModel


def run_cross_shot_consistency_check(
    db: Session,
    proj: ProjectModel,
    *,
    threshold: float | None = None,
    auto_fix: bool = False,
) -> dict[str, Any]:
    """Measure multi-frame face identity & costume consistency across shots; optionally enqueue drift repair."""
    qc_cfg = load_studio_settings().get("qc_thresholds") or {}
    thresh = float(threshold if threshold is not None else qc_cfg.get("character_consistency_threshold", 0.55))
    vault = AssetVault(settings.resolved_data_dir() / "vault")
    char_cond = (CharacterBibleModel.project_id == proj.id) | (CharacterBibleModel.series_id == proj.series_id) if proj.series_id else (CharacterBibleModel.project_id == proj.id)
    chars = db.scalars(select(CharacterBibleModel).where(char_cond)).all()
    char_refs_by_name = {c.name: [str(a) for a in (c.ref_asset_ids or []) if a] for c in chars}
    shots = db.scalars(select(ShotModel).where(ShotModel.project_id == proj.id).order_by(ShotModel.order_index)).all()

    ref_descs: list[tuple[str, dict[str, Any], Any]] = []
    for ch in chars:
        for aid in ch.ref_asset_ids or []:
            if (a := db.get(AssetModel, aid)) and (p := vault.object_path(a.sha256)).is_file():
                if (frames := _sample_bgr_frames(p, max_frames=3)):
                    ref_descs.append((ch.name, _extract_face_descriptors(frames), frames[0]))
    if not ref_descs:
        for sh in shots:
            for aid in sh.ref_asset_ids or []:
                if (a := db.get(AssetModel, aid)) and (p := vault.object_path(a.sha256)).is_file():
                    if (frames := _sample_bgr_frames(p, max_frames=3)):
                        ref_descs.append((f"anchor:{sh.title}", _extract_face_descriptors(frames), frames[0]))
                        break
            if ref_descs:
                break
    if not ref_descs:
        return {"project_id": proj.id, "status": "NOT_RUN", "reason": "缺少可解码的角色参考图或已生成镜头媒体", "threshold": thresh, "shots": [], "auto_fix_jobs": []}

    video_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
    lora_lock = next((c.lora_lock_id for c in chars if c.lora_lock_id), None)
    engine_name = ref_descs[0][1]["engine"]
    results, fix_jobs = [], []

    from adapters.ai_qc_triage import is_live_cognition_ready
    from narralume_controller import config as ctrl_config
    from narralume_controller.helpers import resolve_active_cognition_provider

    raw_ai_prov = resolve_active_cognition_provider(db, role="consistency_auditor") if not ctrl_config.settings.offline_mode else None
    ai_prov = raw_ai_prov if is_live_cognition_ready(raw_ai_prov) else None

    for sh in shots:
        shot_desc, shot_aid, shot_mid_frame = None, None, None
        cand_aids: list[str] = []
        if sh.selected_take_id and (sel_tk := db.get(TakeModel, sh.selected_take_id)):
            if sel_tk.output_asset_ids:
                cand_aids.extend(str(x) for x in sel_tk.output_asset_ids if x)
            elif sel_tk.job_id and (sel_j := db.get(JobModel, sel_tk.job_id)) and sel_j.outputs:
                cand_aids.extend(str(x) for x in sel_j.outputs if x)
        if not cand_aids:
            for tk in db.scalars(select(TakeModel).where(TakeModel.shot_id == sh.id).order_by(TakeModel.created_at.desc())).all():
                if tk.output_asset_ids:
                    cand_aids.extend(str(x) for x in tk.output_asset_ids if x)
                    break
        if not cand_aids:
            cand_aids.extend(str(x) for x in (sh.ref_asset_ids or []) if x)
        for aid in cand_aids:
            if (a := db.get(AssetModel, aid)) and (p := vault.object_path(a.sha256)).is_file():
                if (frames := _sample_bgr_frames(p, max_frames=5)):
                    shot_desc, shot_aid, shot_mid_frame = _extract_face_descriptors(frames), aid, frames[len(frames) // 2]
                    break
        if not shot_desc:
            results.append({"shot_id": sh.id, "title": sh.title, "score": None, "face_identity_score": None, "costume_score": None, "faces_detected": 0, "status": "UNOBSERVED"})
            continue

        per_char = [{"character_name": cname, **_score_pair(rd, shot_desc)} for cname, rd, _ in ref_descs]
        cue_speakers = {str(c.get("speaker") or "").strip() for c in (sh.sound_cues or []) if isinstance(c, dict)}
        targeted = [pc for pc in per_char if pc["character_name"] in (sh.prompt or "") or pc["character_name"] in cue_speakers]
        best_match = max(targeted or per_char, key=lambda x: x["score"])

        external_ai_audit: dict[str, Any] | None = None
        combined_score = float(best_match["score"])
        matched_ref_frame = next((rf for cname, _, rf in ref_descs if cname == best_match["character_name"]), None)
        if ai_prov and shot_mid_frame is not None and matched_ref_frame is not None:
            with tempfile.NamedTemporaryFile(suffix=".jpg", delete=False) as tf1, tempfile.NamedTemporaryFile(suffix=".jpg", delete=False) as tf2:
                p_ref, p_shot = Path(tf1.name), Path(tf2.name)
            try:
                from adapters.agent_registry import run_specialist_agent

                cv2.imwrite(str(p_ref), matched_ref_frame)
                cv2.imwrite(str(p_shot), shot_mid_frame)
                ares = run_specialist_agent("consistency_auditor", f"目标角色：{best_match['character_name']}；镜头提示词：{sh.prompt or sh.title}", db=db, active_provider=ai_prov, image_paths=[p_ref, p_shot], required_keys=["consistency_score"], timeout_s=20.0)
                if ares.get("ok") and isinstance(ares.get("data"), dict):
                    ad = ares["data"]
                    ai_sc = max(0.0, min(1.0, float(ad.get("consistency_score", combined_score))))
                    external_ai_audit = {**ad, "score": round(ai_sc, 4), "route_source": ares.get("route_source")}
                    combined_score = round(0.45 * combined_score + 0.55 * ai_sc, 4)
            finally:
                p_ref.unlink(missing_ok=True)
                p_shot.unlink(missing_ok=True)

        passed = combined_score >= thresh
        entry: dict[str, Any] = {
            "shot_id": sh.id, "title": sh.title, "asset_id": shot_aid, "matched_character": best_match["character_name"],
            "score": combined_score, "face_identity_score": best_match["face_identity_score"], "stylized_anime_score": best_match["stylized_anime_score"],
            "costume_score": best_match["costume_score"], "body_proportion_score": best_match["body_proportion_score"],
            "external_ai_audit": external_ai_audit, "per_character_scores": per_char,
            "basis": f"{best_match['basis']}+external_ai({external_ai_audit['route_source']})" if external_ai_audit else best_match["basis"],
            "frames_sampled": shot_desc["frames_sampled"], "faces_detected": shot_desc["faces_detected"],
            "threshold": thresh, "drifted": not passed, "status": "PASS" if passed else "DRIFT_DETECTED",
        }
        if not passed and auto_fix and not sh.locked:
            fplan = plan_video_generation_frames(sh.duration_frames)
            fix_cap = "video.retake" if shot_aid else "video.generate"
            fix_res = resolve_capability_engine(fix_cap, project_settings=proj.settings)
            j_state = "queued" if video_workers else "WAITING_DEVICE"
            matched_char_refs = char_refs_by_name.get(str(best_match["character_name"]), []) or [str(a) for c in chars for a in (c.ref_asset_ids or []) if a][:2]
            fix_inputs = list(dict.fromkeys([*([shot_aid] if shot_aid else []), *matched_char_refs]))[:6]
            params = {**(fix_res["engine_spec"].get("default_params") or {}), "shot_id": sh.id, "prompt": f"{sh.prompt} | 强一致性修复（人脸+服装阈值 {thresh}）", "frames": fplan["frames"], "target_frames": fplan["target_frames"], "extend_segments": fplan["extend_segments"], "consistency_autofix": True, "character_ref": bool(matched_char_refs), "character_ref_asset_ids": matched_char_refs, "engine_spec": fix_res["engine_spec"], **({"lora_name": lora_lock} if lora_lock else {})}
            fj = JobModel(project_id=proj.id, kind=fix_cap, input_digest=canonical_sha256({"fix": sh.id, "score": best_match["score"], "model": fix_res["model_id"], "refs": fix_inputs}), input_assets=fix_inputs, model_ids=fix_res["model_ids"], params=params, budget={"retries": 2}, state=j_state, wait_reason=None if video_workers else "角色一致性自动修复等待 50 系显卡上线", idempotency_key=f"ccfix-{sh.id}-{uuid.uuid4().hex[:6]}")
            db.add(fj)
            db.flush()
            db.add(TakeModel(shot_id=sh.id, job_id=fj.id, input_digest=fj.input_digest, params=params, model_lock_ids=fj.model_ids))
            fix_jobs.append(fj.id)
            entry["auto_fix_job_id"] = fj.id
        results.append(entry)

    all_pass = all(r["status"] in {"PASS", "UNOBSERVED"} for r in results)
    emit_event(db, "consistency.checked", {"project_id": proj.id, "engine": engine_name, "passed": all_pass, "auto_fix_jobs": fix_jobs}, project_id=proj.id)
    return {"project_id": proj.id, "engine": engine_name, "status": "PASS" if all_pass else "DRIFT_DETECTED", "threshold": thresh, "shots": results, "auto_fix_jobs": fix_jobs}


def dispatch_character_lora_training(db: Session, char: CharacterBibleModel, steps: int = 500) -> dict[str, Any]:
    if not char.ref_asset_ids:
        raise ValueError("角色尚未绑定参考图素材（ref_asset_ids 为空），无法启动专属 LoRA 训练")
    proj = db.get(ProjectModel, char.project_id) if char.project_id else None
    lora_res = resolve_capability_engine("lora.train", project_settings=proj.settings if proj else None)
    lora_pool = str(lora_res["engine_spec"].get("pool") or "video")
    workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == lora_pool, WorkerModel.health == "online")).all()
    trigger = f"nrlm_char_{char.id[:8]}"
    j_state = "queued" if workers else "WAITING_DEVICE"
    job = JobModel(project_id=char.project_id or "global", kind="lora.train", input_digest=canonical_sha256({"char_id": char.id, "refs": char.ref_asset_ids, "steps": steps, "model": lora_res["model_id"]}), input_assets=list(char.ref_asset_ids), model_ids=lora_res["model_ids"], params={**(lora_res["engine_spec"].get("default_params") or {}), "character_id": char.id, "trigger_word": trigger, "steps": max(100, min(4000, steps)), "engine": str((lora_res["engine_spec"].get("default_params") or {}).get("engine") or "ostris/ai-toolkit"), "engine_spec": lora_res["engine_spec"]}, budget={"gpu_seconds": 1800, "retries": 1}, state=j_state, wait_reason=None if workers else "等待 16GB RTX 50 系显卡节点执行角色专属 LoRA 训练", idempotency_key=f"lora-{char.id}-{uuid.uuid4().hex[:6]}")
    db.add(job)
    db.flush()
    return {"job_id": job.id, "character_id": char.id, "trigger_word": trigger, "state": j_state}


__all__ = ["_load_face_engines", "_sample_bgr_frames", "_extract_face_descriptors", "_score_pair", "run_cross_shot_consistency_check", "dispatch_character_lora_training"]
