"""V2 Studio AI & Production Endpoints: Ideation, Script, Storyboard, Real Takes, Batch Generate, Backup & Plugins."""
from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.orm import Session

from adapters.asset_vault import AssetVault
from adapters.auto_pipeline import _aspect_to_dims, _shot_chars, plan_video_generation_frames, sync_shots_to_timeline
from adapters.character_consistency import dispatch_character_lora_training, run_cross_shot_consistency_check
from adapters.dag_engine import execute_dag_frontier
from adapters.dag_triggers import compile_nl_to_dag, evaluate_due_triggers, list_workflow_triggers, register_workflow_trigger
from adapters.media_engine import find_ffmpeg_binary
from adapters.playbook_loader import resolve_gpu_shot_pacing
from adapters.route_admission import allowed_pools_for_task, is_gpu_only_task
from adapters.series_continuity import resolve_effective_reference_packs
from adapters.script_storyboard import (
    build_shot_sound_cues,
    generate_storyboard_from_script,
    generate_structured_script,
    ideate_concepts,
    optimize_shot_prompt,
)
from adapters.timeline_compositor import extract_frame_png

from ..config import settings
from ..db import get_db
from ..helpers import canonical_sha256, emit_event, record_revision, resolve_capability_engine_or_422
from ..models import (
    AgentSessionModel,
    AssetModel,
    CharacterBibleModel,
    JobModel,
    ProjectModel,
    ProviderConnectionModel,
    ShotModel,
    TakeModel,
    WorkerModel,
    WorkflowDefModel,
)

router = APIRouter(prefix="/api/v1", tags=["v2-studio-ai"])

ALLOWED_PLUGIN_FIELDS = {"id", "name", "version", "author", "capabilities", "permissions", "min_controller_version", "entrypoint", "webhook_url"}


def _load_workflow_templates() -> list[dict[str, Any]]:
    """Load editable DAG workflow templates from `config/workflow_templates/dag_presets.json` (ZERO hardcoding)."""
    from ..paths import find_config_dir

    cfg_dir = find_config_dir()
    candidates = [
        *( [cfg_dir / "workflow_templates" / "dag_presets.json"] if cfg_dir else [] ),
        Path(__file__).resolve().parents[4] / "config" / "workflow_templates" / "dag_presets.json",
    ]
    for fp in candidates:
        if fp.is_file():
            raw = json.loads(fp.read_text(encoding="utf-8"))
            items = raw.get("items") if isinstance(raw, dict) else raw
            if isinstance(items, list):
                return items
    return []


def _vault() -> AssetVault:
    return AssetVault(settings.resolved_data_dir() / "vault")


def _project_characters(db: Session, proj: ProjectModel) -> list[CharacterBibleModel]:
    cond = (CharacterBibleModel.project_id == proj.id) | (CharacterBibleModel.series_id == proj.series_id) if proj.series_id else (CharacterBibleModel.project_id == proj.id)
    return list(db.scalars(select(CharacterBibleModel).where(cond)).all())


def _active_provider(db: Session, role: str | None = None) -> dict[str, Any] | None:
    from ..helpers import resolve_active_cognition_provider

    return resolve_active_cognition_provider(db, role=role)


def _plugins_file() -> Path:
    p = settings.resolved_data_dir() / "plugins" / "registry.json"
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


class IdeateReq(BaseModel):
    prompt: str = ""
    genre: str = "short_drama"
    market: str = "CN"


@router.post("/projects/{project_id}/ai/ideate")
def ai_ideate(project_id: str, req: IdeateReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    return ideate_concepts(req.prompt or proj.prompt or proj.title, genre=req.genre, market=req.market, active_provider=_active_provider(db, role="creative_ideator"))


class GenScriptReq(BaseModel):
    prompt: str | None = None
    genre: str = "short_drama"
    mood: str = "电影质感"
    duration_seconds: int = 60
    aspect: str = "16:9"
    market: str = "CN"
    language: str = "zh-CN"


@router.post("/projects/{project_id}/ai/generate-script")
def ai_generate_script(project_id: str, req: GenScriptReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    if req.prompt:
        proj.prompt = req.prompt
    chars = _project_characters(db, proj)
    char_dicts = [{"name": c.name, "role": c.role, "appearance": c.appearance, "costume": c.costume} for c in chars]
    res = generate_structured_script(
        proj.title,
        req.prompt or proj.prompt or proj.title,
        genre=req.genre,
        mood=req.mood,
        duration_seconds=req.duration_seconds,
        aspect=req.aspect,
        market=req.market,
        language=req.language,
        character_bible=char_dicts,
        style_bible=(proj.settings or {}).get("shooting_style_bible"),
        active_provider=_active_provider(db, role="scriptwriter"),
    )
    proj.script_data = res
    proj.guided_step = max(int(proj.guided_step or 1), 2)
    proj.settings = {**(proj.settings or {}), "genre": req.genre, "style_mood": req.mood, "duration_seconds": req.duration_seconds, "aspect": req.aspect}
    existing_names = {c.name for c in chars}
    for ch in res.get("characters") or []:
        cname = str(ch.get("name", "")).strip()
        if cname and cname not in existing_names:
            db.add(
                CharacterBibleModel(
                    project_id=proj.id,
                    series_id=proj.series_id,
                    name=cname,
                    role=str(ch.get("role", "角色")),
                    appearance=str(ch.get("appearance", "")),
                    costume=str(ch.get("costume", "")),
                    voice_profile={"note": str(ch.get("voice", ""))},
                )
            )
            existing_names.add(cname)
    rev = record_revision(db, proj, "ai.generate_script", {"scene_count": len(res.get("scenes", [])), "route_source": res.get("route_source")})
    shots = db.scalars(select(ShotModel).where(ShotModel.project_id == project_id).order_by(ShotModel.order_index)).all()
    db.commit()
    from .core_v1 import _serialize_project

    return {"revision": {"id": rev.id}, "script": res, "project": _serialize_project(proj, shots)}


class GenStoryboardReq(BaseModel):
    duration_seconds: int | None = None
    aspect: str | None = None
    mood: str | None = None
    replace_unlocked: bool = True


@router.post("/projects/{project_id}/ai/generate-storyboard")
def ai_generate_storyboard(project_id: str, req: GenStoryboardReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    s = proj.settings or {}
    dur = int(req.duration_seconds or s.get("duration_seconds") or 60)
    aspect = str(req.aspect or s.get("aspect") or "16:9")
    mood = str(req.mood or s.get("style_mood") or "电影质感")
    genre = str(s.get("genre") or "short_drama")
    video_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
    gpu_pacing = resolve_gpu_shot_pacing(video_workers, genre=genre)
    chars = _project_characters(db, proj)
    char_dicts = [{"name": c.name, "role": c.role, "appearance": c.appearance, "costume": c.costume} for c in chars]
    sb = generate_storyboard_from_script(
        proj.title,
        proj.prompt or proj.title,
        proj.script_data or {},
        char_dicts,
        duration_seconds=dur,
        aspect=aspect,
        mood=mood,
        genre=genre,
        style_bible=s.get("shooting_style_bible"),
        gpu_pacing=gpu_pacing,
        active_provider=_active_provider(db, role="storyboard"),
    )
    existing = db.scalars(select(ShotModel).where(ShotModel.project_id == project_id).order_by(ShotModel.order_index)).all()
    kept_locked = [sh for sh in existing if sh.locked]
    if req.replace_unlocked:
        unlocked = [sh for sh in existing if not sh.locked]
        for sh in unlocked:
            for tk in db.scalars(select(TakeModel).where(TakeModel.shot_id == sh.id)).all():
                db.delete(tk)
        if unlocked:
            db.flush()
            for sh in unlocked:
                db.delete(sh)
            db.flush()
    base_ord = len(kept_locked) if req.replace_unlocked else len(existing)
    for idx, sh_spec in enumerate(sb["shots"], start=1):
        cues = build_shot_sound_cues(sh_spec)
        db.add(
            ShotModel(
                project_id=project_id,
                scene_id=sh_spec["scene_id"],
                order_index=base_ord + idx,
                title=sh_spec["title"],
                duration_frames=sh_spec["duration_frames"],
                prompt=sh_spec["prompt"],
                camera={"shot_size": sh_spec["shot_size"], "movement": sh_spec["movement"]},
                sound_cues=cues,
                status="storyboard_ready",
            )
        )
    db.flush()
    all_shots = db.scalars(select(ShotModel).where(ShotModel.project_id == project_id).order_by(ShotModel.order_index)).all()
    proj.guided_step = max(int(proj.guided_step or 1), 3)
    tl = sync_shots_to_timeline(proj, all_shots)
    rev = record_revision(db, proj, "ai.generate_storyboard", {"shot_count": len(all_shots), "locked_preserved": len(kept_locked)})
    db.commit()
    from .core_v1 import _serialize_project

    return {
        "revision": {"id": rev.id},
        "total_frames": sb["total_frames"],
        "target_frames": sb["target_frames"],
        "gpu_pacing": sb.get("gpu_pacing"),
        "dialogue_coverage": sb.get("dialogue_coverage"),
        "dialogue_timing_warnings": sb.get("dialogue_timing_warnings") or [],
        "route_source": sb["route_source"],
        "project": _serialize_project(proj, all_shots),
        "timeline": tl,
    }


class OptimizePromptReq(BaseModel):
    shot_id: str | None = None
    prompt: str
    target_engine: str = ""


@router.post("/projects/{project_id}/ai/optimize-prompt")
def ai_optimize_prompt(project_id: str, req: OptimizePromptReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    shot = db.get(ShotModel, req.shot_id) if req.shot_id else None
    chars = _project_characters(db, proj)
    return optimize_shot_prompt(
        req.prompt,
        camera=shot.camera if shot else None,
        characters=[{"name": c.name, "appearance": c.appearance, "costume": c.costume} for c in chars],
        mood=str((proj.settings or {}).get("style_mood", "电影质感")),
        style_bible=(proj.settings or {}).get("shooting_style_bible"),
        active_provider=_active_provider(db, role="prompt_engineer"),
        target_engine=req.target_engine.strip() or None,
    )


@router.get("/projects/{project_id}/shots/{shot_id}/takes")
def list_shot_takes(project_id: str, shot_id: str, db: Session = Depends(get_db)):
    shot = db.get(ShotModel, shot_id)
    if not shot or shot.project_id != project_id:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "镜头不存在"})
    takes = db.scalars(select(TakeModel).where(TakeModel.shot_id == shot_id).order_by(desc(TakeModel.created_at))).all()
    items: list[dict[str, Any]] = []
    for idx, tk in enumerate(takes, start=1):
        job = db.get(JobModel, tk.job_id)
        aid = tk.output_asset_ids[0] if tk.output_asset_ids else (job.outputs[0] if (job and job.outputs) else None)
        asset = db.get(AssetModel, aid) if aid else None
        items.append(
            {
                "id": tk.id,
                "shot_id": tk.shot_id,
                "job_id": tk.job_id,
                "label": f"Take {len(takes) - idx + 1}",
                "job_state": job.state if job else "unknown",
                "progress": job.progress if job else None,
                "wait_reason": job.wait_reason if job else None,
                "output_asset_ids": tk.output_asset_ids or (job.outputs if job else []),
                "preview_url": f"/api/v1/assets/{aid}/content" if aid else None,
                "mime": asset.mime if asset else None,
                "actual_seed": tk.actual_seed,
                "model_lock_ids": tk.model_lock_ids,
                "selected": shot.selected_take_id == tk.id,
                "created_at": tk.created_at.isoformat(),
            }
        )
    return {"shot_id": shot_id, "selected_take_id": shot.selected_take_id, "items": items}


class GenerateAllShotsReq(BaseModel):
    capability: str = "video.generate"
    engine: str = "auto"
    takes_per_shot: int = 1
    skip_generated: bool = False


@router.post("/projects/{project_id}/shots/generate-all")
def generate_all_shots(project_id: str, req: GenerateAllShotsReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    shots = db.scalars(select(ShotModel).where(ShotModel.project_id == project_id).order_by(ShotModel.order_index)).all()
    chars = _project_characters(db, proj)
    packs = resolve_effective_reference_packs(db, proj)
    pack_ref_ids = list(dict.fromkeys(str(aid) for pk in packs for aid in (pk.ref_asset_ids or []) if aid))
    pack_ids = [pk.id for pk in packs]
    pack_notes = [f"[{pk.pack_type}:{pk.name}] {pk.description or ''}".strip() for pk in packs if pk.description or pk.name]
    pools = allowed_pools_for_task(req.capability) or ["video"]
    workers = db.scalars(select(WorkerModel).where(WorkerModel.pool.in_(pools), WorkerModel.health == "online")).all()
    aspect = str((proj.settings or {}).get("aspect", "16:9"))
    res_mode = (proj.settings or {}).get("generation_resolution_mode")
    w, h = _aspect_to_dims(aspect, res_mode)
    queued: list[dict[str, Any]] = []
    skipped = 0
    for sh in shots:
        if sh.locked or (req.skip_generated and sh.status == "generated"):
            skipped += 1
            continue
        shot_chars = _shot_chars(sh, chars, {})
        char_ctx = "；".join(f"{c.name}({c.appearance},{c.costume})" for c in shot_chars)
        char_refs = list(dict.fromkeys(str(aid) for c in shot_chars for aid in (c.ref_asset_ids or []) if aid))[:4]
        lora_lock = next((c.lora_lock_id for c in shot_chars if c.lora_lock_id), None)
        for t_idx in range(max(1, min(4, req.takes_per_shot))):
            seed = int(uuid.uuid4().int % 2_000_000_000)
            full_prompt = f"{sh.prompt}" + (f" | 角色锁：{char_ctx}" if char_ctx and char_ctx not in sh.prompt else "")
            if pack_notes:
                p_note_str = "；".join(pack_notes)
                if p_note_str not in full_prompt:
                    full_prompt = f"{full_prompt} | 资产参考：{p_note_str}"
            state = "queued" if workers or not is_gpu_only_task(req.capability) else "WAITING_DEVICE"
            fplan = plan_video_generation_frames(sh.duration_frames)
            cap_res = resolve_capability_engine_or_422(
                req.capability,
                override_id=None if req.engine in {"", "auto", "comfyui"} else req.engine,
                project_settings=proj.settings,
            )
            merged_inputs = list(dict.fromkeys([*(sh.ref_asset_ids or []), *char_refs, *pack_ref_ids]))[:6]
            params = {
                **(cap_res["engine_spec"].get("default_params") or {}),
                "shot_id": sh.id,
                "prompt": full_prompt,
                "engine": req.engine,
                "width": w,
                "height": h,
                "frames": fplan["frames"],
                "target_frames": fplan["target_frames"],
                "extend_segments": fplan["extend_segments"],
                "fps": fplan["gen_fps"],
                "target_duration_seconds": fplan["target_duration_seconds"],
                "target_timeline_frames": sh.duration_frames,
                "seed": seed,
                "camera": sh.camera or {},
                "character_ref": bool(char_refs or pack_ref_ids),
                "character_ref_asset_ids": char_refs,
                "reference_pack_ids": pack_ids,
                **({"lora_name": lora_lock} if lora_lock else {}),
                "engine_spec": cap_res["engine_spec"],
            }
            job = JobModel(
                project_id=project_id,
                kind=req.capability,
                input_digest=canonical_sha256(params),
                input_assets=merged_inputs,
                model_ids=cap_res["model_ids"],
                seed=seed,
                params=params,
                budget={"gpu_seconds": 300, "retries": 3},
                state=state,
                wait_reason=None if state == "queued" else "等待 6×16GB RTX 50 系算力机上线",
                idempotency_key=f"batch-{project_id}-{sh.id}-{t_idx}-{uuid.uuid4().hex[:6]}",
            )
            db.add(job)
            db.flush()
            tk = TakeModel(shot_id=sh.id, job_id=job.id, input_digest=job.input_digest, params=params, actual_seed=seed, model_lock_ids=job.model_ids)
            db.add(tk)
            db.flush()
            sh.status = "queued" if state == "queued" else "waiting_device"
            queued.append({"shot_id": sh.id, "job_id": job.id, "take_id": tk.id, "state": state})
    emit_event(db, "shots.batch_queued", {"project_id": project_id, "count": len(queued), "skipped": skipped}, project_id=project_id)
    db.commit()
    return {"project_id": project_id, "queued_count": len(queued), "skipped_count": skipped, "jobs": queued}


class ExtractFrameReq(BaseModel):
    timestamp_s: float = 0.0


@router.post("/projects/{project_id}/assets/{asset_id}/extract-frame")
def extract_video_frame(project_id: str, asset_id: str, req: ExtractFrameReq, db: Session = Depends(get_db)):
    asset = db.get(AssetModel, asset_id)
    if not asset:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "源视频资产不存在"})
    vault = _vault()
    src = vault.object_path(asset.sha256)
    ffmpeg = find_ffmpeg_binary("ffmpeg")
    if not src.is_file() or not ffmpeg:
        raise HTTPException(status_code=422, detail={"code": "missing_media", "message": "源文件不存在或 FFmpeg 未就绪"})
    out_png = vault.exports_dir / f"frame_{asset.id[:8]}_{int(req.timestamp_s*1000)}.png"
    extract_frame_png(ffmpeg, src, req.timestamp_s, out_png)
    _, size, sha = vault.store_bytes(out_png.read_bytes())
    frame_asset = AssetModel(
        project_id=project_id,
        sha256=sha,
        size=size,
        mime="image/png",
        original_name=out_png.name,
        source={"origin": "frame_extract", "source_asset_id": asset_id, "timestamp_s": req.timestamp_s},
    )
    db.add(frame_asset)
    db.commit()
    return {"asset_id": frame_asset.id, "sha256": sha, "preview_url": f"/api/v1/assets/{frame_asset.id}/content", "timestamp_s": req.timestamp_s}


@router.get("/projects/{project_id}/agent/sessions")
def list_agent_sessions(project_id: str, db: Session = Depends(get_db)):
    rows = db.scalars(select(AgentSessionModel).where(AgentSessionModel.project_id == project_id).order_by(desc(AgentSessionModel.created_at))).all()
    return {
        "items": [
            {"id": s.id, "project_id": s.project_id, "mode": s.mode, "message_count": len(s.messages or []), "messages": s.messages or [], "created_at": s.created_at.isoformat()}
            for s in rows
        ]
    }


@router.post("/projects/{project_id}/duplicate")
def duplicate_project(project_id: str, db: Session = Depends(get_db)):
    orig = db.get(ProjectModel, project_id)
    if not orig:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    shots = db.scalars(select(ShotModel).where(ShotModel.project_id == project_id).order_by(ShotModel.order_index)).all()
    clone = ProjectModel(
        title=f"{orig.title}（副本）",
        prompt=orig.prompt,
        active_mode=orig.active_mode,
        series_id=orig.series_id,
        episode_number=orig.episode_number,
        settings=dict(orig.settings or {}),
        script_data=dict(orig.script_data or {}),
        cover_url=orig.cover_url,
    )
    db.add(clone)
    db.flush()
    new_shots: list[ShotModel] = []
    for s in shots:
        ns = ShotModel(
            project_id=clone.id,
            scene_id=s.scene_id,
            order_index=s.order_index,
            title=s.title,
            duration_frames=s.duration_frames,
            prompt=s.prompt,
            negative_prompt=s.negative_prompt,
            ref_asset_ids=list(s.ref_asset_ids or []),
            camera=dict(s.camera or {}),
            locked=s.locked,
            sound_cues=list(s.sound_cues or []),
            preview_url=s.preview_url,
            status=s.status,
        )
        db.add(ns)
        new_shots.append(ns)
    db.flush()
    sync_shots_to_timeline(clone, new_shots)
    record_revision(db, clone, "project.duplicate", {"source_project_id": project_id})
    db.commit()
    from .core_v1 import _serialize_project

    return _serialize_project(clone, new_shots)


@router.delete("/projects/{project_id}")
def delete_project(project_id: str, db: Session = Depends(get_db)):
    from ..models import (
        AdaptationModel,
        AgentPlanModel,
        BrandKitModel,
        CognitionTaskModel,
        ProductionPlanModel,
        ProductionRunModel,
        RecipeModel,
        ReferenceModel,
        ReferencePackModel,
        RevisionModel,
        WorkflowRunModel,
    )

    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    shots = db.scalars(select(ShotModel).where(ShotModel.project_id == project_id)).all()
    for s in shots:
        for tk in db.scalars(select(TakeModel).where(TakeModel.shot_id == s.id)).all():
            db.delete(tk)
    db.flush()
    for s in shots:
        db.delete(s)
    db.flush()
    for model_cls in (
        RevisionModel,
        CharacterBibleModel,
        BrandKitModel,
        ReferencePackModel,
        AgentPlanModel,
        AgentSessionModel,
        WorkflowRunModel,
        JobModel,
        AssetModel,
        CognitionTaskModel,
        ProductionRunModel,
        ProductionPlanModel,
        AdaptationModel,
        RecipeModel,
        ReferenceModel,
    ):
        for row in db.scalars(select(model_cls).where(model_cls.project_id == project_id)).all():
            db.delete(row)
    db.flush()
    db.delete(proj)
    db.commit()
    return {"deleted": True, "project_id": project_id}


@router.get("/projects/{project_id}/backup")
def export_project_backup(project_id: str, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    shots = db.scalars(select(ShotModel).where(ShotModel.project_id == project_id).order_by(ShotModel.order_index)).all()
    chars = _project_characters(db, proj)
    from .core_v1 import _serialize_project

    bundle = {
        "bundle_version": "narralume_backup.v1",
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "project": _serialize_project(proj, shots),
        "characters": [{"name": c.name, "role": c.role, "appearance": c.appearance, "costume": c.costume, "voice_profile": c.voice_profile} for c in chars],
    }
    bundle["checksum_sha256"] = canonical_sha256({k: v for k, v in bundle.items() if k != "checksum_sha256"})
    return bundle


@router.post("/projects/restore-backup")
def restore_project_backup(bundle: dict[str, Any], db: Session = Depends(get_db)):
    expected = bundle.get("checksum_sha256")
    actual = canonical_sha256({k: v for k, v in bundle.items() if k != "checksum_sha256"})
    if expected and expected != actual:
        raise HTTPException(status_code=422, detail={"code": "checksum_mismatch", "message": "备份校验和不一致，拒绝恢复损坏包"})
    p_data = bundle.get("project") or {}
    restored = ProjectModel(
        title=f"{p_data.get('title', '恢复项目')}（已恢复）",
        prompt=str(p_data.get("prompt", "")),
        active_mode=str(p_data.get("active_mode", "guided")),
        settings=dict(p_data.get("settings") or {}),
        script_data=dict(p_data.get("script_data") or {}),
        timeline_data=dict(p_data.get("timeline_data") or {}),
        cover_url=p_data.get("cover_url"),
    )
    db.add(restored)
    db.flush()
    new_shots: list[ShotModel] = []
    for idx, sh in enumerate(p_data.get("shots") or [], start=1):
        ns = ShotModel(
            project_id=restored.id,
            scene_id=str(sh.get("scene_id", "scene-01")),
            order_index=int(sh.get("order", idx)),
            title=str(sh.get("title", f"镜头 {idx}")),
            duration_frames=int(sh.get("duration_frames", 144)),
            prompt=str(sh.get("prompt", "")),
            camera=dict(sh.get("camera") or {}),
            locked=bool(sh.get("locked", False)),
            preview_url=sh.get("preview_url"),
            status=str(sh.get("status", "storyboard_ready")),
        )
        db.add(ns)
        new_shots.append(ns)
    for ch in bundle.get("characters") or []:
        db.add(CharacterBibleModel(project_id=restored.id, name=str(ch.get("name", "角色")), role=str(ch.get("role", "主角")), appearance=str(ch.get("appearance", "")), costume=str(ch.get("costume", "")), voice_profile=dict(ch.get("voice_profile") or {})))
    db.flush()
    record_revision(db, restored, "project.restore_backup", {"checksum": actual})
    db.commit()
    from .core_v1 import _serialize_project

    return _serialize_project(restored, new_shots)


@router.get("/workflows/templates")
def list_workflow_templates():
    items = _load_workflow_templates()
    return {"items": items, "total": len(items)}


class WorkflowFromPromptReq(BaseModel):
    prompt: str
    version: str = "2.0.0"


@router.post("/workflows/from-prompt")
def create_workflow_from_prompt(req: WorkflowFromPromptReq, db: Session = Depends(get_db)):
    dag = compile_nl_to_dag(req.prompt, active_provider=_active_provider(db, role="workflow_architect"))
    wf = WorkflowDefModel(version=req.version, schema_data=dag, digest=canonical_sha256(dag))
    db.add(wf)
    db.commit()
    return {"id": wf.id, "version": wf.version, "digest": wf.digest, "schema": wf.schema_data}


class WorkflowTriggerReq(BaseModel):
    project_id: str
    trigger_type: str  # cron | file_watch
    config: dict[str, Any] = Field(default_factory=dict)


@router.post("/workflows/{workflow_id}/triggers")
def create_workflow_trigger(workflow_id: str, req: WorkflowTriggerReq, db: Session = Depends(get_db)):
    wf = db.get(WorkflowDefModel, workflow_id)
    if not wf:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "工作流定义不存在"})
    try:
        trig = register_workflow_trigger(workflow_id, req.project_id, req.trigger_type, req.config)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"code": "invalid_trigger", "message": str(exc)}) from exc
    return trig


@router.get("/workflows/triggers")
def get_workflow_triggers():
    items = list_workflow_triggers()
    return {"items": items, "total": len(items)}


@router.post("/workflows/triggers/poll")
def poll_workflow_triggers(db: Session = Depends(get_db)):
    from ..models import WorkflowRunModel

    fired_specs = evaluate_due_triggers()
    spawned: list[dict[str, Any]] = []
    for spec in fired_specs:
        wf = db.get(WorkflowDefModel, spec["workflow_id"])
        proj = db.get(ProjectModel, spec["project_id"])
        if not wf or not proj:
            continue
        run = WorkflowRunModel(
            workflow_id=wf.id,
            project_id=proj.id,
            version=wf.version,
            state="RUNNING",
            inputs=spec["inputs"],
            budget={"gpu_seconds": 600, "retries": 2},
            steps=[],
            logs=[{"ts": datetime.now(timezone.utc).isoformat(), "level": "info", "message": f"由触发器 {spec['trigger_id']} 自动拉起 DAG 执行"}],
            outputs={},
            orchestrator_meta={"engine": "dag_trigger_scheduler", "trigger_id": spec["trigger_id"]},
        )
        db.add(run)
        db.flush()
        execute_dag_frontier(db, proj, wf, run)
        spawned.append({"trigger_id": spec["trigger_id"], "run_id": run.id, "state": run.state})
    db.commit()
    return {"fired_count": len(spawned), "runs": spawned}


@router.get("/plugins")
def list_plugins():
    fp = _plugins_file()
    items = json.loads(fp.read_text(encoding="utf-8")) if fp.is_file() else []
    return {"items": items, "total": len(items)}


@router.post("/plugins")
def register_plugin(manifest: dict[str, Any]):
    unknown = set(manifest.keys()) - ALLOWED_PLUGIN_FIELDS
    if unknown:
        raise HTTPException(status_code=422, detail={"code": "unknown_plugin_fields", "message": f"插件清单包含未定义字段: {sorted(unknown)}"})
    for req_k in ("id", "name", "version", "capabilities"):
        if not manifest.get(req_k):
            raise HTTPException(status_code=422, detail={"code": "invalid_plugin_manifest", "message": f"缺少必填字段: {req_k}"})
    fp = _plugins_file()
    items = json.loads(fp.read_text(encoding="utf-8")) if fp.is_file() else []
    items = [p for p in items if p.get("id") != manifest["id"]]
    items.append({**manifest, "registered_at": datetime.now(timezone.utc).isoformat()})
    fp.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")
    return {"registered": True, "plugin": manifest}


class ConsistencyCheckReq(BaseModel):
    threshold: float = 0.55
    auto_fix: bool = False


@router.post("/projects/{project_id}/consistency/check")
def check_project_consistency(project_id: str, req: ConsistencyCheckReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    res = run_cross_shot_consistency_check(db, proj, threshold=req.threshold, auto_fix=req.auto_fix)
    db.commit()
    return res


class TrainLoraReq(BaseModel):
    steps: int = 500


@router.post("/characters/{character_id}/train-lora")
def train_character_lora(character_id: str, req: TrainLoraReq, db: Session = Depends(get_db)):
    char = db.get(CharacterBibleModel, character_id)
    if not char:
        from ..models import ReferencePackModel

        pack = db.get(ReferencePackModel, character_id)
        if pack and pack.pack_type == "character":
            char = CharacterBibleModel(
                id=pack.id,
                project_id=pack.project_id,
                name=pack.name,
                role="character_pack",
                appearance=pack.description or "",
                ref_asset_ids=list(pack.ref_asset_ids or []),
            )
            db.add(char)
            db.flush()
    if not char:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "角色不存在"})
    try:
        res = dispatch_character_lora_training(db, char, steps=req.steps)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"code": "missing_references", "message": str(exc)}) from exc
    db.commit()
    return res
