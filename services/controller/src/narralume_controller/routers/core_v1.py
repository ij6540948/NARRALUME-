"""Baseline 49 REST/SSE contracts (/api/v1/*) + Series/Episode/Character short-drama API."""
from __future__ import annotations

import asyncio
import hashlib
import json
import secrets
import uuid
from fractions import Fraction
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.orm import Session

from adapters.asset_vault import AssetVault
from adapters.ai_director import DirectorError
from adapters.media_engine import find_ffmpeg_binary, probe_media, transcode_proxy
from adapters.orchestrator_bridge import POOL_QUEUES, OrchestratorUnavailable
from adapters.route_admission import (
    bundled_spec_status,
    check_admission,
    load_route_policy,
)
from adapters.timeline_exchange import export_otio_file
from adapters.viral_breakdown import vendor_engine_status

from temporalio.service import RPCError

from .. import production
from ..config import settings
from ..db import get_db
from ..helpers import (
    assert_expected_revision,
    canonical_sha256,
    check_idempotency,
    default_timeline,
    emit_event,
    record_revision,
    save_idempotency,
)
from ..paths import find_vendor_dir
from ..models import (
    AgentPlanModel,
    AgentSessionModel,
    AssetModel,
    CharacterBibleModel,
    EventLogModel,
    JobModel,
    PairingTokenModel,
    ProjectModel,
    QualificationModel,
    RevisionModel,
    SeriesModel,
    ShotModel,
    TakeModel,
    UploadSessionModel,
    WorkerModel,
    WorkflowDefModel,
    WorkflowRunModel,
)

router = APIRouter(prefix="/api/v1", tags=["v1-core"])


def _vault() -> AssetVault:
    return AssetVault(settings.resolved_data_dir() / "vault")


def _serialize_project(p: ProjectModel, shots: list[ShotModel] | None = None) -> dict[str, Any]:
    out = {
        "id": p.id,
        "series_id": p.series_id,
        "episode_number": p.episode_number,
        "title": p.title,
        "prompt": p.prompt,
        "status": p.status,
        "active_mode": p.active_mode,
        "guided_step": p.guided_step,
        "current_revision": p.current_revision,
        "settings": p.settings,
        "script_data": p.script_data,
        "timeline_data": p.timeline_data,
        "style_bible_id": p.style_bible_id,
        "cover_url": p.cover_url,
        "created_at": p.created_at.isoformat() if p.created_at else None,
        "updated_at": p.updated_at.isoformat() if p.updated_at else None,
    }
    if shots is not None:
        out["shots"] = [_serialize_shot(s) for s in shots]
    return out


def _serialize_shot(s: ShotModel) -> dict[str, Any]:
    return {
        "id": s.id,
        "project_id": s.project_id,
        "scene_id": s.scene_id,
        "order": s.order_index,
        "title": s.title,
        "duration_frames": s.duration_frames,
        "prompt": s.prompt,
        "negative_prompt": s.negative_prompt,
        "ref_asset_ids": s.ref_asset_ids,
        "character_states": s.character_states,
        "camera": s.camera,
        "selected_take_id": s.selected_take_id,
        "locked": s.locked,
        "sound_cues": s.sound_cues,
        "preview_url": s.preview_url,
        "status": s.status,
    }


def _serialize_job(j: JobModel) -> dict[str, Any]:
    return {
        "id": j.id,
        "project_id": j.project_id,
        "kind": j.kind,
        "input_digest": j.input_digest,
        "input_assets": j.input_assets,
        "workflow_sha": j.workflow_sha,
        "model_ids": j.model_ids,
        "seed": j.seed,
        "params": j.params,
        "budget": j.budget,
        "priority": j.priority,
        "state": j.state,
        "wait_reason": j.wait_reason,
        "attempt_id": j.attempt_id,
        "worker_id": j.worker_id,
        "fence": j.fence,
        "progress": j.progress,
        "idempotency_key": j.idempotency_key,
        "outputs": j.outputs,
        "events": j.events,
        "created_at": j.created_at.isoformat() if j.created_at else None,
        "updated_at": j.updated_at.isoformat() if j.updated_at else None,
    }


# 1. GET /api/v1/health
@router.get("/health")
async def get_health(db: Session = Depends(get_db)):
    orch = await production.orchestrator.health()
    workers = db.scalars(select(WorkerModel)).all()
    video_workers = [w for w in workers if w.pool == "video" and production.is_online(w)]
    aux_workers = [w for w in workers if w.pool in {"aux_cuda", "aux_amd"} and production.is_online(w)]
    from ..helpers import _DOMAIN_SCHEMA
    from ..paths import find_static_dir

    spec_status = bundled_spec_status()
    return {
        "status": "ok",
        "brand": "NARRALUME · 叙光",
        "version": "1.3.0",
        "schema_version": settings.schema_version,
        "offline_mode": settings.offline_mode,
        "mode": settings.mode,
        "orchestrator": orch,
        "vendor_engines": vendor_engine_status(),
        "director_skills": sorted(p.parent.name for p in production.director().skills.glob("*/SKILL.md")) if find_vendor_dir("shuohao-skills") else [],
        "bundled_resources": {
            **spec_status,
            "domain_schema_ok": bool(_DOMAIN_SCHEMA.get("$defs")),
            "static_ui_ok": find_static_dir() is not None,
            "ffmpeg_ok": find_ffmpeg_binary("ffmpeg") is not None,
            "melt_ok": find_ffmpeg_binary("melt") is not None,
        },
        "storage": _vault().storage_info(),
        "hardware_honesty": {
            "video_50xx_online": len(video_workers),
            "aux_3050_online": len(aux_workers),
            "gpu_generation_ready": len(video_workers) > 0,
            "notice": "已就绪" if video_workers else "还没有接入能出片的显卡机，出片任务会排队等待",
        },
    }


# 2. POST /api/v1/pairing/redeem
class PairingRedeemReq(BaseModel):
    pairing_code: str
    worker_public_id: str
    nonce: str


@router.post("/pairing/redeem")
def pairing_redeem(req: PairingRedeemReq, db: Session = Depends(get_db)):
    if req.pairing_code != settings.default_pairing_code and not req.pairing_code.startswith("NARRALUME-"):
        raise HTTPException(status_code=401, detail={"code": "unauthenticated", "message": "无效的配对码"})
    raw_token = f"nrlm_{secrets.token_urlsafe(24)}"
    tok = PairingTokenModel(
        worker_public_id=req.worker_public_id,
        token_sha256=hashlib.sha256(raw_token.encode("utf-8")).hexdigest(),
    )
    db.add(tok)
    emit_event(db, "worker.paired", {"worker_public_id": req.worker_public_id})
    db.commit()
    return {"worker_token": raw_token, "controller_fingerprint": settings.controller_fingerprint}


# Multi-episode Series & Character Bible endpoints (first-class short-drama support)
class SeriesCreateReq(BaseModel):
    title: str
    logline: str = ""
    genre: str = "short_drama"
    story_bible: dict[str, Any] = Field(default_factory=dict)


@router.get("/series")
def list_series(db: Session = Depends(get_db)):
    items = db.scalars(select(SeriesModel).order_by(desc(SeriesModel.updated_at))).all()
    return {
        "items": [
            {"id": s.id, "title": s.title, "logline": s.logline, "genre": s.genre, "story_bible": s.story_bible, "created_at": s.created_at.isoformat()}
            for s in items
        ]
    }


@router.post("/series")
def create_series(req: SeriesCreateReq, db: Session = Depends(get_db)):
    s = SeriesModel(title=req.title, logline=req.logline, genre=req.genre, story_bible=req.story_bible)
    db.add(s)
    db.commit()
    return {"id": s.id, "title": s.title, "logline": s.logline, "genre": s.genre, "story_bible": s.story_bible}


class CharacterCreateReq(BaseModel):
    series_id: str | None = None
    project_id: str | None = None
    name: str
    role: str = "lead"
    appearance: str = ""
    costume: str = ""
    voice_profile: dict[str, Any] = Field(default_factory=dict)
    ref_asset_ids: list[str] = Field(default_factory=list)


@router.get("/characters")
def list_characters(project_id: str | None = None, series_id: str | None = None, db: Session = Depends(get_db)):
    q = select(CharacterBibleModel)
    if project_id:
        q = q.where(CharacterBibleModel.project_id == project_id)
    if series_id:
        q = q.where(CharacterBibleModel.series_id == series_id)
    rows = db.scalars(q).all()
    return {
        "items": [
            {
                "id": c.id,
                "series_id": c.series_id,
                "project_id": c.project_id,
                "name": c.name,
                "role": c.role,
                "appearance": c.appearance,
                "costume": c.costume,
                "voice_profile": c.voice_profile,
                "ref_asset_ids": c.ref_asset_ids,
                "lora_lock_id": c.lora_lock_id,
            }
            for c in rows
        ]
    }


@router.post("/characters")
def create_character(req: CharacterCreateReq, db: Session = Depends(get_db)):
    c = CharacterBibleModel(**req.model_dump())
    db.add(c)
    db.commit()
    return {"id": c.id, **req.model_dump()}


# 3. GET /api/v1/projects
@router.get("/projects")
def list_projects(
    cursor: str | None = None,
    query: str | None = None,
    filters: str | None = None,
    db: Session = Depends(get_db),
):
    stmt = select(ProjectModel).order_by(desc(ProjectModel.updated_at))
    rows = db.scalars(stmt).all()
    if query:
        ql = query.lower()
        rows = [r for r in rows if ql in r.title.lower() or ql in (r.prompt or "").lower()]
    return {"items": [_serialize_project(r) for r in rows], "next_cursor": None, "total": len(rows)}


# 4. POST /api/v1/projects
class ProjectCreateReq(BaseModel):
    title: str
    prompt: str = ""
    active_mode: str = "guided"
    series_id: str | None = None
    episode_number: int = 1
    settings: dict[str, Any] = Field(default_factory=dict)
    idempotency_key: str | None = None


@router.post("/projects")
def create_project(req: ProjectCreateReq, db: Session = Depends(get_db)):
    cached = check_idempotency(db, "create_project", req.idempotency_key, req.model_dump())
    if cached is not None:
        return cached

    platform = production.load_config("platform.json")
    default_settings = {**platform["project_defaults"], **req.settings}
    if default_settings["aspect"] not in platform["aspects"]:
        raise HTTPException(status_code=422, detail={"code": "unknown_aspect", "message": f"不支持的画幅：{default_settings['aspect']}"})
    width, height = platform["aspects"][default_settings["aspect"]]
    default_settings = {"width": width, "height": height, **default_settings}
    rev_id = str(uuid.uuid4())
    proj = ProjectModel(
        title=req.title.strip() or "未命名作品",
        prompt=req.prompt,
        active_mode=req.active_mode,
        series_id=req.series_id,
        episode_number=req.episode_number,
        current_revision=rev_id,
        settings=default_settings,
        script_data={
            "logline": req.prompt or req.title,
            "outline": [],
        },
    )
    db.add(proj)
    db.flush()
    shots: list[ShotModel] = []
    proj.timeline_data = default_timeline(proj, shots)

    rev = RevisionModel(
        id=rev_id,
        project_id=proj.id,
        parent_id=None,
        command="project.create",
        delta={"title": proj.title, "prompt": proj.prompt},
        snapshot={"title": proj.title, "prompt": proj.prompt, "timeline_data": proj.timeline_data},
        digest=canonical_sha256({"title": proj.title, "prompt": proj.prompt}),
    )
    db.add(rev)
    emit_event(db, "project.created", {"project_id": proj.id, "title": proj.title}, project_id=proj.id)
    resp = _serialize_project(proj, shots)
    save_idempotency(db, "create_project", req.idempotency_key, req.model_dump(), resp)
    db.commit()
    return resp


# 5. GET /api/v1/projects/{project_id}
@router.get("/projects/{project_id}")
def get_project(project_id: str, revision_id: str | None = None, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    shots = db.scalars(select(ShotModel).where(ShotModel.project_id == project_id).order_by(ShotModel.order_index)).all()
    if revision_id and revision_id != proj.current_revision:
        rev = db.get(RevisionModel, revision_id)
        if not rev or rev.project_id != project_id:
            raise HTTPException(status_code=404, detail={"code": "not_found", "message": "指定版本不存在"})
        snap = _serialize_project(proj, shots)
        snap["requested_revision"] = revision_id
        snap["revision_snapshot"] = rev.snapshot
        return snap
    return _serialize_project(proj, shots)


# 6. POST /api/v1/projects/{project_id}/commands
class ProjectCommandReq(BaseModel):
    expected_revision: str | None = None
    command: str
    payload: dict[str, Any] = Field(default_factory=dict)
    idempotency_key: str | None = None


@router.post("/projects/{project_id}/commands")
def project_command(project_id: str, req: ProjectCommandReq, db: Session = Depends(get_db)):
    cached = check_idempotency(db, f"project_cmd:{project_id}", req.idempotency_key, req.model_dump())
    if cached is not None:
        return cached
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    assert_expected_revision(proj, req.expected_revision)

    cmd = req.command
    p = req.payload
    if cmd == "update_meta":
        if "title" in p:
            proj.title = str(p["title"])
        if "prompt" in p:
            proj.prompt = str(p["prompt"])
        if "active_mode" in p:
            proj.active_mode = str(p["active_mode"])
        if "guided_step" in p:
            proj.guided_step = int(p["guided_step"])
        if "settings" in p and isinstance(p["settings"], dict):
            proj.settings = {**proj.settings, **p["settings"]}
    elif cmd == "update_script":
        proj.script_data = {**proj.script_data, **p}
    elif cmd == "add_shot":
        shots = db.scalars(select(ShotModel).where(ShotModel.project_id == project_id)).all()
        shot = ShotModel(
            project_id=project_id,
            scene_id=p.get("scene_id", "scene-01"),
            order_index=len(shots) + 1,
            title=p.get("title", f"镜头 {len(shots) + 1}"),
            duration_frames=int(p.get("duration_frames", 144)),
            prompt=p.get("prompt", ""),
            camera=p.get("camera", {"shot_size": "medium", "movement": "tracking"}),
            status="storyboard_ready",
        )
        db.add(shot)
        db.flush()
    elif cmd == "update_shot":
        shot = db.get(ShotModel, p.get("shot_id", ""))
        if not shot or shot.project_id != project_id:
            raise HTTPException(status_code=404, detail={"code": "not_found", "message": "镜头不存在"})
        for field in ("title", "prompt", "negative_prompt", "duration_frames", "camera", "locked", "status"):
            if field in p:
                setattr(shot, field, p[field])
    elif cmd == "delete_shot":
        shot = db.get(ShotModel, p.get("shot_id", ""))
        if shot and shot.project_id == project_id:
            db.delete(shot)
    elif cmd == "reorder_shots":
        order_ids: list[str] = p.get("shot_ids", [])
        for idx, sid in enumerate(order_ids, start=1):
            shot = db.get(ShotModel, sid)
            if shot and shot.project_id == project_id:
                shot.order_index = idx
    else:
        proj.settings = {**proj.settings, f"last_cmd_{cmd}": p}

    db.flush()
    shots_now = db.scalars(select(ShotModel).where(ShotModel.project_id == project_id).order_by(ShotModel.order_index)).all()
    rev = record_revision(db, proj, cmd, p)
    proj.timeline_data = {**proj.timeline_data, "revision_id": rev.id}
    emit_event(db, "project.updated", {"project_id": project_id, "revision": rev.id, "command": cmd}, project_id=project_id)
    resp = {
        "revision": {"id": rev.id, "parent_id": rev.parent_id, "command": rev.command, "digest": rev.digest, "created_at": rev.created_at.isoformat()},
        "diff": p,
        "project": _serialize_project(proj, shots_now),
    }
    save_idempotency(db, f"project_cmd:{project_id}", req.idempotency_key, req.model_dump(), resp)
    db.commit()
    return resp


# 7. GET /api/v1/projects/{project_id}/revisions
@router.get("/projects/{project_id}/revisions")
def list_revisions(project_id: str, cursor: str | None = None, db: Session = Depends(get_db)):
    rows = db.scalars(select(RevisionModel).where(RevisionModel.project_id == project_id).order_by(desc(RevisionModel.created_at))).all()
    return {
        "items": [
            {
                "id": r.id,
                "project_id": r.project_id,
                "parent_id": r.parent_id,
                "author_id": r.author_id,
                "command": r.command,
                "delta": r.delta,
                "digest": r.digest,
                "created_at": r.created_at.isoformat(),
            }
            for r in rows
        ],
        "next_cursor": None,
    }


# 8. POST /api/v1/projects/{project_id}/restore
class RestoreReq(BaseModel):
    expected_revision: str | None = None
    target_revision: str
    idempotency_key: str | None = None


@router.post("/projects/{project_id}/restore")
def restore_project(project_id: str, req: RestoreReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    assert_expected_revision(proj, req.expected_revision)
    target = db.get(RevisionModel, req.target_revision)
    if not target or target.project_id != project_id:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "目标版本不存在"})
    snap = target.snapshot or {}
    for k in ("title", "prompt", "active_mode", "guided_step", "settings", "script_data", "timeline_data"):
        if k in snap:
            setattr(proj, k, snap[k])
    rev = record_revision(db, proj, "project.restore", {"restored_from": req.target_revision})
    db.commit()
    return {"id": rev.id, "project_id": proj.id, "parent_id": rev.parent_id, "command": rev.command, "digest": rev.digest}


# 9. GET /api/v1/assets
@router.get("/assets")
def list_assets(
    project_id: str | None = None,
    cursor: str | None = None,
    filters: str | None = None,
    query: str | None = None,
    db: Session = Depends(get_db),
):
    q = select(AssetModel).order_by(desc(AssetModel.created_at))
    if project_id:
        q = q.where(AssetModel.project_id == project_id)
    rows = db.scalars(q).all()
    if query:
        ql = query.lower()
        rows = [r for r in rows if ql in r.original_name.lower() or ql in r.mime.lower()]
    return {
        "items": [
            {
                "id": a.id,
                "project_id": a.project_id,
                "sha256": a.sha256,
                "size": a.size,
                "mime": a.mime,
                "media_info": a.media_info,
                "source": a.source,
                "immutable": a.immutable,
                "proxy_ids": a.proxy_ids,
                "original_name": a.original_name,
                "created_at": a.created_at.isoformat(),
            }
            for a in rows
        ],
        "next_cursor": None,
    }


# 10. POST /api/v1/assets/uploads
class UploadCreateReq(BaseModel):
    sha256: str
    size: int
    media_type: str
    filename: str
    idempotency_key: str | None = None


@router.post("/assets/uploads")
def create_upload(req: UploadCreateReq, db: Session = Depends(get_db)):
    cached = check_idempotency(db, "asset_upload", req.idempotency_key, req.model_dump())
    if cached is not None:
        return cached
    sess = UploadSessionModel(
        sha256=req.sha256.lower(),
        size=req.size,
        media_type=req.media_type,
        filename=Path(req.filename).name,
        received_ranges=[],
    )
    db.add(sess)
    db.flush()
    resp = {"upload_id": sess.id, "chunk_size": sess.chunk_size, "received_ranges": sess.received_ranges}
    save_idempotency(db, "asset_upload", req.idempotency_key, req.model_dump(), resp)
    db.commit()
    return resp


# 11. PUT /api/v1/assets/uploads/{upload_id}/chunks/{index}
@router.put("/assets/uploads/{upload_id}/chunks/{index}")
async def put_upload_chunk(
    upload_id: str,
    index: int,
    request: Request,
    x_chunk_sha256: str | None = Header(default=None),
    db: Session = Depends(get_db),
):
    sess = db.get(UploadSessionModel, upload_id)
    if not sess:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "上传会话不存在"})
    body = await request.body()
    try:
        info = _vault().write_chunk(upload_id, index, body, expected_sha256=x_chunk_sha256)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"code": "invalid_schema", "message": str(exc)}) from exc
    ranges = sorted(set([*(sess.received_ranges or []), index]))
    sess.received_ranges = ranges
    db.commit()
    return {"received_range": ranges, **info}


# 12. POST /api/v1/assets/uploads/{upload_id}/commit
class UploadCommitReq(BaseModel):
    sha256: str
    project_id: str | None = None
    idempotency_key: str | None = None


@router.post("/assets/uploads/{upload_id}/commit")
def commit_upload(upload_id: str, req: UploadCommitReq, db: Session = Depends(get_db)):
    cached = check_idempotency(db, f"upload_commit:{upload_id}", req.idempotency_key, req.model_dump())
    if cached is not None:
        return cached
    sess = db.get(UploadSessionModel, upload_id)
    if not sess:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "上传会话不存在"})
    try:
        final_path, total, digest = _vault().commit_upload(upload_id, req.sha256)
    except (FileNotFoundError, ValueError) as exc:
        raise HTTPException(status_code=400, detail={"code": "invalid_schema", "message": str(exc)}) from exc
    media_info = probe_media(final_path) if sess.media_type.startswith(("video/", "audio/")) else {"bytes": total}
    asset = AssetModel(
        project_id=req.project_id,
        sha256=digest,
        size=total,
        mime=sess.media_type,
        media_info=media_info,
        source={"origin": "local_upload"},
        immutable=True,
        original_name=sess.filename,
    )
    sess.committed = True
    db.add(asset)
    db.flush()
    resp = {
        "id": asset.id,
        "project_id": asset.project_id,
        "sha256": asset.sha256,
        "size": asset.size,
        "mime": asset.mime,
        "media_info": asset.media_info,
        "immutable": True,
        "original_name": asset.original_name,
    }
    save_idempotency(db, f"upload_commit:{upload_id}", req.idempotency_key, req.model_dump(), resp)
    db.commit()
    return resp


# 13. GET /api/v1/assets/{asset_id}/content
@router.get("/assets/{asset_id}/content")
def get_asset_content(
    asset_id: str,
    variant: str = "original",
    range_header: str | None = Header(default=None, alias="Range"),
    db: Session = Depends(get_db),
):
    asset = db.get(AssetModel, asset_id)
    if not asset:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "素材不存在"})
    path = _vault().object_path(asset.sha256)
    if not path.is_file():
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "素材文件尚未落盘"})
    size = path.stat().st_size
    if range_header and range_header.startswith("bytes="):
        start_s, _, end_s = range_header[6:].partition("-")
        start = int(start_s) if start_s else 0
        end = int(end_s) if end_s else size - 1
        end = min(end, size - 1)
        with path.open("rb") as f:
            f.seek(start)
            data = f.read(end - start + 1)
        return Response(
            content=data,
            status_code=206,
            media_type=asset.mime,
            headers={
                "Content-Range": f"bytes {start}-{end}/{size}",
                "Accept-Ranges": "bytes",
                "ETag": f'"{asset.sha256}"',
                "X-Asset-SHA256": asset.sha256,
            },
        )
    return FileResponse(path, media_type=asset.mime, headers={"ETag": f'"{asset.sha256}"', "X-Asset-SHA256": asset.sha256})


# 14. POST /api/v1/assets/{asset_id}/proxy
class ProxyReq(BaseModel):
    preset: str = "720p_h264"
    idempotency_key: str | None = None


@router.post("/assets/{asset_id}/proxy")
def create_asset_proxy(asset_id: str, req: ProxyReq, db: Session = Depends(get_db)):
    asset = db.get(AssetModel, asset_id)
    if not asset:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "素材不存在"})
    src = _vault().object_path(asset.sha256)
    dst = _vault().proxies_dir / f"{asset.id}_{req.preset}.mp4"
    job = JobModel(
        project_id=asset.project_id or "global",
        kind="media.proxy",
        input_assets=[asset.id],
        params={"preset": req.preset},
        budget={"gpu_seconds": 0, "retries": 2},
        idempotency_key=req.idempotency_key or str(uuid.uuid4()),
        state="queued",
    )
    if src.is_file() and asset.mime.startswith("video/"):
        try:
            res = transcode_proxy(src, dst, req.preset)
            job.state = "succeeded"
            job.progress = 1.0
            job.events = [{"seq": 1, "state": "succeeded", "detail": res["engine"]}]
        except Exception as exc:
            job.state = "retry_wait"
            job.wait_reason = str(exc)
    else:
        job.state = "WAITING_DEVICE"
        job.wait_reason = "等待辅助机/本地视频素材就绪后由 FFmpeg 转码代理"
    db.add(job)
    db.commit()
    return _serialize_job(job)


# 15. GET /api/v1/capabilities
@router.get("/capabilities")
def list_capabilities(engine: str | None = None, device: str | None = None, quality: str | None = None):
    policy = load_route_policy()
    items = []
    for cap_id, pools in policy.get("concrete_task_routes", {}).items():
        eng = "comfyui_wangp" if "video" in pools else ("aux_media_audio" if "aux_cuda" in pools else "controller_cpu")
        if engine and engine != eng:
            continue
        if device and device not in pools:
            continue
        items.append(
            {
                "id": cap_id,
                "engine_id": eng,
                "engine_lock": "2026-12-22-locked-mature-oss",
                "schema_version": settings.schema_version,
                "allowed_pools": pools,
                "task_queue": POOL_QUEUES[pools[0]] if pools else None,
                "offline": True,
            }
        )
    return {"items": items, "total": len(items)}


# 16. GET /api/v1/models
@router.get("/models")
def list_models(capability: str | None = None, device: str | None = None, query: str | None = None):
    models = production.load_config("models.json")["models"]
    if device:
        models = [m for m in models if m.get("device_pool") == device]
    if query:
        ql = query.lower()
        models = [m for m in models if ql in m["id"].lower() or ql in m["family"].lower()]
    return {"items": models, "total": len(models)}


# 17. POST /api/v1/models/import
class ModelImportReq(BaseModel):
    registered_source_id: str
    revision: str
    sha256: str
    files: list[dict[str, Any]] = Field(default_factory=list)
    idempotency_key: str | None = None


@router.post("/models/import")
def import_model(req: ModelImportReq, db: Session = Depends(get_db)):
    manifest = {
        "id": f"imported-{req.registered_source_id}-{req.revision[:8]}",
        "family": req.registered_source_id,
        "provider": "registered_local_import",
        "revision": req.revision,
        "sha256": req.sha256,
        "files": req.files,
        "offline_ready": True,
    }
    emit_event(db, "model.imported", manifest)
    db.commit()
    return manifest


# 18. POST /api/v1/models/download
class ModelDownloadReq(BaseModel):
    approved_manifest_id: str
    idempotency_key: str | None = None


@router.post("/models/download")
def download_model(req: ModelDownloadReq, db: Session = Depends(get_db)):
    job = JobModel(
        project_id="system",
        kind="media.ingest",
        model_ids=[req.approved_manifest_id],
        params={"approved_manifest_id": req.approved_manifest_id, "downloader": "huggingface_hub"},
        budget={"retries": 3},
        idempotency_key=req.idempotency_key or str(uuid.uuid4()),
        state="WAITING_DEVICE",
        wait_reason="等待目标算力节点认领权重下载（权重不重复下到主控机）",
    )
    db.add(job)
    db.commit()
    return _serialize_job(job)


# 19. POST /api/v1/workers/register
class WorkerRegisterReq(BaseModel):
    worker_id: str
    version: str = "1.0.0"
    capability_manifest: dict[str, Any] = Field(default_factory=dict)
    hardware: dict[str, Any] = Field(default_factory=dict)


@router.post("/workers/register")
def register_worker(req: WorkerRegisterReq, db: Session = Depends(get_db)):
    hw = req.hardware
    pool = hw.get("pool", "cpu")
    w = db.get(WorkerModel, req.worker_id)
    if w is None:
        w = WorkerModel(id=req.worker_id)
        db.add(w)
    w.version = req.version
    w.pool = pool
    w.gpu_uuid = str(hw.get("gpu_uuid", "CPU-ONLY"))
    w.gpu_name = str(hw.get("gpu_name", "CPU"))
    w.vram_bytes = int(hw.get("vram_bytes", 0))
    w.ram_bytes = int(hw.get("ram_bytes", 0))
    w.disk_free_bytes = int(hw.get("disk_free_bytes", 0))
    w.driver = str(hw.get("driver", "none"))
    w.local_engines = list(hw.get("local_engines", []))
    w.capability_manifest = req.capability_manifest
    w.health = "online"
    w.last_seen = datetime.now(timezone.utc)
    emit_event(db, "worker.registered", {"worker_id": w.id, "pool": w.pool, "gpu_name": w.gpu_name})
    db.commit()
    return {
        "registration_id": w.registration_id,
        "worker_id": w.id,
        "pool": w.pool,
        "temporal": {
            "port": int(settings.temporal_address.rsplit(":", 1)[1]),
            "namespace": settings.temporal_namespace,
            "task_queue": POOL_QUEUES[w.pool],
        },
    }


# 20. POST /api/v1/workers/{worker_id}/heartbeat
class WorkerHeartbeatReq(BaseModel):
    version: str = "1.0.0"
    metrics: dict[str, Any] = Field(default_factory=dict)
    active_attempt: str | None = None
    available_models: list[str] = Field(default_factory=list)


@router.post("/workers/{worker_id}/heartbeat")
def worker_heartbeat(worker_id: str, req: WorkerHeartbeatReq, db: Session = Depends(get_db)):
    w = db.get(WorkerModel, worker_id)
    if not w:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "算力节点未注册"})
    w.version = req.version
    w.metrics = req.metrics
    w.active_attempt = req.active_attempt
    w.health = "online"
    w.last_seen = datetime.now(timezone.utc)
    db.commit()
    return {
        "lease_renewals": [req.active_attempt] if req.active_attempt else [],
        "commands": [],
        "lease_seconds": settings.lease_seconds,
    }


# 21. POST /api/v1/workers/{worker_id}/lease
class WorkerLeaseReq(BaseModel):
    job_id: str
    supported_schema: str = "1.0.0"
    free_resources: dict[str, Any] = Field(default_factory=dict)
    cache_keys: list[str] = Field(default_factory=list)


@router.post("/workers/{worker_id}/lease")
def worker_lease(worker_id: str, req: WorkerLeaseReq, db: Session = Depends(get_db)):
    w = db.get(WorkerModel, worker_id)
    if not w:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "算力节点未注册"})
    quals = db.scalars(select(QualificationModel).where(QualificationModel.device_uuid == w.gpu_uuid, QualificationModel.enabled.is_(True))).all()
    qualified_map: dict[str, set[tuple[str, str, str, str]]] = {w.gpu_uuid: set()}
    for q in quals:
        qualified_map[w.gpu_uuid].add((q.pool, q.task_type, q.workflow_sha, q.model_lock))
    # 派哪个任务、同机并发由 Temporal 决定；这里只核对准入，并作废上一次执行的提交权
    job = db.get(JobModel, req.job_id)
    if job is not None and job.state in production.ACTIVE_JOB_STATES:
        model_sha = job.model_ids[0] if job.model_ids else "default"
        try:
            check_admission(
                job={"id": job.id, "kind": job.kind, "workflow_sha": job.workflow_sha, "model_sha": model_sha},
                worker={"uuid": w.gpu_uuid, "pool": w.pool, "healthy": production.is_online(w)},
                qualified=qualified_map,
                active_leases=set(),
            )
        except ValueError as exc:
            raise HTTPException(status_code=403, detail={"code": "not_admitted", "message": str(exc)}) from exc
        job.state = "leased"
        job.worker_id = w.id
        job.attempt_id = str(uuid.uuid4())
        job.fence = (job.fence or 0) + 1
        job.wait_reason = None
        w.active_attempt = job.attempt_id
        db.commit()
        return {
            "job_id": job.id,
            "attempt_id": job.attempt_id,
            "worker_id": w.id,
            "fence": job.fence,
            "expiry": (datetime.now(timezone.utc) + timedelta(seconds=settings.lease_seconds)).isoformat(),
            "job_snapshot": _serialize_job(job),
            "download_refs": [f"/api/v1/assets/{aid}/content" for aid in job.input_assets],
        }
    return None


# 22. POST /api/v1/jobs
class JobCreateReq(BaseModel):
    project_id: str
    capability: str
    params: dict[str, Any] = Field(default_factory=dict)
    asset_ids: list[str] = Field(default_factory=list)
    model_selection: list[str] = Field(default_factory=list)
    budget: dict[str, Any] = Field(default_factory=dict)
    idempotency_key: str | None = None


@router.post("/jobs")
async def create_job(req: JobCreateReq, db: Session = Depends(get_db)):
    cached = check_idempotency(db, "create_job", req.idempotency_key, req.model_dump())
    if cached is not None:
        return cached
    job = production.add_job(
        db,
        req.project_id,
        req.capability,
        req.params,
        asset_ids=req.asset_ids,
        model_ids=req.model_selection,
        budget=req.budget,
        idempotency_key=req.idempotency_key,
    )
    db.commit()
    await production.launch_job(db, job)
    resp = _serialize_job(job)
    save_idempotency(db, "create_job", req.idempotency_key, req.model_dump(), resp)
    db.commit()
    return resp


# 23. GET /api/v1/jobs/{job_id}
@router.get("/jobs/{job_id}")
def get_job(job_id: str, db: Session = Depends(get_db)):
    job = db.get(JobModel, job_id)
    if not job:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "任务不存在"})
    return {**_serialize_job(job), "attempts": [{"attempt_id": job.attempt_id, "fence": job.fence, "worker_id": job.worker_id}] if job.attempt_id else []}


# 24. GET /api/v1/jobs
@router.get("/jobs")
def list_jobs(project_id: str | None = None, state: str | None = None, cursor: str | None = None, db: Session = Depends(get_db)):
    q = select(JobModel).order_by(desc(JobModel.created_at))
    if project_id:
        q = q.where(JobModel.project_id == project_id)
    if state:
        q = q.where(JobModel.state == state)
    rows = db.scalars(q).all()
    return {"items": [_serialize_job(r) for r in rows], "next_cursor": None, "total": len(rows)}


# 25. POST /api/v1/jobs/{job_id}/cancel
class JobReasonReq(BaseModel):
    reason: str = "user_requested"
    idempotency_key: str | None = None


@router.post("/jobs/{job_id}/cancel")
async def cancel_job(job_id: str, req: JobReasonReq, db: Session = Depends(get_db)):
    job = db.get(JobModel, job_id)
    if not job:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "任务不存在"})
    await production.cancel_job(db, job, req.reason)
    db.commit()
    return _serialize_job(job)


# 26. POST /api/v1/jobs/{job_id}/retry
@router.post("/jobs/{job_id}/retry")
async def retry_job(job_id: str, req: JobReasonReq, db: Session = Depends(get_db)):
    job = db.get(JobModel, job_id)
    if not job:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "任务不存在"})
    if job.state in production.ACTIVE_JOB_STATES:
        raise HTTPException(status_code=409, detail={"code": "job_active", "message": "任务还在进行中，不用重试"})
    production.queue_job(db, job, req.reason)
    db.commit()
    await production.launch_job(db, job)
    return _serialize_job(job)


async def _set_job_paused(job_id: str, paused: bool, db: Session) -> dict[str, Any]:
    job = db.get(JobModel, job_id)
    if not job:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "任务不存在"})
    if job.state not in production.ACTIVE_JOB_STATES:
        raise HTTPException(status_code=409, detail={"code": "job_finished", "message": "任务已经结束"})
    await production.pause_jobs(db, [job], paused)
    db.commit()
    return _serialize_job(job)


@router.post("/jobs/{job_id}/pause")
async def pause_job(job_id: str, db: Session = Depends(get_db)):
    return await _set_job_paused(job_id, True, db)


@router.post("/jobs/{job_id}/resume")
async def resume_job(job_id: str, db: Session = Depends(get_db)):
    return await _set_job_paused(job_id, False, db)


# 27. POST /api/v1/workers/{worker_id}/jobs/{job_id}/events
class WorkerJobEventReq(BaseModel):
    attempt_id: str
    fence: int
    seq: int
    state: str
    progress: float | None = None
    log_delta: str = ""


@router.post("/workers/{worker_id}/jobs/{job_id}/events")
def worker_job_events(worker_id: str, job_id: str, req: WorkerJobEventReq, db: Session = Depends(get_db)):
    job = db.get(JobModel, job_id)
    if not job or job.fence != req.fence or job.attempt_id != req.attempt_id:
        raise HTTPException(status_code=409, detail={"code": "fence_mismatch", "message": "租约已失效或 fence 不匹配"})
    job.state = req.state
    if req.progress is not None:
        job.progress = max(0.0, min(1.0, float(req.progress)))
    job.events = [*(job.events or []), req.model_dump()]
    if req.state in {"failed", "retry_wait", "cancelled", "succeeded"}:
        w = db.get(WorkerModel, worker_id)
        if w and w.active_attempt == req.attempt_id:
            w.active_attempt = None
        if req.state == "failed":
            job.wait_reason = req.log_delta
    emit_event(db, "job.progress", {"job_id": job.id, "state": job.state, "progress": job.progress}, project_id=job.project_id)
    db.commit()
    return {"ack": True, "seq": req.seq}


# 28. POST /api/v1/workers/{worker_id}/jobs/{job_id}/commit
class WorkerJobCommitReq(BaseModel):
    attempt_id: str
    fence: int
    output_asset_ids: list[str] = Field(default_factory=list)
    output_hashes: list[str] = Field(default_factory=list)
    metrics: dict[str, Any] = Field(default_factory=dict)
    idempotency_key: str | None = None


@router.post("/workers/{worker_id}/jobs/{job_id}/commit")
def worker_job_commit(worker_id: str, job_id: str, req: WorkerJobCommitReq, db: Session = Depends(get_db)):
    job = db.get(JobModel, job_id)
    if not job or job.fence != req.fence or job.attempt_id != req.attempt_id:
        raise HTTPException(status_code=409, detail={"code": "fence_mismatch", "message": "租约已失效或 fence 不匹配"})
    job.outputs = req.output_asset_ids
    job.state = "succeeded"
    job.events = [*(job.events or []), {"seq": len(job.events or []), "state": "succeeded", "ts": datetime.now(timezone.utc).isoformat(), "metrics": req.metrics}]
    job.progress = 1.0
    w = db.get(WorkerModel, worker_id)
    if w:
        w.active_attempt = None

    # Automatically link real generated outputs back to Take, Shot, and Project Timeline
    if req.output_asset_ids:
        first_asset_id = req.output_asset_ids[0]
        take = db.scalar(select(TakeModel).where(TakeModel.job_id == job.id))
        shot_id = (job.params or {}).get("shot_id") or (take.shot_id if take else None)
        if take:
            take.output_asset_ids = req.output_asset_ids
        shot = db.get(ShotModel, shot_id) if shot_id else None
        if shot:
            if take and not shot.selected_take_id:
                shot.selected_take_id = take.id
            if shot.selected_take_id == (take.id if take else None):
                production.show_on_shot(db, shot, first_asset_id)
        proj = db.get(ProjectModel, job.project_id)
        if proj and (job.params or {}).get("sheet"):
            production.set_sheet(db, proj, job.params["sheet"], first_asset_id)

    emit_event(db, "job.succeeded", {"job_id": job.id, "outputs": job.outputs}, project_id=job.project_id)
    db.commit()
    return _serialize_job(job)


# 29. GET /api/v1/events (SSE stream)
@router.get("/events")
async def sse_events(
    cursor: int = 0,
    last_event_id: str | None = Header(default=None, alias="Last-Event-ID"),
    once: bool = Query(default=False),
    db: Session = Depends(get_db),
):
    start_id = int(last_event_id) if (last_event_id and last_event_id.isdigit()) else cursor
    rows = db.scalars(select(EventLogModel).where(EventLogModel.id > start_id).order_by(EventLogModel.id).limit(50)).all()

    async def gen():
        for ev in rows:
            data = json.dumps({"id": ev.id, "type": ev.event_type, "project_id": ev.project_id, "payload": ev.payload}, ensure_ascii=False)
            yield f"id: {ev.id}\nevent: {ev.event_type}\ndata: {data}\n\n"
        yield f"event: heartbeat\ndata: {json.dumps({'ts': datetime.now(timezone.utc).isoformat()})}\n\n"
        if not once:
            await asyncio.sleep(0.05)

    return StreamingResponse(gen(), media_type="text/event-stream")


# 30. GET /api/v1/projects/{project_id}/shots
@router.get("/projects/{project_id}/shots")
def list_shots(project_id: str, revision_id: str | None = None, db: Session = Depends(get_db)):
    shots = db.scalars(select(ShotModel).where(ShotModel.project_id == project_id).order_by(ShotModel.order_index)).all()
    return {"items": [_serialize_shot(s) for s in shots]}


# 31. POST /api/v1/projects/{project_id}/shots/{shot_id}/takes
class TakeCreateReq(BaseModel):
    expected_revision: str | None = None
    capability: str = "video.generate"
    params: dict[str, Any] = Field(default_factory=dict)
    idempotency_key: str | None = None


@router.post("/projects/{project_id}/shots/{shot_id}/takes")
async def create_shot_take(project_id: str, shot_id: str, req: TakeCreateReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    shot = db.get(ShotModel, shot_id)
    if not proj or not shot or shot.project_id != project_id:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目或镜头不存在"})
    assert_expected_revision(proj, req.expected_revision)

    job_resp = await create_job(
        JobCreateReq(
            project_id=project_id,
            capability=req.capability,
            params={"shot_id": shot_id, "prompt": shot.prompt, **req.params},
            asset_ids=shot.ref_asset_ids,
            idempotency_key=req.idempotency_key,
        ),
        db=db,
    )
    take = TakeModel(
        shot_id=shot_id,
        job_id=job_resp["id"],
        input_digest=job_resp["input_digest"],
        params=req.params,
        model_lock_ids=job_resp["model_ids"],
    )
    shot.status = "waiting_device" if job_resp["state"] == "WAITING_DEVICE" else "queued"
    db.add(take)
    db.commit()
    return {"job": job_resp, "take_id": take.id}


class OwnMediaReq(BaseModel):
    asset_id: str


def _own_media(db: Session, project_id: str, asset_id: str, kinds: tuple[str, ...]) -> ProjectModel:
    proj, asset = db.get(ProjectModel, project_id), db.get(AssetModel, asset_id)
    if not proj or not asset:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目或素材不存在"})
    if not asset.mime.startswith(kinds):
        raise HTTPException(status_code=422, detail={"code": "wrong_media", "message": "这种素材不能用在这里"})
    return proj


@router.post("/projects/{project_id}/shots/{shot_id}/media")
def use_own_media_for_shot(project_id: str, shot_id: str, req: OwnMediaReq, db: Session = Depends(get_db)):
    """混合制作：这个镜头用用户自己的素材，不再生成。"""
    proj = _own_media(db, project_id, req.asset_id, ("video/", "image/"))
    shot = db.get(ShotModel, shot_id)
    if not shot or shot.project_id != project_id:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "镜头不存在"})
    take = TakeModel(shot_id=shot.id, job_id="", output_asset_ids=[req.asset_id], params={"source": "own_media"}, approved=True)
    db.add(take)
    db.flush()
    shot.selected_take_id = take.id
    production.show_on_shot(db, shot, req.asset_id)
    record_revision(db, proj, "shot.own_media", {"shot_id": shot.id, "asset_id": req.asset_id})
    db.commit()
    return _serialize_shot(shot)


@router.post("/projects/{project_id}/sheets/{name}/media")
def use_own_sheet(project_id: str, name: str, req: OwnMediaReq, db: Session = Depends(get_db)):
    """用用户自己的图当角色、场景或道具的形象图。"""
    proj = _own_media(db, project_id, req.asset_id, ("image/",))
    production.set_sheet(db, proj, name, req.asset_id)
    db.commit()
    return {"sheets": proj.script_data["sheets"]}


# 32. POST /api/v1/projects/{project_id}/shots/{shot_id}/select
class TakeSelectReq(BaseModel):
    expected_revision: str | None = None
    take_id: str
    idempotency_key: str | None = None


@router.post("/projects/{project_id}/shots/{shot_id}/select")
def select_shot_take(project_id: str, shot_id: str, req: TakeSelectReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    shot = db.get(ShotModel, shot_id)
    if not proj or not shot or shot.project_id != project_id:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目或镜头不存在"})
    assert_expected_revision(proj, req.expected_revision)
    shot.selected_take_id = req.take_id
    rev = record_revision(db, proj, "shot.select_take", {"shot_id": shot_id, "take_id": req.take_id})
    db.commit()
    return {"id": rev.id, "project_id": proj.id, "command": rev.command, "digest": rev.digest}


# 33. GET /api/v1/projects/{project_id}/timeline
@router.get("/projects/{project_id}/timeline")
def get_timeline(project_id: str, revision_id: str | None = None, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    if not proj.timeline_data:
        shots = db.scalars(select(ShotModel).where(ShotModel.project_id == project_id).order_by(ShotModel.order_index)).all()
        proj.timeline_data = default_timeline(proj, shots)
        db.commit()
    return proj.timeline_data


# 34. POST /api/v1/projects/{project_id}/timeline/commands
class TimelineCommandReq(BaseModel):
    expected_revision: str | None = None
    command: str
    payload: dict[str, Any] = Field(default_factory=dict)
    idempotency_key: str | None = None


@router.post("/projects/{project_id}/timeline/commands")
def timeline_command(project_id: str, req: TimelineCommandReq, db: Session = Depends(get_db)):
    cached = check_idempotency(db, f"tl_cmd:{project_id}", req.idempotency_key, req.model_dump())
    if cached is not None:
        return cached
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    assert_expected_revision(proj, req.expected_revision)

    tl = dict(proj.timeline_data or default_timeline(proj))
    tracks = [dict(t, clips=[dict(c) for c in t.get("clips", [])]) for t in tl.get("tracks", [])]
    p = req.payload
    if req.command == "replace_tracks" and isinstance(p.get("tracks"), list):
        tracks = p["tracks"]
    elif req.command == "update_color" and isinstance(p.get("color_config"), dict):
        tl["color_config"] = {**tl.get("color_config", {}), **p["color_config"]}
    elif req.command == "split_clip":
        cid = p.get("clip_id")
        split_frame = int(p.get("split_frame", 0))
        for trk in tracks:
            new_clips = []
            for clip in trk["clips"]:
                s0 = clip["timeline_start_frame"]
                dur = clip["timeline_duration_frames"]
                if clip["id"] == cid and s0 < split_frame < s0 + dur:
                    left_dur = split_frame - s0
                    right_dur = dur - left_dur
                    left = {**clip, "timeline_duration_frames": left_dur}
                    right = {**clip, "id": f"{clip['id']}-b", "timeline_start_frame": split_frame, "timeline_duration_frames": right_dur, "source_pts": clip.get("source_pts", 0) + left_dur}
                    new_clips.extend([left, right])
                else:
                    new_clips.append(clip)
            trk["clips"] = new_clips
    elif req.command == "delete_clip":
        cid = p.get("clip_id")
        ripple = bool(p.get("ripple", False))
        for trk in tracks:
            removed_dur = 0
            removed_start = None
            kept = []
            for clip in trk["clips"]:
                if clip["id"] == cid:
                    removed_dur = clip["timeline_duration_frames"]
                    removed_start = clip["timeline_start_frame"]
                    continue
                kept.append(clip)
            if ripple and removed_start is not None:
                for clip in kept:
                    if clip["timeline_start_frame"] > removed_start:
                        clip["timeline_start_frame"] = max(0, clip["timeline_start_frame"] - removed_dur)
            trk["clips"] = kept
    elif req.command == "toggle_track":
        tid = p.get("track_id")
        for trk in tracks:
            if trk["id"] == tid:
                if "muted" in p:
                    trk["muted"] = bool(p["muted"])
                if "locked" in p:
                    trk["locked"] = bool(p["locked"])

    tl["tracks"] = tracks
    rev = record_revision(db, proj, f"timeline.{req.command}", p)
    tl["revision_id"] = rev.id
    tl["render_hash"] = canonical_sha256(tl)
    proj.timeline_data = tl
    resp = {"revision": {"id": rev.id, "command": rev.command, "digest": rev.digest}, "diff": p, "timeline": tl}
    save_idempotency(db, f"tl_cmd:{project_id}", req.idempotency_key, req.model_dump(), resp)
    db.commit()
    return resp


# 35. POST /api/v1/projects/{project_id}/renders
class RenderReq(BaseModel):
    timeline_revision: str | None = None
    preset: str = "h264_standard"
    range: dict[str, int] | None = None
    idempotency_key: str | None = None


@router.post("/projects/{project_id}/renders")
async def create_render(project_id: str, req: RenderReq, db: Session = Depends(get_db)):
    if not db.get(ProjectModel, project_id):
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    job = production.add_render_job(db, project_id, req.preset, req.idempotency_key)
    db.commit()
    await production.launch_job(db, job)
    return _serialize_job(job)


# 36. POST /api/v1/projects/{project_id}/exports
class ExportReq(BaseModel):
    timeline_revision: str | None = None
    format: str = "otio"
    preset: str = "1080p_rec709"
    color_space: str = "Rec.709"
    loudness_lufs: float = -14.0
    idempotency_key: str | None = None


def _frames_to_srt_ts(frames: int, fps: Fraction) -> str:
    ms_total = max(0, round(frames / fps * 1000))
    hrs = ms_total // 3600000
    mins = (ms_total % 3600000) // 60000
    secs = (ms_total % 60000) // 1000
    ms = ms_total % 1000
    return f"{hrs:02d}:{mins:02d}:{secs:02d},{ms:03d}"


@router.post("/projects/{project_id}/exports")
async def create_export(project_id: str, req: ExportReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    vault = _vault()
    fmt = req.format.lower()
    if fmt in {"otio", "edl", "fcpxml", "resolve", "premiere"}:
        out_otio = vault.exports_dir / f"{project_id}.otio"
        otio_res = export_otio_file(proj.title, proj.timeline_data or {}, out_otio)
        job = JobModel(
            project_id=project_id,
            kind="render.final",
            params={
                "format": req.format,
                "preset": req.preset,
                "color_space": req.color_space,
                "loudness_lufs": req.loudness_lufs,
                "otio": otio_res,
            },
            state="succeeded",
            progress=1.0,
            idempotency_key=req.idempotency_key or str(uuid.uuid4()),
        )
        db.add(job)
        db.commit()
        payload = _serialize_job(job)
        payload["download_filename"] = f"{project_id}.otio"
        payload["download_mime"] = "application/json"
        payload["download_content"] = out_otio.read_text(encoding="utf-8") if out_otio.exists() else ""
        return payload
    if fmt == "srt":
        tracks = (proj.timeline_data or {}).get("tracks", [])
        sub_tracks = [t for t in tracks if t.get("kind") == "subtitle"]
        clips = sub_tracks[0].get("clips", []) if sub_tracks else []
        fps = production.project_fps(proj)
        lines: list[str] = []
        for idx, clip in enumerate(clips or [{"timeline_start_frame": 0, "timeline_duration_frames": 120, "text": proj.title}], start=1):
            start_f = int(clip.get("timeline_start_frame", 0))
            dur_f = int(clip.get("timeline_duration_frames", 120))
            text = str(clip.get("text") or clip.get("label") or proj.title)
            lines.append(f"{idx}\n{_frames_to_srt_ts(start_f, fps)} --> {_frames_to_srt_ts(start_f + dur_f, fps)}\n{text}\n")
        srt_text = "\n".join(lines)
        out_srt = vault.exports_dir / f"{project_id}.srt"
        out_srt.write_text(srt_text, encoding="utf-8")
        job = JobModel(
            project_id=project_id,
            kind="render.final",
            params={"format": "srt", "preset": req.preset, "path": str(out_srt), "subtitle_count": len(lines)},
            state="succeeded",
            progress=1.0,
            idempotency_key=req.idempotency_key or str(uuid.uuid4()),
        )
        db.add(job)
        db.commit()
        payload = _serialize_job(job)
        payload["download_filename"] = f"{project_id}.srt"
        payload["download_mime"] = "text/plain;charset=utf-8"
        payload["download_content"] = srt_text
        return payload
    return await create_render(project_id, RenderReq(timeline_revision=req.timeline_revision, preset=req.preset, idempotency_key=req.idempotency_key), db=db)


@router.get("/director/styles")
def list_director_styles():
    """可选的成片风格；不选时由 AI 按创意自己挑。"""
    fields = ("skill_id", "display_name", "description", "category", "tags", "supported_use_cases")
    return {"items": [{**{k: s[k] for k in fields}, "has_preview": s["preview"]["kind"] == "image"} for s in production.director().styles()]}


@router.get("/director/styles/{skill_id}/preview")
def director_style_preview(skill_id: str):
    d = production.director()
    style = next((s for s in d.styles() if s["skill_id"] == skill_id and s["preview"]["kind"] == "image"), None)
    if not style:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "没有这个风格的预览图"})
    return FileResponse(d.style_dir / skill_id / style["version"] / "previews" / "preview.webp", media_type="image/webp")


class DirectorImportReq(BaseModel):
    files: dict[str, Any]


@router.post("/projects/{project_id}/director/import")
def import_director_files(project_id: str, req: DirectorImportReq, db: Session = Depends(get_db)):
    """手工交接：把别处写好的故事、大纲、角色、场景、剧本、分镜导进来，过同一套检查后才写进项目。"""
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    d, cwd = production.director(), production.write_brief(proj)
    stages = {k: s for k, s in d.cfg["stages"].items() if not s.get("choices")}
    missing = [s["title"] for name, s in stages.items() if name not in req.files]
    if missing:
        raise HTTPException(status_code=422, detail={"code": "missing_file", "message": f"还缺：{'、'.join(missing)}"})
    for name, stage in stages.items():
        content = req.files[name]
        (cwd / stage["output"]).write_text(content if isinstance(content, str) else json.dumps(content, ensure_ascii=False), encoding="utf-8")
    for name, stage in stages.items():
        problems = d.problems(name, cwd)
        if problems:
            raise HTTPException(status_code=422, detail={"code": "invalid_director_file", "message": f"{stage['title']}没有通过检查：{problems[:1500]}"})
    shots = production.apply_storyboard(db, proj)
    db.commit()
    return {"project": _serialize_project(proj, shots)}


# 37. POST /api/v1/agent/sessions
class AgentSessionCreateReq(BaseModel):
    project_id: str
    mode: str = "assisted"
    idempotency_key: str | None = None


@router.post("/agent/sessions")
def create_agent_session(req: AgentSessionCreateReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, req.project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    sess = AgentSessionModel(project_id=req.project_id, mode=req.mode, messages=[])
    db.add(sess)
    db.commit()
    return {"id": sess.id, "project_id": sess.project_id, "mode": sess.mode, "messages": sess.messages}


# 38. POST /api/v1/agent/sessions/{session_id}/messages
class AgentMessageReq(BaseModel):
    text: str
    asset_ids: list[str] = Field(default_factory=list)
    idempotency_key: str | None = None


@router.post("/agent/sessions/{session_id}/messages")
def send_agent_message(session_id: str, req: AgentMessageReq, db: Session = Depends(get_db)):
    sess = db.get(AgentSessionModel, session_id)
    if not sess:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "导演会话不存在"})
    proj = db.get(ProjectModel, sess.project_id)
    chars = db.scalars(select(CharacterBibleModel).where(CharacterBibleModel.project_id == sess.project_id)).all()
    shots = db.scalars(select(ShotModel).where(ShotModel.project_id == sess.project_id).order_by(ShotModel.order_index)).all()

    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    context = {
        "title": proj.title,
        "idea": proj.prompt,
        "characters": [{"name": c.name, "appearance": c.appearance} for c in chars],
        "shots": [{"title": s.title, "content": s.camera.get("summary") or s.prompt, "seconds": float(s.duration_frames / production.project_fps(proj))} for s in shots],
        "conversation": [{"role": m["role"], "text": m["text"]} for m in (sess.messages or [])[-8:]],
    }
    d = production.director()
    try:
        answer = d.assist(context, req.text, production.director_dir(proj.id))
    except (DirectorError, ValueError) as exc:
        raise HTTPException(status_code=503, detail={"code": "director_unavailable", "message": str(exc)}) from exc
    route = {"route_source": f"official_cli:{d.cfg['active']}", "skill_refs": [d.cfg["assist"]["skill"]]}
    proposals = [
        {**p, "option_id": f"opt-{i}", "duration_frames": round(p["seconds"] * production.project_fps(proj)), "continuity_locks": p["characters"], "source": d.cfg["active"]}
        for i, p in enumerate(answer["proposals"], 1)
    ]
    turn = {"reply": answer["reply"], "proposals": proposals, **route}
    plan = AgentPlanModel(session_id=sess.id, project_id=sess.project_id, proposals=proposals, diff_preview={"add_shot_candidates": len(proposals), **route})
    db.add(plan)
    db.flush()
    user_msg = {"role": "user", "text": req.text, "asset_ids": req.asset_ids, "ts": datetime.now(timezone.utc).isoformat()}
    ai_msg = {
        "role": "director",
        "text": turn["reply"],
        "plan_id": plan.id,
        "proposals": turn["proposals"],
        "route_source": turn["route_source"],
        "skill_refs": turn["skill_refs"],
        "ts": datetime.now(timezone.utc).isoformat(),
    }
    sess.messages = [*(sess.messages or []), user_msg, ai_msg]
    db.commit()
    return {"message": ai_msg, "plan_id": plan.id, "plan_proposals": turn["proposals"]}


# 39. POST /api/v1/agent/plans/{plan_id}/preview
class PlanPreviewReq(BaseModel):
    expected_revision: str | None = None
    option_id: str | None = None


@router.post("/agent/plans/{plan_id}/preview")
def preview_agent_plan(plan_id: str, req: PlanPreviewReq, db: Session = Depends(get_db)):
    plan = db.get(AgentPlanModel, plan_id)
    if not plan:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "方案不存在"})
    proj = db.get(ProjectModel, plan.project_id)
    if proj:
        assert_expected_revision(proj, req.expected_revision)
    chosen = next((o for o in plan.proposals if o.get("option_id") == req.option_id), plan.proposals[0] if plan.proposals else {})
    return {
        "plan_id": plan.id,
        "diff": {"action": "append_shot", "proposal": chosen},
        "estimates": {"gpu_pool": "video", "requires_human_approval": True},
    }


# 40. POST /api/v1/agent/plans/{plan_id}/apply
class PlanApplyReq(BaseModel):
    expected_revision: str | None = None
    approval_id: str
    option_id: str | None = None
    idempotency_key: str | None = None


@router.post("/agent/plans/{plan_id}/apply")
def apply_agent_plan(plan_id: str, req: PlanApplyReq, db: Session = Depends(get_db)):
    plan = db.get(AgentPlanModel, plan_id)
    if not plan:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "方案不存在"})
    proj = db.get(ProjectModel, plan.project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    assert_expected_revision(proj, req.expected_revision)
    chosen = next((o for o in plan.proposals if o.get("option_id") == req.option_id), plan.proposals[0] if plan.proposals else {})
    shots = db.scalars(select(ShotModel).where(ShotModel.project_id == proj.id)).all()
    new_shot = ShotModel(
        project_id=proj.id,
        scene_id="scene-01",
        order_index=len(shots) + 1,
        title=chosen.get("title", f"镜头 {len(shots) + 1}"),
        duration_frames=int(chosen.get("duration_frames", 144)),
        prompt=chosen.get("description", ""),
        camera={"plan": chosen.get("camera_plan", "")},
        status="approved_for_generation",
    )
    db.add(new_shot)
    plan.applied = True
    rev = record_revision(db, proj, "agent.apply_plan", {"plan_id": plan.id, "approval_id": req.approval_id, "shot_title": new_shot.title})
    db.commit()
    return {"revision": {"id": rev.id, "command": rev.command, "digest": rev.digest}, "shot": _serialize_shot(new_shot)}


# 41. POST /api/v1/workflows
class WorkflowCreateReq(BaseModel):
    model_config = {"populate_by_name": True}
    workflow_schema: dict[str, Any] = Field(default_factory=dict, alias="schema")
    version: str = "1.0.0"
    idempotency_key: str | None = None


@router.post("/workflows")
def create_workflow(req: WorkflowCreateReq, db: Session = Depends(get_db)):
    wf = WorkflowDefModel(version=req.version, schema_data=req.workflow_schema, digest=canonical_sha256(req.workflow_schema))
    db.add(wf)
    db.commit()
    return {"id": wf.id, "version": wf.version, "digest": wf.digest, "schema": wf.schema_data}


def _serialize_run(run: WorkflowRunModel) -> dict[str, Any]:
    return {
        "id": run.id,
        "workflow_id": run.workflow_id,
        "project_id": run.project_id,
        "state": run.state,
        "steps": run.steps,
        "logs": run.logs,
        "outputs": run.outputs,
        "orchestrator": run.orchestrator_meta,
    }


def _get_run(db: Session, run_id: str) -> WorkflowRunModel:
    run = db.get(WorkflowRunModel, run_id)
    if not run:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "运行实例不存在"})
    return run


async def _start_run(db: Session, run: WorkflowRunModel) -> None:
    try:
        await production.orchestrator.start_production(run.id, run.steps)
    except (OrchestratorUnavailable, RPCError) as exc:
        run.state = "FAILED"
        db.commit()
        raise production.unavailable(exc) from exc


async def _control_run(db: Session, run: WorkflowRunModel, signal: str, *args: str) -> None:
    try:
        await production.orchestrator.signal(run.id, signal, *args)
        if signal in {"pause", "resume"}:
            await production.pause_jobs(db, production.run_jobs(db, run.id), signal == "pause")
    except (OrchestratorUnavailable, RPCError) as exc:
        raise production.unavailable(exc) from exc


# 42. POST /api/v1/workflows/{workflow_id}/runs
class WorkflowRunCreateReq(BaseModel):
    version: str = "1.0.0"
    project_id: str
    inputs: dict[str, Any] = Field(default_factory=dict)
    budget: dict[str, Any] = Field(default_factory=dict)
    idempotency_key: str | None = None


@router.post("/workflows/{workflow_id}/runs")
async def start_workflow_run(workflow_id: str, req: WorkflowRunCreateReq, db: Session = Depends(get_db)):
    cached = check_idempotency(db, f"wf_run:{workflow_id}", req.idempotency_key, req.model_dump())
    if cached is not None:
        return cached
    proj = db.get(ProjectModel, req.project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    has_shots = db.scalar(select(ShotModel.id).where(ShotModel.project_id == proj.id).limit(1)) is not None
    confirm_before = bool(proj.settings.get("confirm_storyboard_before_generate", True))
    cfg = production.load_config("director.json")
    # 已经有分镜（自己排的或导入的）就从出图开始，不重写用户的内容
    steps = [
        {**s, "state": "SUCCEEDED" if has_shots and s.get("stages") else "QUEUED", "needs_approval": confirm_before and s["step_id"] == cfg["approval_before"]}
        for s in cfg["steps"]
    ]
    run = WorkflowRunModel(
        workflow_id=workflow_id, project_id=proj.id, version=req.version, state="QUEUED", inputs=req.inputs, budget=req.budget, steps=steps, logs=[], orchestrator_meta={"engine": "temporal"}
    )
    db.add(run)
    emit_event(db, "workflow.run.started", {"workflow_id": workflow_id}, project_id=proj.id)
    db.commit()
    await _start_run(db, run)
    resp = _serialize_run(run)
    save_idempotency(db, f"wf_run:{workflow_id}", req.idempotency_key, req.model_dump(), resp)
    db.commit()
    return resp


# 43. GET /api/v1/runs/{run_id}
@router.get("/runs/{run_id}")
def get_workflow_run(run_id: str, db: Session = Depends(get_db)):
    return _serialize_run(_get_run(db, run_id))


# 44. POST /api/v1/runs/{run_id}/pause
class IdemOnlyReq(BaseModel):
    idempotency_key: str | None = None


@router.post("/runs/{run_id}/pause")
async def pause_run(run_id: str, req: IdemOnlyReq, db: Session = Depends(get_db)):
    run = _get_run(db, run_id)
    if run.state in {"SUCCEEDED", "FAILED", "CANCELED"}:
        raise HTTPException(status_code=409, detail={"code": "run_finished", "message": "流程已经结束，不能暂停"})
    await _control_run(db, run, "pause")
    run.state = "PAUSED"
    db.commit()
    return _serialize_run(run)


# 45. POST /api/v1/runs/{run_id}/resume
class RunResumeReq(BaseModel):
    expected_revision: str | None = None
    idempotency_key: str | None = None


@router.post("/runs/{run_id}/resume")
async def resume_run(run_id: str, req: RunResumeReq, db: Session = Depends(get_db)):
    run = _get_run(db, run_id)
    if run.state in {"FAILED", "CANCELED"}:
        # 从没做完的那一步接着跑，做完的镜头不重做
        run.steps = [s if s["state"] == "SUCCEEDED" else {**s, "state": "QUEUED"} for s in run.steps]
        run.state = "QUEUED"
        db.commit()
        await _start_run(db, run)
    elif run.state == "PAUSED":
        await _control_run(db, run, "resume")
        waiting = next((s["state"] for s in run.steps if s["state"] not in {"SUCCEEDED", "QUEUED"}), "RUNNING")
        run.state = waiting
        db.commit()
    return _serialize_run(run)


# 46. POST /api/v1/runs/{run_id}/approve
class RunApproveReq(BaseModel):
    step_id: str
    decision: str
    reason: str = ""
    idempotency_key: str | None = None


@router.post("/runs/{run_id}/approve")
async def approve_run(run_id: str, req: RunApproveReq, db: Session = Depends(get_db)):
    run = _get_run(db, run_id)
    await _control_run(db, run, "approve", req.step_id, req.decision)
    db.refresh(run)
    return _serialize_run(run)


# 47. POST /api/v1/runs/{run_id}/invalidate
class RunInvalidateReq(BaseModel):
    changed_inputs: list[str] = Field(default_factory=list)
    expected_revision: str | None = None
    idempotency_key: str | None = None


@router.post("/runs/{run_id}/invalidate")
def invalidate_run(run_id: str, req: RunInvalidateReq, db: Session = Depends(get_db)):
    run = _get_run(db, run_id)
    if run.state not in {"SUCCEEDED", "FAILED", "CANCELED"}:
        raise HTTPException(status_code=409, detail={"code": "run_active", "message": "流程还在跑，先停下再改"})
    order = [s["step_id"] for s in run.steps]
    starts = [order.index(c) for c in req.changed_inputs if c in order]
    affected = order[min(starts) :] if starts else ["export"]
    run.steps = [{**s, "state": "QUEUED"} if s["step_id"] in affected else s for s in run.steps]
    run.state = "CANCELED"
    db.commit()
    return {"run_id": run.id, "affected_nodes": affected}


# 48. POST /api/v1/providers/import
class ProviderImportReq(BaseModel):
    provider_name: str
    local_asset_ids: list[str] = Field(default_factory=list)
    source_url: str | None = None
    consent: bool = False
    idempotency_key: str | None = None


@router.post("/providers/import")
def provider_import(req: ProviderImportReq, db: Session = Depends(get_db)):
    if not req.consent:
        raise HTTPException(status_code=403, detail={"code": "forbidden", "message": "必须确认素材授权与隐私同意"})
    emit_event(db, "provider.imported", {"provider": req.provider_name, "asset_ids": req.local_asset_ids})
    db.commit()
    return {"provider": req.provider_name, "asset_refs": req.local_asset_ids, "source_url": req.source_url}


# 49. GET /api/v1/cluster
@router.get("/cluster")
def get_cluster(db: Session = Depends(get_db)):
    workers = db.scalars(select(WorkerModel)).all()
    active_jobs = db.scalars(select(JobModel).where(JobModel.state.in_(["queued", "leased", "running", "WAITING_DEVICE"]))).all()
    return {
        "workers": [
            {
                "id": w.id,
                "pool": w.pool,
                "gpu_uuid": w.gpu_uuid,
                "gpu_name": w.gpu_name,
                "vram_bytes": w.vram_bytes,
                "ram_bytes": w.ram_bytes,
                "disk_free_bytes": w.disk_free_bytes,
                "driver": w.driver,
                "version": w.version,
                "health": "online" if production.is_online(w) else "offline",
                "active_attempt": w.active_attempt,
                "last_seen": w.last_seen.isoformat() if w.last_seen else None,
            }
            for w in workers
        ],
        "metrics": {
            "total_workers": len(workers),
            "online_video_50xx": len([w for w in workers if w.pool == "video" and production.is_online(w)]),
            "online_aux_3050": len([w for w in workers if w.pool == "aux_cuda" and production.is_online(w)]),
            "active_job_count": len(active_jobs),
        },
        "active_jobs": [_serialize_job(j) for j in active_jobs],
    }
