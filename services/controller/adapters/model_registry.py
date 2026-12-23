"""Real disk SHA-256 model weight verification & live worker model availability registry."""
from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from narralume_controller.config import settings


def _registry_file() -> Path:
    p = settings.resolved_data_dir() / "models" / "verified_registry.json"
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


def load_registered_models() -> list[dict[str, Any]]:
    fp = _registry_file()
    return json.loads(fp.read_text(encoding="utf-8")) if fp.is_file() else []


def save_registered_models(items: list[dict[str, Any]]) -> None:
    _registry_file().write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def verify_imported_model(
    registered_source_id: str,
    revision: str,
    expected_sha256: str,
    files: list[dict[str, Any]],
) -> dict[str, Any]:
    """Strictly verify local weight file existence & SHA-256 on disk before EVER marking offline_ready=True."""
    checked_files: list[dict[str, Any]] = []
    errors: list[str] = []
    if not files:
        errors.append("未提供任何本地权重文件路径（files 列表为空），无法判定离线就绪")
    for f in files:
        raw_path = str(f.get("path") or f.get("local_path") or "").strip()
        f_sha = str(f.get("sha256") or expected_sha256 or "").strip().lower()
        p = Path(raw_path) if raw_path else None
        if not p or not p.is_file():
            errors.append(f"权重文件不存在于磁盘：{raw_path or '<empty>'}")
            checked_files.append({**f, "exists": False, "sha256_match": False})
            continue
        actual_sha = sha256_file(p)
        size = p.stat().st_size
        match = (actual_sha.lower() == f_sha) if f_sha and len(f_sha) == 64 else False
        if not match:
            errors.append(f"文件 {p.name} SHA-256 不匹配（实测 {actual_sha[:12]}… != 期望 {f_sha[:12]}…）")
        checked_files.append({**f, "path": str(p), "exists": True, "size": size, "actual_sha256": actual_sha, "sha256_match": match})

    verified = bool(checked_files) and not errors and all(c["exists"] and c["sha256_match"] for c in checked_files)
    manifest = {
        "id": f"imported-{registered_source_id}-{revision[:8]}",
        "family": registered_source_id,
        "provider": "registered_local_import",
        "revision": revision,
        "sha256": expected_sha256,
        "files": checked_files,
        "offline_ready": verified,
        "verification_status": "VERIFIED_ON_DISK" if verified else "UNVERIFIED_MISSING_OR_MISMATCH",
        "verification_errors": errors,
        "verified_at": datetime.now(timezone.utc).isoformat(),
    }
    reg = [m for m in load_registered_models() if m.get("id") != manifest["id"]]
    reg.append(manifest)
    save_registered_models(reg)
    return manifest


def merge_catalog_with_live_workers(base_models: list[dict[str, Any]], workers: list[Any]) -> list[dict[str, Any]]:
    """Enrich model catalog with REAL disk-verified imports and live worker-discovered ComfyUI weights."""
    live_weights: set[str] = set()
    for w in workers:
        if getattr(w, "health", "") != "online":
            continue
        eng = (getattr(w, "capability_manifest", None) or {}).get("live_engines") or {}
        comfy = eng.get("comfyui") or {}
        if comfy.get("reachable"):
            for k in ("checkpoints", "unets", "loras", "upscale_models"):
                for name in comfy.get(k) or []:
                    live_weights.add(str(name).lower())

    out: list[dict[str, Any]] = []
    for m in base_models:
        mid = str(m.get("id", "")).lower()
        found_on_worker = False
        if "wan-2.2" in mid:
            found_on_worker = any("wan2.2" in lw for lw in live_weights)
        elif "flux" in mid or "qwen-image" in mid:
            found_on_worker = any("flux" in lw or "qwen" in lw or "z_image" in lw for lw in live_weights)
        elif "ltx" in mid:
            found_on_worker = any("ltx" in lw for lw in live_weights)
        elif "seedvr2" in mid:
            found_on_worker = any("seedvr2" in lw for lw in live_weights)
        out.append({**m, "offline_ready": bool(m.get("offline_ready") or found_on_worker), "live_worker_detected": found_on_worker})

    out.extend(load_registered_models())
    return out
