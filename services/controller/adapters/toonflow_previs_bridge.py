"""Zero-modification 3D Whitebox Previs Bridge for HBAI-Ltd/Toonflow-app & ahujasid/mcp-for-blender (补02)."""
from __future__ import annotations

import io
import json
import mimetypes
import re
import socket
import tempfile
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from adapters.asset_vault import AssetVault
from adapters.studio_config import load_studio_settings
from narralume_controller.helpers import emit_event, record_revision
from narralume_controller.models import AssetModel, CharacterBibleModel, ProjectModel, ShotModel

_VIDEO_EXTS, _IMAGE_EXTS = {".mp4", ".mov", ".webm", ".mkv"}, {".png", ".jpg", ".jpeg", ".webp"}
_MAX_ZIP_FILES, _MAX_ZIP_BYTES = 256, 512 * 1024 * 1024
_SHOT_NUM_RE = re.compile(r"(?:shot|sh|镜头|镜)[-_ ]?0*(\d+)|^0*(\d+)[-_ ]", re.IGNORECASE)
_KIND_TO_FIELD = {"depth_video": "depth_asset_id", "whitebox_video": "whitebox_asset_id", "lineart_video": "lineart_asset_id", "normal_video": "normal_asset_id", "keyframes": "keyframe_asset_id"}


def _tcp_probe(endpoint: str, timeout_s: float = 1.2) -> bool:
    parsed = urlparse(endpoint if "://" in endpoint else f"tcp://{endpoint}")
    try:
        with socket.create_connection((parsed.hostname or "127.0.0.1", parsed.port or (443 if parsed.scheme == "https" else 80)), timeout=timeout_s):
            return True
    except OSError:
        return False


def _http_probe(url: str, timeout_s: float = 1.2) -> tuple[bool, int | None]:
    if not url:
        return False, None
    try:
        r = httpx.get(url, timeout=timeout_s, follow_redirects=True)
        return r.status_code < 500, int(r.status_code)
    except Exception:
        return False, None


def probe_previs_services() -> dict[str, Any]:
    """Fast non-blocking (1.2s) status probe of local unmodified Toonflow-app and mcp-for-blender."""
    cfg = dict(load_studio_settings().get("previs_bridges") or {})
    tf_url, bl_url = str(cfg.get("toonflow_url") or "").strip(), str(cfg.get("blender_mcp_endpoint") or "").strip()
    tf_ok, tf_code = _http_probe(tf_url, timeout_s=1.2)
    bl_ok = _tcp_probe(bl_url, timeout_s=1.2) if bl_url else False
    return {
        "toonflow": {"reachable": tf_ok, "url": tf_url, "status_code": tf_code, "launch_hint": str(cfg.get("toonflow_launch_hint") or ""), "upstream_repo": "HBAI-Ltd/Toonflow-app", "zero_modification": True},
        "blender_mcp": {"reachable": bl_ok, "url": bl_url, "endpoint": bl_url, "launch_hint": str(cfg.get("blender_mcp_hint") or ""), "upstream_repo": "ahujasid/mcp-for-blender", "zero_modification": True},
        "bundle_watch_dir": str(cfg.get("bundle_watch_dir") or ""),
    }


def build_toonflow_previs_packet(proj: ProjectModel, chars: list[CharacterBibleModel], shots: list[ShotModel]) -> dict[str, Any]:
    """Build `toonflow_previs_packet.v1` JSON payload for zero-mod HBAI-Ltd/Toonflow-app 3D previs."""
    settings_map, script_map = dict(proj.settings or {}), dict(proj.script_data or {})
    fps_obj = (proj.timeline_data or {}).get("fps") or {}
    fps = float(fps_obj.get("num", 24)) / max(1.0, float(fps_obj.get("den", 1))) if isinstance(fps_obj, dict) else 24.0
    return {
        "schema": "toonflow_previs_packet.v1",
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "project_id": proj.id,
        "title": proj.title,
        "aspect": str(settings_map.get("aspect_ratio") or settings_map.get("aspect") or "16:9"),
        "fps": round(fps, 3),
        "logline": str(script_map.get("logline") or proj.prompt or ""),
        "scenes": list(script_map.get("scenes") or []),
        "characters": [{"character_id": c.id, "name": c.name, "role": c.role, "appearance": c.appearance, "costume": c.costume, "ref_asset_ids": list(c.ref_asset_ids or [])} for c in chars],
        "shots": [{"shot_id": s.id, "scene_id": s.scene_id, "order_index": int(s.order_index), "title": s.title, "duration_frames": int(s.duration_frames or 144), "prompt": s.prompt, "camera": dict(s.camera or {})} for s in shots],
    }


def _classify_bundle_file(rel_path: Path) -> str | None:
    ext, low = rel_path.suffix.lower(), rel_path.as_posix().lower()
    if ext == ".json":
        return "manifest"
    if ext in _VIDEO_EXTS:
        if any(k in low for k in ("depth", "深度", "zpass")):
            return "depth_video"
        if any(k in low for k in ("lineart", "line_art", "line", "canny", "wireframe", "线稿")):
            return "lineart_video"
        if any(k in low for k in ("normal", "法线")):
            return "normal_video"
        return "whitebox_video"
    return "keyframes" if ext in _IMAGE_EXTS else None


def _safe_extract_zip(zip_bytes: bytes, dest: Path) -> None:
    root, total_size, count = dest.resolve(), 0, 0
    with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
        for info in zf.infolist():
            if info.is_dir() or info.filename.startswith("__MACOSX/") or "/__MACOSX/" in info.filename:
                continue
            if (count := count + 1) > _MAX_ZIP_FILES:
                raise ValueError(f"预演包内文件数量超过上限 ({_MAX_ZIP_FILES})")
            target = (root / info.filename).resolve()
            if not target.is_relative_to(root):
                raise ValueError(f"检测到非法 ZIP 路径穿越：{info.filename}")
            raw = zf.read(info)
            if (total_size := total_size + len(raw)) > _MAX_ZIP_BYTES:
                raise ValueError("预演压缩包解压体积超过 512MB 上限")
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(raw)


def _match_shot_for_file(rel_posix: str, shots: list[ShotModel], shot_mapping: dict[str, str], manifest_map: dict[str, str]) -> ShotModel | None:
    if not shots:
        return None
    by_id, by_order, fname = {s.id: s for s in shots}, {int(s.order_index): s for s in shots}, Path(rel_posix).name
    for lookup in (shot_mapping, manifest_map):
        for key in (rel_posix, fname, Path(fname).stem):
            if key in lookup:
                t = str(lookup[key])
                if t in by_id:
                    return by_id[t]
                if t.isdigit() and int(t) in by_order:
                    return by_order[int(t)]
    if (direct := next((s for s in shots if s.id in rel_posix), None)):
        return direct
    if (m := _SHOT_NUM_RE.search(rel_posix)):
        num = int(m.group(1) or m.group(2))
        return by_order.get(num) or (shots[num - 1] if 1 <= num <= len(shots) else shots[0])
    return shots[0]


def import_previs_bundle_into_project(
    db: Session,
    proj: ProjectModel,
    vault: AssetVault,
    *,
    bundle_dir: Path | None = None,
    zip_bytes: bytes | None = None,
    shot_mapping: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Ingest Toonflow `exportBundle` directory or ZIP directly into `proj.id` & bind onto matching shots."""
    if bundle_dir is None and zip_bytes is None:
        raise ValueError("必须提供 bundle_dir 或 zip_bytes 之一")
    shots = list(db.scalars(select(ShotModel).where(ShotModel.project_id == proj.id).order_by(ShotModel.order_index)).all())
    mapping = {str(k): str(v) for k, v in (shot_mapping or {}).items()}
    with tempfile.TemporaryDirectory(prefix="nrlm_previs_") as tmp:
        scan_root = Path(tmp) if zip_bytes is not None else Path(bundle_dir)  # type: ignore[arg-type]
        if zip_bytes is not None:
            _safe_extract_zip(zip_bytes, scan_root)
        elif not scan_root.is_dir():
            raise FileNotFoundError(f"预演导出目录不存在：{scan_root}")

        files = sorted(p for p in scan_root.rglob("*") if p.is_file() and not p.name.startswith("."))
        manifests, manifest_shot_map = [], {}
        for fp in files:
            if fp.suffix.lower() != ".json":
                continue
            try:
                doc = json.loads(fp.read_text(encoding="utf-8"))
                if isinstance(doc, dict):
                    manifests.append(doc)
                    for entry in (doc.get("shots") or []):
                        if isinstance(entry, dict) and (sid := str(entry.get("shot_id") or entry.get("order_index") or "")):
                            for v in entry.values():
                                if isinstance(v, str) and "." in v:
                                    manifest_shot_map[v] = sid
            except Exception:
                pass

        imported_assets, shot_bindings, now_iso = [], {}, datetime.now(timezone.utc).isoformat()
        by_kind: dict[str, list[str]] = {k: [] for k in (*_KIND_TO_FIELD, "manifest")}
        for fp in files:
            rel = fp.relative_to(scan_root)
            if not (kind := _classify_bundle_file(rel)):
                continue
            raw = fp.read_bytes()
            _, size, sha = vault.store_bytes(raw)
            mime = mimetypes.guess_type(fp.name)[0] or ("video/mp4" if kind.endswith("_video") else ("image/png" if kind == "keyframes" else "application/json"))
            if mime.startswith(("image/", "video/")):
                vault.generate_thumbnail(sha, mime)
            asset = AssetModel(
                project_id=proj.id, sha256=sha, size=size, mime=mime, original_name=fp.name,
                source={"origin": "toonflow_previs_bundle", "bundle_kind": kind, "relative_path": rel.as_posix(), "tags": ["三维白模预演", kind], "collection": "三维白模预演"},
            )
            db.add(asset)
            db.flush()
            by_kind[kind].append(asset.id)
            rec = {"asset_id": asset.id, "kind": kind, "filename": fp.name, "relative_path": rel.as_posix(), "mime": mime, "size": size, "sha256": sha, "tags": ["三维白模预演", kind]}
            if kind in _KIND_TO_FIELD and (shot := _match_shot_for_file(rel.as_posix(), shots, mapping, manifest_shot_map)):
                cam = dict(shot.camera or {})
                pb = dict(cam.get("previs_bundle") or {})
                pb[_KIND_TO_FIELD[kind]] = asset.id
                if kind == "keyframes":
                    kfs = list(pb.get("keyframe_asset_ids") or [])
                    if asset.id not in kfs:
                        kfs.append(asset.id)
                    pb["keyframe_asset_ids"] = kfs
                pb["control_signal_asset_id"] = pb.get("depth_asset_id") or pb.get("lineart_asset_id") or pb.get("normal_asset_id") or pb.get("whitebox_asset_id")
                pb["source"], pb["imported_at"] = "toonflow_export_bundle", now_iso
                cam["previs_bundle"] = pb
                shot.camera = cam
                flag_modified(shot, "camera")
                refs = list(shot.ref_asset_ids or [])
                if asset.id not in refs:
                    refs.append(asset.id)
                shot.ref_asset_ids = refs
                flag_modified(shot, "ref_asset_ids")
                shot_bindings[shot.id] = pb
                rec["bound_shot_id"] = shot.id
            imported_assets.append(rec)

        if not imported_assets:
            raise ValueError("预演导出包中未发现可识别的深度/白模/线稿/法线视频或关键帧图片")

        bundle_summary = {"source": "toonflow_export_bundle", "imported_at": now_iso, "asset_count": len(imported_assets), "by_kind": by_kind, "shot_bindings": shot_bindings, "manifest": manifests[0] if manifests else None}
        proj.script_data = {**(proj.script_data or {}), "previs_bundle": bundle_summary}
        flag_modified(proj, "script_data")
        rev = record_revision(db, proj, "previs.import_bundle", {"imported_assets": len(imported_assets), "bound_shots": len(shot_bindings), "by_kind_counts": {k: len(v) for k, v in by_kind.items()}})
        emit_event(db, "previs.bundle_imported", {"asset_count": len(imported_assets), "bound_shots": list(shot_bindings.keys()), "revision_id": rev.id}, project_id=proj.id)
        return {"project_id": proj.id, "imported_count": len(imported_assets), "assets": imported_assets, "by_kind": by_kind, "bound_shots": len(shot_bindings), "shot_bindings": shot_bindings, "previs_bundle": bundle_summary, "revision_id": rev.id}
