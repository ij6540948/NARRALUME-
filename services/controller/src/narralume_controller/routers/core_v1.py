"""Baseline 49 REST/SSE contracts (/api/v1/*) + Series/Episode/Character short-drama API."""
from __future__ import annotations

import asyncio
import hashlib
import io
import json
import mimetypes
import secrets
import subprocess
import tempfile
import uuid
from datetime import datetime, timedelta, timezone
from fractions import Fraction
from pathlib import Path
from typing import Any, AsyncIterable, Literal
from urllib.parse import unquote, urlparse

import httpx
from cachetools import TTLCache
from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import FileResponse
from fastapi.sse import EventSourceResponse, ServerSentEvent
from markitdown import MarkItDown, MarkItDownException
from pydantic import BaseModel, Field
from sqlalchemy import desc, func, or_, select
from sqlalchemy.orm import Session, object_session

from adapters.asset_vault import AssetVault
from adapters.ai_director import DirectorError
from adapters.media_engine import find_ffmpeg_binary, normalize_vfr_to_cfr, probe_media
from adapters.orchestrator_bridge import OrchestratorUnavailable
from adapters.route_admission import (
    bundled_spec_status,
    check_admission,
    check_compatibility,
    is_maintenance,
    load_route_policy,
)
from adapters.jianying_draft import drafts_folder, export_jianying
from adapters.timeline_exchange import EXPORTERS

from temporalio.service import RPCError

from .. import activity, casting, lineage, live, loras, model_library, one_scene, part, production, quality, review, rights, scheduling, series_commercial, series_ledger, sound, storage_gc, toolbox, viral
from .. import db as dbm
from ..config import settings
from ..db import get_db
from ..helpers import (
    assert_expected_revision,
    canonical_sha256,
    check_idempotency,
    default_timeline,
    drop_shot,
    emit_event,
    enforce_idempotent_human_action,
    load_config,
    project_fps,
    record_human_action_result,
    record_revision,
    restore_shots,
    save_idempotency,
    save_preference,
    sync_timeline,
)
from ..paths import find_vendor_dir
from ..worker_auth import WORKER, local_only, paired_worker
from ..models import (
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
    ToolboxItemModel,
    UploadSessionModel,
    WorkerModel,
    WorkflowDefModel,
    WorkflowRunModel,
)

router = APIRouter(prefix="/api/v1", tags=["v1-core"])


def _vault() -> AssetVault:
    return storage_gc.configured_vault()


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
    shown = object_session(s).get(AssetModel, s.preview_url.split("/")[-2]) if s.preview_url else None
    return {
        "preview_mime": shown.mime if shown else None,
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


@router.get("/pairing/code", dependencies=[Depends(local_only)])
def get_pairing_code():
    return {"pairing_code": settings.current_pairing_code()}


@router.post("/pairing/code", dependencies=[Depends(local_only)])
def renew_pairing_code():
    """换一个新配对码；已经配对的机器不受影响。"""
    return {"pairing_code": settings.current_pairing_code(renew=True)}


# 2. POST /api/v1/pairing/redeem
class PairingRedeemReq(BaseModel):
    pairing_code: str
    worker_public_id: str
    nonce: str


_NO_OUTPUT_JOB_KINDS = {"workflow.check", "model.download", "model.remove", "model.cache_evict", "engine.install", "publish.video", "network.benchmark"}
_PAIRING_NONCE_TTL_S = 900.0
_PAIRING_NONCES: TTLCache[tuple[str, str], bool] = TTLCache(maxsize=4096, ttl=_PAIRING_NONCE_TTL_S)


@router.post("/pairing/redeem")
def pairing_redeem(req: PairingRedeemReq, db: Session = Depends(get_db)):
    if not req.nonce.strip():
        raise HTTPException(status_code=422, detail={"code": "invalid_nonce", "message": "配对请求缺少一次性随机串"})
    if not secrets.compare_digest(req.pairing_code.strip().upper(), settings.current_pairing_code().upper()):
        raise HTTPException(status_code=401, detail={"code": "unauthenticated", "message": "配对码不对，请到主控的设置页查看"})
    nonce_key = (req.worker_public_id, req.nonce.strip())
    if nonce_key in _PAIRING_NONCES:
        raise HTTPException(status_code=409, detail={"code": "nonce_reused", "message": "该配对请求已被使用，请生成新的随机串"})
    _PAIRING_NONCES[nonce_key] = True
    for old in db.scalars(select(PairingTokenModel).where(PairingTokenModel.worker_public_id == req.worker_public_id)):
        old.revoked = True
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
    if project_id and not series_id and (proj := db.get(ProjectModel, project_id)) is not None and proj.series_id:
        views = series_ledger.series_characters(db, proj)
        return {
            "items": [
                {
                    "id": c.id, "series_id": c.series_id, "project_id": c.project_id, "name": c.name, "role": c.role,
                    "appearance": c.appearance, "costume": c.costume, "voice_profile": c.voice_profile,
                    "ref_asset_ids": c.ref_asset_ids, "lora_lock_id": c.lora_lock_id, "inherited": c.inherited,
                }
                for c in views
            ]
        }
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


@router.put("/characters/{character_id}")
def update_character(character_id: str, req: CharacterCreateReq, db: Session = Depends(get_db)):
    c = db.get(CharacterBibleModel, character_id)
    if not c:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "角色不存在"})
    for key, value in req.model_dump(exclude_unset=True).items():
        setattr(c, key, value)
    db.commit()
    return {"id": c.id, "name": c.name, "role": c.role, "appearance": c.appearance, "costume": c.costume}


# 3. GET /api/v1/projects
@router.get("/projects")
def list_projects(
    cursor: str | None = None,
    query: str | None = None,
    filters: str | None = None,
    series_id: str | None = None,
    db: Session = Depends(get_db),
):
    stmt = select(ProjectModel)
    if series_id:
        stmt = stmt.where(ProjectModel.series_id == series_id).order_by(ProjectModel.episode_number.asc(), ProjectModel.created_at.asc())
    else:
        stmt = stmt.order_by(desc(ProjectModel.updated_at))
    rows = [r for r in db.scalars(stmt) if ("trashed_at" in (r.settings or {})) == (filters == "trash")]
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
    template_id: str | None = None
    settings: dict[str, Any] = Field(default_factory=dict)
    idempotency_key: str | None = None


@router.post("/projects")
def create_project(req: ProjectCreateReq, db: Session = Depends(get_db)):
    cached = check_idempotency(db, "create_project", req.idempotency_key, req.model_dump())
    if cached is not None:
        return cached

    create_kwargs = req.model_dump(exclude={"idempotency_key", "template_id"})
    template_id = req.template_id or (req.settings or {}).get("template_id")
    if template_id and "template_id" not in create_kwargs["settings"]:
        create_kwargs["settings"] = {**create_kwargs["settings"], "template_id": template_id}
    proj = production.create_project(db, **create_kwargs)
    resp = _serialize_project(proj, [])
    save_idempotency(db, "create_project", req.idempotency_key, req.model_dump(), resp)
    db.commit()
    recent_setup: dict[str, Any] = {
        "aspect": proj.settings.get("aspect"),
        "duration_seconds": proj.settings.get("duration_seconds"),
        "active_mode": proj.active_mode,
        "production_type": proj.settings.get("production_type"),
        "template_id": template_id,
    }
    save_preference("platform.json", {"project_defaults": {"recent_setup": recent_setup}})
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


def _shots_of(db: Session, project_id: str, p: dict[str, Any]) -> list[ShotModel]:
    """一条命令可以同时动几个镜头：shot_id 是一个，shot_ids 是一批。"""
    shots = [db.get(ShotModel, i) for i in p.get("shot_ids") or [p.get("shot_id", "")]]
    if any(s is None or s.project_id != project_id for s in shots):
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "镜头不存在"})
    return shots


@router.post("/projects/{project_id}/commands")
async def project_command(project_id: str, req: ProjectCommandReq, db: Session = Depends(get_db)):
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
            old_fps = project_fps(proj)
            new_settings = {**proj.settings, **p["settings"]}
            if "fps" in p["settings"]:
                fps_in = p["settings"]["fps"]
                valid_fps = {(int(o["num"]), int(o["den"])) for o in production.load_config("platform.json").get("fps_options", [])}
                if not isinstance(fps_in, dict) or (int(fps_in.get("num", 0)), int(fps_in.get("den", 0))) not in valid_fps:
                    raise HTTPException(status_code=422, detail={"code": "invalid_fps", "message": "不支持的帧率设置"})
                proj.settings = new_settings
                new_fps = project_fps(proj)
                if new_fps != old_fps:
                    ratio = float(new_fps / old_fps)
                    for s in db.scalars(select(ShotModel).where(ShotModel.project_id == project_id)).all():
                        if not s.locked:
                            s.duration_frames = max(1, round(s.duration_frames * ratio))
                    if proj.timeline_data:
                        tl = dict(proj.timeline_data)
                        tl["fps"] = {"num": int(fps_in["num"]), "den": int(fps_in["den"])}
                        proj.timeline_data = tl
            else:
                proj.settings = new_settings
    elif cmd == "update_script":
        proj.script_data = {**proj.script_data, **p}
    elif cmd == "add_shot":
        shots = db.scalars(select(ShotModel).where(ShotModel.project_id == project_id).order_by(ShotModel.order_index)).all()
        after = next((i for i, s in enumerate(shots) if s.id == p.get("after")), len(shots) - 1)
        for s in shots[after + 1:]:
            s.order_index += 1
        shot = ShotModel(
            project_id=project_id,
            scene_id=p.get("scene_id", "scene-01"),
            order_index=after + 2,
            title=p.get("title", f"镜头 {len(shots) + 1}"),
            duration_frames=int(p.get("duration_frames") or production.new_shot_frames(proj)),
            prompt=p.get("prompt", ""),
            camera={"references": production.named_in(proj, p.get("prompt", "")), **p.get("camera", {})},
            status="storyboard_ready",
        )
        db.add(shot)
        db.flush()
    elif cmd == "update_shot":
        shots_to_edit = _shots_of(db, project_id, p)
        unlocking_only = p.get("locked") is False and not (set(p.keys()) - {"shot_id", "shot_ids", "locked"})
        for shot in shots_to_edit:
            if shot.locked and not unlocking_only:
                raise HTTPException(status_code=409, detail={"code": "shot_locked", "message": f"镜头 {shot.order_index} 已锁定，请先解锁再修改"})
            if "prompt" in p and "camera" not in p:  # 自己点过参考图的照他点的
                production.write_shot(proj, shot, p["prompt"])
            for field in ("title", "prompt", "negative_prompt", "duration_frames", "camera", "locked", "status", "scene_id"):
                if field in p:
                    setattr(shot, field, p[field])
    elif cmd == "fine_as_is":
        production.fine_as_is(db, proj, _shots_of(db, project_id, p))
    elif cmd == "follow_previz":
        # 预演台导出的小样对到镜头上：一镜一段，时长跟着小样走
        for link in p["links"]:
            sample = db.get(AssetModel, link["asset_id"])
            if sample is None or not sample.mime.startswith("video/"):
                raise HTTPException(status_code=404, detail={"code": "not_found", "message": "预演小样不在了，再导出一次"})
            if link.get("shot_id"):
                shot = _shots_of(db, project_id, link)[0]
            else:  # 预演里多出来的镜头，接在最后
                last = db.scalar(select(ShotModel).where(ShotModel.project_id == project_id).order_by(desc(ShotModel.order_index)).limit(1))
                shot = ShotModel(project_id=project_id, scene_id=last.scene_id if last else "scene-01", order_index=last.order_index + 1 if last else 1, title=link["title"], camera={}, status="storyboard_ready")
                db.add(shot)
            if shot.locked:
                raise HTTPException(status_code=409, detail={"code": "locked", "message": f"“{shot.title}”锁着，解锁后再照预演出片"})
            shot.prompt = link["prompt"]
            shot.camera = {**shot.camera, "previz": sample.id}
            shot.duration_frames = max(1, round(sample.media_info["duration_s"] * production.project_fps(proj)))
            db.flush()
    elif cmd == "delete_shot":
        targets = _shots_of(db, project_id, p)
        if locked_shots := [str(s.order_index) for s in targets if s.locked]:
            raise HTTPException(status_code=409, detail={"code": "shot_locked", "message": f"镜头 {'、'.join(locked_shots)} 已锁定，请先解锁再删除"})
        dropped = [s.id for s in targets]
        for shot_id in dropped:
            drop_shot(db, db.get(ShotModel, shot_id))
    elif cmd == "reorder_shots":
        order_ids: list[str] = p.get("shot_ids", [])
        for idx, sid in enumerate(order_ids, start=1):
            shot = db.get(ShotModel, sid)
            if shot and shot.project_id == project_id:
                shot.order_index = idx
    else:
        raise HTTPException(status_code=422, detail={"code": "unknown_command", "message": f"没有这种操作：{cmd}"})

    db.flush()
    shots_now = db.scalars(select(ShotModel).where(ShotModel.project_id == project_id).order_by(ShotModel.order_index)).all()
    if cmd in {"add_shot", "delete_shot", "reorder_shots"} or cmd == "follow_previz" or (cmd == "update_shot" and {"title", "duration_frames"} & set(p)):
        sync_timeline(proj, shots_now)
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
    if cmd == "delete_shot":
        for shot_id in dropped:
            await production.settle(db, project_id, shot_id)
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
    if "shots" in snap:
        restore_shots(db, proj, snap)
    rev = record_revision(db, proj, "project.restore", {"restored_from": req.target_revision})
    db.commit()
    return {"id": rev.id, "project_id": proj.id, "parent_id": rev.parent_id, "command": rev.command, "digest": rev.digest}


def asset_row(a: AssetModel) -> dict[str, Any]:
    proxy_ids = list(a.proxy_ids or [])
    return {
        "id": a.id,
        "project_id": a.project_id,
        "sha256": a.sha256,
        "size": a.size,
        "mime": a.mime,
        "media_info": a.media_info,
        "tags": (a.source or {}).get("tags", []),
        "starred": bool((a.source or {}).get("starred")),
        "source": a.source,
        "stale": lineage.stale_info(a),
        "immutable": a.immutable,
        "proxy_ids": proxy_ids,
        "proxy_url": f"/api/v1/assets/{proxy_ids[0]}/content" if proxy_ids else None,
        "original_name": a.original_name,
        "created_at": a.created_at.isoformat(),
    }


_serialize_asset = asset_row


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
        proj = db.get(ProjectModel, project_id)
        q = q.where(or_(AssetModel.project_id == project_id, AssetModel.id.in_((proj.settings or {}).get("linked_assets", []) if proj else [])))
    rows = db.scalars(q).all()
    proxies = {p for r in rows for p in r.proxy_ids or []}  # 预览小片不当素材列出来
    rows = [r for r in rows if r.id not in proxies and (r.source or {}).get("origin") != "edited" and bool((r.source or {}).get("trashed")) == (filters == "trash")]
    if query:
        ql = query.lower()
        rows = [r for r in rows if ql in r.original_name.lower() or ql in r.mime.lower()]
    return {
        "items": [
            asset_row(a)
            for a in rows
        ],
        "next_cursor": None,
    }


class LinkAssetsReq(BaseModel):
    asset_ids: list[str]


@router.post("/projects/{project_id}/assets")
def link_assets(project_id: str, req: LinkAssetsReq, db: Session = Depends(get_db)):
    """把素材库里的素材放进一个项目用。只记引用，不复制文件。"""
    proj = db.get(ProjectModel, project_id)
    if not proj or any(db.get(AssetModel, a) is None for a in req.asset_ids):
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目或素材不存在"})
    linked = list(dict.fromkeys([*(proj.settings or {}).get("linked_assets", []), *req.asset_ids]))
    proj.settings = {**(proj.settings or {}), "linked_assets": linked}
    db.commit()
    return {"linked_assets": linked}


# 10. POST /api/v1/assets/uploads
class UploadCreateReq(BaseModel):
    sha256: str
    size: int
    media_type: str
    filename: str
    idempotency_key: str | None = None


@router.post("/assets/uploads", tags=[WORKER])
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
@router.put("/assets/uploads/{upload_id}/chunks/{index}", tags=[WORKER])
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
    rights_basis: str | None = None
    rights_scope: list[str] | None = None
    proof_asset_id: str | None = None
    proof_hash: str | None = None
    expires_at: str | None = None
    idempotency_key: str | None = None


@router.post("/assets/uploads/{upload_id}/commit", tags=[WORKER])
def commit_upload(upload_id: str, req: UploadCommitReq, request: Request, db: Session = Depends(get_db)):
    cached = check_idempotency(db, f"upload_commit:{upload_id}", req.idempotency_key, req.model_dump())
    if cached is not None:
        return cached
    sess = db.get(UploadSessionModel, upload_id)
    if not sess:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "上传会话不存在"})
    if sess.committed:
        raise HTTPException(status_code=409, detail={"code": "already_committed", "message": "该上传会话已提交"})
    if sess.sha256 and req.sha256.lower() != sess.sha256.lower():
        raise HTTPException(status_code=400, detail={"code": "sha_mismatch", "message": "提交的校验值与上传会话申报不符"})
    wid = getattr(request.state, "worker_id", None)
    if wid:
        allowed_projects = set(db.scalars(select(JobModel.project_id).where(JobModel.worker_id == wid, JobModel.state.in_(("leased", "running")))))
        if req.project_id is None or req.project_id not in allowed_projects:
            raise HTTPException(status_code=403, detail={"code": "wrong_project_scope", "message": "执行机只能往当前租约所属项目提交产物"})
    try:
        final_path, total, digest = _vault().commit_upload(upload_id, req.sha256)
    except (FileNotFoundError, ValueError) as exc:
        raise HTTPException(status_code=400, detail={"code": "invalid_schema", "message": str(exc)}) from exc
    if total != sess.size:
        raise HTTPException(status_code=400, detail={"code": "size_mismatch", "message": f"上传大小不符：申报 {sess.size} 字节，实收 {total} 字节"})
    media_info = probe_media(final_path) if sess.media_type.startswith(("video/", "audio/")) else {"bytes": total}
    source_meta: dict[str, Any] = {"origin": "worker_output" if wid else "local_upload"}
    if not wid:
        basis = (req.rights_basis or "unverified_local").strip()
        source_meta["rights_record"] = rights.build_rights_record(
            db,
            permission=basis,
            rights_scope=req.rights_scope,
            proof_asset_id=req.proof_asset_id,
            proof_hash=req.proof_hash,
            expires_at=req.expires_at,
        )
    asset = AssetModel(
        project_id=req.project_id,
        sha256=digest,
        size=total,
        mime=sess.media_type,
        media_info=media_info,
        source=source_meta,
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
        "source": asset.source,
        "immutable": True,
        "original_name": asset.original_name,
    }
    save_idempotency(db, f"upload_commit:{upload_id}", req.idempotency_key, req.model_dump(), resp)
    db.commit()
    return resp


# 13. GET /api/v1/assets/{asset_id}/content
@router.get("/assets/{asset_id}/thumbnail")
def asset_thumbnail(asset_id: str, db: Session = Depends(get_db)):
    """素材封面：视频取首帧，图片缩小，用 FFmpeg 生成一次后留存。"""
    asset = db.get(AssetModel, asset_id)
    if not asset or not asset.mime.startswith(("video/", "image/")):
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "这个素材没有画面"})
    dst = _vault().proxies_dir / f"{asset.sha256}_thumb.jpg"
    if not dst.is_file():
        cmd = [find_ffmpeg_binary(), "-v", "error", "-y", "-i", str(_vault().object_path(asset.sha256)), "-frames:v", "1", "-vf", "scale='min(960,iw)':-2", str(dst)]
        res = subprocess.run(cmd, capture_output=True, timeout=60)
        if res.returncode != 0:
            raise HTTPException(status_code=422, detail={"code": "unreadable_media", "message": "这个素材打不开，取不到画面"})
    return FileResponse(dst, media_type="image/jpeg")


@router.get("/assets/{asset_id}/beside/{other_id}")
def assets_beside(asset_id: str, other_id: str, db: Session = Depends(get_db)):
    """两段视频左右并排，由 FFmpeg 的 hstack 合成一段来看，和封面一样生成一次后留存。"""
    films, how = [db.get(AssetModel, i) for i in (asset_id, other_id)], production.load_config("platform.json")["beside"]
    if not all(f and f.mime.startswith("video/") for f in films):
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "要两段视频才能并排看"})
    dst = _vault().proxies_dir / f"{canonical_sha256([how, *(f.sha256 for f in films)])}_beside.mp4"
    if not dst.is_file():
        with tempfile.TemporaryDirectory(dir=_vault().proxies_dir) as tmp:
            out = Path(tmp) / "beside.mp4"
            sources = [a for f in films for a in ("-i", str(_vault().object_path(f.sha256)))]
            res = subprocess.run([find_ffmpeg_binary(), "-v", "error", "-y", *sources, "-filter_complex", how["filter"], "-map", "[out]", *how["encode"], str(out)], capture_output=True, timeout=how["timeout_s"])
            if res.returncode != 0:
                raise HTTPException(status_code=422, detail={"code": "unreadable_media", "message": "这两段合不到一起，有一段可能打不开"})
            out.replace(dst)
    return FileResponse(dst, media_type="video/mp4")


@router.get("/assets/{asset_id}/content", tags=[WORKER])
def get_asset_content(
    asset_id: str,
    request: Request,
    variant: str = "original",
    db: Session = Depends(get_db),
):
    asset = db.get(AssetModel, asset_id)
    if not asset:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "素材不存在"})
    if wid := getattr(request.state, "worker_id", None):
        allowed_ids: set[str] = set()
        for active_job in db.scalars(select(JobModel).where(JobModel.worker_id == wid, JobModel.state.in_(("leased", "running")))):
            allowed_ids.update(active_job.input_assets or [])
            allowed_ids.update(active_job.outputs or [])
            for lora in (active_job.params or {}).get("loras") or []:
                if isinstance(lora, dict) and lora.get("asset_id"):
                    allowed_ids.add(lora["asset_id"])
        if (w := db.get(WorkerModel, wid)) is not None:
            allowed_ids.update(str(x) for x in ((w.metrics or {}).get("prefetch_allowlist") or []) if x)
            prefetch_lim = int((production.load_config("storage.json").get("prefetch") or {}).get("concurrency") or 2)
            allowed_ids.update(storage_gc.plan_input_prefetch(db, w, limit=prefetch_lim)["asset_ids"])
        if asset_id not in allowed_ids:
            raise HTTPException(status_code=403, detail={"code": "asset_not_in_lease", "message": "执行机只能访问当前任务租约关联的素材"})
    path = _vault().object_path(asset.sha256)
    if not path.is_file():
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "素材文件尚未落盘"})
    return FileResponse(
        path,
        media_type=asset.mime,
        filename=asset.original_name or None,
        content_disposition_type="inline",
        headers={"ETag": f'"{asset.sha256}"', "X-Asset-SHA256": asset.sha256},
    )


# 15. POST /api/v1/assets/{asset_id}/proxy
class ProxyReq(BaseModel):
    preset: str = "edit"
    idempotency_key: str | None = None


@router.post("/assets/{asset_id}/proxy")
async def create_proxy(asset_id: str, req: ProxyReq, db: Session = Depends(get_db)):
    """给剪辑预览用的小片：每帧独立，拖到哪都马上出画面；成片始终用原片。磁盘代理清除后可重建。"""
    asset = db.get(AssetModel, asset_id)
    if not asset or not asset.mime.startswith("video/"):
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "没有这个视频素材"})
    vault = _vault()
    live_proxies = [
        pid for pid in (asset.proxy_ids or [])
        if (pa := db.get(AssetModel, pid)) is not None and vault.object_path(pa.sha256).is_file()
    ]
    cleaned = live_proxies != list(asset.proxy_ids or [])
    if cleaned:
        asset.proxy_ids = live_proxies
    key = f"proxy:{asset_id}"
    job = db.scalar(select(JobModel).where(JobModel.idempotency_key.startswith(key)).order_by(desc(JobModel.created_at)).limit(1))
    need_new = job is None or job.state in {"failed", "cancelled"} or (job.state == "succeeded" and not live_proxies)
    if need_new:
        new_key = key if job is None else f"{key}:rebuild:{uuid.uuid4().hex[:8]}"
        job = production.add_job(db, asset.project_id or "library", "media.proxy", {}, asset_ids=[asset_id], idempotency_key=new_key)
        db.commit()
        await production.launch_job(db, job)
        db.commit()
    elif cleaned:
        db.commit()
    return {
        "job": _serialize_job(job),
        "proxy_ids": live_proxies,
        "proxy_url": f"/api/v1/assets/{live_proxies[0]}/content" if live_proxies else None,
        "rebuilt": bool(need_new and cleaned),
    }


class NormalizeAssetReq(BaseModel):
    target_fps: int | None = Field(default=None, ge=1, le=240)
    force: bool = False


@router.post("/assets/{asset_id}/normalize")
def normalize_asset(asset_id: str, req: NormalizeAssetReq, db: Session = Depends(get_db)):
    """A25-05: Probe video asset and normalize VFR or non-zero-PTS source to CFR in Vault with lineage."""
    asset = db.get(AssetModel, asset_id)
    if not asset or not asset.mime.startswith("video/"):
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "没有这个视频素材"})
    vault = _vault()
    src_path = vault.object_path(asset.sha256)
    if not src_path.is_file():
        raise HTTPException(status_code=404, detail={"code": "missing_asset_file", "message": "原片文件未落盘"})
    probe = probe_media(src_path)
    vid = probe.get("video") or {}
    if not vid.get("is_vfr") and int(vid.get("start_pts") or 0) == 0 and not req.force:
        return {"asset_id": asset.id, "normalized_asset_id": asset.id, "normalized": False, "already_cfr": True, "report": probe}
    proj = db.get(ProjectModel, asset.project_id) if asset.project_id else None
    fps = int(req.target_fps or (project_fps(proj).numerator if proj else load_config("platform.json")["project_defaults"]["fps"]["num"]))
    with tempfile.TemporaryDirectory(prefix="narralume-norm-") as td:
        out_file = Path(td) / "normalized.mp4"
        try:
            report = normalize_vfr_to_cfr(src_path, out_file, target_fps=fps)
        except RuntimeError as exc:
            raise HTTPException(status_code=422, detail={"code": "normalize_failed", "message": str(exc)}) from exc
        _, size, sha = vault.store_bytes(out_file.read_bytes())
        norm_info = probe_media(vault.object_path(sha))
    norm_asset = AssetModel(
        project_id=asset.project_id,
        sha256=sha,
        size=size,
        mime="video/mp4",
        media_info=norm_info,
        source={**(asset.source or {}), "origin": "media_normalize", "source_asset_id": asset.id, "normalization": report},
        immutable=True,
        original_name=f"{Path(asset.original_name or asset.id).stem}_cfr{fps}.mp4",
    )
    db.add(norm_asset)
    db.flush()
    lineage.record_edges(db, [asset.id], [norm_asset.id], relation="media.normalize", project_id=asset.project_id)
    asset.media_info = {**(asset.media_info or {}), "normalized_asset_id": norm_asset.id}
    asset.source = {**(asset.source or {}), "normalized_asset_id": norm_asset.id}
    emit_event(db, "asset.normalized", {"asset_id": asset.id, "normalized_asset_id": norm_asset.id, "target_fps": fps, "av_drift_s": report["av_drift_s"]}, project_id=asset.project_id)
    db.commit()
    return {"asset_id": asset.id, "normalized_asset_id": norm_asset.id, "normalized": True, "already_cfr": False, "report": report}


# 15. GET /api/v1/capabilities
@router.get("/capabilities")
def list_capabilities(engine: str | None = None, device: str | None = None, quality: str | None = None, db: Session = Depends(get_db)):
    policy, now = load_route_policy(), datetime.now(timezone.utc)
    workers = db.scalars(select(WorkerModel)).all()
    quals = db.scalars(select(QualificationModel).where(QualificationModel.enabled.is_(True), QualificationModel.expiry.is_(None) | (QualificationModel.expiry > now))).all()
    qual_by_cap: dict[str, set[str]] = {}
    for q in quals:
        qual_by_cap.setdefault(q.task_type, set()).add(q.device_uuid)
    items = []
    for cap_id, pools in policy.get("concrete_task_routes", {}).items():
        eng = "comfyui_wangp" if "video" in pools else ("aux_media_audio" if "aux_cuda" in pools else "controller_cpu")
        if (engine and engine != eng) or (device and device not in pools):
            continue
        online = [w for w in workers if w.pool in pools and production.is_online(w) and w.health == "online"]
        compatible = [w for w in online if check_compatibility(w)[0]]
        qualified = [w for w in compatible if w.gpu_uuid in qual_by_cap.get(cap_id, set())]
        if bool(pools) and set(pools) <= {"controller"}:
            ready, reason = True, "主控本地直接就绪"
        elif not online:
            ready, reason = False, f"无在线节点（所需设备池：{', '.join(pools)}）"
        elif not compatible:
            ready, reason = False, "在线节点版本或架构不兼容"
        elif not qualified:
            ready, reason = False, f"在线节点尚未通过 {cap_id} 引擎与资格校验"
        else:
            ready, reason = True, f"{len(qualified)} 台兼容且已校验节点就绪"
        items.append({"id": cap_id, "engine_id": eng, "engine_lock": "2026-12-22-locked-mature-oss", "schema_version": settings.schema_version, "allowed_pools": pools, "offline": True, "ready": ready, "ready_reason": reason, "online_workers": len(online), "qualified_workers": len(qualified)})
    return {"items": items, "total": len(items)}


# 16. GET /api/v1/models
@router.get("/models")
def list_models(capability: str | None = None, device: str | None = None, query: str | None = None, db: Session = Depends(get_db)):
    models = model_library.unified_models(db, capability=capability, device=device, query=query)
    return {"items": models, "total": len(models)}


# 17. POST /api/v1/models/import
class ModelLookReq(BaseModel):
    link: str = Field(min_length=8, max_length=500)


@router.post("/models/look")
def look_at_model(req: ModelLookReq):
    """看看链接里是什么模型，配哪个底子模型，还没导入。"""
    return {**loras.look_up(req.link), "families": lora_families()}


@router.get("/models/families")
def lora_families():
    return [{"id": f["id"], "name": f["name"]} for f in loras.rules()["families"]]


class ModelImportReq(BaseModel):
    stage: str
    family: str
    name: str = Field(min_length=1, max_length=80)
    words: str = Field(default="", max_length=100_000)
    strength: float = Field(default=0.8, ge=-100, le=100)
    link: str = Field(default="", max_length=500)
    sha256: str = ""  # 链接里有好几个文件时，要哪一个
    asset_id: str = ""  # 从本机传上来的


@router.post("/models/import")
def import_model(req: ModelImportReq, db: Session = Depends(get_db)):
    """导入一个画风或人物模型。哪台电脑要用时，自己去下并核对。"""
    item = loras.bring_in(db, req.stage, **req.model_dump(exclude={"stage"}))
    emit_event(db, "model.imported", {"item": item.id, "name": item.name})
    db.commit()
    return {"id": item.id, "kind": item.kind, "name": item.name}


@router.get("/auth/jwks.json", dependencies=[Depends(local_only)])
def temporal_jwks():
    """调度服务来取公钥，核对令牌是不是这台主控发的。"""
    return production.orchestrator.tokens.jwks()


# 18. POST /api/v1/models/download
class ModelDownloadReq(BaseModel):
    worker_id: str
    templates: list[str] = Field(default_factory=list)
    idempotency_key: str | None = None


@router.post("/models/download")
async def download_model(req: ModelDownloadReq, db: Session = Depends(get_db)):
    """让那台电脑自己把缺的模型下齐；不指定就全下。权重不经过主控。"""
    w = db.get(WorkerModel, req.worker_id)
    if w is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "没有这台电脑"})
    missing = _missing_models(w)
    files = {f["filename"]: f for m in missing if not req.templates or m["template"] in req.templates for f in m["files"] if f.get("url")}
    if not files:
        raise HTTPException(status_code=409, detail={"code": "nothing_to_download", "message": "这台电脑没有能自动下载的缺失模型"})
    job = production.add_job(db, "system", "model.download", {"worker_id": w.id, "files": list(files.values())}, idempotency_key=req.idempotency_key, budget={"gpu_seconds": 7 * 24 * 3600})
    db.commit()
    await production.launch_job(db, job)
    db.commit()
    return _serialize_job(job)


@router.post("/workers/{worker_id}/engines/{engine_id}/install", tags=[WORKER])
async def install_engine(worker_id: str, engine_id: str, db: Session = Depends(get_db)):
    """让那台电脑自己把第二个视频引擎装好，从官方地址取，不经过主控。"""
    w = db.get(WorkerModel, worker_id)
    if w is None or engine_id not in _engines(w):
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "这台电脑用不上这个引擎"})
    doing = next((j for j in db.scalars(select(JobModel).where(JobModel.kind == "engine.install", JobModel.state.in_(production.ACTIVE_JOB_STATES))) if (j.params["worker_id"], j.params["engine"]) == (worker_id, engine_id)), None)
    if doing:
        return _serialize_job(doing)
    job = production.add_job(db, "system", "engine.install", {"worker_id": w.id, "engine": engine_id}, budget={"gpu_seconds": 24 * 3600})
    db.commit()
    await production.launch_job(db, job)
    db.commit()
    return _serialize_job(job)


def _engines(w: WorkerModel) -> dict[str, dict[str, Any]]:
    """这台电脑能用哪些本地视频引擎、装好没有。"""
    live = (w.capability_manifest or {}).get("live_engines", {})
    known = production.load_config("generation_workflows.json")["engines"]
    return {k: {"id": k, **{f: v[f] for f in ("name", "upstream", "good_for")}, "installed": bool(live[k].get("installed")), "problem": live[k].get("problem", "")} for k, v in known.items() if k in live}


class ModelSwitchReq(BaseModel):
    on: bool


@router.put("/models/{model_id}")
def switch_model(model_id: str, req: ModelSwitchReq, db: Session = Depends(get_db)):
    return {"off": model_library.switch(model_id, req.on, db=db)}


@router.get("/models/library")
def model_library_page(stage: str = "", query: str = "", db: Session = Depends(get_db)):
    """官方模型库里能在自己电脑上跑的，按环节分好。"""
    return {"stages": model_library.stages(), "items": model_library.browse(db, stage, query) if stage else []}


class ModelRemoveReq(BaseModel):
    worker_id: str = ""
    model: str = ""
    item: str = ""  # 自己加进来的那一份；从认过它的那台电脑上删


@router.post("/models/remove")
async def remove_model(req: ModelRemoveReq, db: Session = Depends(get_db)):
    """从一台电脑上删掉一套模型，别的模型也要用的文件留着。"""
    item = db.get(ToolboxItemModel, req.item) if req.item else None
    w = db.get(WorkerModel, toolbox.now(item).get("worker_id") or "" if item else req.worker_id)
    here = ((w.capability_manifest or {}).get("live_engines", {}).get("comfyui") or {}).get("files", {}) if w else {}
    entries = [e for es in production.load_config("generation_workflows.json")["capabilities"].values() for e in es if "engine" not in e]
    used: dict[bool, dict[tuple[str, str], Any]] = {True: {}, False: {}}
    for e in entries:
        used[e["model"] == req.model] |= {(f["folder"], f["filename"]): f for f in here.get(e["template"], [])}
    for flow in toolbox.of_kind(db, "workflow") if w else []:
        used[flow.id == req.item] |= toolbox.model_files(flow, w.id)
    files = [{"folder": f["folder"], "filename": f["filename"]} for key, f in used[True].items() if key not in used[False]]
    if not files:
        raise HTTPException(status_code=409, detail={"code": "nothing_to_remove", "message": "这台电脑上没有只给它用的文件，剩下的别的模型还在用"})
    job = production.add_job(db, "system", "model.remove", {"worker_id": w.id, "files": files}, budget={"gpu_seconds": 3600})
    db.commit()
    await production.launch_job(db, job)
    db.commit()
    return _serialize_job(job)


def _missing_models(w: WorkerModel) -> list[dict[str, Any]]:
    found = (w.capability_manifest or {}).get("live_engines", {}).get("comfyui", {}).get("missing", {})
    return [{"template": k, "files": v} for k, v in found.items()]


def _model_sets(w: WorkerModel) -> list[dict[str, Any]]:
    """这台电脑上每套模型备齐了没有、给哪些环节用。"""
    comfy = (w.capability_manifest or {}).get("live_engines", {}).get("comfyui")
    if not comfy:
        return []
    flows, names = production.load_config("generation_workflows.json"), {s["id"]: s["name"] for g in toolbox.groups() for s in g["stages"]}
    ready, sets = {tuple(x) for x in comfy.get("ready", [])}, {}
    for kind, entries in flows["capabilities"].items():
        for e in entries:
            if "engine" in e:
                continue
            missing = comfy.get("missing", {}).get(e["template"], [])
            if missing or (kind, e["model"]) in ready:
                one = sets.setdefault(e["model"], {"id": e["model"], "templates": [], "name": flows["model_names"].get(e["model"], e["model"]), "stages": [], "missing": [], "files": 0})
                one["files"] = max(one["files"], len(comfy.get("files", {}).get(e["template"], [])))
                one["templates"] += [e["template"]] if e["template"] not in one["templates"] else []
                one["stages"] += [names[kind]] if kind in names and names[kind] not in one["stages"] else []
                one["missing"] += [f for f in missing if f not in one["missing"]]
    return list(sets.values())


# 19. POST /api/v1/workers/register
class WorkerRegisterReq(BaseModel):
    worker_id: str
    version: str = "1.4.0"
    capability_manifest: dict[str, Any] = Field(default_factory=dict)
    hardware: dict[str, Any] = Field(default_factory=dict)


@router.post("/workers/register", tags=[WORKER])
def register_worker(req: WorkerRegisterReq, paired: str = Depends(paired_worker), db: Session = Depends(get_db)):
    if req.worker_id != paired:
        raise HTTPException(status_code=403, detail={"code": "wrong_worker", "message": "令牌不属于这台机器"})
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
            "own_queue": scheduling.own_queue(w.id),
            "token": production.orchestrator.worker_token(w.id),
        },
    }


# 20. POST /api/v1/workers/{worker_id}/heartbeat
class WorkerHeartbeatReq(BaseModel):
    version: str = "1.4.0"
    metrics: dict[str, Any] = Field(default_factory=dict)
    active_attempt: str | None = None
    available_models: list[str] = Field(default_factory=list)
    cache_keys: list[str] = Field(default_factory=list)


@router.post("/workers/{worker_id}/heartbeat", dependencies=[Depends(paired_worker)], tags=[WORKER])
def worker_heartbeat(worker_id: str, req: WorkerHeartbeatReq, db: Session = Depends(get_db)):
    w = db.get(WorkerModel, worker_id)
    if not w:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "算力节点未注册"})
    prev_allow = [str(x) for x in ((w.metrics or {}).get("prefetch_allowlist") or []) if x]
    w.version = req.version
    w.metrics = dict(req.metrics or {})
    w.active_attempt = req.active_attempt
    w.health = "online"
    w.last_seen = datetime.now(timezone.utc)
    throttle_msg = scheduling.throttle_reason(w)
    prefetch_lim = int((production.load_config("storage.json").get("prefetch") or {}).get("concurrency") or 2)
    prefetch = storage_gc.plan_input_prefetch(db, w, limit=prefetch_lim, exclude_asset_ids=set(req.cache_keys or []))
    allowlist = [] if throttle_msg else list(dict.fromkeys([*prefetch["asset_ids"], *prev_allow]))[: max(4, prefetch_lim * 2)]
    w.metrics = {**dict(req.metrics or {}), "prefetch_allowlist": allowlist}
    db.commit()
    return {
        "lease_renewals": [req.active_attempt] if req.active_attempt else [],
        "temporal_token": production.orchestrator.worker_token(w.id),
        "model_dirs": list((w.capability_manifest or {}).get("model_dirs") or []),
        "prefetch_asset_ids": prefetch["asset_ids"],
        "prefetch": prefetch,
        "throttle_reason": throttle_msg,
        "commands": [],
        "lease_seconds": settings.lease_seconds,
    }


class WorkerWatchReq(BaseModel):
    slot: int = 0
    now: str | None = None


@router.post("/workers/{worker_id}/watch", dependencies=[Depends(paired_worker)], tags=[WORKER])
def worker_watch(worker_id: str, req: WorkerWatchReq, db: Session = Depends(get_db)):
    """闲下来的电脑来问该守哪条队。"""
    w = db.get(WorkerModel, worker_id)
    if not w:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "算力节点未注册"})
    return {"queue": scheduling.next_queue(db, w, req.slot, req.now)}


# 21. POST /api/v1/workers/{worker_id}/lease
class WorkerLeaseReq(BaseModel):
    job_id: str
    supported_schema: str = "1.0.0"
    free_resources: dict[str, Any] = Field(default_factory=dict)
    cache_keys: list[str] = Field(default_factory=list)


@router.post("/workers/{worker_id}/lease", dependencies=[Depends(paired_worker)], tags=[WORKER])
def worker_lease(worker_id: str, req: WorkerLeaseReq, db: Session = Depends(get_db)):
    w = db.get(WorkerModel, worker_id)
    if not w:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "算力节点未注册"})
    now = datetime.now(timezone.utc)
    quals = db.scalars(
        select(QualificationModel).where(
            QualificationModel.device_uuid == w.gpu_uuid,
            QualificationModel.enabled.is_(True),
            QualificationModel.expiry.is_(None) | (QualificationModel.expiry > now),
        )
    ).all()
    qualified_map: dict[str, set[tuple[str, str, str, str]]] = {w.gpu_uuid: set()}
    for q in quals:
        qualified_map[w.gpu_uuid].add((q.pool, q.task_type, q.workflow_sha, q.model_lock))
    # 派哪个任务、同机并发由 Temporal 决定；这里只核对准入，并作废上一次执行的提交权
    job = db.scalar(select(JobModel).where(JobModel.id == req.job_id).with_for_update())
    if job is not None and job.state == "WAITING_DISK_QUOTA":
        quota_ok, quota_detail = storage_gc.check_disk_quota()
        if not quota_ok:
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "waiting_disk_quota",
                    "consume_retry": False,
                    "message": str(quota_detail.get("message") or "磁盘空间仍低于预留门禁，暂缓派发且不消耗重试次数"),
                    "quota": quota_detail,
                },
            )
        production.queue_job(db, job, "磁盘空间已恢复，重新入队")
        db.flush()
    if job is not None and job.state == "WAITING_BUDGET_CAP":
        raise HTTPException(
            status_code=409,
            detail={
                "code": "budget_cap_exceeded",
                "consume_retry": False,
                "message": job.wait_reason or "任务超出预算上限，已拦截派发",
            },
        )
    if job is not None and job.state in (production.ACTIVE_JOB_STATES - {"paused", "WAITING_DISK_QUOTA", "WAITING_BUDGET_CAP"}):
        budget_ok, budget_detail = scheduling.check_budget_cap(db, job.project_id, job.budget, job.params, exclude_job_id=job.id)
        if not budget_ok:
            job.state = "WAITING_BUDGET_CAP"
            job.wait_reason = str(budget_detail.get("message") or "任务超出预算上限，已拦截派发")
            db.commit()
            raise HTTPException(
                status_code=409,
                detail={"code": "budget_cap_exceeded", "consume_retry": False, "message": job.wait_reason, "budget": budget_detail},
            )
        if (only := (job.params or {}).get("worker_id")) not in (None, w.id):
            raise HTTPException(status_code=403, detail={"code": "wrong_worker", "message": f"该任务指定由 {only} 执行"})
        maint = is_maintenance({"kind": job.kind, "params": job.params}, w.id)
        if not maint:
            if w.pool == "aux_amd":
                amd = scheduling.amd_admission_status(db, w)
                if not amd["admitted"]:
                    raise HTTPException(status_code=403, detail={"code": "amd_node_not_enabled", "message": amd["reason"]})
                if amd["light_tasks_only"] and job.kind in {"image.generate", "image.keyframe"}:
                    raise HTTPException(status_code=403, detail={"code": "amd_light_tasks_only", "message": f"可选 AMD 轻型节点（{amd['amd_tier']}）仅承接轻型兼容任务，拒绝 {job.kind}"})
            compat_ok, compat_why = check_compatibility(w, job)
            if not compat_ok:
                raise HTTPException(status_code=403, detail={"code": "incompatible_worker", "message": compat_why})
            if throttled := scheduling.throttle_reason(w):
                raise HTTPException(status_code=409, detail={"code": "worker_throttled", "message": throttled})
        model_sha = job.model_ids[0] if job.model_ids else "default"
        active_cnt = int(db.scalar(select(func.count()).select_from(JobModel).where(JobModel.worker_id == w.id, JobModel.id != job.id, JobModel.state.in_(("leased", "running")))) or 0)
        busy_other = w.pool == "video" and active_cnt >= scheduling.max_parallel_per_gpu(db, w.pool)
        active_leases = {w.gpu_uuid} if busy_other else set()
        try:
            maint or check_admission(
                job={"id": job.id, "kind": job.kind, "workflow_sha": job.workflow_sha, "model_sha": model_sha},
                worker={"uuid": w.gpu_uuid, "pool": w.pool, "healthy": production.is_online(w)},
                qualified=qualified_map,
                active_leases=active_leases,
            )
        except ValueError as exc:
            raise HTTPException(status_code=403, detail={"code": "not_admitted", "message": str(exc)}) from exc
        job.state = "leased"
        job.worker_id = w.id
        job.attempt_id = str(uuid.uuid4())
        job.fence = (job.fence or 0) + 1
        job.wait_reason = None
        w.active_attempt = job.attempt_id
        db.flush()
        prefetch_lim = int((production.load_config("storage.json").get("prefetch") or {}).get("concurrency") or 2)
        prefetch = storage_gc.plan_input_prefetch(db, w, limit=prefetch_lim, exclude_asset_ids=set(job.input_assets or []) | set(req.cache_keys or []))
        w.metrics = {**(w.metrics or {}), "prefetch_allowlist": list(prefetch["asset_ids"])}
        db.commit()
        return {
            "job_id": job.id,
            "attempt_id": job.attempt_id,
            "worker_id": w.id,
            "fence": job.fence,
            "expiry": (datetime.now(timezone.utc) + timedelta(seconds=settings.lease_seconds)).isoformat(),
            "job_snapshot": _serialize_job(job),
            "workflow": toolbox.entry(db, job),
            "download_refs": [f"/api/v1/assets/{aid}/content" for aid in job.input_assets],
            "prefetch_asset_ids": prefetch["asset_ids"],
            "prefetch": prefetch,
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
    resp = _serialize_job(job)
    save_idempotency(db, "create_job", req.idempotency_key, req.model_dump(), resp)
    db.commit()
    await production.launch_job(db, job)
    return _serialize_job(job)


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
    await production.redo_job(db, job)
    db.refresh(job)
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
    picture: str | None = Field(default=None, max_length=400_000)  # 要给用户看的图，比如登录二维码


@router.post("/workers/{worker_id}/jobs/{job_id}/events", dependencies=[Depends(paired_worker)], tags=[WORKER])
def worker_job_events(worker_id: str, job_id: str, req: WorkerJobEventReq, db: Session = Depends(get_db)):
    job = db.scalar(select(JobModel).where(JobModel.id == job_id).with_for_update())
    if not job or job.worker_id != worker_id or job.fence != req.fence or job.attempt_id != req.attempt_id:
        raise HTTPException(status_code=409, detail={"code": "fence_mismatch", "message": "租约已失效或 fence 不匹配"})
    if job.state in {"succeeded", "cancelled"}:
        raise HTTPException(status_code=409, detail={"code": "job_terminal", "message": "任务已结束，不再接受事件"})
    if req.state == "succeeded":
        raise HTTPException(status_code=422, detail={"code": "use_commit", "message": "完成状态必须通过交活接口提交"})
    same_attempt_seqs = [int(e["seq"]) for e in (job.events or []) if e.get("attempt_id") == req.attempt_id and e.get("fence") == req.fence and isinstance(e.get("seq"), int)]
    if same_attempt_seqs and req.seq <= max(same_attempt_seqs):
        return {"ack": True, "seq": req.seq, "duplicate": True}
    job.state = req.state
    if req.progress is not None:
        job.progress = max(0.0, min(1.0, float(req.progress)))
    last = (job.events or [{}])[-1]
    if req.picture or (last.get("state"), last.get("log_delta")) != (req.state, req.log_delta):  # 只有百分比在变就不另记一条
        job.events = [*(job.events or []), {**req.model_dump(exclude_none=True), "ts": datetime.now(timezone.utc).isoformat()}]
    if req.state in {"failed", "retry_wait", "cancelled"}:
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


@router.post("/workers/{worker_id}/jobs/{job_id}/commit", dependencies=[Depends(paired_worker)], tags=[WORKER])
async def worker_job_commit(worker_id: str, job_id: str, req: WorkerJobCommitReq, db: Session = Depends(get_db)):
    cached = check_idempotency(db, f"job_commit:{job_id}", req.idempotency_key, req.model_dump())
    if cached is not None:
        return cached
    job = db.scalar(select(JobModel).where(JobModel.id == job_id).with_for_update())
    if not job or job.worker_id != worker_id or job.fence != req.fence or job.attempt_id != req.attempt_id:
        raise HTTPException(status_code=409, detail={"code": "fence_mismatch", "message": "租约已失效或 fence 不匹配"})
    if job.state == "succeeded":
        return _serialize_job(job)
    if job.state == "cancelled":
        raise HTTPException(status_code=409, detail={"code": "fence_mismatch", "message": "任务已取消，不再接受交活"})
    if job.kind not in _NO_OUTPUT_JOB_KINDS and not req.output_asset_ids:
        raise HTTPException(status_code=422, detail={"code": "missing_outputs", "message": "该任务必须交回至少一个有效产物"})
    if req.output_hashes and len(req.output_hashes) != len(req.output_asset_ids):
        raise HTTPException(status_code=422, detail={"code": "hash_count_mismatch", "message": "产物数量与校验值数量不一致"})
    verified_assets: list[AssetModel] = []
    for idx, aid in enumerate(req.output_asset_ids):
        asset = db.get(AssetModel, aid)
        if asset is None:
            raise HTTPException(status_code=422, detail={"code": "unknown_output_asset", "message": f"找不到产物记录：{aid}"})
        if asset.project_id not in (None, "desk", "library") and asset.project_id != job.project_id:
            raise HTTPException(status_code=403, detail={"code": "output_project_mismatch", "message": "产物所属项目与任务不符"})
        if not _vault().object_path(asset.sha256).is_file():
            raise HTTPException(status_code=422, detail={"code": "missing_output_file", "message": f"产物文件尚未落盘：{aid}"})
        if req.output_hashes and asset.sha256.lower() != req.output_hashes[idx].lower():
            raise HTTPException(status_code=422, detail={"code": "output_hash_mismatch", "message": f"产物校验值不匹配：{aid}"})
        verified_assets.append(asset)
    toolbox.on_job_done(db, job, req.metrics)
    loras.on_train_done(db, job, req.metrics)
    metrics_out = dict(req.metrics or {})
    if verified_assets:
        first_vid = (verified_assets[0].media_info or {}).get("video") or {}
        req_fps = (job.params or {}).get("fps")
        actual_fps = first_vid.get("fps")
        if req_fps and actual_fps:
            actual_val = float(Fraction(str(actual_fps)))
            req_val = float(Fraction(str(req_fps)))
            matched = abs(actual_val - req_val) <= 0.1
            fps_conv = "native" if matched else {"source_fps": round(actual_val, 3), "target_fps": round(req_val, 3), "method": "mlt_or_engine"}
            metrics_out["fps_conversion"] = fps_conv
            verified_assets[0].source = {**(verified_assets[0].source or {}), "fps_conversion": fps_conv}
        upstream_ids = list(job.input_assets or [])
        if job.kind == "render.final":
            upstream_ids = list(dict.fromkeys([*upstream_ids, *((job.params or {}).get("plan", {}).get("asset_ids") or [])]))
        if upstream_ids:
            lineage.record_edges(db, upstream_ids, req.output_asset_ids, relation=job.kind, project_id=job.project_id)
    job.outputs = req.output_asset_ids
    job.state = "succeeded"
    job.events = [*(job.events or []), {"seq": len(job.events or []), "state": "succeeded", "ts": datetime.now(timezone.utc).isoformat(), "metrics": metrics_out}]
    job.progress = 1.0
    w = db.get(WorkerModel, worker_id)
    if w and w.active_attempt == req.attempt_id:
        w.active_attempt = None

    # Automatically link real generated outputs back to Take, Shot, and Project Timeline
    if verified_assets:
        first_asset = verified_assets[0]
        first_asset_id = first_asset.id
        take = db.scalar(select(TakeModel).where(TakeModel.job_id == job.id))
        shot_id = (job.params or {}).get("shot_id") or (take.shot_id if take else None)
        if take:
            take.output_asset_ids = req.output_asset_ids
            take.workflow_sha, take.actual_seed = req.metrics.get("workflow_sha", ""), (job.params or {}).get("seed") or 0
        shot = db.get(ShotModel, shot_id) if shot_id else None
        if shot:
            if take and not shot.selected_take_id and not (take.params or {}).get("blind"):  # 盲比的要用户选了才算
                shot.selected_take_id = take.id
            if shot.selected_take_id == (take.id if take else None):
                production.show_on_shot(db, shot, first_asset_id)
        proj = db.get(ProjectModel, job.project_id)
        if proj and (job.params or {}).get("sheet"):
            production.set_sheet(db, proj, job.params["sheet"], first_asset_id)
        if proj and job.kind in quality.FILMS and job.params.get("kind", "film") == "film":
            proj.status = "completed"
            proj.settings = {**(proj.settings or {}), "film": {"asset_id": first_asset_id, "sha256": first_asset.sha256, "seconds": (first_asset.media_info or {}).get("duration_s")}}

    if (job.params or {}).get("cast"):
        casting.on_job_done(db, job)
    sound.on_job_done(db, job)
    following = [*sound.talk(db, job), *one_scene.on_job_done(db, job), *part.on_job_done(db, job), *viral.on_job_done(db, job), *series_commercial.on_localization_job_done(db, job, verified_assets), *quality.after(db, job)]
    emit_event(db, "job.succeeded", {"job_id": job.id, "outputs": job.outputs}, project_id=job.project_id)
    resp = _serialize_job(job)
    save_idempotency(db, f"job_commit:{job_id}", req.idempotency_key, req.model_dump(), resp)
    db.commit()
    if following:
        await asyncio.gather(*[production.launch_job(db, nxt) for nxt in following], return_exceptions=True)
    return resp


# 29. GET /api/v1/events (SSE stream)
@router.get("/events", response_class=EventSourceResponse)
async def sse_events(cursor: int | None = None, last_event_id: str | None = Header(default=None, alias="Last-Event-ID"), project_id: str | None = None) -> AsyncIterable[ServerSentEvent]:
    """一直推送：任务和流程一有变化就告诉界面；指定项目时，AI 正在写的内容也边写边推。断线重连从上次的位置接着推。"""
    at, shown = int(last_event_id) if last_event_id else cursor, None
    while True:
        with dbm.SessionLocal() as db:
            if at is None:
                at = db.scalar(select(func.max(EventLogModel.id))) or 0
            q = select(EventLogModel).where(EventLogModel.id > at).order_by(EventLogModel.id).limit(200)
            rows = db.scalars(q.where(EventLogModel.project_id == project_id) if project_id else q).all()
        for ev in rows:
            at = ev.id
            yield ServerSentEvent(id=str(ev.id), event="change", data={"type": ev.event_type, "project_id": ev.project_id, "payload": ev.payload})
        now = live.writing(project_id) if project_id else None
        if now != shown:
            shown = now
            yield ServerSentEvent(event="writing", data=now) if now else ServerSentEvent(event="writing", raw_data="null")  # 空内容浏览器收不到，写完了要明说
        await asyncio.sleep(0.4)


# 30. GET /api/v1/projects/{project_id}/shots
class UrgencyReq(BaseModel):
    urgency: Literal[-1, 0, 1]


@router.put("/projects/{project_id}/urgency")
async def set_project_urgency(project_id: str, req: UrgencyReq, db: Session = Depends(get_db)):
    """加急、平常、不急。已经排上队的跟着提前或让后，正在做的不打断。"""
    proj = db.get(ProjectModel, project_id)
    if proj is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    proj.settings = {**(proj.settings or {}), "urgency": req.urgency}
    db.commit()
    await production.set_urgency(db, proj)
    return {"urgency": req.urgency}


@router.get("/floor")
def who_does_what(db: Session = Depends(get_db)):
    """制作现场：几部片子各做到哪，几台电脑各在做什么。"""
    return scheduling.floor(db)


@router.get("/projects/{project_id}/out-of-date")
def shots_out_of_date(project_id: str, db: Session = Depends(get_db)):
    """人物、场景、气质或描述改过之后，还照旧样子的镜头；要不要重拍由用户定。"""
    proj = db.get(ProjectModel, project_id)
    if proj is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    return {"items": production.out_of_date(db, proj)}


@router.get("/projects/{project_id}/shots")
def list_shots(project_id: str, revision_id: str | None = None, db: Session = Depends(get_db)):
    shots = db.scalars(select(ShotModel).where(ShotModel.project_id == project_id).order_by(ShotModel.order_index)).all()
    return {"items": [_serialize_shot(s) for s in shots]}


# 31. POST /api/v1/projects/{project_id}/shots/{shot_id}/takes
class TakeCreateReq(BaseModel):
    expected_revision: str | None = None
    capability: str = "video.generate"
    params: dict[str, Any] = Field(default_factory=dict)
    seed: int | None = Field(default=None, ge=0, le=2**31 - 1)
    idempotency_key: str | None = None


@router.post("/projects/{project_id}/shots/{shot_id}/takes")
async def create_shot_take(project_id: str, shot_id: str, req: TakeCreateReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    shot = db.get(ShotModel, shot_id)
    if not proj or not shot or shot.project_id != project_id:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目或镜头不存在"})
    assert_expected_revision(proj, req.expected_revision)
    if shot.locked:
        raise HTTPException(status_code=409, detail={"code": "shot_locked", "message": f"镜头 {shot.order_index} 锁定了，先解锁再拍"})

    spec = production.shot_job(proj, shot)
    merged_params = {**spec["params"], **req.params}
    if req.seed is not None:
        merged_params["seed"] = req.seed
    job_model = production.add_job(
        db,
        project_id,
        req.capability,
        merged_params,
        asset_ids=spec["asset_ids"],
        model_ids=spec["model_ids"],
        idempotency_key=req.idempotency_key,
        explicit_model=spec.get("explicit_model", False),
        extra_lora_ids=spec.get("extra_lora_ids"),
    )
    job_resp = _serialize_job(job_model)
    save_idempotency(db, "create_job", req.idempotency_key, merged_params, job_resp)
    db.commit()
    await production.launch_job(db, job_model)
    job_resp = _serialize_job(job_model)
    take = db.scalar(select(TakeModel).where(TakeModel.shot_id == shot_id, TakeModel.job_id == job_resp["id"]))
    if take is None:
        take_params = {**req.params, **({"seed": req.seed} if req.seed is not None else {})}
        take = TakeModel(
            shot_id=shot_id,
            job_id=job_resp["id"],
            input_digest=job_resp["input_digest"],
            params=take_params,
            model_lock_ids=job_resp["model_ids"],
        )
        shot.status = "waiting_device" if job_resp["state"] == "WAITING_DEVICE" else "queued"
        db.add(take)
        db.commit()
    return {"job": job_resp, "take_id": take.id}


class TakesReq(BaseModel):
    shot_ids: list[str] = Field(min_length=1)
    idempotency_key: str | None = None


@router.post("/projects/{project_id}/takes")
async def create_takes(project_id: str, req: TakesReq, db: Session = Depends(get_db)):
    """选中的镜头一起出片：先全部核对，在一次数据库事务里建好任务与版本记录，再一起交给 Temporal。"""
    payload = req.model_dump()
    if (cached := check_idempotency(db, f"batch_takes:{project_id}", req.idempotency_key, payload)) is not None:
        return cached
    proj = db.get(ProjectModel, project_id)
    picked = db.scalars(select(ShotModel).where(ShotModel.project_id == project_id, ShotModel.id.in_(req.shot_ids)).order_by(ShotModel.order_index)).all()
    if not proj or len(picked) < len(set(req.shot_ids)):
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目或镜头不存在"})
    if locked := [str(s.order_index) for s in picked if s.locked]:
        raise HTTPException(status_code=409, detail={"code": "locked", "message": f"镜头 {'、'.join(locked)} 锁定了，先解锁再拍"})
    created: list[tuple[JobModel, TakeModel]] = []
    for shot in picked:
        spec = production.shot_job(proj, shot)
        job = production.add_job(
            db,
            project_id,
            "video.generate",
            spec["params"],
            asset_ids=spec["asset_ids"],
            model_ids=spec["model_ids"],
            explicit_model=spec.get("explicit_model", False),
            extra_lora_ids=spec.get("extra_lora_ids"),
        )
        take = TakeModel(
            shot_id=shot.id,
            job_id=job.id,
            input_digest=job.input_digest,
            params={},
            model_lock_ids=job.model_ids,
        )
        shot.status = "waiting_device" if job.state == "WAITING_DEVICE" else "queued"
        db.add(take)
        created.append((job, take))
    db.flush()
    resp = {"items": [{"job": _serialize_job(job), "take_id": take.id} for job, take in created]}
    save_idempotency(db, f"batch_takes:{project_id}", req.idempotency_key, payload, resp)
    db.commit()
    if created:
        await asyncio.gather(*[production.launch_job(db, job) for job, _ in created], return_exceptions=True)
    return {"items": [{"job": _serialize_job(job), "take_id": take.id} for job, take in created]}


@router.post("/projects/{project_id}/scenes/{scene_id}/film")
async def film_scene_in_one_go(project_id: str, scene_id: str, db: Session = Depends(get_db)):
    """这一场的几个镜头连着拍，人、声音和地点前后一样；拍完自动切回每个镜头。"""
    proj = db.get(ProjectModel, project_id)
    shots = db.scalars(select(ShotModel).where(ShotModel.project_id == project_id, ShotModel.scene_id == scene_id).order_by(ShotModel.order_index)).all()
    if not proj or not shots:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "没有这一场"})
    job = one_scene.start(db, proj, list(shots))
    db.commit()
    await production.launch_job(db, job)
    return {"job": _serialize_job(job)}


def _made_with(db: Session, take: TakeModel) -> str:
    """这一版是哪个模型、哪个引擎做的，照电脑交活时报的写。"""
    job = db.get(JobModel, take.job_id) if take.job_id else None
    return job_made_with(job) if job and job.model_ids else ""


def reported(job: JobModel) -> dict[str, Any]:
    """电脑交活时报的：用了哪个引擎和配方、哪台电脑、工作流和模型的校验值。"""
    return next((e["metrics"] for e in reversed(job.events or []) if e.get("metrics")), {})


def job_made_with(job: JobModel) -> str:
    used = reported(job).get("engine", "").partition(":")[0]
    return toolbox.made_with(f"{job.model_ids[0].partition('@')[0]}@{used or job.model_ids[0].partition('@')[2]}")


@router.get("/projects/{project_id}/shots/{shot_id}/takes")
def list_shot_takes(project_id: str, shot_id: str, db: Session = Depends(get_db)):
    """这个镜头出过的所有版本，新的在前。"""
    shot = db.get(ShotModel, shot_id)
    if not shot or shot.project_id != project_id:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "镜头不存在"})
    takes = db.scalars(select(TakeModel).where(TakeModel.shot_id == shot_id).order_by(desc(TakeModel.created_at))).all()
    takes = [t for t in takes if "vote" in (t.params or {}).get("blind", {"vote": ""})]  # 正在盲比的先不露面
    return {
        "items": [
            {
                "id": t.id,
                "job_id": t.job_id,
                "asset_id": t.output_asset_ids[0] if t.output_asset_ids else None,
                "preview_url": f"/api/v1/assets/{t.output_asset_ids[0]}/content" if t.output_asset_ids else None,
                "mime": db.get(AssetModel, t.output_asset_ids[0]).mime if t.output_asset_ids else None,
                "own_media": (t.params or {}).get("source") == "own_media",
                "made_with": _made_with(db, t),
                "selected": t.id == shot.selected_take_id,
                "checks": t.scores,
                "passed": quality.passed(t),
                "created_at": t.created_at.isoformat(),
            }
            for t in takes
        ]
    }


class OwnMediaReq(BaseModel):
    asset_id: str


def _own_media(db: Session, project_id: str, asset_id: str, kinds: tuple[str, ...]) -> ProjectModel:
    proj, asset = db.get(ProjectModel, project_id), db.get(AssetModel, asset_id)
    if not proj or not asset:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目或素材不存在"})
    if not asset.mime.startswith(kinds):
        raise HTTPException(status_code=422, detail={"code": "wrong_media", "message": "这种素材不能用在这里"})
    rights.assert_assets_allowed(db, [asset], required_scopes=("pixel_reuse",), action_label="直接放入分镜或设定图")
    return proj


@router.post("/projects/{project_id}/shots/{shot_id}/media")
async def use_own_media_for_shot(project_id: str, shot_id: str, req: OwnMediaReq, db: Session = Depends(get_db)):
    """混合制作：这个镜头用用户自己的素材，不再生成。"""
    proj = _own_media(db, project_id, req.asset_id, ("video/", "image/"))
    shot = db.get(ShotModel, shot_id)
    if not shot or shot.project_id != project_id:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "镜头不存在"})
    if shot.locked:
        raise HTTPException(status_code=409, detail={"code": "shot_locked", "message": f"镜头 {shot.order_index} 已锁定，请先解锁再替换素材"})
    take = TakeModel(shot_id=shot.id, job_id="", output_asset_ids=[req.asset_id], params={"source": "own_media"}, approved=True)
    db.add(take)
    db.flush()
    shot.selected_take_id = take.id
    production.show_on_shot(db, shot, req.asset_id)
    record_revision(db, proj, "shot.own_media", {"shot_id": shot.id, "asset_id": req.asset_id})
    db.commit()
    await production.settle(db, project_id, shot.id)
    return _serialize_shot(shot)


@router.post("/projects/{project_id}/sheets/{name}/media")
async def use_own_sheet(project_id: str, name: str, req: OwnMediaReq, db: Session = Depends(get_db)):
    """用用户自己的图当角色、场景或道具的形象图。"""
    proj = _own_media(db, project_id, req.asset_id, ("image/",))
    production.set_sheet(db, proj, name, req.asset_id)
    db.commit()
    await production.settle(db, project_id, f"sheet:{name}")
    return {"sheets": proj.script_data["sheets"]}


# 32. POST /api/v1/projects/{project_id}/shots/{shot_id}/select
class TakeSelectReq(BaseModel):
    expected_revision: str | None = None
    take_id: str
    idempotency_key: str | None = None


@router.post("/projects/{project_id}/shots/{shot_id}/select")
async def select_shot_take(project_id: str, shot_id: str, req: TakeSelectReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    shot = db.get(ShotModel, shot_id)
    if not proj or not shot or shot.project_id != project_id:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目或镜头不存在"})
    assert_expected_revision(proj, req.expected_revision)
    if shot.locked:
        raise HTTPException(status_code=409, detail={"code": "shot_locked", "message": f"镜头 {shot.order_index} 已锁定，请先解锁再切换版本"})
    take = db.get(TakeModel, req.take_id)
    if not take or take.shot_id != shot_id or not take.output_asset_ids:
        raise HTTPException(status_code=409, detail={"code": "take_not_ready", "message": "这个版本还没有画面"})
    shot.selected_take_id, take.approved = take.id, True
    production.show_on_shot(db, shot, take.output_asset_ids[0])
    rev = record_revision(db, proj, "shot.select_take", {"shot_id": shot_id, "take_id": req.take_id})
    db.commit()
    await production.settle(db, project_id, shot_id)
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
    tl["edited"] = tl.get("edited") or req.command != "update_color"
    tracks = [dict(t, clips=[dict(c) for c in t.get("clips", [])]) for t in tl.get("tracks", [])]
    p = req.payload
    if req.command == "replace_tracks" and isinstance(p.get("tracks"), list):
        tracks = p["tracks"]
    elif req.command == "save_editor":  # 剪辑器的完整工程和它对应的轨道一起存
        tracks, tl["editor"] = p["tracks"], p["editor"]
    elif req.command == "update_color" and isinstance(p.get("color_config"), dict):
        tl["color_config"] = {**tl.get("color_config", {}), **p["color_config"]}
    else:
        raise HTTPException(status_code=422, detail={"code": "unknown_command", "message": "剪、删、挪都在剪辑台里做，这里只收剪好的结果"})

    tl["tracks"] = tracks
    rev = record_revision(db, proj, f"timeline.{req.command}", p)
    tl["revision_id"] = rev.id
    tl["render_hash"] = canonical_sha256(tl)
    proj.timeline_data = tl
    resp = {"revision": {"id": rev.id, "command": rev.command, "digest": rev.digest}, "diff": p, "timeline": tl}
    save_idempotency(db, f"tl_cmd:{project_id}", req.idempotency_key, req.model_dump(), resp)
    db.commit()
    return resp


@router.post("/projects/{project_id}/film/seen")
def film_seen(project_id: str, db: Session = Depends(get_db)):
    """用户自己看过成片，说可以交付。换了新的成片要重新看；检查中或文件缺失时不能放行。"""
    project = db.get(ProjectModel, project_id)
    film = (project.settings or {}).get("film") if project else None
    if project is None or not film or not film.get("asset_id"):
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "还没有成片"})
    status = quality.delivery(db, project)
    if status and status["state"] == "checking":
        raise HTTPException(status_code=409, detail={"code": "still_checking", "message": "成片还在检查中，请等检查完成后再确认"})
    film_asset = db.get(AssetModel, film["asset_id"])
    hard_missing = (
        (film_asset is not None and not production.vault().object_path(film_asset.sha256).is_file())
        or bool(film.get("sha256") and (film_asset is None or film_asset.sha256 != film["sha256"] or not production.vault().object_path(film_asset.sha256).is_file()))
    )
    if hard_missing:
        raise HTTPException(status_code=409, detail={"code": "missing_film", "message": "成片文件缺失或已损坏，不能标记为可交付"})
    project.settings = {**project.settings, "film": {**film, "seen": True, "seen_asset_id": film["asset_id"]}}
    db.commit()
    return quality.delivery(db, project)


# 35. POST /api/v1/projects/{project_id}/renders
class RenderReq(BaseModel):
    timeline_revision: str | None = None
    preset: str | None = None
    aspect: str | None = None
    loudness: str | None = None
    fast: bool = False  # 能用显卡编码就用，不行自动用处理器
    at: float | None = Field(default=None, ge=0)  # 只要一张画面时，第几秒
    chapter_shot_id: str | None = None
    naming_template: str | None = None
    idempotency_key: str | None = None


@router.post("/projects/{project_id}/renders")
async def create_render(project_id: str, req: RenderReq, db: Session = Depends(get_db)):
    if not db.get(ProjectModel, project_id):
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    job = production.add_render_job(db, project_id, req.preset or production.project_setting(db, project_id, "render_preset"), req.idempotency_key, req.aspect, req.loudness, req.fast, req.at, chapter_shot_id=req.chapter_shot_id, naming_template=req.naming_template)
    db.commit()
    await production.launch_job(db, job)
    return _serialize_job(job)


# 36. POST /api/v1/projects/{project_id}/exports
class ExportReq(BaseModel):
    format: str = "mp4"
    preset: str | None = None
    aspect: str | None = None
    loudness: str | None = None
    fast: bool = False
    at: float | None = Field(default=None, ge=0)
    chapter_shot_id: str | None = None
    naming_template: str | None = None
    idempotency_key: str | None = None


def _versioned_export_path(proj: ProjectModel, fmt: str, suffix: str, *, naming_template: str | None = None, aspect: str | None = None, preset: str | None = None) -> tuple[str, Path]:
    exports_dir = _vault().exports_dir
    exports_dir.mkdir(parents=True, exist_ok=True)
    rev = f"v{proj.current_revision[:8]}" if proj.current_revision else "v0"
    default_stem = f"{production._safe_file_token(proj.title)}_{rev}_{fmt}"
    stem = production.render_naming_template(proj, aspect or (proj.settings or {}).get("aspect") or "", preset or fmt, naming_template, default_stem)
    name = f"{stem}{suffix}"
    if (exports_dir / name).exists():
        seq = 2
        while (exports_dir / f"{stem}_v{seq:03d}{suffix}").exists():
            seq += 1
        name = f"{stem}_v{seq:03d}{suffix}"
    return name, exports_dir / name


@router.post("/projects/{project_id}/exports")
async def create_export(project_id: str, req: ExportReq, db: Session = Depends(get_db)):
    """成片交给渲染任务；剪辑工程包和字幕当场做好，按版本号防覆盖命名给下载地址。"""
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    if req.format == "mp4":
        job = await create_render(project_id, RenderReq(preset=req.preset, aspect=req.aspect, loudness=req.loudness, fast=req.fast, at=req.at, chapter_shot_id=req.chapter_shot_id, naming_template=req.naming_template, idempotency_key=req.idempotency_key), db=db)
        return {**job, "delivery_filename": (job.get("params") or {}).get("delivery_filename")}
    if req.format not in {*EXPORTERS, "jianying"}:
        raise HTTPException(status_code=422, detail={"code": "unknown_format", "message": f"不支持导出这种格式：{req.format}"})
    ids = {c.get("asset_id") for t in (proj.timeline_data or {}).get("tracks", []) for c in t["clips"]}
    media = {a.id: (a.original_name, _vault().object_path(a.sha256)) for a in db.scalars(select(AssetModel).where(AssetModel.id.in_(ids)))}
    try:
        if req.format == "jianying":  # 直接写进剪映的草稿列表，打开剪映就能看到
            cfg = production.load_config("platform.json")
            folder = drafts_folder(cfg["jianying"])
            if folder is None:
                raise HTTPException(status_code=409, detail={"code": "no_jianying", "message": "这台电脑上没有找到剪映。装好并打开过一次后再转"})
            size = tuple(cfg["aspects"][production.project_setting(db, project_id, "aspect")])
            return {"state": "succeeded", **await asyncio.to_thread(export_jianying, proj.title, proj.timeline_data or {}, media, folder, size)}
        suffix, build = EXPORTERS[req.format]
        filename, out = _versioned_export_path(proj, req.format, suffix, naming_template=req.naming_template, aspect=req.aspect, preset=req.preset)
        info = await asyncio.to_thread(build, proj.title, proj.timeline_data or {}, media, out)
        (_vault().exports_dir / f"{project_id}{suffix}").write_bytes(out.read_bytes())
    except ValueError as exc:
        raise HTTPException(status_code=409, detail={"code": "nothing_to_export", "message": str(exc)}) from exc
    url = f"/api/v1/projects/{project_id}/exports/{req.format}?file={filename}"
    entry = {"id": str(uuid.uuid4()), "format": req.format, "filename": filename, "revision": proj.current_revision, "download_url": url, "created_at": datetime.now(timezone.utc).isoformat()}
    proj.settings = {**(proj.settings or {}), "deliveries": [entry, *((proj.settings or {}).get("deliveries") or [])][:200]}
    db.commit()
    return {**info, "state": "succeeded", "download_url": url, "download_filename": filename, "delivery_filename": filename}


@router.get("/projects/{project_id}/exports/{fmt}")
def download_export(project_id: str, fmt: str, file: str | None = None, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj or fmt not in EXPORTERS:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "还没有导出过"})
    suffix, exports_dir = EXPORTERS[fmt][0], _vault().exports_dir
    recorded = [d for d in ((proj.settings or {}).get("deliveries") or []) if d.get("format") == fmt]
    if file:
        safe = Path(file).name
        if safe != file or not safe.endswith(suffix) or safe not in {d.get("filename") for d in recorded} or not (exports_dir / safe).is_file():
            raise HTTPException(status_code=404, detail={"code": "not_found", "message": "找不到这份导出文件"})
        return FileResponse(exports_dir / safe, filename=safe)
    path = exports_dir / f"{project_id}{suffix}"
    if not path.is_file():
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "还没有导出过"})
    return FileResponse(path, filename=recorded[0]["filename"] if recorded else f"{proj.title}{suffix}")


@router.get("/projects/{project_id}/deliveries")
def list_project_deliveries(project_id: str, db: Session = Depends(get_db)):
    """List versioned, overwrite-safe deliveries for a project."""
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    rows = db.scalars(select(JobModel).where(JobModel.project_id == project_id, JobModel.kind.in_(("render.final", "variant.subtitle"))).order_by(desc(JobModel.created_at)).limit(200)).all()
    items = []
    for job in rows:
        p, aid = job.params or {}, (job.outputs[0] if job.outputs else None)
        asset = db.get(AssetModel, aid) if aid else None
        items.append({"id": job.id, "job_id": job.id, "kind": job.kind, "state": job.state, "preset": p.get("preset"), "aspect": p.get("aspect"), "output_kind": p.get("kind", "film"), "chapter_shot_id": p.get("chapter_shot_id"), "chapter_name": p.get("chapter_name"), "revision": p.get("revision"), "filename": p.get("delivery_filename") or (asset.original_name if asset else f"{proj.title}.mp4"), "asset_id": aid, "download_url": f"/api/v1/assets/{aid}/content" if aid and job.state == "succeeded" else None, "wait_reason": job.wait_reason, "created_at": job.created_at.isoformat() if job.created_at else None})
    for d in (proj.settings or {}).get("deliveries") or []:
        items.append({"id": d.get("id") or d.get("filename"), "job_id": None, "kind": f"export.{d.get('format', 'file')}", "state": "succeeded", "preset": d.get("format"), "aspect": None, "output_kind": "file", "chapter_shot_id": None, "chapter_name": None, "revision": d.get("revision"), "filename": d.get("filename"), "asset_id": None, "download_url": d.get("download_url"), "wait_reason": None, "created_at": d.get("created_at")})
    items.sort(key=lambda x: str(x.get("created_at") or ""), reverse=True)
    return {"items": items}


class BatchExportItemReq(BaseModel):
    project_id: str
    preset: str | None = None
    aspects: list[str] = Field(default_factory=list)
    loudness: str | None = None
    fast: bool = False
    chapter_shot_id: str | None = None


class BatchExportReq(BaseModel):
    items: list[BatchExportItemReq] = Field(min_length=1, max_length=100)


@router.post("/exports/batch")
async def create_batch_exports(req: BatchExportReq, db: Session = Depends(get_db)):
    """Submit independent Temporal render jobs across multiple projects and aspects with isolated per-item failures."""
    batch_id, results = str(uuid.uuid4()), []
    for spec in req.items:
        proj = db.get(ProjectModel, spec.project_id)
        if proj is None:
            results.append({"project_id": spec.project_id, "project_title": "", "aspect": spec.aspects[0] if spec.aspects else None, "preset": spec.preset, "delivery_filename": None, "state": "failed", "error": "项目不存在", "job": None})
            continue
        preset = spec.preset or production.project_setting(db, proj.id, "render_preset")
        aspects = list(dict.fromkeys(spec.aspects)) if spec.aspects else [production.project_setting(db, proj.id, "aspect")]
        for aspect in aspects:
            try:
                job = production.add_render_job(db, proj.id, preset, aspect=aspect, loudness=spec.loudness, fast=spec.fast, chapter_shot_id=spec.chapter_shot_id)
                db.commit()
                await production.launch_job(db, job)
                ser = _serialize_job(job)
                results.append({"project_id": proj.id, "project_title": proj.title, "aspect": aspect, "preset": preset, "delivery_filename": (ser.get("params") or {}).get("delivery_filename"), "state": ser["state"], "error": None, "job": ser})
            except HTTPException as exc:
                db.rollback()
                msg = exc.detail.get("message") if isinstance(exc.detail, dict) else str(exc.detail)
                results.append({"project_id": proj.id, "project_title": proj.title, "aspect": aspect, "preset": preset, "delivery_filename": None, "state": "failed", "error": msg, "job": None})
    return {"batch_id": batch_id, "items": results}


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


@router.get("/director/production-types")
def list_production_types():
    """可选的影片类型；不选时由 AI 按创意判断。"""
    return {"items": production.director().production_types()}


@router.get("/projects/{project_id}/director/script")
def get_director_script(project_id: str, db: Session = Depends(get_db)):
    """导演已经定下的类型、风格，以及写好的剧本。"""
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    d, cwd = production.director(), production.director_dir(proj)
    return {**d.choices(cwd), "scenes": d.script(cwd)}


class ScriptEditReq(BaseModel):
    edits: dict[str, str]


@router.put("/projects/{project_id}/director/script")
def edit_director_script(project_id: str, req: ScriptEditReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    d, cwd = production.director(), production.director_dir(proj)
    try:
        d.edit_script(cwd, req.edits)
    except DirectorError as exc:
        raise HTTPException(status_code=422, detail={"code": "invalid_script", "message": str(exc)}) from exc
    record_revision(db, proj, "director.script", {"edited": len(req.edits)})
    db.commit()
    return {**d.choices(cwd), "scenes": d.script(cwd)}


class DirectorTipReq(BaseModel):
    shot_id: str | None = None
    request: str = ""


@router.post("/projects/{project_id}/director/tip")
def director_tip(project_id: str, req: DirectorTipReq, db: Session = Depends(get_db)):
    """请导演改一个镜头：不指定就通看分镜挑最该改的，指定了就按用户的话改。改动由用户点了才写进项目。"""
    proj = db.get(ProjectModel, project_id)
    shots = db.scalars(select(ShotModel).where(ShotModel.project_id == project_id).order_by(ShotModel.order_index)).all()
    if not proj or not shots:
        raise HTTPException(status_code=409, detail={"code": "no_shots", "message": "先有分镜，导演才能提建议"})
    d = production.director(project_id)
    ok_egress, egress_reason = production.egress_allowed(proj, d.cfg["active"])
    if not ok_egress:
        emit_event(db, "egress.blocked", {"entry": "director_tip", "provider_id": d.cfg["active"], "reason": egress_reason}, project_id=proj.id)
        db.commit()
        raise HTTPException(status_code=403, detail={"code": "egress_blocked", "message": egress_reason, "route": "manual_handoff", "handoff_endpoint": f"/api/v1/projects/{proj.id}/director/handoff"})
    spec, wanted = d.cfg["tip"], next((s for s in shots if s.id == req.shot_id), None)
    message = spec["request"].replace("{number}", str(wanted.order_index)).replace("{request}", req.request) if wanted else spec["pick"]
    context = production.director_context(db, proj)
    try:
        tip = d.consult("tip", d.question("tip", context, message), production.director_dir(proj))
        shot = wanted or shots[tip["shot"] - 1]
    except (DirectorError, ValueError, IndexError) as exc:
        raise HTTPException(status_code=503, detail={"code": "director_unavailable", "message": str(exc)}) from exc
    camera = {**shot.camera, "summary": tip["summary"], "references": [r for r in tip["references"] if r in context["sheets"]]}
    return {"shot_id": shot.id, "advice": tip["advice"], "change": {"prompt": tip["prompt"], "camera": camera}}


@router.post("/projects/{project_id}/review")
def ai_review(project_id: str, db: Session = Depends(get_db)):
    """请 AI 看一遍做好的镜头。只提意见，要不要照着改由用户定。"""
    if db.get(ProjectModel, project_id) is None or not production.has_film(db, project_id):
        raise HTTPException(status_code=409, detail={"code": "no_film", "message": "先出几个镜头，AI 才有东西看"})
    try:
        return review.watch(project_id)
    except (DirectorError, ValueError) as exc:
        raise HTTPException(status_code=503, detail={"code": "director_unavailable", "message": str(exc)}) from exc


@router.post("/projects/{project_id}/shots/{shot_id}/advice")
def use_advice(project_id: str, shot_id: str, db: Session = Depends(get_db)):
    """照 AI 审片写的改法改这个镜头。"""
    project, shot = db.get(ProjectModel, project_id), db.get(ShotModel, shot_id)
    take = db.get(TakeModel, shot.selected_take_id) if shot and shot.selected_take_id else None
    if take is None or shot.project_id != project_id or shot.locked or not review.take_advice(db, project, shot, take):
        raise HTTPException(status_code=409, detail={"code": "no_advice", "message": "这个镜头没有能照着改的意见，或者锁着"})
    db.commit()
    return {"prompt": shot.prompt}


@router.get("/platform/options")
def platform_options():
    """界面上可选的画幅、模板、快捷键、交付命名与平常话说明，全部来自配置。"""
    cfg = production.load_config("platform.json")
    render = production.load_config("render.json")
    templates_cfg = production.load_config("templates.json")
    aspect_hints = cfg.get("aspect_hints") or {}
    return {
        "aspects": [
            {
                "id": k,
                "width": w,
                "height": h,
                "why": (aspect_hints.get(k) or {}).get("why", ""),
                "recommended": bool((aspect_hints.get(k) or {}).get("recommended", False)),
            }
            for k, (w, h) in cfg["aspects"].items()
        ],
        "render_presets": [
            {
                "id": k,
                "name": v["name"],
                "description": v["description"],
                "why": v.get("why", ""),
                "recommended": bool(v.get("recommended", False)),
                "kind": v.get("kind", "film"),
                "ext": v.get("ext", "mp4"),
                "faster": v["consumer"].get("vcodec") in render["faster"],
            }
            for k, v in render["presets"].items()
        ],
        "loudness_targets": render["loudness_targets"],
        "subtitle": {k: render["subtitle"][k] for k in ("family", "size", "fgcolour", "olcolour", "outline", "valign")} | {"safe": render["subtitle_safe"]},
        "defaults": cfg["project_defaults"],
        "recent_setup": cfg["project_defaults"].get("recent_setup"),
        "templates": templates_cfg.get("templates", []),
        "default_shortcuts": cfg.get("default_shortcuts", {}),
        "delivery": render.get("delivery", {}),
        "setting_hints": cfg.get("setting_hints", {}),
        "fps_options": cfg.get("fps_options", []),
        "refresh_ms": cfg["refresh_ms"],
        "shot_sizes": [
            {
                "id": s["id"],
                "name": s["name"],
                "why": s.get("why", ""),
                "recommended": bool(s.get("recommended", False)),
            }
            for s in cfg["shot_sizes"]
        ],
        "shot_size_unset": cfg["shot_size_unset"],
        "beside_shape": cfg["beside"]["shape"],
        "clip_rule": production.clip_rule(),
        "most_pictures": production.most_pictures(cfg["video_models"]["with_references"]),
    }


@router.get("/platform/preferences")
def get_preferences():
    """设置页要显示和能改的全部选择。"""
    platform = production.load_config("platform.json")
    return {
        "ai": production.director().clients(),
        "director_ready": production.director_ready(),
        "defaults": platform["project_defaults"],
    }


class PreferencesReq(BaseModel):
    ai: str | None = None
    ai_model: str | None = Field(default=None, max_length=80, pattern=r"^[\w.:/\[\]-]*$")
    defaults: dict[str, Any] = Field(default_factory=dict)


@router.put("/platform/preferences")
def put_preferences(req: PreferencesReq):
    known = get_preferences()
    allowed_defaults = set(known["defaults"]) | {"recent_setup", "shortcuts"}
    if req.ai is not None and req.ai not in {c["id"] for c in known["ai"]} or not set(req.defaults) <= allowed_defaults:
        raise HTTPException(status_code=422, detail={"code": "unknown_choice", "message": "没有这个选项"})
    if req.ai is not None:
        save_preference("director.json", {"active": req.ai})
    if req.ai_model is not None:
        active = req.ai or next(c["id"] for c in known["ai"] if c["active"])
        save_preference("director.json", {"clients": {active: {"model": req.ai_model}}})
    if req.defaults:
        save_preference("platform.json", {"project_defaults": req.defaults})
    return get_preferences()


@router.post("/platform/ai/check")
def check_ai():
    with tempfile.TemporaryDirectory() as tmp:
        try:
            return {"answer": production.director().check(Path(tmp))}
        except (DirectorError, ValueError) as exc:
            raise HTTPException(status_code=503, detail={"code": "director_unavailable", "message": str(exc)}) from exc


def _next_handoff(proj: ProjectModel) -> tuple[Any, Path, str | None]:
    d, cwd = production.director(project_id=proj.id), production.director_dir(proj)
    waiting = (n for n, s in d.stages(cwd).items() if not (cwd / s["output"]).is_file() or d.problems(n, cwd))
    return d, cwd, next(waiting, None)


def _handoff(proj: ProjectModel, problems: str = "") -> dict[str, Any]:
    d, cwd, name = _next_handoff(proj)
    ready_info = production.director_ready(proj)
    if name is None:
        return {"stage": None, "director_ready": ready_info}
    return {"stage": name, "title": d.stages(cwd)[name]["title"], "prompt": d.repair(name, cwd, problems) if problems else d.prompt(name, cwd), "problems": problems, "director_ready": ready_info}


@router.get("/projects/{project_id}/director/handoff")
def get_director_handoff(project_id: str, db: Session = Depends(get_db)):
    """没装 AI 客户端也能做：把这一步的提示词拿去任何 AI 里问，再把回答贴回来。"""
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    return _handoff(proj)


class HandoffAnswerReq(BaseModel):
    stage: str
    answer: str = Field(min_length=1)


@router.post("/projects/{project_id}/director/handoff")
def post_director_handoff(project_id: str, req: HandoffAnswerReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    d, cwd, name = _next_handoff(proj)
    if name != req.stage:
        raise HTTPException(status_code=409, detail={"code": "stage_changed", "message": "这一步已经做完了，刷新后看下一步"})
    try:
        problems = d.accept(name, cwd, req.answer)
    except DirectorError as exc:
        raise HTTPException(status_code=422, detail={"code": "unreadable_answer", "message": str(exc)}) from exc
    return _handoff(proj, problems)


class DirectorImportReq(BaseModel):
    production_type: str = ""
    files: dict[str, Any]


@router.post("/projects/{project_id}/director/import")
def import_director_files(project_id: str, req: DirectorImportReq, db: Session = Depends(get_db)):
    """手工交接：把别处写好的故事、大纲、角色、场景、剧本、分镜导进来，过同一套检查后才写进项目。"""
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    d, cwd = production.director(), production.director_dir(proj)
    if req.production_type:
        (cwd / "production.json").write_text(json.dumps({"id": req.production_type}), encoding="utf-8")
    stages = {k: s for k, s in d.stages(cwd).items() if not s.get("choices")}
    if not stages:
        raise HTTPException(status_code=422, detail={"code": "missing_type", "message": "先选定影片类型，再导入导演文件"})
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


async def _control_run(db: Session, run: WorkflowRunModel, signal: str, *args: Any) -> None:
    try:
        await production.orchestrator.signal(production.run_workflow_id(run), signal, *args)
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
    run = await production.start_run(db, proj, req.inputs, workflow_id=workflow_id, version=req.version, budget=req.budget)
    resp = _serialize_run(run)
    save_idempotency(db, f"wf_run:{workflow_id}", req.idempotency_key, req.model_dump(), resp)
    db.commit()
    return resp


@router.get("/projects/{project_id}/runs/latest")
def latest_run(project_id: str, db: Session = Depends(get_db)):
    run = db.scalar(select(WorkflowRunModel).where(WorkflowRunModel.project_id == project_id).order_by(desc(WorkflowRunModel.created_at)).limit(1))
    return _serialize_run(run) if run else None


@router.post("/documents/text")
async def read_document(request: Request, filename: str):
    """把 Word、PDF、PPT、网页等文档读成文字，用 markitdown。"""
    data = await request.body()
    try:
        result = await asyncio.to_thread(MarkItDown().convert_stream, io.BytesIO(data), file_extension=Path(filename).suffix.lower())
    except MarkItDownException as exc:
        raise HTTPException(status_code=422, detail={"code": "unreadable_document", "message": f"读不出《{filename}》的内容，可以换成 Word、PDF 或文本文件"}) from exc
    if not result.text_content.strip():
        raise HTTPException(status_code=422, detail={"code": "empty_document", "message": f"《{filename}》里没有可读的文字"})
    return {"text": result.text_content}


# 43. GET /api/v1/runs/{run_id}
@router.get("/runs/attention")
def runs_attention(db: Session = Depends(get_db)):
    """所有项目里正在做的、等用户决定的和刚做好的。顶部的铃铛用它。"""
    return {"items": activity.overview(db)}


@router.get("/projects/{project_id}/activity")
def project_activity(project_id: str, db: Session = Depends(get_db)):
    """这部片子现在的制作现场：谁在做什么、做到哪、还要多久、哪里等用户。"""
    return activity.scene(db, project_id)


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
        await production.launch_run(db, run)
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
    confirmation_token: str | None = None
    idempotency_key: str | None = None


@router.post("/runs/{run_id}/approve")
async def approve_run(run_id: str, req: RunApproveReq, db: Session = Depends(get_db)):
    token = req.confirmation_token or req.idempotency_key
    action_key = f"run.approve:{run_id}:{req.step_id}"
    payload = {"step_id": req.step_id, "decision": req.decision, "reason": req.reason}
    if token:
        cached = enforce_idempotent_human_action(db, action_key, token, payload, require_token=True)
        if cached is not None:
            return cached
    run = _get_run(db, run_id)
    await _control_run(db, run, "approve", req.step_id, req.decision)
    db.refresh(run)
    resp = _serialize_run(run)
    if token:
        record_human_action_result(db, action_key, token, payload, resp)
        db.commit()
    return resp


class RunCheckpointReq(BaseModel):
    step_id: str
    on: bool


@router.post("/runs/{run_id}/checkpoint")
async def set_checkpoint(run_id: str, req: RunCheckpointReq, db: Session = Depends(get_db)):
    """在还没开始的某一步前面加上或去掉“先停下来给我看”。"""
    run = _get_run(db, run_id)
    step = next((s for s in run.steps if s["step_id"] == req.step_id), None)
    if run.state in production.RUN_ENDED or step is None or step["state"] not in {"QUEUED", "WAITING_APPROVAL"}:
        raise HTTPException(status_code=409, detail={"code": "step_started", "message": "这一步已经开始了，可以用暂停"})
    await _control_run(db, run, "checkpoint", req.step_id, req.on)
    db.refresh(run)
    run.steps = [{**s, "needs_approval": req.on} if s["step_id"] == req.step_id else s for s in run.steps]
    db.commit()
    return _serialize_run(run)


# 47. POST /api/v1/runs/{run_id}/invalidate
class RunInvalidateReq(BaseModel):
    changed_inputs: list[str] = Field(default_factory=list)
    expected_revision: str | None = None
    idempotency_key: str | None = None


async def _stop_run(db: Session, run: WorkflowRunModel) -> None:
    if run.state in {"SUCCEEDED", "FAILED", "CANCELED"}:
        return
    try:
        await production.orchestrator.stop(production.run_workflow_id(run))
    except (OrchestratorUnavailable, RPCError) as exc:
        raise production.unavailable(exc) from exc
    db.refresh(run)


@router.post("/runs/{run_id}/stop")
async def stop_run(run_id: str, db: Session = Depends(get_db)):
    """停下整条流程。做完的都留着，之后可以接着做或从某一步重来。"""
    run = _get_run(db, run_id)
    await _stop_run(db, run)
    return _serialize_run(run)


@router.post("/runs/{run_id}/invalidate")
async def invalidate_run(run_id: str, req: RunInvalidateReq, db: Session = Depends(get_db)):
    run = _get_run(db, run_id)
    await _stop_run(db, run)
    order = [s["step_id"] for s in run.steps]
    starts = [order.index(c) for c in req.changed_inputs if c in order]
    affected = order[min(starts) :] if starts else ["export"]
    production.redo_media(db, run, affected[0])
    # 用户点名要重做的这一步不用再确认一遍
    run.steps = [{**s, "state": "QUEUED", "needs_approval": s.get("needs_approval") and s["step_id"] != affected[0]} if s["step_id"] in affected else s for s in run.steps]
    run.state = "CANCELED"
    db.commit()
    return {"run_id": run.id, "affected_nodes": affected}


# 48. POST /api/v1/providers/import
class ProviderImportReq(BaseModel):
    provider_name: str
    local_asset_ids: list[str] = Field(default_factory=list)
    source_url: str | None = None
    project_id: str | None = None
    kind: str = "video"
    title: str | None = None
    consent: bool = False
    confirmation_token: str | None = None
    idempotency_key: str | None = None


_KIND_DEFAULT_MIME = {"video": "video/mp4", "image": "image/png", "audio": "audio/wav", "text": "text/plain"}


def _ingest_external_source(source_url: str | None, kind: str, title: str | None, provider_name: str) -> tuple[str, int, str, dict[str, Any], str, bool]:
    default_mime = _KIND_DEFAULT_MIME.get((kind or "video").lower(), "application/octet-stream")
    src = (source_url or "").strip()
    local_cand: Path | None = None
    if src.startswith("file://"):
        parsed = urlparse(src)
        local_cand = Path(unquote(parsed.path.lstrip("/") if parsed.path.startswith("/") and len(parsed.path) > 2 and parsed.path[2] == ":" else parsed.path))
    elif src and not src.startswith(("http://", "https://")):
        local_cand = Path(src)
    if local_cand is not None and local_cand.exists() and local_cand.is_file() and not local_cand.is_symlink():
        obj_path, size, sha = _vault().store_bytes(local_cand.read_bytes())
        mime = mimetypes.guess_type(local_cand.name)[0] or default_mime
        media_info = probe_media(obj_path) if mime.startswith(("video/", "audio/")) else {"bytes": size}
        return sha, size, mime, media_info, (title or local_cand.name).strip() or local_cand.name, True
    if src.startswith(("http://", "https://")) and not settings.is_offline_mode():
        try:
            with httpx.Client(follow_redirects=True, timeout=15.0, trust_env=False) as hc:
                r = hc.get(src)
                if r.is_success and 0 < len(r.content) <= 50 * 1024 * 1024:
                    obj_path, size, sha = _vault().store_bytes(r.content)
                    ct = (r.headers.get("content-type") or "").split(";")[0].strip()
                    mime = ct if ct and ct != "application/octet-stream" else (mimetypes.guess_type(urlparse(src).path)[0] or default_mime)
                    media_info = probe_media(obj_path) if mime.startswith(("video/", "audio/")) else {"bytes": size}
                    fallback = Path(urlparse(src).path).name or f"{production._safe_file_token(provider_name)}_import"
                    return sha, size, mime, media_info, (title or fallback).strip(), True
        except httpx.HTTPError:
            pass
    ref_sha = canonical_sha256({"provider_name": provider_name, "source_url": src, "kind": kind, "title": title or ""})
    fallback = (title or Path(urlparse(src).path).name or f"{production._safe_file_token(provider_name)}_asset{mimetypes.guess_extension(default_mime) or ''}").strip()
    return ref_sha, 0, default_mime, {"external_reference": True}, fallback, False


@router.post("/providers/import")
def provider_import(req: ProviderImportReq, db: Session = Depends(get_db)):
    if not req.consent:
        raise HTTPException(status_code=403, detail={"code": "forbidden", "message": "必须确认素材授权与隐私同意"})
    token = req.confirmation_token or req.idempotency_key
    action_key = f"provider.import:{req.provider_name}"
    payload = req.model_dump(exclude={"confirmation_token", "idempotency_key"})
    if token and (cached := enforce_idempotent_human_action(db, action_key, token, payload, require_token=True)) is not None:
        return cached
    sha, size, mime, media_info, orig_name, stored = _ingest_external_source(req.source_url, req.kind, req.title, req.provider_name)
    asset = AssetModel(
        project_id=req.project_id, sha256=sha, size=size, mime=mime, media_info=media_info, immutable=True, original_name=orig_name,
        source={"provider_name": req.provider_name, "source_url": req.source_url, "imported_via": "external_provider", "title": req.title or orig_name, "kind": req.kind, "stored_locally": stored, "external_reference": not stored},
    )
    db.add(asset)
    db.flush()
    refs = list(dict.fromkeys([*req.local_asset_ids, asset.id]))
    emit_event(db, "provider.imported", {"provider": req.provider_name, "asset_id": asset.id, "asset_ids": refs, "source_url": req.source_url, "stored_locally": stored}, project_id=req.project_id)
    resp = {"provider": req.provider_name, "asset_id": asset.id, "asset": asset_row(asset), "stored_locally": stored, "asset_refs": refs, "source_url": req.source_url}
    if token:
        record_human_action_result(db, action_key, token, payload, resp)
    db.commit()
    return resp


# 49. GET /api/v1/cluster
@router.get("/cluster")
def get_cluster(db: Session = Depends(get_db)):
    workers = db.scalars(select(WorkerModel)).all()
    active_jobs = db.scalars(select(JobModel).where(JobModel.state.in_(["queued", "leased", "running", "WAITING_DEVICE", "WAITING_DISK_QUOTA"]))).all()
    now_utc = datetime.now(timezone.utc)
    worker_rows = []
    for w in workers:
        compat_ok, compat_why = check_compatibility(w)
        metrics = w.metrics or {}
        amd_info = scheduling.amd_admission_status(db, w) if w.pool == "aux_amd" else None
        worker_rows.append(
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
                "last_seen_age_s": round((now_utc - (w.last_seen if w.last_seen.tzinfo else w.last_seen.replace(tzinfo=timezone.utc))).total_seconds(), 1) if w.last_seen else None,
                "role": (w.capability_manifest or {}).get("role", ""),
                "compat_status": "compatible" if compat_ok else "incompatible",
                "incompatible_reason": "" if compat_ok else compat_why,
                "throttle_reason": scheduling.throttle_reason(w),
                "amd_status": amd_info,
                "metrics": metrics,
                "cache": metrics.get("cache") or {},
                "models": _model_sets(w),
                "engines": list(_engines(w).values()),
            }
        )
    return {
        "workers": worker_rows,
        "metrics": {
            "total_workers": len(workers),
            "online_video_50xx": len([w for w in workers if w.pool == "video" and production.is_online(w)]),
            "online_aux_3050": len([w for w in workers if w.pool == "aux_cuda" and production.is_online(w)]),
            "active_job_count": len(active_jobs),
        },
        "active_jobs": [_serialize_job(j) for j in active_jobs],
    }
