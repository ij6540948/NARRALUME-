"""Loopback ComfyUI / WanGP / HuggingFace Hub bridge for NARRALUME Worker (zero hardcoded workflow JSONs)."""
from __future__ import annotations

import hashlib
import os
import subprocess
from pathlib import Path
from typing import Any

import httpx
from huggingface_hub import hf_hub_download

from .comfy_runner import discover_comfyui
from .workflow_loader import load_worker_studio_settings, load_workflow_template, render_template_obj


def run_wangp_probe() -> dict[str, Any]:
    """Probe optional local WanGP installation when NARRALUME_WANGP_DIR is configured."""
    wangp_dir = os.getenv("NARRALUME_WANGP_DIR")
    if not wangp_dir or not Path(wangp_dir).is_dir():
        return {"installed": False, "path": wangp_dir}
    py = Path(wangp_dir) / ".venv" / "Scripts" / "python.exe"
    if not py.is_file():
        return {"installed": False, "path": wangp_dir, "reason": "missing .venv"}
    res = subprocess.run([str(py), str(Path(wangp_dir) / "wgp.py"), "--help"], capture_output=True, text=True, check=False)
    return {"installed": res.returncode == 0, "path": wangp_dir}


def build_blackwell_comfyui_workflow(
    prompt: str,
    model_id: str = "default",
    width: int = 1280,
    height: int = 720,
    frames: int = 81,
    seed: int = 42,
) -> dict[str, Any]:
    """Instantiate external `config/workflow_templates/comfyui_blackwell_sage.json` template."""
    cfg = load_worker_studio_settings().get("comfyui_defaults") or {}
    tpl = load_workflow_template("comfyui_blackwell_sage")
    is_distilled = "lightx2v" in model_id.lower()
    return render_template_obj(tpl["workflow"], {
        "__UNET_NAME__": f"{model_id}.safetensors",
        "__SAGE_MODE__": str(cfg.get("sage_attention_mode") or "sageattn_qk_int8_pv_fp16_cuda"),
        "__SEED__": int(seed),
        "__STEPS__": 4 if is_distilled else 20,
        "__CFG__": 1.0 if is_distilled else 5.0,
        "__PROMPT__": prompt,
        "__RESOLUTION__": f"{width}x{height}@{frames}f",
    })


def probe_loopback_comfyui(base_url: str | None = None) -> dict[str, Any]:
    """Check loopback ComfyUI server (127.0.0.1:8188) without assuming it is running."""
    url = (base_url or os.getenv("NARRALUME_COMFYUI_URL", "http://127.0.0.1:8188")).rstrip("/")
    try:
        r = httpx.get(f"{url}/system_stats", timeout=1.5)
        if r.status_code == 200:
            return {"reachable": True, "url": url, "stats": r.json()}
        return {"reachable": False, "url": url, "status_code": r.status_code}
    except Exception as exc:
        return {"reachable": False, "url": url, "error": type(exc).__name__}


def download_verified_weight(
    repo_id: str,
    filename: str,
    local_dir: Path,
    expected_sha256: str | None = None,
) -> dict[str, Any]:
    """Download an official weight via huggingface_hub and verify SHA-256."""
    local_dir.mkdir(parents=True, exist_ok=True)
    path_str = hf_hub_download(repo_id=repo_id, filename=filename, local_dir=str(local_dir))
    p = Path(path_str)
    h = hashlib.sha256()
    with p.open("rb") as fh:
        for chunk in iter(lambda: fh.read(4 * 1024 * 1024), b""):
            h.update(chunk)
    digest = h.hexdigest()
    if expected_sha256 and digest != expected_sha256.lower():
        p.unlink(missing_ok=True)
        raise ValueError(f"Weight SHA-256 mismatch for {filename}: expected {expected_sha256}, got {digest}")
    return {"path": str(p), "sha256": digest, "bytes": p.stat().st_size}
