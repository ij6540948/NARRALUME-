"""Model cache inventory, hit check, and LRU quota eviction using native HF Hub, ComfyUI & WanGP APIs (A17-13)."""
from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import httpx
from huggingface_hub import scan_cache_dir, try_to_load_from_cache

from . import comfy_cli_bridge as comfy
from .local_engine import engines_root
from .model_trust import parse_hf_url

_WEIGHT_EXTS = {".safetensors", ".gguf", ".bin", ".pt", ".pth", ".ckpt", ".onnx"}


def _default_wangp_dirs() -> list[Path]:
    raw: list[Path] = []
    for env_key in ("WANGP_MODELS_DIR", "NARRALUME_MODELS_DIR"):
        if val := os.getenv(env_key):
            raw.append(Path(val))
    base = engines_root() / "wangp"
    raw.extend([base / "ckpts", base / "loras"])
    seen: set[Path] = set()
    out: list[Path] = []
    for p in raw:
        if p.is_dir():
            resolved = p.resolve()
            if resolved not in seen:
                seen.add(resolved)
                out.append(resolved)
    return out


def scan_wangp_disk_cache(wangp_dirs: list[str | Path] | None = None) -> dict[str, Any]:
    """Scan local WanGP model directories for cold weight files (skips symlinks)."""
    roots = [Path(d) for d in wangp_dirs] if wangp_dirs is not None else _default_wangp_dirs()
    items: list[dict[str, Any]] = []
    total = 0
    for root in roots:
        if not root.is_dir():
            continue
        for fp in sorted(root.rglob("*")):
            if not fp.is_file() or fp.is_symlink() or fp.suffix.lower() not in _WEIGHT_EXTS:
                continue
            try:
                st = fp.stat()
            except OSError:
                continue
            total += st.st_size
            items.append({
                "name": fp.name,
                "path": str(fp),
                "size": int(st.st_size),
                "last_accessed": float(st.st_atime or st.st_mtime or 0.0),
            })
    return {"total_bytes": total, "items": items}


def scan_hf_cache(cache_dir: str | Path | None = None) -> dict[str, Any]:
    """Scan local Hugging Face hub cache via native `huggingface_hub.scan_cache_dir()`."""
    try:
        info = scan_cache_dir(cache_dir=cache_dir)
    except (OSError, RuntimeError, ValueError) as exc:
        return {"total_bytes": 0, "repos": [], "error": str(exc)[:300]}
    repos = []
    for repo in info.repos:
        revs = [
            {
                "commit_hash": rev.commit_hash,
                "size_on_disk": rev.size_on_disk,
                "last_accessed": float(
                    getattr(rev, "last_accessed", None)
                    or getattr(rev, "last_modified", None)
                    or getattr(repo, "last_accessed", 0.0)
                    or 0.0
                ),
                "files": sorted(f.file_name for f in rev.files),
            }
            for rev in repo.revisions
        ]
        repos.append({"repo_id": repo.repo_id, "size_on_disk": repo.size_on_disk, "revisions": revs})
    return {"total_bytes": info.size_on_disk, "repos": repos}


def scan_comfy_models(url: str) -> dict[str, Any]:
    """Scan ComfyUI model assets via native `GET /api/assets?tags=models`."""
    try:
        r = httpx.get(f"{url}/api/assets", params={"tags": "models"}, timeout=20)
        r.raise_for_status()
        payload = r.json()
    except (httpx.HTTPError, ValueError) as exc:
        return {"total_bytes": 0, "items": [], "error": str(exc)[:300]}
    raw_items = payload.get("assets") if isinstance(payload, dict) else payload
    items = []
    total = 0
    for asset in raw_items or []:
        if not isinstance(asset, dict):
            continue
        size = int(asset.get("size") or 0)
        total += size
        tags = [t for t in (asset.get("tags") or []) if t != "models"]
        items.append({
            "id": asset.get("id", ""),
            "name": asset.get("name") or Path(str(asset.get("loader_path") or "")).name,
            "folder": tags[0] if tags else "",
            "loader_path": asset.get("loader_path", ""),
            "size": size,
            "hash": asset.get("hash") or "",
            "last_accessed": asset.get("last_access_time") or asset.get("created_at") or "",
        })
    return {"total_bytes": total, "items": items}


def scan_wangp_models(wangp: Any = None, wangp_dirs: list[str | Path] | None = None) -> dict[str, Any]:
    """Query WanGP model availability via MCP or fall back to local WanGP cache directories."""
    if wangp is not None and hasattr(wangp, "model_availability"):
        try:
            data = wangp.model_availability()
            total = int(data.get("total_bytes") or 0)
            if total > 0 or (data.get("models") or []):
                return {"total_bytes": total, "models": data.get("models") or [], "available": True}
        except (OSError, RuntimeError, ValueError, httpx.HTTPError) as exc:
            disk = scan_wangp_disk_cache(wangp_dirs)
            return {"total_bytes": disk["total_bytes"], "models": disk["items"], "available": False, "error": str(exc)[:300]}
    disk = scan_wangp_disk_cache(wangp_dirs)
    return {"total_bytes": disk["total_bytes"], "models": disk["items"], "available": bool(disk["items"])}


def scan_all(comfy_url: str, wangp: Any = None, hf_cache_dir: str | Path | None = None) -> dict[str, Any]:
    """Aggregate HF Hub, ComfyUI, and WanGP cache usage for worker heartbeat metrics."""
    hf = scan_hf_cache(hf_cache_dir)
    comfy_data = scan_comfy_models(comfy_url)
    wangp_data = scan_wangp_models(wangp)
    total = int(hf["total_bytes"]) + int(comfy_data["total_bytes"]) + int(wangp_data["total_bytes"])
    return {
        "total_bytes": total,
        "sources": {
            "huggingface_hub": {"bytes": hf["total_bytes"], "repo_count": len(hf["repos"])},
            "comfyui": {"bytes": comfy_data["total_bytes"], "file_count": len(comfy_data["items"])},
            "wangp": {"bytes": wangp_data["total_bytes"], "available": wangp_data["available"]},
        },
    }


def check_hf_disk_hit(url: str) -> bool:
    parsed = parse_hf_url(url)
    if parsed is None:
        return False
    repo_id, revision, filename = parsed
    found = try_to_load_from_cache(repo_id=repo_id, filename=filename, revision=revision)
    return isinstance(found, str) and Path(found).is_file()


def evict_to_quota(
    *,
    comfy_url: str,
    quota_gb: float,
    protected_models: set[str] | None = None,
    dry_run: bool = False,
    hf_cache_dir: str | Path | None = None,
    wangp_dirs: list[str | Path] | None = None,
) -> dict[str, Any]:
    """Evict least-recently-used HF Hub revisions, ComfyUI models, and WanGP cache files down to `quota_gb`."""
    protected = {p.lower() for p in (protected_models or set()) if p}
    hf_scan = scan_hf_cache(hf_cache_dir)
    comfy_scan = scan_comfy_models(comfy_url)
    wangp_scan = scan_wangp_disk_cache(wangp_dirs)
    total_before = int(hf_scan["total_bytes"]) + int(comfy_scan["total_bytes"]) + int(wangp_scan["total_bytes"])
    quota_bytes = int(quota_gb * (1024**3)) if quota_gb > 0 else 0
    if quota_bytes <= 0 or total_before <= quota_bytes:
        return {"evicted": [], "freed_bytes": 0, "total_bytes_before": total_before, "total_bytes_after": total_before, "dry_run": dry_run}

    remaining, evicted, freed = total_before, [], 0
    # 1. Evict HF Hub revisions via native `delete_revisions()` (protects shared blobs automatically)
    hf_candidates: list[tuple[float, str, str, int]] = []
    for repo in hf_scan["repos"]:
        if repo["repo_id"].lower() in protected:
            continue
        for rev in repo["revisions"]:
            if any(f.lower() in protected for f in rev["files"]):
                continue
            hf_candidates.append((float(rev["last_accessed"]), repo["repo_id"], rev["commit_hash"], int(rev["size_on_disk"])))
    hf_candidates.sort(key=lambda item: item[0])

    revs_to_delete: list[str] = []
    for _, repo_id, commit_hash, size in hf_candidates:
        if remaining <= quota_bytes:
            break
        revs_to_delete.append(commit_hash)
        evicted.append({"source": "huggingface_hub", "name": f"{repo_id}@{commit_hash[:8]}", "freed_bytes": size, "reason": "lru_quota"})
        remaining = max(0, remaining - size)
        freed += size
    if revs_to_delete and not dry_run:
        info = scan_cache_dir(cache_dir=hf_cache_dir)
        info.delete_revisions(*revs_to_delete).execute()

    # 2. Evict ComfyUI model files via native `comfy model remove`
    comfy_candidates = sorted(
        [
            item
            for item in comfy_scan["items"]
            if item["folder"] and item["name"] and item["name"].lower() not in protected and Path(item["name"]).stem.lower() not in protected
        ],
        key=lambda item: str(item["last_accessed"]),
    )
    to_remove: list[dict[str, str]] = []
    for item in comfy_candidates:
        if remaining <= quota_bytes:
            break
        to_remove.append({"folder": item["folder"], "filename": item["name"]})
        evicted.append({"source": "comfyui", "name": f"{item['folder']}/{item['name']}", "freed_bytes": int(item["size"]), "reason": "lru_quota"})
        remaining = max(0, remaining - int(item["size"]))
        freed += int(item["size"])
    if to_remove and not dry_run:
        comfy.remove_models(comfy_url, to_remove, lambda *_: None)

    # 3. Evict cold non-protected WanGP cache files via LRU order
    wangp_candidates = sorted(
        [
            item
            for item in wangp_scan["items"]
            if item["name"].lower() not in protected
            and Path(item["name"]).stem.lower() not in protected
            and item["path"].lower() not in protected
        ],
        key=lambda item: float(item["last_accessed"]),
    )
    for item in wangp_candidates:
        if remaining <= quota_bytes:
            break
        size = int(item["size"])
        if not dry_run:
            Path(item["path"]).unlink(missing_ok=True)
        evicted.append({"source": "wangp", "name": item["name"], "path": item["path"], "freed_bytes": size, "reason": "lru_quota"})
        remaining = max(0, remaining - size)
        freed += size

    return {"evicted": evicted, "freed_bytes": freed, "total_bytes_before": total_before, "total_bytes_after": remaining, "dry_run": dry_run}
