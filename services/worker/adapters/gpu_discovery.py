"""用 NVML 和 psutil 读本机硬件，按配置归类。"""
from __future__ import annotations

import json
import platform
import re
import shutil
import sys
from pathlib import Path
from typing import Any

import psutil


def config_path(name: str) -> Path:
    root = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[3]))
    return root / "config" / name


def classify_gpu_pool(gpu_name: str, vram_bytes: int) -> dict[str, Any]:
    """按 config/device_pools.json 的规则归类，第一个符合的生效。"""
    vram_gb = vram_bytes / (1024**3)
    rules = json.loads(config_path("device_pools.json").read_text(encoding="utf-8"))["rules"]
    return next(r["profile"] for r in rules if re.search(r["name_pattern"], gpu_name, re.IGNORECASE) and vram_gb >= r["min_vram_gb"])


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
