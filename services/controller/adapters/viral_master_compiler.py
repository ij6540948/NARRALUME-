"""Thin per-variant multi-track/multi-language master compiler & 4D originality auditor for Hypit SVML runs."""
from __future__ import annotations

import subprocess
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from adapters.asset_vault import AssetVault
from adapters.media_engine import analyze_audio_features, find_ffmpeg_binary, render_timeline_headless, technical_qc
from adapters.originality_audit import check_multimodal_originality, compute_video_multiframe_dhashes
from adapters.studio_config import load_studio_settings
from adapters.timeline_compositor import build_subtitle_text
from narralume_controller.models import (
    AdaptationModel,
    AssetModel,
    BrandKitModel,
    JobModel,
    ProductionPlanModel,
    ProductionRunModel,
    ProjectModel,
    RecipeModel,
    ReferenceModel,
)


def _extract_audio_features_any_container(media_path: Path) -> dict[str, Any] | None:
    ffmpeg = find_ffmpeg_binary("ffmpeg")
    if not ffmpeg:
        return None
    try:
        with tempfile.TemporaryDirectory(prefix="narralume_orig_aud_") as td:
            wav = Path(td) / "master.wav"
            r = subprocess.run([ffmpeg, "-y", "-i", str(media_path), "-vn", "-ac", "1", "-ar", "22050", str(wav)], capture_output=True, timeout=30, check=False)
            if r.returncode == 0 and wav.is_file() and wav.stat().st_size > 100:
                return analyze_audio_features(wav)
    except Exception:
        return None
    return None


def compile_variant_masters_on_complete(db: Session, prun: ProductionRunModel, vault: AssetVault) -> dict[str, Any]:
    """Assemble per-variant multi-track (V1+V2+T1+A1+A2+A3) masters with strict QC & 4D originality audit."""
    plan = db.get(ProductionPlanModel, prun.plan_id)
    manifest = list(((plan.cost_estimate or {}).get("variant_manifest") or [])) if plan else []
    if not manifest:
        return {"masters_rendered": 0}

    ref_texts, ref_beats, ref_dhashes, ref_audio, adapt_logline = [], [], [], None, ""
    if plan:
        adapt = db.scalar(select(AdaptationModel).where(AdaptationModel.workflow_draft_id == plan.workflow_draft_id))
        if adapt and isinstance(adapt.script, dict):
            adapt_logline = str(adapt.script.get("logline") or "")
        rec = db.get(RecipeModel, adapt.recipe_id) if adapt else None
        if rec:
            ref_beats.extend(str(t.get("trait", "")) for t in (rec.traits or []) if isinstance(t, dict) and t.get("trait"))
        for rid in (rec.analysis_revision_ids or []) if rec else []:
            ref = db.get(ReferenceModel, rid)
            if ref and isinstance(ref.analysis_data, dict):
                ref_texts.extend(str(e.get("text", "")) for e in (ref.analysis_data.get("evidence") or []) if isinstance(e, dict) and e.get("kind") != "unknown" and e.get("text"))
                ref_dhashes.extend(ref.analysis_data.get("keyframe_dhashes") or [])
                if not ref_audio and ref.analysis_data.get("audio_features"):
                    ref_audio = ref.analysis_data["audio_features"]

    proj = db.get(ProjectModel, prun.project_id)
    proj_tl = (proj.timeline_data or {}) if proj else {}
    proj_a2_clips = next((list(t.get("clips") or []) for t in (proj_tl.get("tracks") or []) if t.get("id") == "A2"), [])
    proj_a3_clips = next((list(t.get("clips") or []) for t in (proj_tl.get("tracks") or []) if t.get("id") == "A3"), [])
    brand_kit = db.scalar(select(BrandKitModel).where(BrandKitModel.project_id == prun.project_id))

    arts = [a for a in (prun.artifacts or []) if a.get("kind") != "variant_master"]
    findings = list(prun.quality_findings or [])
    masters_rendered = deliverable_count = blocked_count = loc_blocked_count = degraded_count = warn_count = 0
    asset_use_counts: dict[str, int] = {}

    for vm in manifest:
        vid, v_lang = vm["variant_id"], str(vm.get("target_language") or "zh-CN")
        expected_slots = list(vm.get("slots") or [])
        v1_clips, v2_clips, a1_clips, a2_clips, a3_clips, t1_clips = [], [], [], [], [], []
        resolver: dict[str, Path] = {}
        reused_assets, adapted_texts, adapted_beats, total_frames = [], ([adapt_logline] if adapt_logline else []), [], 0

        for idx, slot in enumerate(expected_slots, start=1):
            lip_j = db.get(JobModel, slot["lipsync_job_id"]) if slot.get("lipsync_job_id") else None
            vj = lip_j if (lip_j and lip_j.state == "succeeded" and lip_j.outputs) else (db.get(JobModel, slot["video_job_id"]) if slot.get("video_job_id") else None)
            if not (vj and vj.outputs) and slot.get("source_video_job_id"):
                vj = db.get(JobModel, slot["source_video_job_id"])
            v_aid = vj.outputs[0] if (vj and vj.outputs) else None
            using_lipsync = False
            if v_aid and (asset := db.get(AssetModel, v_aid)) and (p := vault.object_path(asset.sha256)).is_file():
                using_lipsync = bool(
                    (lip_j is not None and vj is lip_j)
                    or (vj is not None and vj.kind == "audio.lip" and vj.state == "succeeded")
                )
                resolver[v_aid] = p
                asset_use_counts[v_aid] = asset_use_counts.get(v_aid, 0) + 1
                if slot.get("shared") or slot.get("reused_from_dedup"):
                    reused_assets.append(v_aid)
                v1_clip: dict[str, Any] = {"id": f"v1-{idx}", "asset_id": v_aid, "label": slot["scene_id"], "timeline_start_frame": slot["timeline_start_frame"], "timeline_duration_frames": slot["timeline_duration_frames"], "source_pts": 0}
                if using_lipsync:
                    v1_clip.update({"lipsync_applied": True, "has_embedded_audio": True})
                v1_clips.append(v1_clip)
                total_frames += int(slot["timeline_duration_frames"] or 0)
            if (not using_lipsync or slot.get("keep_separate_tts")) and slot.get("tts_job_id") and (tj := db.get(JobModel, slot["tts_job_id"])) and tj.outputs:
                a_aid = tj.outputs[0]
                if (a_obj := db.get(AssetModel, a_aid)) and (ap := vault.object_path(a_obj.sha256)).is_file():
                    resolver[a_aid] = ap
                    a1_clips.append({"id": f"a1-{idx}", "kind": "audio.tts", "asset_id": a_aid, "timeline_start_frame": slot["timeline_start_frame"], "timeline_duration_frames": slot["timeline_duration_frames"], "source_pts": 0})
            if slot.get("subtitle_text"):
                sub_txt = str(slot["subtitle_text"])
                src_preserved = str(((slot.get("localization") or {}) if isinstance(slot.get("localization"), dict) else {}).get("source_text_preserved") or "").strip()
                if slot.get("bilingual_subtitles") and src_preserved and src_preserved != sub_txt:
                    sub_txt = f"{sub_txt}\n{src_preserved}"
                adapted_texts.append(sub_txt)
                t1_clips.append({"id": f"t1-{idx}", "text": sub_txt, "timeline_start_frame": slot["timeline_start_frame"], "timeline_duration_frames": slot["timeline_duration_frames"]})
            if slot.get("purpose"):
                adapted_beats.append(str(slot["purpose"]))

        if not v1_clips:
            blocked_count += 1
            arts.append({
                "kind": "variant_master", "variant_id": vid, "language": v_lang, "asset_id": None, "subtitle_asset_id": None,
                "qc_passed": False, "delivery_blocked": True, "delivery_block_reasons": ["MISSING_ALL_VIDEO_SLOTS"],
                "delivery_package": {"variant_id": vid, "language": v_lang, "market": str((vm.get("assignments") or {}).get("market") or ""), "master_url": None, "subtitle_url": None},
                "download_url": None,
            })
            continue

        if brand_kit and brand_kit.logo_asset_id and (la := db.get(AssetModel, brand_kit.logo_asset_id)) and (lp := vault.object_path(la.sha256)).is_file():
            resolver[la.id] = lp
            v2_clips.append({"id": f"brand-{vid}", "asset_id": la.id, "label": brand_kit.name, "timeline_start_frame": 0, "timeline_duration_frames": max(24, total_frames), "source_pts": 0, "pip": "pip_tr", "transform": {"scale": 0.18, "opacity": 0.9}})
        for src_clips, dst_clips in ((proj_a2_clips, a2_clips), (proj_a3_clips, a3_clips)):
            for ac in src_clips:
                aid = str(ac.get("asset_id") or "")
                if aid and (ao := db.get(AssetModel, aid)) and (ap := vault.object_path(ao.sha256)).is_file():
                    resolver[aid] = ap
                    dst_clips.append(ac)

        tl = {
            "id": f"tl-{vid}",
            "fps": {"num": 24, "den": 1},
            "tracks": [
                {"id": "V2", "name": "品牌叠加轨", "kind": "graphic", "order": 0, "muted": False, "clips": v2_clips},
                {"id": "V1", "name": "视频轨", "kind": "video", "order": 1, "muted": False, "clips": v1_clips},
                {"id": "T1", "name": "字幕轨", "kind": "subtitle", "order": 2, "muted": False, "clips": t1_clips},
                {"id": "A1", "name": "对话轨", "kind": "audio", "order": 3, "muted": False, "clips": a1_clips},
                {"id": "A2", "name": "音乐轨", "kind": "audio", "order": 4, "muted": False, "clips": a2_clips},
                {"id": "A3", "name": "音效轨", "kind": "audio", "order": 5, "muted": False, "clips": a3_clips},
            ],
        }
        out_mp4 = vault.exports_dir / f"variant_{prun.id[:6]}_{vid}_{v_lang}.mp4"
        hyp_cfg = load_studio_settings().get("hypit_svml_defaults") or {}
        export_q = str((plan.budget or {}).get("export_quality") or hyp_cfg.get("default_export_quality") or "1080p") if plan else "1080p"
        res = render_timeline_headless(
            tl,
            out_mp4,
            resolver,
            preset=f"{str(vm.get('aspect', '9:16')).replace(':', 'x')}_{export_q}",
            burn_subtitles=bool(t1_clips),
        )
        is_degraded = (res.get("status") == "DEGRADED_PREVIEW") or bool(res.get("degraded"))
        if res.get("status") in {"SUCCEEDED", "DEGRADED_PREVIEW"} and out_mp4.is_file():
            _, fsize, fsha = vault.store_bytes(out_mp4.read_bytes())
            m_asset = AssetModel(project_id=prun.project_id, sha256=fsha, size=fsize, mime="video/mp4", original_name=out_mp4.name, media_info=res.get("probe") or {}, source={"origin": "viral_factory_degraded_preview" if is_degraded else "viral_factory_variant_master", "production_run_id": prun.id, "variant_id": vid, "language": v_lang, "degraded": is_degraded})
            db.add(m_asset)
            db.flush()
            srt_text, sub_cnt = build_subtitle_text(tl, fallback_title=vid, fmt="srt", allow_fallback=False)
            srt_asset: AssetModel | None = None
            if sub_cnt > 0 and srt_text.strip():
                _, srt_sz, srt_sha = vault.store_bytes(srt_text.encode("utf-8"))
                srt_asset = AssetModel(project_id=prun.project_id, sha256=srt_sha, size=srt_sz, mime="text/plain", original_name=f"{vid}_{v_lang}.srt", source={"origin": "variant_subtitle_sidecar", "variant_id": vid, "language": v_lang, "lines": sub_cnt})
                db.add(srt_asset)
                db.flush()

            exp_master_s = round(total_frames / 24.0, 3) if total_frames > 0 else None
            m_qc = technical_qc(out_mp4, expected_duration_s=exp_master_s, strict_frame_tolerance=True)
            for qc in m_qc:
                findings.append({"finding_id": f"qc-{uuid.uuid4().hex[:8]}", "revision_id": str(prun.revision), "artifact_sha256": fsha, "shot_id": vid, "check": qc["check"], "status": qc["status"], "detail": qc["detail"], "evidence_ids": [m_asset.id], "reviewer_kind": "technical", "engine_lock": qc.get("engine_lock")})
            adapted_dhashes = compute_video_multiframe_dhashes(out_mp4, max_frames=5)
            adapted_audio = _extract_audio_features_any_container(out_mp4) if (res.get("probe") or {}).get("audio") else None
            req_dims = ("text_tfidf", "plot_structure", "visual_dhash", "audio_rhythm") if (ref_audio and adapted_audio) else ("text_tfidf", "plot_structure", "visual_dhash")
            orig_audit = check_multimodal_originality(ref_texts, adapted_texts, source_beats=ref_beats, adapted_beats=adapted_beats, source_dhashes=ref_dhashes, adapted_dhashes=adapted_dhashes, source_audio=ref_audio, adapted_audio=adapted_audio, required_dimensions=req_dims)
            qc_ok = bool(m_qc) and any(q.get("status") == "PASS" for q in m_qc) and all(q.get("status") != "FAIL" for q in m_qc)
            if any(q.get("status") == "WARN" for q in m_qc):
                warn_count += 1
            loc_blocked_slots = [s["scene_id"] for s in expected_slots if s.get("tts_blocked_reason") == "LOCALIZATION_HANDOFF_REQUIRED"]
            block_reasons: list[str] = []
            if loc_blocked_slots:
                block_reasons.append(f"LOCALIZATION_HANDOFF_REQUIRED:{','.join(loc_blocked_slots)}")
                loc_blocked_count += 1
            if is_degraded:
                block_reasons.append(f"MLT_DEGRADED_PREVIEW:{res.get('degraded_reason') or 'fallback'}")
                degraded_count += 1
            if len(v1_clips) < len(expected_slots):
                block_reasons.append(f"MISSING_VIDEO_SLOTS:{len(expected_slots) - len(v1_clips)}")
            if orig_audit.get("status") == "WARN_HIGH_OVERLAP":
                block_reasons.append("WARN_HIGH_OVERLAP")
            if not qc_ok:
                block_reasons.append("TECHNICAL_QC_FAILED_OR_EMPTY")
            delivery_blocked = bool(block_reasons)
            if delivery_blocked:
                blocked_count += 1
            else:
                deliverable_count += 1
            master_url = None if delivery_blocked else f"/api/v1/assets/{m_asset.id}/content"
            subtitle_url = None if (delivery_blocked or srt_asset is None) else f"/api/v1/assets/{srt_asset.id}/content"
            arts.append({
                "kind": "variant_master", "variant_id": vid, "language": v_lang, "asset_id": m_asset.id, "subtitle_asset_id": srt_asset.id if srt_asset else None,
                "sha256": fsha, "mime": "video/mp4", "timeline_snapshot": tl, "render_status": res.get("status"), "degraded": is_degraded,
                "tracks_included": {"V1": len(v1_clips), "V2": len(v2_clips), "T1": len(t1_clips), "A1": len(a1_clips), "A2": len(a2_clips), "A3": len(a3_clips)},
                "reused_asset_ids": sorted(set(reused_assets)), "qc_passed": qc_ok, "originality_audit": orig_audit,
                "delivery_blocked": delivery_blocked, "delivery_block_reasons": block_reasons, "preview_url": f"/api/v1/assets/{m_asset.id}/content",
                "delivery_package": {"variant_id": vid, "language": v_lang, "market": str((vm.get("assignments") or {}).get("market") or ""), "master_url": master_url, "subtitle_url": subtitle_url},
                "download_url": master_url,
            })
            masters_rendered += 1

    truly_reused_assets = sum(1 for cnt in asset_use_counts.values() if cnt > 1)
    prun.artifacts, prun.quality_findings = arts, findings
    if plan:
        plan.cost_estimate = {**(plan.cost_estimate or {}), "actual_runtime_reuse": {"expected_variants": len(manifest), "masters_rendered": masters_rendered, "deliverable_count": deliverable_count, "blocked_count": blocked_count, "degraded_count": degraded_count, "unique_video_assets_reused_across_variants": truly_reused_assets, "asset_use_counts": asset_use_counts, "computed_at": datetime.now(timezone.utc).isoformat()}}
    return {"expected_variants": len(manifest), "masters_rendered": masters_rendered, "deliverable_count": deliverable_count, "blocked_count": blocked_count, "localization_blocked_count": loc_blocked_count, "degraded_count": degraded_count, "qc_warn_count": warn_count, "unique_assets_reused": truly_reused_assets}
