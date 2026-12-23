"""True Asset-Reusing SVML Batch Production Factory executor & per-variant master compiler (X06)."""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from adapters.asset_vault import AssetVault
from adapters.auto_pipeline import plan_video_generation_frames
from adapters.media_engine import render_timeline_headless, technical_qc
from adapters.viral_adapt_svml import check_multimodal_originality, compute_image_dhash
from narralume_controller.helpers import canonical_sha256
from narralume_controller.models import (
    AdaptationModel,
    AssetModel,
    CharacterBibleModel,
    JobModel,
    ProductionPlanModel,
    ProductionRunModel,
    RecipeModel,
    ReferenceModel,
    WorkerModel,
)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def dispatch_batch_factory_jobs(
    db: Session,
    plan: ProductionPlanModel,
    run: ProductionRunModel,
    approval_id: str,
) -> dict[str, Any]:
    """Deduplicate shared scenes/characters/plates across SVML variants into ONE unique GPU job per digest."""
    adapt = db.scalar(select(AdaptationModel).where(AdaptationModel.workflow_draft_id == plan.workflow_draft_id))
    base_logline = (adapt.script or {}).get("logline", "") if adapt else ""
    base_aspect = (adapt.brief or {}).get("aspect", "9:16") if adapt else "9:16"
    w, h = (480, 832) if base_aspect == "9:16" else ((640, 640) if base_aspect == "1:1" else (832, 480))
    chars = db.scalars(select(CharacterBibleModel).where(CharacterBibleModel.project_id == plan.project_id)).all()
    char_ctx = "；".join(f"{c.name}({c.appearance},{c.costume})" for c in chars)
    char_refs = [aid for c in chars for aid in (c.ref_asset_ids or [])][:4]

    video_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
    aux_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "aux_cuda", WorkerModel.health == "online")).all()

    slot_job_map: dict[str, str] = {}
    all_job_ids: list[str] = []
    unique_video_jobs = 0
    total_scene_slots = 0
    variant_manifest: list[dict[str, Any]] = []

    for v in plan.variants or []:
        vid = str(v.get("variant_id"))
        assigns = v.get("assignments") or {}
        bindings = v.get("slot_bindings") or [
            {"scene_id": "sc-01", "slot_key": f"override:{vid}:sc-01", "shared": False, "purpose": base_logline or "短剧原创变体", "dialogue": "", "estimated_seconds": 4.0, "language": assigns.get("language", "zh-CN")}
        ]
        v_slots: list[dict[str, Any]] = []
        cursor_frame = 0

        for b in bindings:
            total_scene_slots += 1
            slot_key = str(b["slot_key"])
            dur_s = max(1.0, float(b.get("estimated_seconds") or 4.0))
            dur_frames = max(24, int(round(dur_s * 24.0)))
            fplan = plan_video_generation_frames(dur_frames)

            if slot_key in slot_job_map:
                v_job_id = slot_job_map[slot_key]
                reused_flag = True
            else:
                reused_flag = False
                prompt_text = (
                    f"{base_logline or '短剧原创变体'} | 场次 {b['scene_id']}: {b.get('purpose', '')}"
                    + (f" | 变体因子：{', '.join(f'{k}={val}' for k, val in assigns.items())}" if not b.get("shared") else " | 多变体共享中段场景")
                    + (f" | 角色一致：{char_ctx}" if char_ctx else "")
                )
                digest = canonical_sha256({"plan_id": plan.id, "slot_key": slot_key, "w": w, "h": h, "target_frames": fplan["target_frames"]})
                prev = db.scalar(select(JobModel).where(JobModel.project_id == plan.project_id, JobModel.input_digest == digest, JobModel.state == "succeeded"))
                if prev and prev.outputs:
                    v_job_id = prev.id
                    reused_flag = True
                else:
                    j_state = "queued" if video_workers else "WAITING_DEVICE"
                    vj = JobModel(
                        project_id=plan.project_id,
                        kind="video.generate",
                        input_digest=digest,
                        input_assets=list(char_refs),
                        params={
                            "production_run_id": run.id,
                            "slot_key": slot_key,
                            "scene_id": b["scene_id"],
                            "shared_across_variants": bool(b.get("shared")),
                            "variant_id": "SHARED" if b.get("shared") else vid,
                            "prompt": prompt_text,
                            "width": w,
                            "height": h,
                            "frames": fplan["frames"],
                            "target_frames": fplan["target_frames"],
                            "extend_segments": fplan["extend_segments"],
                            "fps": fplan["gen_fps"],
                            "target_duration_seconds": fplan["target_duration_seconds"],
                            "approval_id": approval_id,
                        },
                        model_ids=["wan-2.2-14b-nvfp4-lightx2v"],
                        budget=plan.budget,
                        state=j_state,
                        wait_reason=None if video_workers else "等待 6×16GB RTX 50 系算力机上线执行共享/变体镜头",
                        idempotency_key=f"prod-{run.id[:8]}-{canonical_sha256(slot_key)[:10]}",
                    )
                    db.add(vj)
                    db.flush()
                    v_job_id = vj.id
                    all_job_ids.append(v_job_id)
                    unique_video_jobs += 1
                slot_job_map[slot_key] = v_job_id

            tts_job_id: str | None = None
            dlg = str(b.get("dialogue") or "").strip()
            lang = str(b.get("language") or assigns.get("language") or "zh-CN")
            if dlg and aux_workers:
                tts_key = f"tts:{slot_key}:{lang}"
                if tts_key in slot_job_map:
                    tts_job_id = slot_job_map[tts_key]
                else:
                    tj = JobModel(
                        project_id=plan.project_id,
                        kind="audio.tts",
                        input_digest=canonical_sha256({"tts": dlg, "lang": lang, "slot_key": slot_key}),
                        model_ids=["qwen3-tts-0.6b"],
                        params={"production_run_id": run.id, "variant_id": vid, "slot_key": slot_key, "text": dlg, "language": lang, "timeline_start_frame": cursor_frame, "target_duration_frames": dur_frames, "track_id": "A1"},
                        budget={"retries": 2},
                        state="queued",
                        idempotency_key=f"prod-tts-{run.id[:8]}-{canonical_sha256(tts_key)[:10]}",
                    )
                    db.add(tj)
                    db.flush()
                    tts_job_id = tj.id
                    all_job_ids.append(tts_job_id)
                    slot_job_map[tts_key] = tts_job_id

            v_slots.append({"scene_id": b["scene_id"], "slot_key": slot_key, "shared": bool(b.get("shared")), "reused_from_dedup": reused_flag, "video_job_id": v_job_id, "tts_job_id": tts_job_id, "timeline_start_frame": cursor_frame, "timeline_duration_frames": dur_frames, "subtitle_text": dlg or b.get("purpose", ""), "language": lang})
            cursor_frame += dur_frames

        variant_manifest.append({"variant_id": vid, "assignments": assigns, "aspect": base_aspect, "slots": v_slots})

    reused_slots = max(0, total_scene_slots - unique_video_jobs)
    measured_ratio = round(reused_slots / max(1, total_scene_slots), 4)
    metrics = {
        "total_scene_slots": total_scene_slots,
        "unique_video_jobs_dispatched": unique_video_jobs,
        "reused_scene_slots": reused_slots,
        "measured_reuse_ratio": measured_ratio,
        "shared_character_assets": len(char_refs),
        "variant_count": len(variant_manifest),
    }
    plan.cost_estimate = {**(plan.cost_estimate or {}), "measured_dispatch_reuse": metrics, "variant_manifest": variant_manifest}
    run.job_ids = all_job_ids
    return {"job_ids": all_job_ids, "measured_reuse": metrics, "variant_manifest": variant_manifest}


def compile_variant_masters_on_complete(db: Session, prun: ProductionRunModel, vault: AssetVault) -> dict[str, Any]:
    """When all deduplicated shot jobs finish, assemble & render REAL per-variant master MP4s with QC."""
    plan = db.get(ProductionPlanModel, prun.plan_id)
    manifest = list(((plan.cost_estimate or {}).get("variant_manifest") or [])) if plan else []
    if not manifest:
        return {"masters_rendered": 0}

    # Collect reference dHashes & audio for real multimodal originality check
    ref_dhashes: list[str] = []
    ref_audio: dict[str, Any] | None = None
    if plan:
        adapt = db.scalar(select(AdaptationModel).where(AdaptationModel.workflow_draft_id == plan.workflow_draft_id))
        rec = db.get(RecipeModel, adapt.recipe_id) if adapt else None
        for rid in (rec.analysis_revision_ids or []) if rec else []:
            ref = db.get(ReferenceModel, rid)
            if ref and isinstance(ref.analysis_data, dict):
                ref_dhashes.extend(ref.analysis_data.get("keyframe_dhashes") or [])
                if not ref_audio and ref.analysis_data.get("audio_features"):
                    ref_audio = ref.analysis_data["audio_features"]

    arts = [a for a in (prun.artifacts or []) if a.get("kind") != "variant_master"]
    findings = list(prun.quality_findings or [])
    masters_rendered = 0
    asset_use_counts: dict[str, int] = {}

    for vm in manifest:
        vid = vm["variant_id"]
        v1_clips, a1_clips, t1_clips = [], [], []
        resolver = {}
        reused_assets: list[str] = []
        for idx, slot in enumerate(vm.get("slots") or [], start=1):
            vj = db.get(JobModel, slot["video_job_id"])
            v_aid = vj.outputs[0] if (vj and vj.outputs) else None
            if v_aid:
                asset = db.get(AssetModel, v_aid)
                if asset and (p := vault.object_path(asset.sha256)).is_file():
                    resolver[v_aid] = p
                    asset_use_counts[v_aid] = asset_use_counts.get(v_aid, 0) + 1
                    if slot.get("shared") or slot.get("reused_from_dedup"):
                        reused_assets.append(v_aid)
                    v1_clips.append({"id": f"v1-{idx}", "asset_id": v_aid, "label": slot["scene_id"], "timeline_start_frame": slot["timeline_start_frame"], "timeline_duration_frames": slot["timeline_duration_frames"], "source_pts": 0})
            if slot.get("tts_job_id"):
                tj = db.get(JobModel, slot["tts_job_id"])
                a_aid = tj.outputs[0] if (tj and tj.outputs) else None
                if a_aid:
                    a_obj = db.get(AssetModel, a_aid)
                    if a_obj and (ap := vault.object_path(a_obj.sha256)).is_file():
                        resolver[a_aid] = ap
                        a1_clips.append({"id": f"a1-{idx}", "kind": "audio.tts", "asset_id": a_aid, "timeline_start_frame": slot["timeline_start_frame"], "timeline_duration_frames": slot["timeline_duration_frames"], "source_pts": 0})
            if slot.get("subtitle_text"):
                t1_clips.append({"id": f"t1-{idx}", "text": slot["subtitle_text"], "timeline_start_frame": slot["timeline_start_frame"], "timeline_duration_frames": slot["timeline_duration_frames"]})

        if not v1_clips:
            continue
        tl = {
            "id": f"tl-{vid}",
            "fps": {"num": 24, "den": 1},
            "tracks": [
                {"id": "V1", "name": "视频轨", "kind": "video", "order": 1, "muted": False, "clips": v1_clips},
                {"id": "T1", "name": "字幕轨", "kind": "subtitle", "order": 2, "muted": False, "clips": t1_clips},
                {"id": "A1", "name": "对话轨", "kind": "audio", "order": 3, "muted": False, "clips": a1_clips},
            ],
        }
        preset = f"{str(vm.get('aspect', '9:16')).replace(':', 'x')}_720p"
        out_mp4 = vault.exports_dir / f"variant_{prun.id[:6]}_{vid}.mp4"
        res = render_timeline_headless(tl, out_mp4, resolver, preset=preset)
        if res.get("status") == "SUCCEEDED" and out_mp4.is_file():
            _, fsize, fsha = vault.store_bytes(out_mp4.read_bytes())
            m_asset = AssetModel(project_id=prun.project_id, sha256=fsha, size=fsize, mime="video/mp4", original_name=out_mp4.name, media_info=res.get("probe") or {}, source={"origin": "viral_factory_variant_master", "production_run_id": prun.id, "variant_id": vid})
            db.add(m_asset)
            db.flush()
            m_qc = technical_qc(out_mp4)
            qc_ok = all(q.get("status") != "FAIL" for q in m_qc)
            for qc in m_qc:
                findings.append({"finding_id": f"qc-{uuid.uuid4().hex[:8]}", "revision_id": str(prun.revision), "artifact_sha256": fsha, "shot_id": vid, "check": qc["check"], "status": qc["status"], "detail": qc["detail"], "evidence_ids": [m_asset.id], "reviewer_kind": "technical", "engine_lock": qc.get("engine_lock")})
            orig_audit = check_multimodal_originality([], [], source_dhashes=ref_dhashes, adapted_dhashes=[d for p in resolver.values() if (d := compute_image_dhash(p))], source_audio=ref_audio)
            arts.append({
                "kind": "variant_master",
                "variant_id": vid,
                "asset_id": m_asset.id,
                "sha256": fsha,
                "mime": "video/mp4",
                "reused_asset_ids": sorted(set(reused_assets)),
                "qc_passed": qc_ok,
                "originality_audit": orig_audit,
                "download_url": f"/api/v1/assets/{m_asset.id}/content",
            })
            masters_rendered += 1

    truly_reused_assets = sum(1 for cnt in asset_use_counts.values() if cnt > 1)
    prun.artifacts = arts
    prun.quality_findings = findings
    if plan:
        plan.cost_estimate = {**(plan.cost_estimate or {}), "actual_runtime_reuse": {"masters_rendered": masters_rendered, "unique_video_assets_reused_across_variants": truly_reused_assets, "asset_use_counts": asset_use_counts, "computed_at": _now_iso()}}
    return {"masters_rendered": masters_rendered, "unique_assets_reused": truly_reused_assets}
