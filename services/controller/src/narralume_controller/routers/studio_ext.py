"""C2-A Studio Extensions Router: preview, one-click, roles/methods, batch reshoot, avatar consent, multi-char check & AI boundary tools."""
from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, datetime
from typing import Annotated, Any

from adapters import agent_tools
from adapters.orchestrator_bridge import OrchestratorUnavailable
from adapters.route_admission import allowed_pools_for_task
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import desc, select
from sqlalchemy.orm import Session
from temporalio.service import RPCError

from .. import production, quality, quant_policy, storage_gc, studio_ops, toolbox
from .. import studio_schemas as sch
from ..config import settings
from ..db import get_db
from ..helpers import emit_event, load_config, record_revision, save_preference
from ..models import AssetModel, CastModel, EventLogModel, JobModel, ProjectModel, ReferenceModel, ShotModel, TakeModel, WorkerModel
from .core_v1 import _serialize_job, _serialize_project, _serialize_run

router = APIRouter(prefix="/api/v1", tags=["studio-ext"])
DbSession = Annotated[Session, Depends(get_db)]


@router.get("/jobs/{job_id}/preview")
def get_job_preview(job_id: str, db: DbSession):
    """Non-blocking compatible preview endpoint for generation jobs (A18-06)."""
    if (job := db.get(JobModel, job_id)) is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "任务不存在"})
    return studio_ops.build_job_preview(db, job)


@router.post("/projects/one-click")
async def one_click_project(req: sch.OneClickReq, db: DbSession):
    """One-sentence / drop-assets project creation with step-by-step setup wizard (补01 / 做025)."""
    limits = studio_ops.studio_limits()
    max_dur, max_refs = int(limits.get("max_duration_seconds") or 36000), int(limits.get("max_reference_assets") or 500)
    if req.duration_seconds and req.duration_seconds > max_dur:
        raise HTTPException(status_code=422, detail={"code": "duration_exceeds_limit", "message": f"时长超过配置上限 {max_dur} 秒"})
    if len(req.asset_ids) > max_refs:
        raise HTTPException(status_code=422, detail={"code": "too_many_assets", "message": f"参考素材数量超过上限 {max_refs}"})
    linked = list(dict.fromkeys(req.asset_ids))
    if any(db.get(AssetModel, aid) is None for aid in linked):
        raise HTTPException(status_code=404, detail={"code": "asset_not_found", "message": "传入的参考素材不存在"})
    defaults = load_config("platform.json")["project_defaults"]
    derived_title = (req.title or "").strip() or next((ln.strip() for ln in req.idea.splitlines() if ln.strip()), req.idea.strip())[:36]
    refs = list(dict.fromkeys(req.reference_ids))
    setup = {
        "goal": req.goal.strip(), "production_type": req.production_type or defaults["production_type"],
        "style_skill": req.style_skill or "", "duration_seconds": req.duration_seconds or defaults["duration_seconds"],
        "aspect": req.aspect or defaults["aspect"], "budget_cap": req.budget_cap,
        "confirm_storyboard_before_generate": req.confirm_storyboard_before_generate, "asset_ids": linked,
        **({"scope": req.scope} if req.scope else {}),
        **({"source": req.source} if req.source else {}),
        **({"strategy": req.strategy} if req.strategy else {}),
        **({"recipe_id": req.recipe_id} if req.recipe_id else {}),
        **({"reference_ids": refs} if refs else {}),
    }
    proj = production.create_project(db, title=derived_title, prompt=req.idea, active_mode="auto", settings={
        "aspect": setup["aspect"], "duration_seconds": setup["duration_seconds"], "production_type": setup["production_type"],
        "style_skill": setup["style_skill"], "confirm_storyboard_before_generate": req.confirm_storyboard_before_generate,
        "linked_assets": linked, "production_setup": setup,
        **({"reference_ids": refs} if refs else {}),
        **({"budget_cap": req.budget_cap} if req.budget_cap is not None else {}),
    })
    run = production.open_run(db, proj, inputs={"mode": "auto", "idea": req.idea, "asset_ids": linked, "setup": setup}, budget={"budget_cap": req.budget_cap} if req.budget_cap is not None else {})
    emit_event(db, "project.one_click.created", {"project_id": proj.id, "run_id": run.id, "linked_assets": linked, "setup": setup}, project_id=proj.id)
    db.commit()
    try:
        await production.launch_run(db, run)
    except (HTTPException, OrchestratorUnavailable, RPCError) as exc:
        run.state = "QUEUED"
        run.orchestrator_meta = {**(run.orchestrator_meta or {}), "launch_deferred": True, "launch_note": str(getattr(exc, "detail", exc))}
        emit_event(db, "project.one_click.launch_deferred", {"project_id": proj.id, "run_id": run.id}, project_id=proj.id)
        db.commit()
    return {"project": _serialize_project(proj, []), "run": _serialize_run(run), "linked_assets": linked, "setup": setup}


@router.get("/director/roles")
def get_director_roles():
    items = studio_ops.list_roles()
    return {"items": items, "total": len(items), "config_driven": True}


@router.post("/director/roles")
def post_director_role(req: sch.RoleSpecReq, db: DbSession):
    saved = studio_ops.save_role(req.model_dump(), create=True)
    emit_event(db, "director.role.created", {"role_id": saved["id"], "name": saved["name"]})
    db.commit()
    return saved


@router.put("/director/roles/{role_id}")
def put_director_role(role_id: str, req: sch.RoleUpdateReq, db: DbSession):
    saved = studio_ops.save_role({"id": role_id, **req.model_dump(exclude_none=True)}, create=False)
    emit_event(db, "director.role.updated", {"role_id": saved["id"], "enabled": saved["enabled"]})
    db.commit()
    return saved


@router.get("/director/methods")
def get_director_methods():
    return studio_ops.list_director_methods()


@router.post("/director/methods")
def post_director_method(req: sch.DirectorMethodReq, db: DbSession):
    saved = studio_ops.create_director_method(req.model_dump(exclude_none=True))
    emit_event(db, "director.method.saved", {"method_id": saved["id"], "name": saved["name"]})
    db.commit()
    return saved


@router.delete("/director/methods/{method_id}")
def del_director_method(method_id: str, db: DbSession):
    res = studio_ops.delete_director_method(method_id)
    emit_event(db, "director.method.deleted", {"method_id": method_id})
    db.commit()
    return res


@router.post("/projects/{project_id}/shots/batch-reshoot")
async def batch_reshoot_shots(project_id: str, req: sch.BatchReshootReq, db: DbSession):
    """Selectively reshoot checked shots in timeline order, skipping locked shots & preserving continuity (补04)."""
    if (proj := db.get(ProjectModel, project_id)) is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    if len(req.shot_ids) > (max_shots := int(studio_ops.studio_limits().get("max_batch_reshoot_shots") or 200)):
        raise HTTPException(status_code=422, detail={"code": "too_many_shots", "message": f"单批重拍镜头数超过上限 {max_shots}"})
    all_shots = list(db.scalars(select(ShotModel).where(ShotModel.project_id == project_id).order_by(ShotModel.order_index)))
    by_id, wanted = {s.id: (idx, s) for idx, s in enumerate(all_shots)}, list(dict.fromkeys(req.shot_ids))
    if any(sid not in by_id for sid in wanted):
        raise HTTPException(status_code=404, detail={"code": "shot_not_found", "message": "包含不属于本项目的镜头"})
    created, skipped_locked = [], []
    for idx, shot in sorted((by_id[sid] for sid in wanted), key=lambda pair: pair[0]):
        if shot.locked:
            skipped_locked.append(shot.id)
            continue
        cont_ctx = studio_ops.inherit_shot_continuity(shot, all_shots[idx - 1] if idx > 0 else None, all_shots[idx + 1] if idx + 1 < len(all_shots) else None, proj) if req.keep_continuity else None
        spec = production.shot_job(proj, shot)
        params = {**spec["params"], "reshoot": True, "keep_continuity": req.keep_continuity, **({"reshoot_note": req.note, "prompt": f"{spec['params'].get('prompt', '')}\n{req.note}".strip()} if req.note.strip() else {}), **({"continuity_context": cont_ctx} if cont_ctx else {})}
        job = production.add_job(db, project_id, "video.generate", params, asset_ids=spec["asset_ids"], model_ids=spec["model_ids"], explicit_model=spec.get("explicit_model", False), extra_lora_ids=spec.get("extra_lora_ids"))
        take = TakeModel(shot_id=shot.id, job_id=job.id, input_digest=job.input_digest, params={"reshoot": True, "keep_continuity": req.keep_continuity, "note": req.note}, model_lock_ids=job.model_ids)
        shot.status = "waiting_device" if job.state == "WAITING_DEVICE" else "queued"
        db.add(take)
        created.append((shot.id, job, take))
    record_revision(db, proj, "shots.batch_reshoot", {"created": len(created), "skipped_locked": skipped_locked})
    emit_event(db, "shots.batch_reshoot", {"project_id": project_id, "created_count": len(created), "skipped_locked_ids": skipped_locked, "keep_continuity": req.keep_continuity}, project_id=project_id)
    db.commit()
    if created:
        await asyncio.gather(*[production.launch_job(db, j) for _, j, _ in created], return_exceptions=True)
    return {"project_id": project_id, "created_jobs": [{**_serialize_job(j), "shot_id": sid, "take_id": t.id} for sid, j, t in created], "skipped_locked_ids": skipped_locked, "continuity_preserved": bool(req.keep_continuity)}


def _default_avatar_consent() -> dict[str, Any]:
    return {"authorized": False, "subject_type": "self", "consent_proof_asset_id": None, "sample_asset_ids": [], "reviewed_by_human": False, "notes": "", "updated_at": None}


@router.get("/cast/{cast_id}/avatar-consent")
def get_avatar_consent(cast_id: str, db: DbSession):
    if (item := db.get(CastModel, cast_id)) is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "角色造型不存在"})
    return {"cast_id": item.id, **{**_default_avatar_consent(), **((item.request or {}).get("avatar_consent") or {})}}


@router.put("/cast/{cast_id}/avatar-consent")
def put_avatar_consent(cast_id: str, req: sch.AvatarConsentReq, db: DbSession):
    if (item := db.get(CastModel, cast_id)) is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "角色造型不存在"})
    if req.consent_proof_asset_id and db.get(AssetModel, req.consent_proof_asset_id) is None:
        raise HTTPException(status_code=422, detail={"code": "proof_asset_missing", "message": "授权证明素材不存在"})
    if any(db.get(AssetModel, aid) is None for aid in req.sample_asset_ids):
        raise HTTPException(status_code=422, detail={"code": "sample_asset_missing", "message": "审看样片素材不存在"})
    if req.authorized:
        missing = [*([] if req.consent_proof_asset_id else ["本人/授权证明素材 consent_proof_asset_id"]), *([] if req.sample_asset_ids else ["可审查样片 sample_asset_ids"]), *([] if req.reviewed_by_human else ["人工审看确认 reviewed_by_human"])]
        if missing:
            raise HTTPException(status_code=422, detail={"code": "avatar_consent_incomplete", "message": f"启用数字分身授权前必须补齐：{'、'.join(missing)}", "missing": missing})
    saved = {**req.model_dump(), "sample_asset_ids": list(dict.fromkeys(req.sample_asset_ids)), "updated_at": datetime.now(UTC).isoformat()}
    item.request = {**(item.request or {}), "avatar_consent": saved}
    emit_event(db, "cast.avatar_consent.updated", {"cast_id": item.id, "authorized": saved["authorized"], "subject_type": saved["subject_type"], "reviewed_by_human": saved["reviewed_by_human"]}, project_id=item.id)
    db.commit()
    return {"cast_id": item.id, **saved}


@router.post("/projects/{project_id}/continuity/multi-char-check")
def post_multi_char_check(project_id: str, db: DbSession):
    if (proj := db.get(ProjectModel, project_id)) is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    res = studio_ops.run_multi_char_check(db, proj)
    emit_event(db, "continuity.multi_char_checked", {"project_id": project_id, "shots_checked": res["shots_checked"], "issues_count": len(res["issues"])}, project_id=project_id)
    db.commit()
    return res


@router.post("/agent/understand")
def post_agent_understand(req: sch.UnderstandReq, db: DbSession):
    if (asset := db.get(AssetModel, req.asset_id)) is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "素材不存在"})
    path = storage_gc.configured_vault().object_path(asset.sha256)
    refs = [{"reference_id": r.id, "analysis_revision": r.analysis_revision, "summary": (r.video_md or "")[:400]} for r in db.scalars(select(ReferenceModel).where(ReferenceModel.source_asset_id == asset.id)).all()]
    proj = db.get(ProjectModel, req.project_id) if req.project_id else None
    subs = [c for t in ((proj.timeline_data or {}).get("tracks") or [] if proj else []) if t.get("kind") == "subtitle" for c in (t.get("clips") or [])]
    res = agent_tools.understand_media_asset(asset, path if path.is_file() else None, question=req.question, existing_refs=refs, subtitles=subs)
    res["project_id"] = req.project_id or asset.project_id
    emit_event(db, "agent.understand", {"asset_id": asset.id, "media_kind": res["media_kind"], "frames_count": len(res["frames"]), "uncertainties_count": len(res["uncertainties"])}, project_id=res["project_id"])
    db.commit()
    return res


@router.post("/models/auto-select")
def post_models_auto_select(req: sch.AutoSelectReq, db: DbSession):
    if not (candidates := toolbox.flows(req.capability)):
        raise HTTPException(status_code=422, detail={"code": "unsupported_capability", "message": f"能力 `{req.capability}` 暂无可用模型配方"})
    pools = set(allowed_pools_for_task(req.capability))
    workers = [{"worker_id": w.id, "pool": w.pool, "vram_gb": round((w.vram_bytes or 0) / (1024**3), 2), "arch": ((w.capability_manifest or {}).get("acceleration") or {}).get("arch", "")} for w in db.scalars(select(WorkerModel)) if production.is_online(w) and (not pools or w.pool in pools)]
    benchmarks = [dict(e.payload or {}) for e in db.scalars(select(EventLogModel).where(EventLogModel.event_type == "benchmark.recorded").order_by(desc(EventLogModel.id)).limit(300))]
    res = agent_tools.select_model_and_quant(
        capability=req.capability, candidates=candidates, workers=workers, benchmarks=benchmarks,
        quant_policy_cfg=quant_policy.load_quant_policy(), auto_cfg=load_config("agent_tools.json").get("auto_select") or {},
        validate_fn=quant_policy.validate_quant_loader, user_choice=toolbox.choice(db, req.project_id or "", req.capability),
        min_quality_score=req.min_quality_score, max_vram_gb=req.max_vram_gb, prefer_speed=req.prefer_speed,
    )
    if res["selected"] is None:
        raise HTTPException(status_code=422, detail={"code": "no_compatible_model_or_quant", "message": "在显存/架构/量化与质量红线约束下无可用候选（禁止静默降质）", "silent_downgrade": False, "rejected": res["rejected"]})
    emit_event(db, "models.auto_selected", {"capability": req.capability, "selected_model": res["selected"]["model"], "quant_format": res["selected"]["quant_format"], "score": res["selected"]["score"]}, project_id=req.project_id)
    db.commit()
    return res


@router.post("/models/auto-tune")
def post_models_auto_tune(req: sch.AutoTuneReq, db: DbSession):
    pol = quality.quality_policy()
    res = agent_tools.tune_params_with_floor(current_params=req.current_params, goal=req.goal, policy_cfg=pol)
    if res.get("blocked"):
        ev = emit_event(db, "models.auto_tune.blocked_quality_floor", {"capability": req.capability, "goal": req.goal, "reason": res["reason"]}, project_id=req.project_id)
        db.commit()
        raise HTTPException(status_code=422, detail={"code": "quality_floor_reached", "message": res["reason"], "quality_floor_enforced": True, "quality_floor": res["quality_floor"], "audit_event_id": ev.id})
    ev = emit_event(db, "models.auto_tune.applied", {"capability": req.capability, "goal": req.goal, "reason": req.reason, "changes": res["changes"]}, project_id=req.project_id)
    db.commit()
    return {**res, "decision_authority": pol.get("decision_authority", "ai_or_human"), "tools_report_facts_only": bool(pol.get("tools_report_facts_only", True)), "audit_event_id": ev.id}


@router.get("/agent/web-search/config")
def get_web_search_config():
    ws = dict(load_config("agent_tools.json").get("web_search") or {})
    return {**ws, "enabled": bool(ws.get("enabled", False)), "offline_mode": settings.is_offline_mode()}


@router.put("/agent/web-search/config")
def put_web_search_config(req: sch.WebSearchConfigReq, db: DbSession):
    patch = {"enabled": req.enabled, **({"provider_url": req.provider_url} if req.provider_url else {}), **({"max_results": req.max_results} if req.max_results else {})}
    save_preference("agent_tools.json", {"web_search": patch})
    emit_event(db, "agent.web_search.config_updated", patch)
    db.commit()
    return get_web_search_config()


@router.post("/agent/web-search")
def post_web_search(req: sch.WebSearchReq, db: DbSession):
    ws = get_web_search_config()
    if not ws["enabled"]:
        raise HTTPException(status_code=403, detail={"code": "web_search_disabled", "message": "联网检索默认关闭，请先开启后再使用"})
    if settings.is_offline_mode():
        raise HTTPException(status_code=503, detail={"code": "offline_mode_enabled", "message": "当前处于离线模式，已阻断联网检索"})
    url = str(ws.get("provider_url") or "")
    settings.assert_outbound_allowed(url)
    res = agent_tools.run_web_search(req.query, provider_url=url, max_results=req.max_results or int(ws.get("max_results") or 8), timeout_s=float(ws.get("timeout_s") or 10))
    emit_event(db, "agent.web_search.executed", {"query": req.query, "count": res["count"], "provider_url": url}, project_id=req.project_id)
    db.commit()
    return res


@router.post("/projects/{project_id}/scene-references")
def post_scene_reference(project_id: str, req: sch.SceneReferenceReq, db: DbSession):
    if (proj := db.get(ProjectModel, project_id)) is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    if req.asset_id and db.get(AssetModel, req.asset_id) is None:
        raise HTTPException(status_code=404, detail={"code": "asset_not_found", "message": "关联场景参考素材不存在"})
    entry = {"id": f"sref-{uuid.uuid4().hex[:8]}", **req.model_dump(), "geo_required": False, "created_at": datetime.now(UTC).isoformat()}
    refs = [*((proj.settings or {}).get("scene_references") or []), entry]
    proj.settings = {**(proj.settings or {}), "scene_references": refs}
    record_revision(db, proj, "project.scene_reference.add", {"reference_id": entry["id"], "title": entry["title"]})
    emit_event(db, "project.scene_reference.added", {"project_id": project_id, "reference_id": entry["id"], "source_license": entry["source_license"], "has_coordinates": req.coordinates is not None}, project_id=project_id)
    db.commit()
    return {"project_id": project_id, "reference": entry, "scene_references": refs}


@router.post("/agent/sandbox/exec")
def post_sandbox_exec(req: sch.SandboxExecReq, db: DbSession):
    sb_cfg, vault = dict(load_config("agent_tools.json").get("sandbox") or {}), storage_gc.configured_vault()
    asset_paths = {a: vault.object_path(row.sha256) for a in req.args if (row := db.get(AssetModel, a)) is not None}
    res = agent_tools.exec_readonly_sandbox(command=req.command, args=req.args, sandbox_cfg=sb_cfg, confirmed=req.confirmed, confirmation_token=req.confirmation_token, asset_paths=asset_paths)
    redacted_args = quant_policy.redact_sensitive(req.args)
    if res["status_code"] != 200:
        emit_event(db, "agent.sandbox.blocked", {"command": req.command, "args": redacted_args, "status_code": res["status_code"], "code": res["code"]}, project_id=req.project_id)
        db.commit()
        raise HTTPException(status_code=res["status_code"], detail={k: v for k, v in res.items() if k != "status_code"})
    ev = emit_event(db, "agent.sandbox.executed", {"command": req.command, "args": redacted_args, "confirmed": req.confirmed, "exit_code": res["exit_code"], "sandbox_isolated": True}, project_id=req.project_id)
    db.commit()
    return {"command": req.command, "ok": res["ok"], "exit_code": res["exit_code"], "stdout": quant_policy.redact_text(res["stdout"]), "stderr": quant_policy.redact_text(res["stderr"]), "sandbox_isolated": True, "timeout_s": res["timeout_s"], "confirmed": req.confirmed, "audit_event_id": ev.id}
