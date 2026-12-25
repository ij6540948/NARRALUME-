"""Offline single-project bundle export (.narralume.zip) and transactional import (A02-08)."""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import uuid
import zipfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import opentimelineio as otio
from fastapi import HTTPException
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from adapters.asset_vault import AssetVault
from adapters.media_engine import probe_media
from adapters.timeline_exchange import build_otio_timeline
from narralume_controller.models import (
    AssetModel,
    CharacterBibleModel,
    ProjectModel,
    RevisionModel,
    SeriesModel,
    ShotModel,
    TakeModel,
)
from narralume_controller.series_ledger import CharacterView, series_characters

_REQUIRED_FILES = {"project.json", "revisions.json", "timeline.json", "timeline.otio"}
_DRIVE_RE = re.compile(r"^[A-Za-z]:")
_UNSAFE_NAME_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]+')


class ProjectBundleManifest(BaseModel):
    format_version: int = Field(default=1, ge=1, le=1)
    exported_at: str
    source_project_id: str = Field(min_length=1)
    title: str
    counts: dict[str, int] = Field(default_factory=dict)
    files: dict[str, str] = Field(default_factory=dict)


def _safe_name(name: str) -> str:
    return _UNSAFE_NAME_RE.sub("_", Path(name or "asset").name).strip(" .")[:100] or "asset"


def _row_dict(row: Any, *skip: str) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for col in row.__table__.columns:
        if col.key in skip:
            continue
        val = getattr(row, col.key)
        out[col.key] = val.isoformat() if isinstance(val, datetime) else val
    return out


def _validate_member_path(name: str, *, allow_dir: bool = False) -> str:
    if not name or "\x00" in name or "\\" in name or name.startswith("/") or _DRIVE_RE.match(name):
        raise HTTPException(status_code=422, detail={"code": "invalid_bundle_path", "message": f"项目包内包含非法路径：{name}"})
    trimmed = name.rstrip("/") if allow_dir and name.endswith("/") else name
    parts = trimmed.split("/")
    if not trimmed or any(p in {"", ".", ".."} or ":" in p for p in parts):
        raise HTTPException(status_code=422, detail={"code": "invalid_bundle_path", "message": f"项目包内包含非法路径：{name}"})
    return trimmed


def _asset_id_from_url(url: Any) -> str | None:
    if isinstance(url, str) and "/api/v1/assets/" in url:
        return url.split("/api/v1/assets/", 1)[1].split("/", 1)[0].strip() or None
    return None


def _remap_value(val: Any, id_map: dict[str, str]) -> Any:
    if isinstance(val, dict):
        return {id_map.get(k, k) if isinstance(k, str) else k: _remap_value(v, id_map) for k, v in val.items()}
    if isinstance(val, list):
        return [_remap_value(x, id_map) for x in val]
    if isinstance(val, str):
        if val in id_map:
            return id_map[val]
        if val.startswith("/api/v1/assets/"):
            parts = val.split("/")
            if len(parts) >= 5 and parts[4] in id_map:
                parts[4] = id_map[parts[4]]
                return "/".join(parts)
    return val


def _collect_assets(db: Session, proj: ProjectModel, shots: list[ShotModel], takes: list[TakeModel], chars: list[CharacterView], vault: AssetVault) -> list[AssetModel]:
    ids: list[str] = list(db.scalars(select(AssetModel.id).where(AssetModel.project_id == proj.id)))
    cfg, script, tl = proj.settings or {}, proj.script_data or {}, proj.timeline_data or {}
    ids.extend(x for x in (cfg.get("linked_assets") or []) if isinstance(x, str))
    ids.extend(x for x in (_asset_id_from_url(proj.cover_url), cfg.get("look"), (cfg.get("music") or {}).get("asset_id"), (cfg.get("film") or {}).get("asset_id")) if isinstance(x, str) and x)
    ids.extend(s["asset_id"] for s in (script.get("sheets") or {}).values() if isinstance(s, dict) and isinstance(s.get("asset_id"), str))
    for track in tl.get("tracks") or []:
        for clip in track.get("clips") or []:
            ids.extend(x for x in (clip.get("asset_id"), _asset_id_from_url(clip.get("preview_url"))) if isinstance(x, str) and x)
    for s in shots:
        cam = s.camera or {}
        ids.extend(x for x in (*(s.ref_asset_ids or []), *(cam.get("references") or []), _asset_id_from_url(s.preview_url), cam.get("previz"), (cam.get("foley") or {}).get("asset_id")) if isinstance(x, str) and x)
        ids.extend(x for c in (cam.get("clips") or []) if isinstance(c, dict) for x in (c.get("asset"), c.get("source")) if isinstance(x, str))
        ids.extend(c["say"]["asset_id"] for c in (s.sound_cues or []) if isinstance(c, dict) and isinstance((c.get("say") or {}).get("asset_id"), str))
    ids.extend(x for t in takes for x in (t.output_asset_ids or []) if isinstance(x, str))
    ids.extend(x for c in chars for x in (*(c.ref_asset_ids or []), (c.voice_profile or {}).get("asset_id")) if isinstance(x, str) and x)
    uniq = list(dict.fromkeys(i for i in ids if i))
    found = list(db.scalars(select(AssetModel).where(AssetModel.id.in_(uniq)))) if uniq else []
    proxies = [p for a in found for p in (a.proxy_ids or []) if p not in set(uniq)]
    if proxies:
        found.extend(db.scalars(select(AssetModel).where(AssetModel.id.in_(proxies))))
    return list({a.id: a for a in found if vault.object_path(a.sha256).is_file()}.values())


def _read_director_files(director_dir: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    if not director_dir.is_dir():
        return out
    for p in sorted(director_dir.rglob("*")):
        if p.is_file():
            try:
                out[p.relative_to(director_dir).as_posix()] = p.read_text(encoding="utf-8")
            except UnicodeDecodeError:
                continue
    return out


def export_project_bundle(db: Session, project_id: str, vault: AssetVault, director_root: Path, out_path: Path) -> ProjectBundleManifest:
    proj = db.get(ProjectModel, project_id)
    if proj is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    shots = list(db.scalars(select(ShotModel).where(ShotModel.project_id == proj.id).order_by(ShotModel.order_index)))
    shot_ids = [s.id for s in shots]
    takes = list(db.scalars(select(TakeModel).where(TakeModel.shot_id.in_(shot_ids)).order_by(TakeModel.created_at))) if shot_ids else []
    chars = series_characters(db, proj)
    revs = list(db.scalars(select(RevisionModel).where(RevisionModel.project_id == proj.id).order_by(RevisionModel.created_at)))
    assets = _collect_assets(db, proj, shots, takes, chars, vault)
    director_files = _read_director_files(director_root / proj.id)
    media_entries, seen_media, asset_rows, otio_media = [], set(), [], {}
    for a in assets:
        obj = vault.object_path(a.sha256)
        rel = f"media/{a.sha256}_{_safe_name(a.original_name)}"
        if rel not in seen_media:
            seen_media.add(rel)
            media_entries.append((rel, obj))
        otio_media[a.id] = (a.original_name or a.id, obj)
        asset_rows.append({**_row_dict(a, "created_at"), "bundle_path": rel})
    tl = proj.timeline_data or {"id": f"tl-{proj.id[:8]}", "fps": {"num": 24, "den": 1}, "tracks": []}
    tl_otio = tl if isinstance(tl.get("fps"), dict) and isinstance(tl.get("tracks"), list) else {"fps": {"num": 24, "den": 1}, "tracks": []}
    otio_text = otio.adapters.write_to_string(build_otio_timeline(proj.title, tl_otio, otio_media), "otio_json")
    proj_meta = {**_row_dict(proj, "timeline_data", "created_at", "updated_at"), "settings": {k: v for k, v in (proj.settings or {}).items() if k != "trashed_at"}}
    project_payload = {
        "project": proj_meta,
        "shots": [_row_dict(s, "created_at") for s in shots],
        "takes": [_row_dict(t) for t in takes],
        "characters": [{"id": c.id, "series_id": c.series_id, "project_id": proj.id, "name": c.name, "role": c.role, "appearance": c.appearance, "costume": c.costume, "voice_profile": c.voice_profile or {}, "ref_asset_ids": list(c.ref_asset_ids or []), "lora_lock_id": c.lora_lock_id} for c in chars],
        "assets": asset_rows,
        "director_files": director_files,
    }
    rev_payload = [_row_dict(r, "project_id", "owner_id") for r in revs]
    blobs = {
        "project.json": json.dumps(project_payload, ensure_ascii=False, indent=2).encode("utf-8"),
        "revisions.json": json.dumps(rev_payload, ensure_ascii=False, indent=2).encode("utf-8"),
        "timeline.json": json.dumps(tl, ensure_ascii=False, indent=2).encode("utf-8"),
        "timeline.otio": otio_text.encode("utf-8"),
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    part_path = out_path.with_name(f"{out_path.name}.{os.getpid()}.part")
    hashes: dict[str, str] = {}
    with zipfile.ZipFile(part_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for member, data in blobs.items():
            hashes[member] = hashlib.sha256(data).hexdigest()
            zf.writestr(member, data)
        for rel, obj in media_entries:
            with obj.open("rb") as fh:
                hashes[rel] = hashlib.file_digest(fh, "sha256").hexdigest()
            zf.write(obj, rel, compress_type=zipfile.ZIP_STORED)
        manifest = ProjectBundleManifest(exported_at=datetime.now(UTC).isoformat(), source_project_id=proj.id, title=proj.title, counts={"shots": len(shots), "takes": len(takes), "characters": len(chars), "revisions": len(revs), "assets": len(asset_rows), "director_files": len(director_files)}, files=hashes)
        zf.writestr("manifest.json", manifest.model_dump_json(indent=2).encode("utf-8"))
    os.replace(part_path, out_path)
    return manifest


def _parse_iso(ts: str | None) -> datetime:
    dt = datetime.fromisoformat(ts) if ts else datetime.now(UTC)
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


def _read_verified_zip(zip_path: Path) -> tuple[ProjectBundleManifest, dict[str, Any], list[dict[str, Any]], dict[str, Any], dict[str, bytes]]:
    try:
        zf_ctx = zipfile.ZipFile(zip_path, "r")
    except zipfile.BadZipFile as exc:
        raise HTTPException(status_code=422, detail={"code": "invalid_bundle", "message": "上传的文件不是有效的离线项目包 (.zip)"}) from exc
    with zf_ctx as zf:
        members: set[str] = set()
        for info in zf.infolist():
            clean = _validate_member_path(info.filename, allow_dir=info.is_dir())
            if info.is_dir():
                continue
            if clean in members:
                raise HTTPException(status_code=422, detail={"code": "duplicate_bundle_member", "message": f"项目包内存在重复条目：{clean}"})
            members.add(clean)
        if "manifest.json" not in members:
            raise HTTPException(status_code=422, detail={"code": "missing_manifest", "message": "项目包缺少 manifest.json"})
        try:
            manifest = ProjectBundleManifest.model_validate_json(zf.read("manifest.json"))
        except (ValidationError, ValueError) as exc:
            raise HTTPException(status_code=422, detail={"code": "invalid_manifest", "message": f"项目包清单格式无效：{exc}"}) from exc
        if not _REQUIRED_FILES <= set(manifest.files) or (members - {"manifest.json"}) != set(manifest.files):
            raise HTTPException(status_code=422, detail={"code": "bundle_file_mismatch", "message": "项目包内文件列表与 manifest 清单不一致"})
        for member, expected in manifest.files.items():
            _validate_member_path(member)
            with zf.open(member, "r") as fh:
                if hashlib.file_digest(fh, "sha256").hexdigest() != expected.lower():
                    raise HTTPException(status_code=422, detail={"code": "bundle_checksum_mismatch", "message": f"项目包文件校验失败（已损坏或被篡改）：{member}"})
        try:
            proj_blob = json.loads(zf.read("project.json").decode("utf-8"))
            revs_blob = json.loads(zf.read("revisions.json").decode("utf-8"))
            tl_blob = json.loads(zf.read("timeline.json").decode("utf-8"))
        except (ValueError, UnicodeDecodeError) as exc:
            raise HTTPException(status_code=422, detail={"code": "invalid_bundle_json", "message": f"项目包数据解析失败：{exc}"}) from exc
        for rel in proj_blob.get("director_files") or {}:
            _validate_member_path(str(rel))
        media_bytes = {a["bundle_path"]: zf.read(a["bundle_path"]) for a in (proj_blob.get("assets") or [])}
        return manifest, proj_blob, revs_blob, tl_blob, media_bytes


def import_project_bundle(db: Session, zip_path: Path, vault: AssetVault, director_root: Path) -> tuple[ProjectModel, list[ShotModel], dict[str, Any]]:
    manifest, proj_blob, revs_blob, tl_blob, media_bytes = _read_verified_zip(zip_path)
    p_data, shots_data, takes_data, chars_data, assets_data = proj_blob["project"], proj_blob.get("shots") or [], proj_blob.get("takes") or [], proj_blob.get("characters") or [], proj_blob.get("assets") or []
    new_pid = str(uuid.uuid4())
    shot_map, take_map = {s["id"]: str(uuid.uuid4()) for s in shots_data}, {t["id"]: str(uuid.uuid4()) for t in takes_data}
    rev_map, char_map = {r["id"]: str(uuid.uuid4()) for r in revs_blob}, {c["id"]: str(uuid.uuid4()) for c in chars_data}
    asset_map, new_assets, reused_ids, imported_assets, reused_assets = {}, [], [], 0, 0
    for a in assets_data:
        stored, size, digest = vault.store_bytes(media_bytes[a["bundle_path"]])
        if a.get("sha256") and digest != str(a["sha256"]).lower():
            raise HTTPException(status_code=422, detail={"code": "asset_sha_mismatch", "message": f"素材校验值不符：{a.get('original_name')}"})
        if (existing := db.scalar(select(AssetModel).where(AssetModel.sha256 == digest).limit(1))) is not None:
            asset_map[a["id"]] = existing.id
            reused_ids.append(existing.id)
            reused_assets += 1
        else:
            new_aid, mime = str(uuid.uuid4()), str(a.get("mime") or "application/octet-stream")
            asset_map[a["id"]] = new_aid
            info = probe_media(stored) if mime.startswith(("video/", "audio/")) else (a.get("media_info") or {"bytes": size})
            new_assets.append((AssetModel(id=new_aid, project_id=new_pid, sha256=digest, size=size, mime=mime, media_info=info, source=a.get("source") or {"origin": "bundle_import"}, immutable=True, proxy_ids=[], original_name=str(a.get("original_name") or "")), list(a.get("proxy_ids") or [])))
            imported_assets += 1
    id_map = {p_data["id"]: new_pid, **shot_map, **take_map, **rev_map, **char_map, **asset_map}
    new_dir = director_root / new_pid
    try:
        series_id = p_data.get("series_id") if p_data.get("series_id") and db.get(SeriesModel, p_data["series_id"]) else None
        new_settings = _remap_value({k: v for k, v in (p_data.get("settings") or {}).items() if k != "trashed_at"}, id_map)
        if linked := list(dict.fromkeys([*(new_settings.get("linked_assets") or []), *reused_ids])):
            new_settings["linked_assets"] = linked
        new_cur_rev = rev_map.get(p_data.get("current_revision") or "") or (rev_map[revs_blob[-1]["id"]] if revs_blob else str(uuid.uuid4()))
        new_tl = _remap_value(tl_blob, id_map)
        if isinstance(new_tl, dict):
            new_tl["id"], new_tl["revision_id"] = f"tl-{new_pid[:8]}", new_cur_rev
        new_proj = ProjectModel(id=new_pid, series_id=series_id, episode_number=int(p_data.get("episode_number") or 1), title=str(p_data.get("title") or manifest.title), prompt=str(p_data.get("prompt") or ""), status=str(p_data.get("status") or "in_progress"), active_mode=str(p_data.get("active_mode") or "guided"), guided_step=int(p_data.get("guided_step") or 3), current_revision=new_cur_rev, settings=new_settings, script_data=_remap_value(p_data.get("script_data") or {}, id_map), timeline_data=new_tl, style_bible_id=p_data.get("style_bible_id"), cover_url=_remap_value(p_data.get("cover_url"), id_map))
        db.add(new_proj)
        db.flush()
        for row, old_proxies in new_assets:
            row.proxy_ids = [asset_map[p] for p in old_proxies if p in asset_map]
            db.add(row)
        new_shots = [ShotModel(id=shot_map[s["id"]], project_id=new_pid, scene_id=str(s.get("scene_id") or "scene-01"), order_index=int(s.get("order_index") or 1), title=str(s.get("title") or ""), duration_frames=int(s.get("duration_frames") or 144), prompt=str(s.get("prompt") or ""), negative_prompt=s.get("negative_prompt"), ref_asset_ids=_remap_value(s.get("ref_asset_ids") or [], id_map), character_states=_remap_value(s.get("character_states") or [], id_map), camera=_remap_value(s.get("camera") or {}, id_map), selected_take_id=take_map.get(s.get("selected_take_id") or ""), locked=bool(s.get("locked")), sound_cues=_remap_value(s.get("sound_cues") or [], id_map), preview_url=_remap_value(s.get("preview_url"), id_map), status=str(s.get("status") or "draft")) for s in shots_data]
        db.add_all(new_shots)
        db.flush()
        db.add_all([TakeModel(id=take_map[t["id"]], shot_id=shot_map[t["shot_id"]], job_id="", output_asset_ids=_remap_value(t.get("output_asset_ids") or [], id_map), input_digest=str(t.get("input_digest") or ""), params=_remap_value(t.get("params") or {}, id_map), actual_seed=int(t.get("actual_seed") or 0), model_lock_ids=list(t.get("model_lock_ids") or []), workflow_sha=str(t.get("workflow_sha") or ""), scores=list(t.get("scores") or []), approved=bool(t.get("approved")), created_at=_parse_iso(t.get("created_at"))) for t in takes_data if t["shot_id"] in shot_map])
        db.add_all([CharacterBibleModel(id=char_map[c["id"]], series_id=series_id, project_id=new_pid, name=str(c.get("name") or ""), role=str(c.get("role") or "lead"), appearance=str(c.get("appearance") or ""), costume=str(c.get("costume") or ""), voice_profile=c.get("voice_profile") or {}, ref_asset_ids=_remap_value(c.get("ref_asset_ids") or [], id_map), lora_lock_id=c.get("lora_lock_id")) for c in chars_data])
        db.add_all([RevisionModel(id=rev_map[r["id"]], project_id=new_pid, parent_id=rev_map.get(r.get("parent_id") or ""), author_id=str(r.get("author_id") or "creator"), command=str(r.get("command") or "project.import"), delta=_remap_value(r.get("delta") or {}, id_map), snapshot=_remap_value(r.get("snapshot") or {}, id_map), digest=str(r.get("digest") or ""), created_at=_parse_iso(r.get("created_at"))) for r in revs_blob])
        db.flush()
        for rel, content in (proj_blob.get("director_files") or {}).items():
            dst = new_dir / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_text(str(content), encoding="utf-8")
    except Exception:
        db.rollback()
        if new_dir.exists():
            shutil.rmtree(new_dir, ignore_errors=True)
        raise
    return new_proj, new_shots, {"imported_revisions": len(revs_blob), "imported_assets": imported_assets, "reused_assets": reused_assets, "source_project_id": manifest.source_project_id}
