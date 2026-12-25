"""Openverse (WordPress/openverse) CC-licensed stock media search & attribution-preserving import."""
from __future__ import annotations

import mimetypes
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlparse

import httpx
from adapters.media_engine import probe_media
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from .. import storage_gc
from ..config import settings
from ..db import get_db
from ..helpers import emit_event
from ..models import AssetModel, ProjectModel
from .core_v1 import asset_row

router = APIRouter(prefix="/api/v1/stock/openverse", tags=["stock-openverse"])

OPENVERSE_API_BASE = "https://api.openverse.org/v1"
_USER_AGENT = "NARRALUME/1.3 (+https://github.com/WordPress/openverse)"


def _normalize_item(raw: dict[str, Any], media_type: str) -> dict[str, Any]:
    title = str(raw.get("title") or raw.get("id") or "Untitled")
    creator = str(raw.get("creator") or "")
    lic = str(raw.get("license") or "")
    lic_ver = str(raw.get("license_version") or "")
    attribution = str(raw.get("attribution") or "").strip() or (
        f'"{title}" by {creator or "Unknown"} is licensed under {lic.upper()} {lic_ver}'.strip()
    )
    return {
        "id": str(raw.get("id") or ""),
        "media_type": media_type,
        "title": title,
        "url": str(raw.get("url") or ""),
        "thumbnail": str(raw.get("thumbnail") or raw.get("url") or ""),
        "creator": creator,
        "creator_url": str(raw.get("creator_url") or ""),
        "license": lic,
        "license_version": lic_ver,
        "license_url": str(raw.get("license_url") or ""),
        "attribution": attribution,
        "source": str(raw.get("source") or "openverse"),
        "foreign_landing_url": str(raw.get("foreign_landing_url") or ""),
        "width": raw.get("width"),
        "height": raw.get("height"),
        "duration": raw.get("duration"),
    }


@router.get("/search")
def openverse_search(
    q: str = Query(min_length=1, max_length=200),
    media_type: Literal["image", "audio"] = Query(default="image"),
    page: int = Query(default=1, ge=1, le=50),
    page_size: int = Query(default=20, ge=1, le=50),
):
    """Search openly licensed CC media via official WordPress/openverse v1 API."""
    endpoint = f"{OPENVERSE_API_BASE}/{'images' if media_type == 'image' else 'audio'}/"
    settings.assert_outbound_allowed(endpoint)
    try:
        with httpx.Client(timeout=20.0, trust_env=False, headers={"User-Agent": _USER_AGENT}) as client:
            resp = client.get(endpoint, params={"q": q.strip(), "page": page, "page_size": page_size})
            resp.raise_for_status()
            payload = resp.json()
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=503, detail={"code": "openverse_unreachable", "message": f"Openverse 接口请求失败：{exc}"}) from exc
    results = [_normalize_item(item, media_type) for item in (payload.get("results") or []) if isinstance(item, dict) and item.get("url")]
    return {
        "engine": "openverse",
        "media_type": media_type,
        "query": q.strip(),
        "page": page,
        "page_count": int(payload.get("page_count") or 0),
        "result_count": int(payload.get("result_count") or len(results)),
        "items": results,
    }


class OpenverseImportReq(BaseModel):
    openverse_id: str = Field(min_length=1, max_length=120)
    media_type: Literal["image", "audio"] = "image"
    url: str = Field(min_length=8, max_length=2000)
    title: str = Field(default="", max_length=200)
    creator: str = Field(default="", max_length=200)
    creator_url: str = Field(default="", max_length=500)
    license: str = Field(min_length=1, max_length=80)
    license_version: str = Field(default="", max_length=40)
    license_url: str = Field(default="", max_length=500)
    attribution: str = Field(default="", max_length=1000)
    source_name: str = Field(default="openverse", max_length=120)
    foreign_landing_url: str = Field(default="", max_length=1000)
    project_id: str | None = None


@router.post("/import")
def openverse_import(req: OpenverseImportReq, db: Session = Depends(get_db)):
    """Download CC-licensed Openverse media into AssetVault with full attribution in AssetModel.source."""
    parsed = urlparse(req.url.strip())
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise HTTPException(status_code=422, detail={"code": "invalid_url", "message": "素材地址必须为有效的 http/https 链接"})
    settings.assert_outbound_allowed(req.url)
    if req.project_id and db.get(ProjectModel, req.project_id) is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})

    try:
        with httpx.Client(follow_redirects=True, timeout=30.0, trust_env=False, headers={"User-Agent": _USER_AGENT}) as client:
            resp = client.get(req.url)
            resp.raise_for_status()
            raw_bytes = resp.content
            content_type = (resp.headers.get("content-type") or "").split(";")[0].strip().lower()
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=503, detail={"code": "openverse_download_failed", "message": f"下载 Openverse 素材失败：{exc}"}) from exc

    if not raw_bytes or len(raw_bytes) > 100 * 1024 * 1024:
        raise HTTPException(status_code=422, detail={"code": "invalid_media_size", "message": "下载到的素材为空或超过 100MB 限制"})

    default_mime = "image/jpeg" if req.media_type == "image" else "audio/mpeg"
    guessed_mime = mimetypes.guess_type(parsed.path)[0]
    mime = content_type if content_type and content_type != "application/octet-stream" else (guessed_mime or default_mime)
    ext = Path(parsed.path).suffix or mimetypes.guess_extension(mime) or (".jpg" if req.media_type == "image" else ".mp3")
    safe_title = Path(req.title.strip() or req.openverse_id).name
    original_name = safe_title if safe_title.lower().endswith(ext.lower()) else f"{safe_title}{ext}"

    vault = storage_gc.configured_vault()
    obj_path, size, sha = vault.store_bytes(raw_bytes)
    media_info = probe_media(obj_path) if mime.startswith(("audio/", "video/")) else {"bytes": size}
    attribution = req.attribution.strip() or f'"{req.title or req.openverse_id}" by {req.creator or "Unknown"} ({req.license.upper()} {req.license_version})'.strip()
    source_meta = {
        "origin": "openverse",
        "provider": "WordPress/openverse",
        "openverse_id": req.openverse_id,
        "media_type": req.media_type,
        "url": req.url,
        "source_name": req.source_name,
        "foreign_landing_url": req.foreign_landing_url,
        "creator": req.creator,
        "creator_url": req.creator_url,
        "license": req.license,
        "license_version": req.license_version,
        "license_url": req.license_url,
        "attribution": attribution,
    }
    asset = AssetModel(
        project_id=req.project_id,
        sha256=sha,
        size=size,
        mime=mime,
        media_info=media_info,
        source=source_meta,
        immutable=True,
        original_name=original_name,
    )
    db.add(asset)
    db.flush()
    emit_event(db, "stock.openverse.imported", {"asset_id": asset.id, "openverse_id": req.openverse_id, "license": req.license}, project_id=req.project_id)
    db.commit()
    return {"engine": "openverse", "asset_id": asset.id, "asset": asset_row(asset)}
