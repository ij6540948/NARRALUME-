"""Real WanGP (`deepbeepmeep/WanGP`) dual-engine video generation bridge for 16GB RTX 50-series.

Provides the second video generation executor specified alongside ComfyUI:
- Auto-discovers local WanGP installation (`NARRALUME_WANGP_DIR` or `%LOCALAPPDATA%\\Narralume\\engines\\WanGP`)
- Reuses existing model directories (`C:\\AI-Engines\\Shared-Models`, `C:\\Studio-Next\\ComfyUI\\models`) without duplicate downloads
- Drives WanGP headless CLI (`wgp.py --process <queue.json> --profile 4` / `api_cli.py`) with 16GB `mmgp` offloading
- Collects real output MP4 bytes + SHA-256 for upload back to Master Controller.
"""
from __future__ import annotations

import hashlib
import json
import os
import subprocess
import time
from pathlib import Path
from typing import Any, Callable


def _default_wangp_dirs() -> list[Path]:
    out: list[Path] = []
    env = os.getenv("NARRALUME_WANGP_DIR")
    if env:
        out.append(Path(env))
    local_app = os.getenv("LOCALAPPDATA")
    if local_app:
        out.append(Path(local_app) / "Narralume" / "engines" / "WanGP")
    out.extend([Path(r"C:\AI-Engines\WanGP"), Path(r"C:\Studio-Next\WanGP")])
    return out


def discover_wangp() -> dict[str, Any]:
    """Probe local WanGP installation, venv Python, and CLI entrypoints (`api_cli.py` / `wgp.py`)."""
    for root in _default_wangp_dirs():
        wgp = root / "wgp.py"
        api_cli = root / "shared" / "api_cli.py"
        if not root.is_dir() or not (wgp.is_file() or api_cli.is_file()):
            continue
        py_candidates = [
            root / ".venv" / "Scripts" / "python.exe",
            Path(r"C:\Studio-Next\ComfyUI\.venv\Scripts\python.exe"),
        ]
        py = next((p for p in py_candidates if p.is_file()), None)
        return {
            "installed": True,
            "root": str(root),
            "python": str(py) if py else None,
            "has_wgp": wgp.is_file(),
            "has_api_cli": api_cli.is_file(),
            "profile": 4,
            "mmgp_16gb": True,
        }
    return {"installed": False, "root": None, "python": None, "has_wgp": False, "has_api_cli": False}


def build_wangp_queue_task(
    prompt: str,
    model_type: str = "wan2.2_i2v",
    start_image_path: Path | None = None,
    width: int = 832,
    height: int = 480,
    frames: int = 33,
    seed: int = 42,
    steps: int = 4,
) -> list[dict[str, Any]]:
    """Build an official WanGP `--process` headless queue JSON payload."""
    w = max(256, (int(width) // 16) * 16)
    h = max(256, (int(height) // 16) * 16)
    length = max(17, ((int(frames) - 1) // 4) * 4 + 1)
    task_params: dict[str, Any] = {
        "model_type": model_type,
        "prompt": prompt,
        "negative_prompt": "blurry, low quality, distorted, artifacts, watermark",
        "resolution": f"{w}x{h}",
        "video_length": length,
        "num_inference_steps": int(steps),
        "guidance_scale": 1.0 if steps <= 6 else 5.0,
        "seed": int(seed),
        "repeat_generation": 1,
    }
    if start_image_path and start_image_path.is_file():
        task_params["image_start"] = str(start_image_path)
    return [{"id": 1, "params": task_params, "plugin_data": {}, "prompt": prompt}]


def execute_wangp_video(
    prompt: str,
    work_dir: Path,
    model_type: str = "wan2.2_i2v",
    start_image_path: Path | None = None,
    width: int = 832,
    height: int = 480,
    frames: int = 33,
    seed: int = 42,
    on_progress: Callable[[float, str], None] | None = None,
    timeout_s: float = 900.0,
) -> list[dict[str, Any]]:
    """Execute a real WanGP headless video generation job and return verified MP4 bytes."""
    info = discover_wangp()
    if not info["installed"] or not info["python"]:
        raise RuntimeError("WanGP 未安装或缺少 Python 环境，请运行 scripts/install_gpu_50xx_engines.ps1 -IncludeWanGP")

    root = Path(info["root"])
    py = info["python"]
    out_dir = work_dir / "wangp_out"
    out_dir.mkdir(parents=True, exist_ok=True)
    queue_file = work_dir / "wangp_queue.json"
    queue_payload = build_wangp_queue_task(
        prompt=prompt,
        model_type=model_type,
        start_image_path=start_image_path,
        width=width,
        height=height,
        frames=frames,
        seed=seed,
    )
    queue_file.write_text(json.dumps(queue_payload, ensure_ascii=False, indent=2), encoding="utf-8")

    # Configure shared existing checkpoints path so WanGP reuses local 220GB weights without redownloading
    env = dict(os.environ)
    shared_ckpts = [
        p
        for p in (
            r"C:\Studio-Next\ComfyUI\models\diffusion_models",
            r"C:\AI-Engines\Shared-Models\diffusion_models",
        )
        if Path(p).is_dir()
    ]
    if shared_ckpts:
        env["WANGP_CKPT_DIRS"] = os.pathsep.join(shared_ckpts)

    if info["has_api_cli"]:
        cmd = [py, str(root / "shared" / "api_cli.py"), "--process", str(queue_file), "--output-dir", str(out_dir), "--profile", "4"]
    else:
        cmd = [py, str(root / "wgp.py"), "--process", str(queue_file), "--output-dir", str(out_dir), "--profile", "4", "--attention", "sdpa"]

    if on_progress:
        on_progress(0.15, f"WanGP (16GB mmgp profile=4) 启动推理 model={model_type}...")

    before = time.time()
    res = subprocess.run(cmd, cwd=str(root), env=env, capture_output=True, text=True, timeout=timeout_s, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"WanGP execution failed ({res.returncode}): {(res.stderr or res.stdout)[-500:]}")

    mp4s = sorted(
        [p for p in out_dir.rglob("*.mp4") if p.stat().st_mtime >= before - 2]
        + [p for p in (root / "outputs").rglob("*.mp4") if (root / "outputs").is_dir() and p.stat().st_mtime >= before - 2],
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if not mp4s:
        raise RuntimeError("WanGP 进程退出 0 但未产出 MP4 文件，请检查 WanGP 输出日志与模型权重路径")

    raw = mp4s[0].read_bytes()
    if on_progress:
        on_progress(0.95, f"WanGP 出片完成：{mp4s[0].name} ({len(raw)} bytes)")
    return [
        {
            "filename": mp4s[0].name,
            "mime": "video/mp4",
            "bytes": raw,
            "sha256": hashlib.sha256(raw).hexdigest(),
            "size": len(raw),
            "engine": "wangp",
        }
    ]
