"""NVML + psutil hardware discovery & strict 6x16GB RTX 50-series vs RTX 3050 8GB isolation."""
from __future__ import annotations

import platform
import shutil
from typing import Any

import psutil


BLACKWELL_50_KEYWORDS = ("5080", "5070 ti", "5060 ti", "5090", "rtx 50")
AUX_CUDA_KEYWORDS = ("3050", "3060", "4060", "2060", "1660")


def classify_gpu_pool(gpu_name: str, vram_bytes: int) -> dict[str, Any]:
    """Classify detected GPU into strict hardware isolation pool.

    - 6x16GB RTX 50-series (5080 / 5070 Ti / 5060 Ti): `video` pool only.
      Enables Blackwell NVFP4/W6A8/FP8 + LightX2V + KJNodes `sageattn_qk_int8_pv_fp16_cuda`.
      Strictly refuses ASR/OCR/Agent/audio/proxy chores.
    - RTX 3050 8GB: `aux_cuda` pool only.
      Dedicated to Qwen3-TTS / MOSS-TTS / ACE-Step 1.5 / WhisperX / PaddleOCR / PySceneDetect /
      adefossez-demucs / python-audio-separator / DeepFilterNet / proxy transcoding.
      Strictly refuses ALL video generation tasks.
    """
    low = gpu_name.lower()
    vram_gb = round(vram_bytes / (1024**3), 2)
    if any(k in low for k in BLACKWELL_50_KEYWORDS) and vram_gb >= 15.0:
        return {
            "pool": "video",
            "role": "RTX 50-series 16GB Primary Video & Heavy Visual Pool",
            "task_queue": "narralume-video-50xx",
            "allow_tasks": [
                "video.generate",
                "video.extend",
                "video.retake",
                "image.generate",
                "image.keyframe",
                "enhance.video",
            ],
            "deny_tasks": ["asr.*", "ocr.*", "audio.*", "agent.*", "trend.*", "media.proxy", "render.final"],
            "acceleration": {
                "arch": "sm_120_blackwell",
                "precision": ["NVFP4", "W6A8", "FP8"],
                "distillation": ["LightX2V", "FastH3"],
                "sage_attention_mode": "kjnodes_patch_sageattn_qk_int8_pv_fp16_cuda",
                "forbid_global_cli_flag": "--use-sage-attention",
                "forbid_bare_pip_install": "sageattention",
            },
            "engines": ["comfyui", "wangp", "seedvr2"],
        }
    if any(k in low for k in AUX_CUDA_KEYWORDS) or (gpu_name and "nvidia" in low and "no nvidia" not in low and vram_gb > 0 and vram_gb < 15.0):
        return {
            "pool": "aux_cuda",
            "role": "RTX 3050 8GB Lightweight Aux Pool (NO VIDEO GENERATION)",
            "task_queue": "narralume-aux-3050",
            "allow_tasks": [
                "asr.transcribe",
                "asr.diarize",
                "ocr.extract",
                "scene.detect",
                "audio.tts",
                "audio.music",
                "audio.sfx",
                "audio.lip",
                "audio.mix",
                "media.proxy",
                "render.final",
                "embedding.light",
                "quality.technical",
            ],
            "deny_tasks": ["video.generate", "video.extend", "video.retake"],
            "acceleration": {"arch": "cuda_aux_8gb", "engines": ["qwen3-tts", "moss-tts", "ace-step-1.5", "faster-whisper", "paddleocr", "pyscenedetect", "adefossez-demucs", "python-audio-separator", "deepfilternet"]},
            "engines": ["aux_audio", "aux_asr_ocr", "ffmpeg"],
        }
    return {
        "pool": "cpu",
        "role": "CPU Control / Trend / Proxy / Deterministic QC Pool",
        "task_queue": "narralume-cpu-control",
        "allow_tasks": ["trend.collect", "trend.normalize", "trend.rank", "media.ingest", "media.proxy", "scene.detect", "render.final", "quality.technical"],
        "deny_tasks": ["video.generate", "video.extend", "video.retake"],
        "acceleration": {"arch": "cpu_only"},
        "engines": ["ffmpeg", "pyscenedetect"],
    }


def probe_local_hardware() -> dict[str, Any]:
    """Probe real local GPU via NVML (`pynvml`) and system RAM/Disk via `psutil`."""
    vm = psutil.virtual_memory()
    disk = shutil.disk_usage(".")
    base = {
        "hostname": platform.node(),
        "os": platform.platform(),
        "cpu_count": psutil.cpu_count(logical=True) or 1,
        "ram_bytes": int(vm.total),
        "ram_free_bytes": int(vm.available),
        "disk_free_bytes": int(disk.free),
        "gpu_uuid": f"CPU-{platform.node()}",
        "gpu_name": "CPU (No NVIDIA GPU detected)",
        "vram_bytes": 0,
        "driver": "none",
        "nvml_available": False,
    }
    try:
        import pynvml  # type: ignore

        pynvml.nvmlInit()
        try:
            count = pynvml.nvmlDeviceGetCount()
            if count > 0:
                h = pynvml.nvmlDeviceGetHandleByIndex(0)
                name = pynvml.nvmlDeviceGetName(h)
                uuid_val = pynvml.nvmlDeviceGetUUID(h)
                mem = pynvml.nvmlDeviceGetMemoryInfo(h)
                drv = pynvml.nvmlSystemGetDriverVersion()
                base.update(
                    {
                        "gpu_uuid": uuid_val.decode() if isinstance(uuid_val, bytes) else str(uuid_val),
                        "gpu_name": name.decode() if isinstance(name, bytes) else str(name),
                        "vram_bytes": int(mem.total),
                        "vram_free_bytes": int(mem.free),
                        "driver": drv.decode() if isinstance(drv, bytes) else str(drv),
                        "nvml_available": True,
                    }
                )
        finally:
            pynvml.nvmlShutdown()
    except Exception:
        pass

    profile = classify_gpu_pool(base["gpu_name"], base["vram_bytes"])
    return {**base, **profile, "local_engines": profile["engines"]}
