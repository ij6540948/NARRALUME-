"""Thin Asset-Reusing Hypit SVML Batch Production dispatcher (zero hardcoded models; delegates master compile)."""
from __future__ import annotations

import os
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from adapters.asset_vault import AssetVault
from adapters.auto_pipeline import _aspect_to_dims, plan_video_generation_frames
from adapters.capability_registry import resolve_capability_engine
from adapters.route_admission import allowed_pools_for_task
from adapters.studio_config import load_studio_settings
from adapters.viral_master_compiler import compile_variant_masters_on_complete
from narralume_controller.config import settings as ctrl_settings
from narralume_controller.helpers import canonical_sha256
from narralume_controller.models import AdaptationModel, AssetModel, BenchmarkRecordModel, CharacterBibleModel, JobModel, ProductionPlanModel, ProductionRunModel, ProjectModel, ReferencePackModel, WorkerModel


def estimate_slot_gpu_seconds(db: Session, *, target_frames: int, width: int, height: int, model_id: str | None = None) -> float:
    """Compute slot GPU generation cost from BenchmarkRecordModel history or calibrated pixel/frame baseline."""
    resolved_id = model_id or resolve_capability_engine("video.generate")["model_id"]
    recs = db.scalars(select(BenchmarkRecordModel).where(BenchmarkRecordModel.model_id == resolved_id)).all()
    if recs:
        avg_s = sum(float(r.duration_s or 0.0) for r in recs) / max(1, len(recs))
        if avg_s > 1.0:
            return round(avg_s * (max(17, target_frames) / 81.0), 2)
    px_scale = max(0.4, (width * height) / float(640 * 384))
    return round(max(6.0, float(target_frames) * 0.76 * px_scale), 2)


def estimate_plan_gpu_cost(db: Session, variants: list[dict[str, Any]], *, aspect: str = "9:16", resolution_mode: str | None = None, model_id: str | None = None) -> dict[str, Any]:
    td = load_studio_settings().get("timeline_defaults") or {}
    res_mode = resolution_mode or str(td.get("default_resolution_mode") or "fast_draft_then_upscale")
    w, h = _aspect_to_dims(aspect, res_mode)
    seen_slots: dict[str, float] = {}
    total_slots = 0
    for v in variants or []:
        v_aspect = str((v.get("assignments") or {}).get("aspect") or v.get("aspect") or aspect)
        vw, vh = _aspect_to_dims(v_aspect, res_mode)
        for b in v.get("slot_bindings") or []:
            total_slots += 1
            sk = f"{b.get('slot_key') or ''}|{v_aspect}"
            if sk not in seen_slots:
                dur_s = max(1.0, float(b.get("estimated_seconds") or 4.0))
                fplan = plan_video_generation_frames(max(24, int(round(dur_s * 24.0))))
                seen_slots[sk] = estimate_slot_gpu_seconds(db, target_frames=fplan["target_frames"], width=vw, height=vh, model_id=model_id)
    unique_slots = len(seen_slots)
    reused_slots = max(0, total_slots - unique_slots)
    return {
        "variant_count": len(variants), "total_scene_slots": total_slots, "unique_video_slots": unique_slots,
        "reused_scene_slots": reused_slots, "reuse_ratio": round(reused_slots / max(1, total_slots), 4),
        "estimated_gpu_seconds": round(sum(seen_slots.values()), 2), "generation_resolution_mode": res_mode,
        "generation_dimensions": [w, h], "cost_basis": "benchmark_calibrated_per_slot_frames_and_resolution",
    }


def dispatch_batch_factory_jobs(db: Session, plan: ProductionPlanModel, run: ProductionRunModel, approval_id: str) -> dict[str, Any]:
    """Deduplicate shared scenes/characters/plates across Hypit SVML variants with full cache keys & hard budget guard."""
    adapt = db.scalar(select(AdaptationModel).where(AdaptationModel.workflow_draft_id == plan.workflow_draft_id))
    base_logline = (adapt.script or {}).get("logline", "") if adapt else ""
    base_aspect = (adapt.brief or {}).get("aspect", "9:16") if adapt else "9:16"
    c_dirs = ((adapt.brief or {}).get("constraint_directives") or {}) if adapt else {}
    dir_lipsync = bool(c_dirs.get("lipsync_required", False))
    dir_bilingual = bool(c_dirs.get("bilingual_subtitles", False))
    td = load_studio_settings().get("timeline_defaults") or {}
    default_res = str(td.get("default_resolution_mode") or "fast_draft_then_upscale")
    res_mode = str((plan.budget or {}).get("generation_resolution_mode") or ((adapt.brief or {}).get("generation_resolution_mode") if adapt else None) or default_res)
    w, h = _aspect_to_dims(base_aspect, res_mode)
    proj = db.get(ProjectModel, plan.project_id)
    proj_settings = proj.settings if proj else None
    char_cond = (CharacterBibleModel.project_id == plan.project_id) | (CharacterBibleModel.series_id == proj.series_id) if (proj and proj.series_id) else (CharacterBibleModel.project_id == plan.project_id)
    chars = db.scalars(select(CharacterBibleModel).where(char_cond)).all()
    char_ctx = "；".join(f"{c.name}({c.appearance},{c.costume})" for c in chars)
    char_refs = list(dict.fromkeys(aid for c in chars for aid in (c.ref_asset_ids or []) if aid))[:4]
    explicit_vid_ids = list((plan.budget or {}).get("model_ids") or [])
    vid_res = resolve_capability_engine("video.generate", override_id=explicit_vid_ids[0] if explicit_vid_ids else None, project_settings=proj_settings)
    tts_res = resolve_capability_engine("audio.tts", project_settings=proj_settings)

    video_pool = str(vid_res["engine_spec"].get("pool") or "video")
    tts_pool = str(tts_res["engine_spec"].get("pool") or "aux_cuda")
    video_pools = list(dict.fromkeys([video_pool, *(allowed_pools_for_task("video.generate") or [])]))
    tts_pools = list(dict.fromkeys([tts_pool, *(allowed_pools_for_task("audio.tts") or [])]))
    video_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool.in_(video_pools), WorkerModel.health == "online")).all()
    aux_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool.in_(tts_pools), WorkerModel.health == "online")).all()

    model_ids = explicit_vid_ids or vid_res["model_ids"]
    hypit_plan_digests = [v.get("hypit_plan_graph") or (v.get("hypit_validation") or {}).get("hypit_plan_graph") for v in (plan.variants or []) if isinstance(v, dict)]
    hypit_planned_count = sum(1 for g in hypit_plan_digests if isinstance(g, dict) and g.get("ok"))
    workflow_sha = canonical_sha256({"plan_workflow_draft": plan.workflow_draft_id, "svml_version": "@hypit/markup@1", "hypit_plan_needs": [g.get("needs") for g in hypit_plan_digests if isinstance(g, dict)]})
    max_budget_s = float((plan.budget or {}).get("max_generation_seconds") or 0.0)
    enforce_budget = bool((plan.budget or {}).get("enforce_hard_budget", True)) and max_budget_s > 0.0

    cost_check = estimate_plan_gpu_cost(db, list(plan.variants or []), aspect=base_aspect, resolution_mode=res_mode, model_id=model_ids[0])
    if enforce_budget and cost_check["estimated_gpu_seconds"] > max_budget_s:
        raise ValueError(f"BUDGET_EXCEEDED: 预计消耗 {cost_check['estimated_gpu_seconds']} GPU秒 超过硬预算上限 {max_budget_s} GPU秒（共 {cost_check['unique_video_slots']} 个独立镜头）")

    engine_spec_sha = canonical_sha256(vid_res["engine_spec"])
    policy_version = str((plan.budget or {}).get("policy_version") or "v1")
    data_root = Path(os.environ["NARRALUME_DATA_DIR"]) if os.environ.get("NARRALUME_DATA_DIR") else ctrl_settings.resolved_data_dir()
    vault = AssetVault(data_root / "vault")

    def _has_decodable_cached_assets(asset_ids: list[str]) -> bool:
        return bool(asset_ids) and all((a := db.get(AssetModel, aid)) and a.sha256 and (p := vault.object_path(a.sha256)).is_file() and p.stat().st_size > 0 for aid in asset_ids)

    slot_job_map: dict[str, str] = {}
    all_job_ids, variant_manifest, artifact_reuse_ledger = [], [], []
    unique_video_jobs, cache_hit_jobs, total_scene_slots, blocked_tts_handoff_slots, accumulated_gpu_s = 0, 0, 0, 0, 0.0

    for v in plan.variants or []:
        vid, assigns = str(v.get("variant_id")), (v.get("assignments") or {})
        target_lang = str(v.get("target_language") or assigns.get("language") or "zh-CN")
        v_aspect = str(assigns.get("aspect") or v.get("aspect") or base_aspect)
        vw, vh = _aspect_to_dims(v_aspect, res_mode)
        v_graph = v.get("hypit_plan_graph") or (v.get("hypit_validation") or {}).get("hypit_plan_graph")
        needs_by_output = {str(n.get("output") or ""): n for n in ((v_graph or {}).get("needs") or []) if isinstance(n, dict)}
        bindings = v.get("slot_bindings") or [{"scene_id": "sc-01", "slot_key": f"override:{vid}:sc-01", "shared": False, "purpose": base_logline or "短剧原创变体", "dialogue": "", "estimated_seconds": 4.0, "language": target_lang}]
        v_slots, cursor_frame = [], 0

        for b in bindings:
            total_scene_slots += 1
            slot_key = str(b["slot_key"])
            hypit_out = str(b.get("hypit_target_output") or "")
            hypit_need = needs_by_output.get(hypit_out) or {}
            dur_s = max(1.0, float(b.get("estimated_seconds") or 4.0))
            dur_frames = max(24, int(round(dur_s * 24.0)))
            fplan = plan_video_generation_frames(dur_frames)

            slot_seed = int(int(canonical_sha256({"plan": plan.id, "slot": slot_key, "aspect": v_aspect})[:8], 16) % 2_000_000_000)
            scene_bound_assets = [str(x) for x in (b.get("bound_ref_asset_ids") or []) if x]
            pack_bound_assets = [str(x) for pid in (b.get("bound_ref_pack_ids") or []) if (pk := db.get(ReferencePackModel, str(pid))) for x in (pk.ref_asset_ids or []) if x]
            slot_refs = list(dict.fromkeys([*scene_bound_assets, *pack_bound_assets, *char_refs]))[:6]
            merged_ref_hashes = sorted(a.sha256 for aid in slot_refs if (a := db.get(AssetModel, aid)) is not None and a.sha256)
            is_hook_slot = (not b.get("shared")) and (b == bindings[0] or str(b.get("scene_id") or "") == "sc-01")
            is_end_slot = (not b.get("shared")) and len(bindings) > 1 and (b == bindings[-1])
            if b.get("shared"):
                slot_assigns: dict[str, Any] = {}
            elif is_hook_slot:
                slot_assigns = {k: val for k, val in assigns.items() if k not in {"language", "market", "ending"}}
            elif is_end_slot:
                slot_assigns = {k: val for k, val in assigns.items() if k not in {"language", "market", "hook"}}
            else:
                slot_assigns = {k: val for k, val in assigns.items() if k not in {"language", "market"}}
            prompt_text = (
                f"{base_logline or '短剧原创变体'} | 场次 {b['scene_id']}: {b.get('visual_prompt') or b.get('purpose', '')}"
                + (f" | 变体因子：{', '.join(f'{k}={val}' for k, val in sorted(slot_assigns.items()))}" if slot_assigns else " | 多变体共享中段场景")
                + (f" | 角色一致：{char_ctx}" if char_ctx else "")
            )
            slot_wf_sha = canonical_sha256({"engine_spec_sha": engine_spec_sha, "svml_version": "@hypit/markup@1", "hypit_op": hypit_need.get("operation"), "policy_version": policy_version})
            digest = canonical_sha256({"project_id": plan.project_id, "slot_key": slot_key, "aspect": v_aspect, "prompt": prompt_text, "purpose": str(b.get("purpose") or ""), "assigns": slot_assigns, "model_ids": model_ids, "workflow_sha": slot_wf_sha, "source_asset_hashes": merged_ref_hashes, "resolution_mode": res_mode, "w": vw, "h": vh, "target_frames": fplan["target_frames"], "gen_fps": fplan["gen_fps"]})
            cached_assets: list[str] = []
            reused_from_job_id: str | None = None
            slot_cache_key = f"{slot_key}|{v_aspect}"

            if slot_cache_key in slot_job_map:
                v_job_id, reused_flag, reuse_status, reused_from_job_id = slot_job_map[slot_cache_key], True, "REUSED_IN_BATCH", slot_job_map[slot_cache_key]
            else:
                reused_flag = False
                prev = db.scalar(select(JobModel).where(JobModel.project_id == plan.project_id, JobModel.input_digest == digest, JobModel.state == "succeeded"))
                if prev and prev.outputs and _has_decodable_cached_assets(list(prev.outputs or [])):
                    v_job_id, reused_flag, reuse_status, reused_from_job_id, cached_assets = prev.id, True, "CACHE_HIT_PRIOR_RUN", prev.id, list(prev.outputs or [])
                    cache_hit_jobs += 1
                else:
                    reuse_status = "GENERATED"
                    slot_gpu_s = estimate_slot_gpu_seconds(db, target_frames=fplan["target_frames"], width=vw, height=vh, model_id=model_ids[0])
                    accumulated_gpu_s = round(accumulated_gpu_s + slot_gpu_s, 2)
                    vj = JobModel(
                        project_id=plan.project_id, kind="video.generate", input_digest=digest, input_assets=slot_refs, seed=slot_seed,
                        params={**(vid_res["engine_spec"].get("default_params") or {}), "production_run_id": run.id, "slot_key": slot_key, "scene_id": b["scene_id"], "hypit_target_output": hypit_out or None, "hypit_need_id": hypit_need.get("id"), "shared_across_variants": bool(b.get("shared")), "variant_id": "SHARED" if b.get("shared") else vid, "aspect": v_aspect, "prompt": prompt_text, "width": vw, "height": vh, "generation_resolution_mode": res_mode, "post_upscale_recommended": res_mode == "fast_draft_then_upscale", "frames": fplan["frames"], "target_frames": fplan["target_frames"], "extend_segments": fplan["extend_segments"], "fps": fplan["gen_fps"], "target_duration_seconds": fplan["target_duration_seconds"], "estimated_gpu_seconds": slot_gpu_s, "character_ref": bool(slot_refs), "workflow_sha": workflow_sha, "approval_id": approval_id, "engine_spec": vid_res["engine_spec"]},
                        model_ids=model_ids, budget=plan.budget, state="queued" if video_workers else "WAITING_DEVICE",
                        wait_reason=None if video_workers else f"等待 {video_pool} 视频算力机上线执行共享/变体镜头",
                        idempotency_key=f"prod-{run.id[:8]}-{canonical_sha256(slot_cache_key)[:10]}",
                    )
                    db.add(vj)
                    db.flush()
                    v_job_id = vj.id
                    all_job_ids.append(v_job_id)
                    unique_video_jobs += 1
                slot_job_map[slot_cache_key] = v_job_id

            artifact_reuse_ledger.append({
                "variant_id": vid, "scene_id": b["scene_id"], "slot_key": slot_key, "hypit_target_output": hypit_out or None,
                "hypit_need_id": hypit_need.get("id"), "hypit_operation": hypit_need.get("operation"),
                "reuse_status": reuse_status, "video_job_id": v_job_id, "reused_from_job_id": reused_from_job_id,
                "cached_output_asset_ids": cached_assets, "input_digest": digest, "workflow_sha": workflow_sha,
            })

            # STRICT MULTILINGUAL PRODUCTION GATE: NEVER feed unlocalized source-language dialogue into target-language TTS or subtitle burn-in!
            tts_job_id: str | None = None
            tts_blocked_reason: str | None = None
            loc_meta = b.get("localization") if isinstance(b.get("localization"), dict) else {}
            loc_status = str(loc_meta.get("localization_status") or "")
            unlocalized_blocked = (loc_status == "NEEDS_LOCALIZATION_HANDOFF") or (bool(loc_meta.get("needs_native_review")) and not bool(loc_meta.get("localized")))
            dlg, lang = str(b.get("dialogue") or "").strip(), str(b.get("language") or target_lang)
            if dlg and unlocalized_blocked:
                tts_blocked_reason = "LOCALIZATION_HANDOFF_REQUIRED"
                blocked_tts_handoff_slots += 1
            elif dlg and (aux_workers or bool((plan.budget or {}).get("require_aux_audio", False))):
                tts_key = f"tts:{slot_key}:{lang}:{canonical_sha256(dlg)[:8]}"
                if tts_key in slot_job_map:
                    tts_job_id = slot_job_map[tts_key]
                else:
                    tj = JobModel(
                        project_id=plan.project_id, kind="audio.tts",
                        input_digest=canonical_sha256({"tts": dlg, "lang": lang, "slot_key": slot_key, "workflow_sha": workflow_sha, "model": tts_res["model_id"]}),
                        model_ids=tts_res["model_ids"],
                        params={**(tts_res["engine_spec"].get("default_params") or {}), "production_run_id": run.id, "variant_id": vid, "slot_key": slot_key, "scene_id": b["scene_id"], "text": dlg, "language": lang, "lipsync_required": bool(b.get("lipsync_required", dir_lipsync)), "timeline_start_frame": cursor_frame, "target_duration_frames": dur_frames, "track_id": "A1", "engine_spec": tts_res["engine_spec"]},
                        budget={"retries": 2}, state="queued" if aux_workers else "WAITING_DEVICE",
                        wait_reason=None if aux_workers else f"等待 {tts_pool} 辅助机执行多语种本土化配音",
                        idempotency_key=f"prod-tts-{run.id[:8]}-{canonical_sha256(tts_key)[:10]}",
                    )
                    db.add(tj)
                    db.flush()
                    tts_job_id = tj.id
                    all_job_ids.append(tts_job_id)
                    slot_job_map[tts_key] = tts_job_id

            safe_subtitle = None if unlocalized_blocked else (dlg or b.get("purpose", ""))
            v_slots.append({"scene_id": b["scene_id"], "slot_key": slot_key, "hypit_target_output": hypit_out or None, "hypit_need_id": hypit_need.get("id"), "shared": bool(b.get("shared")), "reused_from_dedup": reused_flag, "reuse_status": reuse_status, "video_job_id": v_job_id, "tts_job_id": tts_job_id, "tts_blocked_reason": tts_blocked_reason, "lipsync_required": bool(b.get("lipsync_required", dir_lipsync)), "bilingual_subtitles": dir_bilingual, "timeline_start_frame": cursor_frame, "timeline_duration_frames": dur_frames, "purpose": str(b.get("purpose") or ""), "subtitle_text": safe_subtitle, "localization": loc_meta, "language": lang})
            cursor_frame += dur_frames

        variant_manifest.append({"variant_id": vid, "assignments": assigns, "target_language": target_lang, "aspect": v_aspect, "hypit_plan_graph": v_graph, "slots": v_slots})

    reused_slots = max(0, total_scene_slots - unique_video_jobs)
    metrics = {
        "total_scene_slots": total_scene_slots, "unique_video_jobs_dispatched": unique_video_jobs, "cache_hit_jobs": cache_hit_jobs,
        "reused_scene_slots": reused_slots, "measured_reuse_ratio": round(reused_slots / max(1, total_scene_slots), 4),
        "estimated_gpu_seconds": accumulated_gpu_s, "budget_cap_seconds": max_budget_s if enforce_budget else None,
        "generation_resolution_mode": res_mode, "generation_dimensions": [w, h], "shared_character_assets": len(char_refs),
        "variant_count": len(variant_manifest), "languages": sorted({vm["target_language"] for vm in variant_manifest}),
        "hypit_planned_variants": hypit_planned_count, "blocked_tts_handoff_slots": blocked_tts_handoff_slots, "tts_localization_gate_enforced": True,
    }
    plan.cost_estimate = {**(plan.cost_estimate or {}), "measured_dispatch_reuse": metrics, "variant_manifest": variant_manifest, "artifact_reuse_ledger": artifact_reuse_ledger}
    run.job_ids = all_job_ids
    return {"job_ids": all_job_ids, "measured_reuse": metrics, "variant_manifest": variant_manifest, "artifact_reuse_ledger": artifact_reuse_ledger}


def maybe_chain_production_lipsync(db: Session, prun: ProductionRunModel, job: JobModel) -> bool:
    """When both video & localized TTS finish for a lipsync-required slot, chain real audio.lip into V1."""
    if job.kind not in {"video.generate", "enhance.video", "video.retake", "audio.tts"} or job.state != "succeeded" or not job.outputs:
        return False
    plan = db.get(ProductionPlanModel, prun.plan_id)
    if not plan or not isinstance(plan.cost_estimate, dict):
        return False
    manifest = [dict(vm) for vm in (plan.cost_estimate.get("variant_manifest") or [])]
    if not manifest:
        return False
    proj = db.get(ProjectModel, prun.project_id)
    lip_res = resolve_capability_engine("audio.lip", project_settings=(proj.settings if proj else None))
    lip_spec = lip_res["engine_spec"]
    lip_pool = str(lip_spec.get("pool") or "aux_cuda")
    lip_pools = list(dict.fromkeys([lip_pool, *(allowed_pools_for_task("audio.lip") or []), "aux_cuda"]))
    workers = db.scalars(select(WorkerModel).where(WorkerModel.pool.in_(lip_pools), WorkerModel.health == "online")).all()
    if not workers and not bool((plan.budget or {}).get("require_aux_lipsync", False)):
        return False
    dispatched = False
    new_job_ids = list(prun.job_ids or [])
    for vm in manifest:
        slots = [dict(s) for s in (vm.get("slots") or [])]
        for slot in slots:
            if not slot.get("lipsync_required") or slot.get("lipsync_job_id") or not slot.get("video_job_id") or not slot.get("tts_job_id"):
                continue
            vj, aj = db.get(JobModel, slot["video_job_id"]), db.get(JobModel, slot["tts_job_id"])
            if not (vj and aj and vj.state == "succeeded" and aj.state == "succeeded" and vj.outputs and aj.outputs):
                continue
            lip_key = f"{vm['variant_id']}:{slot.get('slot_key')}"
            lip_job = JobModel(
                project_id=prun.project_id, kind="audio.lip",
                input_digest=canonical_sha256({"prod_lip": prun.id, "v": vj.outputs[0], "a": aj.outputs[0], "model": lip_res["model_id"]}),
                input_assets=[vj.outputs[0], aj.outputs[0]], model_ids=lip_res["model_ids"],
                params={**(lip_spec.get("default_params") or {}), "production_run_id": prun.id, "variant_id": vm["variant_id"], "slot_key": slot.get("slot_key"), "scene_id": slot.get("scene_id"), "source_video_job_id": vj.id, "source_audio_job_id": aj.id, "engine_spec": lip_spec},
                budget={"retries": 2}, state="queued" if workers else "WAITING_DEVICE",
                wait_reason=None if workers else f"等待 {lip_pool} 辅助机执行爆款口型同步",
                idempotency_key=f"prod-lip-{prun.id[:8]}-{canonical_sha256(lip_key)[:10]}",
            )
            db.add(lip_job)
            db.flush()
            slot["source_video_job_id"], slot["lipsync_job_id"], slot["video_job_id"] = vj.id, lip_job.id, lip_job.id
            new_job_ids.append(lip_job.id)
            dispatched = True
        vm["slots"] = slots
    if dispatched:
        plan.cost_estimate = {**plan.cost_estimate, "variant_manifest": manifest}
        prun.job_ids = new_job_ids
        prun.state = "RUNNING"
    return dispatched


__all__ = ["estimate_slot_gpu_seconds", "estimate_plan_gpu_cost", "dispatch_batch_factory_jobs", "maybe_chain_production_lipsync", "compile_variant_masters_on_complete"]
