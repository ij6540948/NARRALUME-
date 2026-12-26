"""Wave 3 Brand Kit, Deterministic Motion Overlays & Extensible Motion Template Library APIs (A13-01..12)."""
from __future__ import annotations

import copy
import json
import uuid
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from adapters.asset_vault import AssetVault
from adapters.brand_motion import load_default_motion_templates, render_brand_graphic_png

from ..config import settings
from ..db import get_db
from ..helpers import canonical_sha256, emit_event, record_revision
from ..models import AssetModel, BrandKitModel, ProjectModel

router = APIRouter(prefix="/api/v1", tags=["v3-brand-motion"])


def _vault() -> AssetVault:
    return AssetVault(settings.resolved_data_dir() / "vault")


def _custom_templates_file() -> Path:
    p = settings.resolved_data_dir() / "motion_templates.json"
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


def _serialize_kit(k: BrandKitModel) -> dict[str, Any]:
    return {
        "id": k.id,
        "project_id": k.project_id,
        "name": k.name,
        "logo_asset_id": k.logo_asset_id,
        "logo_url": f"/api/v1/assets/{k.logo_asset_id}/content" if k.logo_asset_id else None,
        "primary_color": k.primary_color,
        "secondary_color": k.secondary_color,
        "accent_color": k.accent_color,
        "font_family": k.font_family,
        "motion_presets": list(k.motion_presets or []),
        "overlays": list(k.overlays or []),
        "created_at": k.created_at.isoformat() if k.created_at else None,
    }


# 1. Brand Kit CRUD (freely add/edit/switch/delete brand tokens & logos) (A13-01, A13-10, A13-12)
class BrandKitReq(BaseModel):
    name: str = "自定义品牌套件"
    logo_asset_id: str | None = None
    primary_color: str = "#5B6BFF"
    secondary_color: str = "#17181B"
    accent_color: str = "#34D399"
    font_family: str = "Microsoft YaHei"
    motion_presets: list[dict[str, Any]] = Field(default_factory=list)


@router.get("/projects/{project_id}/brand-kits")
def list_brand_kits(project_id: str, db: Session = Depends(get_db)):
    rows = db.scalars(select(BrandKitModel).where(BrandKitModel.project_id == project_id).order_by(desc(BrandKitModel.updated_at))).all()
    return {"items": [_serialize_kit(r) for r in rows], "total": len(rows)}


@router.post("/projects/{project_id}/brand-kits")
def create_brand_kit(project_id: str, req: BrandKitReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    kit = BrandKitModel(
        project_id=project_id,
        name=req.name.strip() or "自定义品牌套件",
        logo_asset_id=req.logo_asset_id,
        primary_color=req.primary_color,
        secondary_color=req.secondary_color,
        accent_color=req.accent_color,
        font_family=req.font_family,
        motion_presets=req.motion_presets,
    )
    db.add(kit)
    db.flush()
    emit_event(db, "brand_kit.created", {"kit_id": kit.id, "name": kit.name}, project_id=project_id)
    db.commit()
    return _serialize_kit(kit)


@router.patch("/brand-kits/{kit_id}")
def update_brand_kit(kit_id: str, req: BrandKitReq, db: Session = Depends(get_db)):
    kit = db.get(BrandKitModel, kit_id)
    if not kit:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "品牌套件不存在"})
    kit.name = req.name.strip() or kit.name
    kit.logo_asset_id = req.logo_asset_id
    kit.primary_color = req.primary_color
    kit.secondary_color = req.secondary_color
    kit.accent_color = req.accent_color
    kit.font_family = req.font_family
    if req.motion_presets:
        kit.motion_presets = req.motion_presets
    db.commit()
    return _serialize_kit(kit)


@router.delete("/brand-kits/{kit_id}")
def delete_brand_kit(kit_id: str, db: Session = Depends(get_db)):
    kit = db.get(BrandKitModel, kit_id)
    if not kit:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "品牌套件不存在"})
    db.delete(kit)
    db.commit()
    return {"deleted": True, "id": kit_id}


# 2. Extensible Motion Template Library (CRUD — not hardcoded!) (A13-11)
class MotionTemplateReq(BaseModel):
    name: str
    kind: str = "dynamic_text"
    animation: str = "fade_slide_up"
    duration_s: float = 3.5
    defaults: dict[str, Any] = Field(default_factory=dict)


@router.get("/motion-templates")
def list_motion_templates():
    fp = _custom_templates_file()
    custom = json.loads(fp.read_text(encoding="utf-8")) if fp.is_file() else []
    items = [*custom, *load_default_motion_templates()]
    return {"items": items, "total": len(items)}


@router.post("/motion-templates")
def create_motion_template(req: MotionTemplateReq):
    fp = _custom_templates_file()
    custom = json.loads(fp.read_text(encoding="utf-8")) if fp.is_file() else []
    entry = {
        "id": f"tpl-custom-{uuid.uuid4().hex[:8]}",
        "name": req.name.strip() or "自定义动效模板",
        "kind": req.kind,
        "animation": req.animation,
        "duration_s": req.duration_s,
        "defaults": req.defaults,
        "custom": True,
    }
    custom.insert(0, entry)
    fp.write_text(json.dumps(custom, ensure_ascii=False, indent=2), encoding="utf-8")
    return entry


@router.delete("/motion-templates/{tpl_id}")
def delete_motion_template(tpl_id: str):
    fp = _custom_templates_file()
    custom = json.loads(fp.read_text(encoding="utf-8")) if fp.is_file() else []
    nxt = [c for c in custom if c.get("id") != tpl_id]
    fp.write_text(json.dumps(nxt, ensure_ascii=False, indent=2), encoding="utf-8")
    return {"deleted": len(nxt) != len(custom), "id": tpl_id}


# 3. Deterministic Brand/Title/Chart/Diagram/Product Overlay Render & Mount to V2 Track (A13-02..09)
class RenderBrandOverlayReq(BaseModel):
    kind: str = "title_card"  # logo_overlay | title_card | dynamic_text | product_showcase | dynamic_chart | dynamic_diagram
    brand_kit_id: str | None = None
    logo_asset_id: str | None = None
    title: str = "主标题"
    subtitle: str = ""
    badge: str = ""
    data: list[dict[str, Any]] = Field(default_factory=list)
    steps: list[str] = Field(default_factory=list)
    animation: str = "fade_slide_up"  # fade_in | fade_slide_up | slide_left | zoom_in | none
    position: str = "center"  # center | top_right | top_left | bottom_left | bottom_right
    scale: float = 1.0
    opacity: float = 0.95
    start_frame: int = 0
    duration_frames: int = 96
    mount_to_timeline: bool = True
    primary_color: str | None = None
    secondary_color: str | None = None
    accent_color: str | None = None


@router.post("/projects/{project_id}/brand-overlays/render")
def render_brand_overlay(project_id: str, req: RenderBrandOverlayReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    kit = db.get(BrandKitModel, req.brand_kit_id) if req.brand_kit_id else None
    p_col = req.primary_color or (kit.primary_color if kit else "#5B6BFF")
    s_col = req.secondary_color or (kit.secondary_color if kit else "#17181B")
    a_col = req.accent_color or (kit.accent_color if kit else "#34D399")
    font = kit.font_family if kit else "Microsoft YaHei"

    vault = _vault()
    asset_id: str | None = None
    if req.kind == "logo_overlay":
        logo_id = req.logo_asset_id or (kit.logo_asset_id if kit else None)
        if not logo_id or not db.get(AssetModel, logo_id):
            raise HTTPException(status_code=422, detail={"code": "missing_logo", "message": "请先上传并绑定品牌 Logo 图片素材"})
        asset_id = logo_id
        label = f"品牌Logo · {req.position}"
    else:
        w = int((proj.settings or {}).get("width", 1920))
        h = int((proj.settings or {}).get("height", 1080))
        png_bytes = render_brand_graphic_png(
            req.kind,
            {"title": req.title, "subtitle": req.subtitle, "badge": req.badge, "data": req.data, "steps": req.steps},
            width=w,
            height=h,
            primary_color=p_col,
            secondary_color=s_col,
            accent_color=a_col,
            font_family=font,
        )
        _, sz, sha = vault.store_bytes(png_bytes)
        vault.generate_thumbnail(sha, "image/png")
        overlay_asset = AssetModel(
            project_id=project_id,
            sha256=sha,
            size=sz,
            mime="image/png",
            original_name=f"brand_{req.kind}_{uuid.uuid4().hex[:6]}.png",
            media_info={"width": w, "height": h, "has_alpha": True, "deterministic_brand_graphic": True},
            source={"origin": "brand_motion_renderer", "kind": req.kind, "tags": ["品牌动效", req.kind], "collection": "品牌素材"},
        )
        db.add(overlay_asset)
        db.flush()
        overlay_asset.media_info = {**(overlay_asset.media_info or {}), "thumb_url": f"/api/v1/assets/{overlay_asset.id}/thumbnail"}
        asset_id = overlay_asset.id
        label = f"{req.title[:16]}（{req.kind}）"

    mounted_clip = None
    if req.mount_to_timeline:
        tl = copy.deepcopy(proj.timeline_data or {})
        tracks = list(tl.get("tracks") or [])
        v2 = next((t for t in tracks if t.get("id") == "V2" or t.get("kind") == "graphic"), None)
        if v2 is None:
            v2 = {"id": "V2", "name": "叠加与品牌轨", "kind": "graphic", "order": 0, "locked": False, "muted": False, "clips": []}
            tracks.insert(0, v2)
        pip_map = {"top_right": "tr", "top_left": "tl", "bottom_left": "bl", "bottom_right": "br"}
        resolved_pip = pip_map.get(req.position)
        mounted_clip = {
            "id": f"clip-brand-{uuid.uuid4().hex[:8]}",
            "asset_id": asset_id,
            "label": label,
            "timeline_start_frame": max(0, int(req.start_frame)),
            "timeline_duration_frames": max(24, int(req.duration_frames)),
            "source_pts": 0,
            "pip": resolved_pip,
            "transform": {
                "position": req.position,
                "scale": float(req.scale),
                "opacity": req.opacity,
                "animation": req.animation,
            },
            "effects": [],
            "transitions": [],
            "keyframes": [],
            "preview_url": f"/api/v1/assets/{asset_id}/content",
        }
        v2["clips"] = [*(v2.get("clips") or []), mounted_clip]
        tl["tracks"] = tracks
        tl["render_hash"] = canonical_sha256(tl)
        proj.timeline_data = tl
        flag_modified(proj, "timeline_data")
        record_revision(db, proj, "brand.mount_overlay", {"kind": req.kind, "asset_id": asset_id})

    emit_event(db, "brand_overlay.rendered", {"kind": req.kind, "asset_id": asset_id, "mounted": req.mount_to_timeline}, project_id=project_id)
    db.commit()
    return {
        "asset_id": asset_id,
        "kind": req.kind,
        "render_mode": "deterministic_rgba_png_overlay",
        "preview_url": f"/api/v1/assets/{asset_id}/content",
        "mounted_clip": mounted_clip,
        "timeline": proj.timeline_data,
    }
