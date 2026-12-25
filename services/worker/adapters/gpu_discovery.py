"""NVML + psutil hardware discovery, live GPU telemetry (VRAM/temp/power/tier) & strict pool isolation."""
from __future__ import annotations

import platform
import shutil
from typing import Any

import psutil


BLACKWELL_50_KEYWORDS = ("5080", "5070 ti", "5060 ti", "5090", "rtx 50")
AUX_CUDA_KEYWORDS = ("3050", "3060", "4060", "2060", "1660")
AUX_AMD_KEYWORDS = ("rx 6700", "rx6700", "rx 6600", "rx6600", "rx 6800", "rx 6900", "rx 7", "rx 9", "radeon rx", "radeon pro")


def _is_integrated_amd_gpu(desc: str) -> bool:
    """Return True for Ryzen integrated graphics (no discrete RX/Pro model number)."""
    low = (desc or "").strip().lower()
    if any(k in low for k in AUX_AMD_KEYWORDS) or " rx " in low or " pro " in low:
        return False
    return "radeon(tm) graphics" in low or "radeon graphics" in low or "graphics" in low


def gpu_benchmark_weight(gpu_name: str, pool: str) -> float:
    """Estimate relative throughput weight for tier-aware multi-GPU scheduling."""
    low = (gpu_name or "").lower()
    if "5090" in low:
        return 1.8
    if "5080" in low:
        return 1.35
    if "5070 ti" in low:
        return 1.0
    if "5060 ti" in low:
        return 0.78
    if "6700" in low:
        return 0.70
    if "6600" in low or "radeon" in low:
        return 0.60
    if "3050" in low:
        return 0.45
    return 1.0 if pool == "video" else (0.65 if pool == "aux_amd" else (0.5 if pool == "aux_cuda" else 0.15))


def classify_gpu_pool(gpu_name: str, vram_bytes: int) -> dict[str, Any]:
    """Classify detected GPU into strict hardware isolation pool (6x16GB RTX 50xx vs RTX 3050 8GB)."""
    low = gpu_name.lower()
    vram_gb = round(vram_bytes / (1024**3), 2)
    if any(k in low for k in BLACKWELL_50_KEYWORDS) and vram_gb >= 15.0:
        return {
            "pool": "video",
            "role": "RTX 50-series 16GB Primary Video & Heavy Visual Pool",
            "task_queue": "narralume-video-50xx",
            "benchmark_weight": gpu_benchmark_weight(gpu_name, "video"),
            "allow_tasks": [
                "video.generate",
                "video.extend",
                "video.retake",
                "image.generate",
                "image.edit",
                "image.keyframe",
                "enhance.video",
                "lora.train",
                "media.ingest",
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
            "benchmark_weight": gpu_benchmark_weight(gpu_name, "aux_cuda"),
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
                "media.ingest",
                "render.final",
                "embedding.light",
                "quality.technical",
            ],
            "deny_tasks": ["video.generate", "video.extend", "video.retake", "video.condition"],
            "acceleration": {"arch": "cuda_aux_8gb", "engines": ["qwen3-tts", "moss-tts", "ace-step-1.5", "faster-whisper", "paddleocr", "pyscenedetect", "adefossez-demucs", "python-audio-separator", "deepfilternet"]},
            "engines": ["aux_audio", "aux_asr_ocr", "ffmpeg"],
        }
    if any(k in low for k in AUX_AMD_KEYWORDS) or ("amd" in low and "radeon" in low and not _is_integrated_amd_gpu(gpu_name) and vram_gb >= 4.0):
        return {
            "pool": "aux_amd",
            "role": "AMD RX 6700/6600 Aux Pool (AMF Hardware Encode & Vulkan RIFE/Upscayl)",
            "task_queue": "narralume-aux-3050",
            "benchmark_weight": gpu_benchmark_weight(gpu_name, "aux_amd"),
            "allow_tasks": [
                "render.final",
                "media.proxy",
                "enhance.video",
                "color.grade",
                "media.ingest",
                "quality.technical",
                "ocr.extract",
                "llm.light",
                "embedding.light",
            ],
            "deny_tasks": ["video.generate", "video.extend", "video.retake", "video.condition"],
            "acceleration": {"arch": "amd_vulkan_amf", "encoders": ["h264_amf", "hevc_amf"], "vulkan_tools": ["upscayl-bin", "rife-ncnn-vulkan"]},
            "engines": ["ffmpeg_amf", "vulkan_enhance"],
        }
    return {
        "pool": "cpu",
        "role": "CPU Control / Trend / Proxy / Deterministic QC Pool",
        "task_queue": "narralume-cpu-control",
        "benchmark_weight": 0.15,
        "allow_tasks": ["trend.collect", "trend.normalize", "trend.rank", "media.ingest", "media.proxy", "scene.detect", "render.final", "quality.technical"],
        "deny_tasks": ["video.generate", "video.extend", "video.retake", "video.condition"],
        "acceleration": {"arch": "cpu_only"},
        "engines": ["ffmpeg", "pyscenedetect"],
    }


def probe_live_gpu_telemetry() -> dict[str, Any]:
    """Sample real-time NVML GPU telemetry (VRAM used/free, utilization, temperature, power draw) + RAM/CPU."""
    vm = psutil.virtual_memory()
    metrics: dict[str, Any] = {
        "cpu_util_pct": round(float(psutil.cpu_percent(interval=None)), 1),
        "ram_total_bytes": int(vm.total),
        "ram_free_bytes": int(vm.available),
        "ram_used_pct": round(float(vm.percent), 1),
        "vram_total_bytes": None,
        "vram_used_bytes": None,
        "vram_free_bytes": None,
        "gpu_util_pct": None,
        "temp_celsius": None,
        "power_watts": None,
        "power_limit_watts": None,
        "nvml_telemetry_live": False,
    }
    try:
        import pynvml  # type: ignore

        pynvml.nvmlInit()
        try:
            if pynvml.nvmlDeviceGetCount() > 0:
                h = pynvml.nvmlDeviceGetHandleByIndex(0)
                mem = pynvml.nvmlDeviceGetMemoryInfo(h)
                metrics["vram_total_bytes"] = int(mem.total)
                metrics["vram_used_bytes"] = int(mem.used)
                metrics["vram_free_bytes"] = int(mem.free)
                try:
                    util = pynvml.nvmlDeviceGetUtilizationRates(h)
                    metrics["gpu_util_pct"] = int(util.gpu)
                except Exception:
                    pass
                try:
                    t_c = int(pynvml.nvmlDeviceGetTemperature(h, pynvml.NVML_TEMPERATURE_GPU))
                    metrics["temp_celsius"] = t_c
                    metrics["gpu_temp_c"] = t_c
                except Exception:
                    pass
                try:
                    metrics["power_watts"] = round(float(pynvml.nvmlDeviceGetPowerUsage(h)) / 1000.0, 1)
                    metrics["power_limit_watts"] = round(float(pynvml.nvmlDeviceGetPowerManagementLimit(h)) / 1000.0, 1)
                except Exception:
                    pass
                metrics["nvml_telemetry_live"] = True
        finally:
            pynvml.nvmlShutdown()
    except Exception:
        pass
    return metrics


def probe_local_hardware() -> dict[str, Any]:
    """Probe real local GPU via NVML (`pynvml`) and system RAM/Disk via `psutil`."""
    vm = psutil.virtual_memory()
    disk = shutil.disk_usage(".")
    base: dict[str, Any] = {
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
            if pynvml.nvmlDeviceGetCount() > 0:
                h = pynvml.nvmlDeviceGetHandleByIndex(0)
                name = pynvml.nvmlDeviceGetName(h)
                uuid_val = pynvml.nvmlDeviceGetUUID(h)
                mem = pynvml.nvmlDeviceGetMemoryInfo(h)
                drv = pynvml.nvmlSystemGetDriverVersion()
                base.update({
                    "gpu_uuid": uuid_val.decode() if isinstance(uuid_val, bytes) else str(uuid_val),
                    "gpu_name": name.decode() if isinstance(name, bytes) else str(name),
                    "vram_bytes": int(mem.total),
                    "vram_free_bytes": int(mem.free),
                    "driver": drv.decode() if isinstance(drv, bytes) else str(drv),
                    "nvml_available": True,
                })
        finally:
            pynvml.nvmlShutdown()
    except Exception:
        pass

    if not base["nvml_available"]:
        amd_info = _probe_windows_amd_gpu()
        if amd_info:
            base.update(amd_info)

    profile = classify_gpu_pool(base["gpu_name"], base["vram_bytes"])
    return {**base, **profile, "local_engines": profile["engines"], "telemetry": probe_live_gpu_telemetry()}


def _probe_windows_amd_gpu() -> dict[str, Any] | None:
    """Zero-popup Windows registry probe for discrete AMD GPUs (64-bit qwMemorySize avoids 4GB WMI overflow)."""
    if platform.system().lower() != "windows":
        return None
    try:
        import winreg  # type: ignore

        cls_key = r"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}"
        best: dict[str, Any] | None = None
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, cls_key) as root:
            for idx in range(32):
                try:
                    sub_name = winreg.EnumKey(root, idx)
                except OSError:
                    break
                if not sub_name.isdigit():
                    continue
                try:
                    with winreg.OpenKey(root, sub_name) as sk:
                        desc, _ = winreg.QueryValueEx(sk, "DriverDesc")
                        low = str(desc or "").lower()
                        if not ("amd" in low or "radeon" in low) or _is_integrated_amd_gpu(str(desc or "")):
                            continue
                        vram = 0
                        for val_name in ("HardwareInformation.qwMemorySize", "HardwareInformation.MemorySize"):
                            try:
                                raw_v, _ = winreg.QueryValueEx(sk, val_name)
                                if isinstance(raw_v, int) and raw_v > vram:
                                    vram = int(raw_v)
                                elif isinstance(raw_v, (bytes, bytearray)) and len(raw_v) >= 4:
                                    vram = max(vram, int.from_bytes(raw_v[:8], "little"))
                            except OSError:
                                continue
                        try:
                            drv, _ = winreg.QueryValueEx(sk, "DriverVersion")
                        except OSError:
                            drv = "amd-win"
                        cand = {"gpu_uuid": f"AMD-{platform.node()}-{sub_name}", "gpu_name": str(desc), "vram_bytes": vram, "driver": str(drv)}
                        if best is None or cand["vram_bytes"] > best["vram_bytes"]:
                            best = cand
                except OSError:
                    continue
        return best
    except Exception:
        return None
