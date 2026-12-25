"""Model trust verification, Hugging Face LFS SHA-256 downloads, offline env, and extra_model_paths.yaml."""
from __future__ import annotations

import hashlib
import json
import os
import shutil
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse

import httpx
import yaml
from huggingface_hub import (
    get_hf_file_metadata,
    hf_hub_download,
    try_to_load_from_cache,
)
from modelscan.modelscan import ModelScan
from safetensors import safe_open

from .gpu_discovery import config_path

SAFE_EXTS = {".safetensors", ".gguf"}
_OOM_MARKERS = ("outofmemoryerror", "cuda out of memory", "allocation on device", "not enough memory", "vram")
COMFY_MODEL_SUBDIRS = (
    "checkpoints",
    "diffusion_models",
    "unet",
    "vae",
    "text_encoders",
    "clip",
    "loras",
    "controlnet",
    "upscale_models",
    "embeddings",
    "audio_encoders",
)


class ModelTrustError(RuntimeError):
    pass


def is_offline_mode() -> bool:
    if os.getenv("NARRALUME_OFFLINE_MODE") == "1" or os.getenv("HF_HUB_OFFLINE") == "1":
        return True
    try:
        cfg = json.loads(config_path("platform.json").read_text(encoding="utf-8"))
        return bool(cfg.get("offline_mode", False))
    except OSError:
        return False


def offline_env(base_env: dict[str, str] | None = None, offline: bool | None = None) -> dict[str, str]:
    env = dict(os.environ if base_env is None else base_env)
    active = is_offline_mode() if offline is None else offline
    if active:
        env.update({"HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "UV_OFFLINE": "1", "DO_NOT_TRACK": "1"})
    return env


def parse_hf_url(url: str) -> tuple[str, str, str] | None:
    """Extract (repo_id, revision, filename) from a Hugging Face resolve/blob URL."""
    u = urlparse(url.strip())
    if u.scheme != "https" or (u.hostname or "").removeprefix("www.") != "huggingface.co":
        return None
    parts = [p for p in u.path.split("/") if p]
    if len(parts) < 5 or parts[2] not in {"resolve", "blob"}:
        return None
    return f"{parts[0]}/{parts[1]}", unquote(parts[3]), unquote("/".join(parts[4:]))


def validate_safetensors_header(file_path: Path) -> dict[str, str]:
    """Verify .safetensors header integrity via safetensors.safe_open without executing code."""
    try:
        with safe_open(str(file_path), framework="numpy") as handle:
            return dict(handle.metadata() or {})
    except Exception as exc:
        raise ModelTrustError(f"{file_path.name} safetensors 文件头校验失败：{exc}") from exc


def scan_non_safetensors(file_path: Path) -> dict[str, Any]:
    """Scan pickle/PyTorch/zip model payloads via protectai/modelscan and block HIGH/CRITICAL issues."""
    report = ModelScan().scan(file_path)
    by_sev = (report.get("summary") or {}).get("total_issues_by_severity") or {}
    critical, high = int(by_sev.get("CRITICAL", 0)), int(by_sev.get("HIGH", 0))
    if critical > 0 or high > 0:
        issues = [f"{i.get('severity')}:{i.get('module')}.{i.get('operator')}" for i in (report.get("issues") or [])[:5]]
        raise ModelTrustError(f"安全扫描拦截不安全权重 {file_path.name}（CRITICAL={critical}, HIGH={high}）：{', '.join(issues)}")
    return report


def verify_model_trust(
    file_path: Path,
    expected_sha256: str = "",
    allowed_roots: list[Path] | None = None,
    *,
    allow_non_safetensors: bool = False,
    strict: bool = False,
) -> dict[str, Any]:
    """Enforce path whitelist (no symlink escape), SHA-256 check (strict blocks empty digest), and safetensors/gguf/modelscan trust gate."""
    if not file_path.exists() or not file_path.is_file():
        raise ModelTrustError(f"模型文件不存在：{file_path}")
    if file_path.is_symlink():
        raise ModelTrustError(f"拒绝加载符号链接模型文件：{file_path.name}")
    resolved = file_path.resolve()
    if allowed_roots:
        roots = [r.resolve() for r in allowed_roots]
        if not any(resolved.is_relative_to(r) for r in roots):
            raise ModelTrustError(f"模型文件路径越出白名单目录：{file_path.name}")
    strict_mode = strict or os.getenv("NARRALUME_STRICT_MODEL_SHA256") == "1"
    cleaned_expected = (expected_sha256 or "").strip().lower()
    if strict_mode and (len(cleaned_expected) != 64 or any(c not in "0123456789abcdef" for c in cleaned_expected)):
        raise ModelTrustError(f"strict 模式拒绝空或未锁定的 SHA-256 放行：{file_path.name}（请先在 model_manifest.json 钉死官方 SHA-256）")
    with resolved.open("rb") as fh:
        digest = hashlib.file_digest(fh, "sha256").hexdigest()
    if cleaned_expected and digest.lower() != cleaned_expected:
        raise ModelTrustError(f"{file_path.name} SHA-256 校验失败（期望 {cleaned_expected}，实际 {digest}）")

    ext = resolved.suffix.lower()
    metadata: dict[str, str] = {}
    if ext == ".safetensors":
        metadata = validate_safetensors_header(resolved)
    elif ext == ".gguf":
        with resolved.open("rb") as fh:
            if fh.read(4) != b"GGUF":
                raise ModelTrustError(f"{file_path.name} GGUF 文件头魔数无效")
    else:
        scan_non_safetensors(resolved)
        if not allow_non_safetensors:
            raise ModelTrustError(f"未登记的非安全格式权重 {file_path.name}（{ext or 'unknown'}）已被拒绝加载")
    return {"path": str(resolved), "sha256": digest, "format": ext, "metadata": metadata, "trusted": True}


def download_hf_file(url: str, dest: Path, expected_sha256: str = "", allowed_roots: list[Path] | None = None) -> dict[str, Any]:
    """Download a Hugging Face model via huggingface_hub with native LFS SHA-256 check and cache reuse."""
    parsed = parse_hf_url(url)
    if parsed is None:
        raise ModelTrustError(f"不是合法的 Hugging Face 模型链接：{url}")
    repo_id, revision, filename = parsed
    cached = try_to_load_from_cache(repo_id=repo_id, filename=filename, revision=revision)
    disk_hit = isinstance(cached, str) and Path(cached).is_file()
    if is_offline_mode() and not disk_hit:
        raise ModelTrustError("offline_mode_enabled: 离线模式下禁止外网下载 Hugging Face 权重")

    official_sha = expected_sha256.strip().lower()
    if not official_sha and not is_offline_mode():
        meta = get_hf_file_metadata(url)
        etag = (meta.etag or "").strip('"').lower()
        if len(etag) == 64 and all(c in "0123456789abcdef" for c in etag):
            official_sha = etag

    downloaded = Path(
        hf_hub_download(
            repo_id=repo_id,
            filename=filename,
            revision=revision,
            local_files_only=is_offline_mode(),
        )
    )
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    shutil.copy2(downloaded, tmp)
    tmp.replace(dest)
    try:
        info = verify_model_trust(dest, expected_sha256=official_sha, allowed_roots=allowed_roots)
    except ModelTrustError:
        dest.unlink(missing_ok=True)
        raise
    return {**info, "disk_cache_hit": disk_hit, "source": "huggingface_hub", "repo_id": repo_id}


def sync_extra_model_paths(models_dirs: list[Path], target_yaml: Path) -> Path:
    """Write ComfyUI extra_model_paths.yaml via PyYAML so relocated model folders work without re-downloading (A19-12)."""
    doc: dict[str, dict[str, str]] = {}
    for idx, root in enumerate(models_dirs):
        section = "narralume_models" if idx == 0 else f"narralume_models_{idx}"
        doc[section] = {"base_path": root.resolve().as_posix(), **{sub: sub for sub in COMFY_MODEL_SUBDIRS}}
    target_yaml.parent.mkdir(parents=True, exist_ok=True)
    header = "# Auto-generated by NARRALUME for relocated model directories\n"
    target_yaml.write_text(header + yaml.safe_dump(doc, allow_unicode=True, sort_keys=False), encoding="utf-8")
    return target_yaml


def system_vram(url: str) -> dict[str, int]:
    """Query ComfyUI GPU VRAM stats from native `GET /system_stats` (A06-15)."""
    try:
        r = httpx.get(f"{url}/system_stats", timeout=10)
        r.raise_for_status()
        devices = r.json().get("devices") or []
    except (httpx.HTTPError, ValueError):
        return {}
    if not devices:
        return {}
    dev = devices[0]
    return {"vram_total": int(dev.get("vram_total") or 0), "vram_free": int(dev.get("vram_free") or 0)}


def is_oom_error(message: str) -> bool:
    low = (message or "").lower()
    return any(marker in low for marker in _OOM_MARKERS)


def resolve_comfy_asset_hashes(url: str, models: list[dict[str, Any]]) -> dict[str, str]:
    """Resolve model hashes via ComfyUI native `GET /api/assets` (blake3 / ambiguous / pending_scan)."""
    out: dict[str, str] = {}
    for m in models:
        filename = str(m.get("filename") or "")
        folder = str(m.get("folder") or "")
        installed_as = str(m.get("installed_as") or filename)
        if not filename:
            continue
        try:
            tags = f"models,{folder}" if folder else "models"
            r = httpx.get(f"{url}/api/assets", params={"tags": tags, "name_contains": Path(filename).name}, timeout=20)
            r.raise_for_status()
            payload = r.json()
            assets = payload.get("assets") if isinstance(payload, dict) else payload
        except (httpx.HTTPError, ValueError):
            out[filename] = "pending_scan"
            continue
        exact = [
            a for a in (assets or [])
            if isinstance(a, dict) and (str(a.get("loader_path") or "") in {installed_as, filename} or str(a.get("name") or "") == Path(filename).name)
        ]
        if len(exact) > 1:
            out[filename] = "ambiguous"
        elif len(exact) == 1:
            digest = str(exact[0].get("hash") or "").strip()
            out[filename] = digest if digest else "pending_scan"
        else:
            out[filename] = "pending_scan"
    return out


def diagnose_missing_checkpoints(entry: dict[str, Any], model_roots: list[Path] | None = None) -> dict[str, Any]:
    """Honest check for HF-gated or required checkpoints (e.g. SAM3); never falls back silently."""
    reqs = [r for r in (entry.get("gated_checkpoints") or []) if isinstance(r, dict) and r.get("filename")]
    if not reqs:
        return {"ok": True, "code": "ok", "hf_gated": False, "missing": [], "present": [], "silent_fallback": False, "message": ""}
    roots = [Path(r) for r in (model_roots or []) if str(r).strip()]
    if not roots:
        if env_dir := os.getenv("NARRALUME_MODELS_DIR"):
            roots.append(Path(env_dir))
        eng_root = Path(os.getenv("NARRALUME_ENGINES_DIR") or os.path.expandvars("%ProgramData%/Narralume/engines"))
        roots.append(eng_root / "comfyui" / "ComfyUI_windows_portable" / "ComfyUI" / "models")
    missing, present = [], []
    for req in reqs:
        folder, fname = str(req.get("folder") or "checkpoints"), str(req["filename"])
        found = next((r / folder / fname for r in roots if (r / folder / fname).is_file() and (r / folder / fname).stat().st_size > 0), None)
        target_path = str(roots[0] / folder / fname)
        if found is not None:
            present.append({"folder": folder, "filename": fname, "path": str(found)})
            continue
        is_gated = bool(req.get("hf_gated"))
        repo_id = str(req.get("repo_id") or "")
        code = "hf_gated_checkpoint_missing" if is_gated else "checkpoint_missing"
        msg = f"缺少 Hugging Face 受限权重 {fname}（{repo_id}），请先获批授权并下载至目标路径：{target_path}" if is_gated else f"缺少必需权重 {fname}，目标路径：{target_path}"
        missing.append({"code": code, "hf_gated": is_gated, "model": str(entry.get("model") or ""), "repo_id": repo_id, "mirror_repo_id": str(req.get("mirror_repo_id") or ""), "access_url": str(req.get("access_url") or ""), "folder": folder, "filename": fname, "target_path": target_path, "silent_fallback": False, "message": msg})
    return {"ok": not missing, "code": missing[0]["code"] if missing else "ok", "hf_gated": any(m["hf_gated"] for m in missing), "missing": missing, "present": present, "silent_fallback": False, "message": "；".join(m["message"] for m in missing)}
