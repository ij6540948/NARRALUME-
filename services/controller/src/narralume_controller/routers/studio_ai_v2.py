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
from adapters.auto_pipeline import sync_shots_to_timeline
from adapters.media_engine import find_ffmpeg_binary
from adapters.route_admission import is_gpu_only_task
from adapters.script_storyboard import (
    generate_storyboard_from_script,
    generate_structured_script,
    ideate_concepts,
    optimize_shot_prompt,
)
from adapters.timeline_compositor import extract_frame_png

from ..config import settings
from ..db import get_db
from ..helpers import canonical_sha256, emit_event, record_revision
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

WORKFLOW_TEMPLATES: list[dict[str, Any]] = [
    {
        "id": "short-drama-ep-v2",
        "name": "多集竖屏短剧单集标准流（9:16）",
        "category": "short_drama",
        "description": "3 秒钩子建构 → AI 分场剧本 → 角色服装锁 → 6 卡 50 系批量出片 → 3050 配音/字幕/配乐 → 自动质检导出",
        "nodes": ["idea", "script", "character_lock", "storyboard", "approval", "video_gen", "audio_tts", "qc", "export"],
        "default_settings": {"aspect": "9:16", "duration_seconds": 60, "confirm_storyboard_before_generate": True},
    },
    {
        "id": "cinema-short-v2",
        "name": "电影感剧情短片工作流（16:9）",
        "category": "cinema_short",
        "description": "结构化分镜 → 关键帧首帧验证 → Wan 2.2/WanGP 生成 → SeedVR2 超分 → Rec.709 调色母版导出",
        "nodes": ["idea", "script", "storyboard", "keyframe_check", "video_gen", "enhance", "qc", "export"],
        "default_settings": {"aspect": "16:9", "duration_seconds": 90, "confirm_storyboard_before_generate": True},
    },
    {
        "id": "brand-commercial-v2",
        "name": "品牌商品广告与多变体测试流",
        "category": "brand_film",
        "description": "商品一致性锁定 → A/B 开场钩子变体 → 多画幅（16:9+9:16+1:1）批量输出与品牌叠层",
        "nodes": ["idea", "product_lock", "storyboard", "variant_expand", "video_gen", "audio_music", "qc", "export"],
        "default_settings": {"aspect": "16:9", "duration_seconds": 30, "confirm_storyboard_before_generate": True},
    },
    {
        "id": "music-video-v2",
        "name": "音乐节拍同步 MV 工作流",
        "category": "music_video",
        "description": "音频节拍分析（librosa BPM）→ 节拍点分镜 → 批量镜头渲染 → 音画节拍合流",
        "nodes": ["audio_beat", "storyboard", "video_gen", "beat_sync_edit", "qc", "export"],
        "default_settings": {"aspect": "16:9", "duration_seconds": 60, "confirm_storyboard_before_generate": False},
    },
]

ALLOWED_PLUGIN_FIELDS = {"id", "name", "version", "author", "capabilities", "permissions", "min_controller_version", "entrypoint"}


def _vault() -> AssetVault:
    return AssetVault(settings.resolved_data_dir() / "vault")


def _active_provider(db: Session) -> dict[str, Any] | None:
    from ..helpers import resolve_active_cognition_provider

    return resolve_active_cognition_provider(db)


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
    return ideate_concepts(req.prompt or proj.prompt or proj.title, genre=req.genre, market=req.market, active_provider=_active_provider(db))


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
    chars = db.scalars(select(CharacterBibleModel).where(CharacterBibleModel.project_id == project_id)).all()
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
        active_provider=_active_provider(db),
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
    chars = db.scalars(select(CharacterBibleModel).where(CharacterBibleModel.project_id == project_id)).all()
    char_dicts = [{"name": c.name, "role": c.role, "appearance": c.appearance, "costume": c.costume} for c in chars]
    sb = generate_storyboard_from_script(
        proj.title,
        proj.prompt or proj.title,
        proj.script_data or {},
        char_dicts,
        duration_seconds=dur,
        aspect=aspect,
        mood=mood,
        active_provider=_active_provider(db),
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
        cues = [{"type": "dialogue", "text": sh_spec["dialogue_text"]}] if sh_spec.get("dialogue_text") else []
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
        "route_source": sb["route_source"],
        "project": _serialize_project(proj, all_shots),
        "timeline": tl,
    }


class OptimizePromptReq(BaseModel):
    shot_id: str | None = None
    prompt: str


@router.post("/projects/{project_id}/ai/optimize-prompt")
def ai_optimize_prompt(project_id: str, req: OptimizePromptReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    shot = db.get(ShotModel, req.shot_id) if req.shot_id else None
    chars = db.scalars(select(CharacterBibleModel).where(CharacterBibleModel.project_id == project_id)).all()
    return optimize_shot_prompt(
        req.prompt,
        camera=shot.camera if shot else None,
        characters=[{"name": c.name, "appearance": c.appearance, "costume": c.costume} for c in chars],
        mood=str((proj.settings or {}).get("style_mood", "电影质感")),
        active_provider=_active_provider(db),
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
    chars = db.scalars(select(CharacterBibleModel).where(CharacterBibleModel.project_id == project_id)).all()
    char_ctx = "；".join(f"{c.name}({c.appearance},{c.costume})" for c in chars)
    workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
    aspect = str((proj.settings or {}).get("aspect", "16:9"))
    w, h = (480, 832) if aspect == "9:16" else ((640, 640) if aspect == "1:1" else (832, 480))
    queued: list[dict[str, Any]] = []
    skipped = 0
    for sh in shots:
        if sh.locked or (req.skip_generated and sh.status == "generated"):
            skipped += 1
            continue
        for t_idx in range(max(1, min(4, req.takes_per_shot))):
            seed = int(uuid.uuid4().int % 2_000_000_000)
            full_prompt = f"{sh.prompt}" + (f" | 角色锁：{char_ctx}" if char_ctx and char_ctx not in sh.prompt else "")
            state = "queued" if workers or not is_gpu_only_task(req.capability) else "WAITING_DEVICE"
            params = {"shot_id": sh.id, "prompt": full_prompt, "engine": req.engine, "width": w, "height": h, "seed": seed, "camera": sh.camera or {}}
            job = JobModel(
                project_id=project_id,
                kind=req.capability,
                input_digest=canonical_sha256(params),
                input_assets=list(sh.ref_asset_ids or []),
                model_ids=["flux-qwen-image-nvfp4"] if req.capability.startswith("image.") else ["wan-2.2-14b-nvfp4-lightx2v"],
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
        CognitionTaskModel,
        ProductionPlanModel,
        ProductionRunModel,
        RecipeModel,
        ReferenceModel,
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
    chars = db.scalars(select(CharacterBibleModel).where(CharacterBibleModel.project_id == project_id)).all()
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
    return {"items": WORKFLOW_TEMPLATES, "total": len(WORKFLOW_TEMPLATES)}


class WorkflowFromPromptReq(BaseModel):
    prompt: str
    version: str = "2.0.0"


@router.post("/workflows/from-prompt")
def create_workflow_from_prompt(req: WorkflowFromPromptReq, db: Session = Depends(get_db)):
    low = req.prompt.lower()
    base = WORKFLOW_TEMPLATES[2] if any(k in low for k in ("广告", "商品", "品牌")) else (WORKFLOW_TEMPLATES[3] if any(k in low for k in ("音乐", "mv", "节拍")) else WORKFLOW_TEMPLATES[0])
    dag = {
        "name": f"自定义流 · {req.prompt[:18]}",
        "prompt": req.prompt,
        "base_template": base["id"],
        "nodes": [{"id": n, "depends_on": [base["nodes"][i - 1]] if i > 0 else []} for i, n in enumerate(base["nodes"])],
        "acyclic_verified": True,
    }
    wf = WorkflowDefModel(version=req.version, schema_data=dag, digest=canonical_sha256(dag))
    db.add(wf)
    db.commit()
    return {"id": wf.id, "version": wf.version, "digest": wf.digest, "schema": wf.schema_data}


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
