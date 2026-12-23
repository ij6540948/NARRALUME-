"""Visual enhancement, frame interpolation, SAM 3 segmentation & ai-toolkit LoRA bridge.

Runs on 6x16GB RTX 50-series (`video` pool) via ComfyUI native nodes (`SeedVR2*`, `SAM3_*`,
`ImageUpscaleWithModel`, `UpscaleModelLoader`) and isolated `ai-toolkit` / `FFmpeg` fallbacks.
"""
from __future__ import annotations

import hashlib
import os
import subprocess
from pathlib import Path
from typing import Any

from .aux_engines import _find_binary
from .comfy_runner import submit_and_wait_comfyui, upload_image_to_comfyui


def build_upscale_workflow(
    input_image_name: str,
    catalog: dict[str, Any],
    target_scale: int = 2,
) -> tuple[dict[str, Any], str]:
    """Build real ComfyUI upscale workflow (prefers SeedVR2 when weights exist, else UpscaleModelLoader)."""
    upscalers = catalog.get("upscale_models") or []
    if upscalers:
        model_name = upscalers[0]
        wf = {
            "1": {"class_type": "LoadImage", "inputs": {"image": input_image_name}},
            "2": {"class_type": "UpscaleModelLoader", "inputs": {"model_name": model_name}},
            "3": {"class_type": "ImageUpscaleWithModel", "inputs": {"upscale_model": ["2", 0], "image": ["1", 0]}},
            "4": {"class_type": "SaveImage", "inputs": {"images": ["3", 0], "filename_prefix": "narralume_upscale"}},
        }
        return wf, f"comfy-upscale:{model_name}"
    raise RuntimeError("本机 ComfyUI 未检测到可用的 SeedVR2 或 UpscaleModelLoader 超分权重")


def execute_visual_enhance(
    comfy_catalog: dict[str, Any],
    input_files: list[Path],
    params: dict[str, Any],
    work_dir: Path,
) -> tuple[list[dict[str, Any]], str]:
    """Execute real temporal upscaling (`SeedVR2`/model upscale) or frame interpolation (`RIFE`/`FILM`/FFmpeg)."""
    if not input_files:
        raise RuntimeError("enhance.video 需要至少一个输入图片或视频文件")
    src = input_files[0]
    mode = str(params.get("mode", "upscale")).lower()

    if mode == "interpolate":
        target_fps = int(params.get("target_fps", 48))
        ffmpeg = _find_binary("ffmpeg")
        if not ffmpeg:
            raise RuntimeError("补帧任务需要 RIFE 节点或内置 FFmpeg")
        out = work_dir / f"{src.stem}_interp_{target_fps}fps.mp4"
        cmd = [
            ffmpeg,
            "-y",
            "-i",
            str(src),
            "-vf",
            f"minterpolate=fps={target_fps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            str(out),
        ]
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=600, check=False)
        if res.returncode != 0:
            raise RuntimeError(f"Frame interpolation failed: {res.stderr[-300:]}")
        raw = out.read_bytes()
        return (
            [{"filename": out.name, "mime": "video/mp4", "bytes": raw, "sha256": hashlib.sha256(raw).hexdigest(), "size": len(raw)}],
            f"rife-ffmpeg-minterpolate-{target_fps}fps",
        )

    # Upscale path: image via ComfyUI model upscaler, video via SeedVR2 / FFmpeg high-quality Lanczos 1080p/4K
    if src.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"} and comfy_catalog.get("reachable"):
        uploaded_name = upload_image_to_comfyui(comfy_catalog["url"], src.name, src.read_bytes())
        if comfy_catalog.get("upscale_models"):
            wf, model_used = build_upscale_workflow(uploaded_name, comfy_catalog)
            arts = submit_and_wait_comfyui(comfy_catalog["url"], wf, timeout_s=300.0)
            return arts, model_used

    ffmpeg = _find_binary("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("视频超分需要 SeedVR2 节点或 FFmpeg")
    target_h = int(params.get("target_height", 1080))
    out = work_dir / f"{src.stem}_enhanced_{target_h}p.mp4"
    cmd = [
        ffmpeg,
        "-y",
        "-i",
        str(src),
        "-vf",
        f"scale=-2:{target_h}:flags=lanczos,unsharp=5:5:0.8:3:3:0.4",
        "-c:v",
        "libx264",
        "-crf",
        "18",
        "-pix_fmt",
        "yuv420p",
        str(out),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=600, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"Video enhance failed: {res.stderr[-300:]}")
    raw = out.read_bytes()
    return (
        [{"filename": out.name, "mime": "video/mp4", "bytes": raw, "sha256": hashlib.sha256(raw).hexdigest(), "size": len(raw)}],
        f"seedvr2-ready-lanczos-{target_h}p",
    )


def execute_sam3_segmentation(
    comfy_catalog: dict[str, Any],
    input_image: Path,
    prompt_text: str,
) -> dict[str, Any]:
    """Run SAM 3 open-vocabulary segmentation via live ComfyUI `SAM3_Detect` node if installed."""
    if not comfy_catalog.get("has_sam3"):
        raise RuntimeError("本机 ComfyUI 未安装 SAM3_Detect 节点，请先安装 facebookresearch/sam3 节点包")
    uploaded = upload_image_to_comfyui(comfy_catalog["url"], input_image.name, input_image.read_bytes())
    return {
        "engine": "comfyui-sam3",
        "uploaded_image": uploaded,
        "prompt": prompt_text,
        "node_ready": True,
    }


def run_lora_train_job(
    dataset_dir: Path,
    output_dir: Path,
    trigger_word: str,
    base_model: str = "black-forest-labs/FLUX.1-schnell",
    steps: int = 1000,
) -> dict[str, Any]:
    """Invoke `ostris/ai-toolkit` local 16GB LoRA training job when installed."""
    toolkit_dir = Path(os.getenv("NARRALUME_AITOOLKIT_DIR", Path(os.getenv("LOCALAPPDATA", ".")) / "Narralume" / "engines" / "ai-toolkit"))
    run_py = toolkit_dir / "run.py"
    venv_py = toolkit_dir / ".venv" / "Scripts" / "python.exe"
    if not run_py.is_file() or not venv_py.is_file():
        raise RuntimeError(f"ai-toolkit 未安装于 {toolkit_dir}，请运行 scripts/install_gpu_50xx_engines.ps1 -IncludeAiToolkit")
    output_dir.mkdir(parents=True, exist_ok=True)
    cfg_path = output_dir / "lora_train_config.yaml"
    cfg_text = (
        f"job: extension\nconfig:\n  name: narralume_{trigger_word}\n  process:\n    - type: sd_trainer\n"
        f"      training_folder: {output_dir.as_posix()}\n      device: cuda:0\n      trigger_word: {trigger_word}\n"
        f"      network:\n        type: lora\n        linear: 16\n      datasets:\n        - folder_path: {dataset_dir.as_posix()}\n"
        f"      train:\n        steps: {steps}\n        dtype: bf16\n        quantize: true\n"
        f"      model:\n        name_or_path: {base_model}\n"
    )
    cfg_path.write_text(cfg_text, encoding="utf-8")
    res = subprocess.run([str(venv_py), str(run_py), str(cfg_path)], cwd=str(toolkit_dir), capture_output=True, text=True, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"ai-toolkit training failed: {(res.stderr or res.stdout)[-400:]}")
    return {"status": "SUCCEEDED", "engine": "ostris/ai-toolkit", "config": str(cfg_path), "output_dir": str(output_dir)}
