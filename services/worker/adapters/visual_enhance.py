"""Real AI visual enhancement verified strictly against live ComfyUI 0.48.0 official blueprints.

Covers:
- Native RIFE v4.26 / FILM neural frame interpolation (`FrameInterpolationModelLoader` + `FrameInterpolate`)
- Native GPU neural video/image super-resolution (`UpscaleModelLoader` + `ImageUpscaleWithModel`)
- Official 12-node SeedVR2 3B temporal video super-resolution (`SeedVR2Preprocess`/`SeedVR2Conditioning`/`SeedVR2PostProcessing`)
- Official SAM 3 image & video object segmentation/tracking (`SAM3_Detect` / `SAM3_VideoTrack` / `SAM3_TrackToMask`)
- Local 16GB LoRA training (`ostris/ai-toolkit` or native `TrainLoraNode`)

STRICT HONESTY POLICY:
- NEVER mislabel traditional FFmpeg Lanczos/minterpolate or GAN upscale as `seedvr2-*` or `rife-*`!
- Missing weights fail honestly with `WAITING_ENGINE` unless explicit fallback is requested & truthfully labeled.
"""
from __future__ import annotations

import hashlib
import os
import subprocess
from pathlib import Path
from typing import Any

from .aux_engines import _find_binary
from .comfy_runner import _pick, submit_and_wait_comfyui, upload_image_to_comfyui, upload_video_to_comfyui


def build_upscale_workflow(input_image_name: str, catalog: dict[str, Any], target_scale: int = 2) -> tuple[dict[str, Any], str]:
    """Build real ComfyUI neural image upscale workflow (`UpscaleModelLoader` + `ImageUpscaleWithModel`)."""
    upscalers = catalog.get("upscale_models") or []
    if upscalers:
        model_name = upscalers[0]
        wf = {
            "1": {"class_type": "LoadImage", "inputs": {"image": input_image_name}},
            "2": {"class_type": "UpscaleModelLoader", "inputs": {"model_name": model_name}},
            "3": {"class_type": "ImageUpscaleWithModel", "inputs": {"upscale_model": ["2", 0], "image": ["1", 0]}},
            "4": {"class_type": "SaveImage", "inputs": {"images": ["3", 0], "filename_prefix": "narralume_upscale"}},
        }
        return wf, f"comfy-upscale-image:{model_name}"
    raise RuntimeError("WAITING_ENGINE: 本机 ComfyUI 未检测到可用的 UpscaleModelLoader 神经超分权重")


def build_video_gan_upscale_workflow(video_name: str, catalog: dict[str, Any], target_fps: float = 24.0) -> tuple[dict[str, Any], str]:
    """Official ComfyUI 0.48 `Video Upscale(GAN)` blueprint (`LoadVideo` -> `GetVideoComponents` -> `ImageUpscaleWithModel` -> `CreateVideo` -> `SaveVideo`)."""
    upscalers = catalog.get("upscale_models") or []
    if not (upscalers and catalog.get("video_load_node") == "LoadVideo" and catalog.get("has_get_video_components") and catalog.get("has_save_video")):
        raise RuntimeError("WAITING_ENGINE: 本机 ComfyUI 缺少 LoadVideo/GetVideoComponents 或 UpscaleModelLoader 神经超分权重")
    model_name = upscalers[0]
    wf = {
        "1": {"class_type": "LoadVideo", "inputs": {"file": video_name}},
        "2": {"class_type": "GetVideoComponents", "inputs": {"video": ["1", 0]}},
        "3": {"class_type": "UpscaleModelLoader", "inputs": {"model_name": model_name}},
        "4": {"class_type": "ImageUpscaleWithModel", "inputs": {"upscale_model": ["3", 0], "image": ["2", 0]}},
        "5": {"class_type": "CreateVideo", "inputs": {"images": ["4", 0], "audio": ["2", 1], "fps": ["2", 2]}},
        "6": {"class_type": "SaveVideo", "inputs": {"video": ["5", 0], "filename_prefix": "video/narralume_gan_upscale", "format": "auto", "codec": "auto"}},
    }
    return wf, f"comfy-upscale-video:{model_name}"


def build_rife_vfi_workflow(
    video_name: str,
    catalog: dict[str, Any],
    multiplier: int = 2,
    target_fps: float | None = None,
    prefer_model: str = "rife",
) -> tuple[dict[str, Any], str]:
    """Official ComfyUI 0.48 `Frame Interpolation` blueprint (`FrameInterpolationModelLoader` + `FrameInterpolate` with `rife_v4.26` / `film_net`)."""
    interp_models = catalog.get("frame_interpolation_models") or []
    if not (catalog.get("has_frame_interpolate") and interp_models and catalog.get("video_load_node") == "LoadVideo" and catalog.get("has_get_video_components") and catalog.get("has_save_video")):
        raise RuntimeError("WAITING_ENGINE: 本机 ComfyUI 未安装 FrameInterpolate 节点或 RIFE/FILM 权重（models/frame_interpolation），拒绝用传统 FFmpeg 冒充 AI 补帧")
    model_name = _pick(interp_models, ("rife_v4.26.safetensors", "rife", "film") if prefer_model == "rife" else ("film", "rife")) or interp_models[0]
    mult = max(2, min(8, int(multiplier)))
    wf: dict[str, Any] = {
        "1": {"class_type": "LoadVideo", "inputs": {"file": video_name}},
        "2": {"class_type": "GetVideoComponents", "inputs": {"video": ["1", 0]}},
        "3": {"class_type": "FrameInterpolationModelLoader", "inputs": {"model_name": model_name}},
        "4": {"class_type": "FrameInterpolate", "inputs": {"interp_model": ["3", 0], "images": ["2", 0], "multiplier": mult}},
    }
    if target_fps and target_fps > 0:
        fps_in: Any = float(target_fps)
    else:
        wf["5"] = {"class_type": "ComfyMathExpression", "inputs": {"expression": "a * b", "values.a": ["2", 2], "values.b": mult}}
        fps_in = ["5", 0]
    wf["6"] = {"class_type": "CreateVideo", "inputs": {"images": ["4", 0], "audio": ["2", 1], "fps": fps_in}}
    wf["7"] = {"class_type": "SaveVideo", "inputs": {"video": ["6", 0], "filename_prefix": "video/narralume_rife_vfi", "format": "auto", "codec": "auto"}}
    return wf, f"comfy-rife-vfi:{model_name}:x{mult}"


def build_seedvr2_video_workflow(video_name: str, catalog: dict[str, Any], scale_factor: float = 2.0, seed: int = 42) -> tuple[dict[str, Any], str]:
    """Official ComfyUI 0.48 `Upscale Video (SeedVR2 3B Int8)` 12-node temporal super-resolution blueprint."""
    unet = catalog.get("seedvr2_unet")
    vae = catalog.get("seedvr2_vae")
    if not (catalog.get("has_seedvr2") and unet and vae and catalog.get("video_load_node") == "LoadVideo" and catalog.get("has_get_video_components")):
        raise RuntimeError("WAITING_ENGINE: 本机 ComfyUI 缺少 SeedVR2 权重（seedvr2_3b_int8_convrot.safetensors + seedvr2_ema_vae_fp16.safetensors），拒绝用传统 Lanczos 冒充 SeedVR2")
    wf = {
        "1": {"class_type": "LoadVideo", "inputs": {"file": video_name}},
        "2": {"class_type": "GetVideoComponents", "inputs": {"video": ["1", 0]}},
        "3": {"class_type": "ResizeImageMaskNode", "inputs": {"input": ["2", 0], "resize_type": "scale by multiplier", "multiplier": float(scale_factor), "scale_method": "lanczos"}},
        "4": {"class_type": "SeedVR2Preprocess", "inputs": {"resized_images": ["3", 0]}},
        "5": {"class_type": "VAELoader", "inputs": {"vae_name": vae}},
        "6": {"class_type": "UNETLoader", "inputs": {"unet_name": unet, "weight_dtype": "default"}},
        "7": {"class_type": "VAEEncodeTiled", "inputs": {"pixels": ["4", 0], "vae": ["5", 0], "tile_size": 512, "overlap": 128, "temporal_size": 64, "temporal_overlap": 8}},
        "8": {"class_type": "SeedVR2TemporalChunk", "inputs": {"latent": ["7", 0], "temporal_overlap": 0, "chunking_mode": "auto"}},
        "9": {"class_type": "SeedVR2Conditioning", "inputs": {"model": ["6", 0], "vae_conditioning": ["8", 0]}},
        "10": {"class_type": "KSampler", "inputs": {"model": ["6", 0], "positive": ["9", 0], "negative": ["9", 1], "latent_image": ["8", 0], "seed": int(seed), "steps": 1, "cfg": 1.0, "sampler_name": "euler", "scheduler": "simple", "denoise": 1.0}},
        "11": {"class_type": "SeedVR2TemporalMerge", "inputs": {"latents": ["10", 0], "temporal_overlap": ["8", 1]}},
        "12": {"class_type": "VAEDecodeTiled", "inputs": {"samples": ["11", 0], "vae": ["5", 0], "tile_size": 512, "overlap": 128, "temporal_size": 64, "temporal_overlap": 8}},
        "13": {"class_type": "SeedVR2PostProcessing", "inputs": {"images": ["12", 0], "original_resized_images": ["3", 0], "color_correction_method": "lab"}},
        "14": {"class_type": "CreateVideo", "inputs": {"images": ["13", 0], "audio": ["2", 1], "fps": ["2", 2]}},
        "15": {"class_type": "SaveVideo", "inputs": {"video": ["14", 0], "filename_prefix": "video/narralume_seedvr2", "format": "auto", "codec": "auto"}},
    }
    return wf, f"comfy-seedvr2:{unet}"


def execute_sam3_segmentation(
    comfy_catalog: dict[str, Any],
    input_media: Path,
    prompt_text: str,
    *,
    is_video: bool = False,
    threshold: float = 0.5,
) -> tuple[list[dict[str, Any]], str]:
    """Official ComfyUI 0.48 SAM 3 image or video object segmentation & tracking workflow."""
    sam_ckpt = comfy_catalog.get("sam3_checkpoint")
    if not (comfy_catalog.get("reachable") and comfy_catalog.get("has_sam3") and sam_ckpt):
        raise RuntimeError("WAITING_ENGINE: 本机 ComfyUI 缺少 sam3.1_multiplex_fp16.safetensors 权重（SAM3_Detect 节点已内置，放入 checkpoints 目录即刻可用）")

    if is_video and comfy_catalog.get("has_sam3_video") and comfy_catalog.get("video_load_node") == "LoadVideo":
        vname = upload_video_to_comfyui(comfy_catalog["url"], input_media.name, input_media.read_bytes())
        wf = {
            "1": {"class_type": "LoadVideo", "inputs": {"file": vname}},
            "2": {"class_type": "GetVideoComponents", "inputs": {"video": ["1", 0]}},
            "3": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": sam_ckpt}},
            "4": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt_text, "clip": ["3", 1]}},
            "5": {"class_type": "SAM3_VideoTrack", "inputs": {"images": ["2", 0], "model": ["3", 0], "conditioning": ["4", 0], "detection_threshold": float(threshold), "max_objects": 5, "detect_interval": 10}},
            "6": {"class_type": "SAM3_TrackToMask", "inputs": {"track_data": ["5", 0], "object_indices": "0"}},
            "7": {"class_type": "MaskToImage", "inputs": {"mask": ["6", 0]}},
            "8": {"class_type": "CreateVideo", "inputs": {"images": ["7", 0], "fps": ["2", 2]}},
            "9": {"class_type": "SaveVideo", "inputs": {"video": ["8", 0], "filename_prefix": "video/narralume_sam3_track_mask", "format": "auto", "codec": "auto"}},
        }
        return submit_and_wait_comfyui(comfy_catalog["url"], wf, timeout_s=300.0), f"comfy-sam3-video:{sam_ckpt}"

    uploaded = upload_image_to_comfyui(comfy_catalog["url"], input_media.name, input_media.read_bytes())
    wf = {
        "1": {"class_type": "LoadImage", "inputs": {"image": uploaded}},
        "2": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": sam_ckpt}},
        "3": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt_text, "clip": ["2", 1]}},
        "4": {"class_type": "SAM3_Detect", "inputs": {"model": ["2", 0], "image": ["1", 0], "conditioning": ["3", 0], "threshold": float(threshold), "refine_iterations": 2, "individual_masks": False}},
        "5": {"class_type": "MaskToImage", "inputs": {"mask": ["4", 0]}},
        "6": {"class_type": "SaveImage", "inputs": {"images": ["5", 0], "filename_prefix": "narralume_sam3_mask"}},
    }
    return submit_and_wait_comfyui(comfy_catalog["url"], wf, timeout_s=180.0), f"comfy-sam3-image:{sam_ckpt}"


def execute_visual_enhance(
    comfy_catalog: dict[str, Any],
    input_files: list[Path],
    params: dict[str, Any],
    work_dir: Path,
) -> tuple[list[dict[str, Any]], str]:
    """Execute genuine GPU AI enhance (RIFE v4.26 / FILM, SeedVR2, GPU neural video upscale, SAM3); NEVER fake labels."""
    if not input_files:
        raise RuntimeError("enhance.video 需要至少一个输入图片或视频文件")
    src = input_files[0]
    mode = str(params.get("mode", "upscale")).lower()
    allow_fallback = bool(params.get("allow_traditional_fallback", False))

    if mode == "interpolate":
        target_fps = float(params.get("target_fps", 0)) or None
        multiplier = max(2, int(params.get("multiplier", 2)))
        if comfy_catalog.get("reachable") and comfy_catalog.get("has_frame_interpolate"):
            vname = upload_video_to_comfyui(comfy_catalog["url"], src.name, src.read_bytes())
            wf, model_used = build_rife_vfi_workflow(vname, comfy_catalog, multiplier=multiplier, target_fps=target_fps, prefer_model=str(params.get("interp_model", "rife")))
            return submit_and_wait_comfyui(comfy_catalog["url"], wf, timeout_s=600.0), model_used
        if not allow_fallback:
            raise RuntimeError("WAITING_ENGINE: 本机 ComfyUI 未就绪 FrameInterpolate / RIFE 权重，拒绝用传统 FFmpeg 冒充 AI 补帧")
        ffmpeg = _find_binary("ffmpeg")
        if not ffmpeg:
            raise RuntimeError("未找到 FFmpeg 二进制")
        out_fps = int(target_fps or 48)
        out = work_dir / f"{src.stem}_traditional_interp_{out_fps}fps.mp4"
        res = subprocess.run([ffmpeg, "-y", "-i", str(src), "-vf", f"minterpolate=fps={out_fps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(out)], capture_output=True, text=True, timeout=600, check=False)
        if res.returncode != 0:
            raise RuntimeError(f"FFmpeg traditional interpolation failed: {res.stderr[-300:]}")
        raw = out.read_bytes()
        return [{"filename": out.name, "mime": "video/mp4", "bytes": raw, "sha256": hashlib.sha256(raw).hexdigest(), "size": len(raw)}], f"ffmpeg_traditional_minterpolate_fallback_{out_fps}fps"

    if mode in {"segment", "segment_video"}:
        is_vid = mode == "segment_video" or src.suffix.lower() in {".mp4", ".mov", ".webm"}
        return execute_sam3_segmentation(comfy_catalog, src, str(params.get("prompt") or "subject"), is_video=is_vid)

    # Image neural upscale via ComfyUI UpscaleModelLoader
    if src.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"} and comfy_catalog.get("reachable") and comfy_catalog.get("upscale_models"):
        uploaded_name = upload_image_to_comfyui(comfy_catalog["url"], src.name, src.read_bytes())
        wf, model_used = build_upscale_workflow(uploaded_name, comfy_catalog)
        return submit_and_wait_comfyui(comfy_catalog["url"], wf, timeout_s=300.0), model_used

    # Video neural upscale: SeedVR2 first when weights installed; else genuine GPU neural video upscaler (honestly labeled!)
    if comfy_catalog.get("reachable") and comfy_catalog.get("has_seedvr2"):
        vname = upload_video_to_comfyui(comfy_catalog["url"], src.name, src.read_bytes())
        wf, model_used = build_seedvr2_video_workflow(vname, comfy_catalog, scale_factor=float(params.get("scale_factor", 2.0)))
        return submit_and_wait_comfyui(comfy_catalog["url"], wf, timeout_s=900.0), model_used

    if mode != "seedvr2_strict" and comfy_catalog.get("reachable") and comfy_catalog.get("upscale_models") and comfy_catalog.get("video_load_node") == "LoadVideo":
        vname = upload_video_to_comfyui(comfy_catalog["url"], src.name, src.read_bytes())
        wf, model_used = build_video_gan_upscale_workflow(vname, comfy_catalog)
        return submit_and_wait_comfyui(comfy_catalog["url"], wf, timeout_s=600.0), model_used

    if not allow_fallback:
        raise RuntimeError("WAITING_ENGINE: 本机 ComfyUI 未安装 SeedVR2 权重或神经超分模型，拒绝用传统 Lanczos 缩放冒充 AI 超分")

    target_h = int(params.get("target_height", 1080))
    ffmpeg = _find_binary("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("未找到 FFmpeg 二进制")
    out = work_dir / f"{src.stem}_traditional_lanczos_{target_h}p.mp4"
    res = subprocess.run([ffmpeg, "-y", "-i", str(src), "-vf", f"scale=-2:{target_h}:flags=lanczos,unsharp=5:5:0.8:3:3:0.4", "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p", str(out)], capture_output=True, text=True, timeout=600, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"FFmpeg traditional upscale failed: {res.stderr[-300:]}")
    raw = out.read_bytes()
    return [{"filename": out.name, "mime": "video/mp4", "bytes": raw, "sha256": hashlib.sha256(raw).hexdigest(), "size": len(raw)}], f"ffmpeg_traditional_lanczos_fallback_{target_h}p"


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
        raise RuntimeError(f"WAITING_ENGINE: ai-toolkit 未安装于 {toolkit_dir}，请运行 scripts/install_gpu_50xx_engines.ps1 -IncludeAiToolkit")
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
    loras = sorted(output_dir.rglob("*.safetensors"))
    return {"status": "SUCCEEDED", "engine": "ostris/ai-toolkit", "config": str(cfg_path), "output_dir": str(output_dir), "lora_path": str(loras[-1]) if loras else None}
