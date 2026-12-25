"""OpenColorIO color-pipeline endpoints & Hyperframes structured motion-graphics router."""
from __future__ import annotations

import asyncio
import json
import uuid
from typing import Any, Literal

from adapters import color_ocio, hyperframes_bridge
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from .. import production, storage_gc
from ..config import settings
from ..db import get_db
from ..helpers import canonical_sha256, default_timeline, emit_event, load_config, project_fps, record_revision
from ..models import AssetModel, ProjectModel

router = APIRouter(prefix="/api/v1/projects", tags=["color-motion"])


def _project_or_404(db: Session, project_id: str) -> ProjectModel:
    proj = db.get(ProjectModel, project_id)
    if proj is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    return proj


class ColorPipelineReq(BaseModel):
    working_space: Literal["Rec.709", "ACEScg", "sRGB", "Rec.2020"] = "ACEScg"
    input_space: Literal["Rec.709", "ACEScg", "sRGB", "Rec.2020"] = "sRGB"
    display_space: Literal["Rec.709", "sRGB", "Rec.2020"] = "Rec.709"
    view_transform: str = Field(default="ACES 2.0 - SDR 100 nits (Rec.709)", max_length=120)
    lut_path: str = Field(default="", max_length=500)
    lut_intensity: float = Field(default=1.0, ge=0.0, le=1.0)
    ocio_config_path: str = Field(default="", max_length=500)


@router.get("/{project_id}/color-pipeline")
def get_color_pipeline(project_id: str, db: Session = Depends(get_db)):
    """Read project OpenColorIO color pipeline & validated FFmpeg/MLT color transform specs."""
    proj = _project_or_404(db, project_id)
    saved = (proj.settings or {}).get("color_pipeline") or color_ocio.default_pipeline()
    try:
        validated = color_ocio.validate_color_pipeline(saved)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"code": "invalid_color_pipeline", "message": str(exc)}) from exc
    return {
        "project_id": proj.id,
        **validated,
        "supported_spaces": list(color_ocio.COLOR_SPACES.values()),
    }


@router.put("/{project_id}/color-pipeline")
def put_color_pipeline(project_id: str, req: ColorPipelineReq, db: Session = Depends(get_db)):
    """Validate via PyOpenColorIO and persist project color pipeline for MLT/FFmpeg exports."""
    proj = _project_or_404(db, project_id)
    try:
        validated = color_ocio.validate_color_pipeline(req.model_dump())
    except Exception as exc:
        raise HTTPException(status_code=422, detail={"code": "invalid_color_pipeline", "message": f"OCIO 色彩管线校验失败：{exc}"}) from exc

    stored = req.model_dump()
    proj.settings = {**(proj.settings or {}), "color_pipeline": stored}
    tl = json.loads(json.dumps(proj.timeline_data or default_timeline(proj)))
    tl["color_config"] = {
        **(tl.get("color_config") or {}),
        "ocio_profile": f"{stored['working_space']}-{stored['display_space']}",
        "color_pipeline": stored,
    }
    tl["render_hash"] = canonical_sha256(tl)
    proj.timeline_data = tl
    record_revision(db, proj, "project.color_pipeline", stored)
    emit_event(db, "project.color_pipeline.updated", {"project_id": proj.id, **stored}, project_id=proj.id)
    db.commit()
    return {
        "project_id": proj.id,
        **validated,
        "supported_spaces": list(color_ocio.COLOR_SPACES.values()),
    }


class MotionGraphicReq(BaseModel):
    kind: Literal["title_card", "lower_third", "data_chart"] = "title_card"
    title: str = Field(min_length=1, max_length=200)
    subtitle: str = Field(default="", max_length=400)
    data_points: list[dict[str, Any]] = Field(default_factory=list, max_length=50)
    duration_s: float = Field(default=3.0, gt=0.2, le=60.0)
    aspect: str = ""
    insert_at_frame: int | None = Field(default=None, ge=0)


@router.post("/{project_id}/motion-graphics")
async def create_motion_graphic(project_id: str, req: MotionGraphicReq, db: Session = Depends(get_db)):
    """Generate a Hyperframes structured motion graphic (MP4/PNG), vault it, and optionally insert onto timeline."""
    proj = _project_or_404(db, project_id)
    aspects = load_config("platform.json")["aspects"]
    chosen_aspect = req.aspect or (proj.settings or {}).get("aspect") or load_config("platform.json")["project_defaults"]["aspect"]
    if chosen_aspect not in aspects:
        raise HTTPException(status_code=422, detail={"code": "unknown_aspect", "message": f"不支持的画幅：{chosen_aspect}"})
    width, height = aspects[chosen_aspect]
    fps_frac = project_fps(proj)
    fps_int = max(12, min(60, round(float(fps_frac))))

    work_root = settings.resolved_data_dir() / "hyperframes" / proj.id
    try:
        rendered = await asyncio.to_thread(
            hyperframes_bridge.build_motion_graphic,
            work_root,
            kind=req.kind,
            title=req.title,
            subtitle=req.subtitle,
            data_points=req.data_points,
            duration_s=req.duration_s,
            width=width,
            height=height,
            fps=fps_int,
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail={"code": "motion_render_failed", "message": f"动效生成失败：{exc}"}) from exc

    vault = storage_gc.configured_vault()
    _, size, sha = vault.commit_file(rendered["mp4_path"])
    delivery_filename = production._delivery_filename(db, proj, chosen_aspect, f"hyperframes_{req.kind}", "mp4")
    asset = AssetModel(
        project_id=proj.id,
        sha256=sha,
        size=size,
        mime="video/mp4",
        media_info=rendered["media_info"],
        source={
            "origin": "hyperframes",
            "engine": "hyperframes",
            "render_backend": rendered["render_backend"],
            "kind": req.kind,
            "title": req.title,
            "subtitle": req.subtitle,
            "composition_path": rendered["composition_path"],
            "index_html": rendered["index_html"],
        },
        immutable=True,
        original_name=delivery_filename,
    )
    db.add(asset)
    db.flush()

    inserted_clip: dict[str, Any] | None = None
    if req.insert_at_frame is not None:
        tl = json.loads(json.dumps(proj.timeline_data or default_timeline(proj)))
        tracks = list(tl.get("tracks") or [])
        target_track = next((t for t in tracks if t.get("id") == "V2" or t.get("kind") == "graphic"), None)
        if target_track is None:
            target_track = {"id": "V2", "name": "叠加轨", "kind": "graphic", "order": 0, "locked": False, "muted": False, "clips": []}
            tracks.insert(0, target_track)
        dur_frames = max(1, round(req.duration_s * float(fps_frac)))
        inserted_clip = {
            "id": f"hf-clip-{uuid.uuid4().hex[:8]}",
            "shot_id": None,
            "asset_id": asset.id,
            "label": req.title[:32],
            "timeline_start_frame": int(req.insert_at_frame),
            "timeline_duration_frames": dur_frames,
            "source_pts": 0,
            "source_time_base": {"num": fps_frac.denominator, "den": fps_frac.numerator},
            "speed": {"num": 1, "den": 1, "reverse": False},
            "effects": [],
            "transitions": [],
            "keyframes": [],
            "preview_url": f"/api/v1/assets/{asset.id}/content",
        }
        target_track["clips"] = [*(target_track.get("clips") or []), inserted_clip]
        tl["tracks"] = tracks
        tl["edited"] = True
        tl["render_hash"] = canonical_sha256(tl)
        proj.timeline_data = tl
        record_revision(db, proj, "timeline.insert_motion_graphic", {"asset_id": asset.id, "track_id": target_track["id"], "insert_at_frame": req.insert_at_frame})

    emit_event(db, "motion_graphic.created", {"project_id": proj.id, "asset_id": asset.id, "kind": req.kind, "engine": "hyperframes"}, project_id=proj.id)
    db.commit()
    return {
        "asset_id": asset.id,
        "delivery_filename": delivery_filename,
        "preview_url": f"/api/v1/assets/{asset.id}/content",
        "engine": "hyperframes",
        "render_backend": rendered["render_backend"],
        "composition_path": rendered["composition_path"],
        "inserted_clip": inserted_clip,
    }
