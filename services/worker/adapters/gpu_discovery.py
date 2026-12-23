"""用 NVML、llama.cpp 和 psutil 读本机硬件，按配置归类。"""
from __future__ import annotations

import json
import platform
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

import psutil
import pynvml


def config_path(name: str) -> Path:
    root = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[3]))
    return root / "config" / name


def classify_gpu_pool(gpu_name: str, vram_bytes: int) -> dict[str, Any]:
    """按 config/device_pools.json 的规则归类，第一个符合的生效。"""
    vram_gb = vram_bytes / (1024**3)
    rules = json.loads(config_path("device_pools.json").read_text(encoding="utf-8"))["rules"]
    return next(r["profile"] for r in rules if re.search(r["name_pattern"], gpu_name, re.IGNORECASE) and vram_gb >= r["min_vram_gb"])


def _vulkan_cards() -> list[dict[str, Any]]:
    """llama.cpp 自带的命令，任何牌子的显卡都列得出来，编号和别的 Vulkan 程序一致。核显也在里面，归类时按名字挑。"""
    program = shutil.which("llama-server")
    said = subprocess.run([program, "--list-devices"], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60, check=False).stdout if program else ""
    return [{"index": int(i), "name": name, "vram_bytes": int(mib) * 2**20} for i, name, mib in re.findall(r"Vulkan(\d+): (.+) \((\d+) MiB", said)]


def vitals() -> dict[str, Any]:
    """这台电脑这会儿怎么样：显卡的温度、功耗、显存只有英伟达的读得到，读不到的就不报。"""
    out: dict[str, Any] = {"cpu": psutil.cpu_percent(), "ram": psutil.virtual_memory().percent, "disk_free": shutil.disk_usage(".").free}
    try:
        pynvml.nvmlInit()
        try:
            card = pynvml.nvmlDeviceGetHandleByIndex(0)
            memory = pynvml.nvmlDeviceGetMemoryInfo(card)
            out |= {"vram": round(100 * memory.used / memory.total, 1), "gpu": pynvml.nvmlDeviceGetUtilizationRates(card).gpu, "heat": pynvml.nvmlDeviceGetTemperature(card, pynvml.NVML_TEMPERATURE_GPU), "heat_limit": pynvml.nvmlDeviceGetTemperatureThreshold(card, pynvml.NVML_TEMPERATURE_THRESHOLD_SLOWDOWN)}
            out["watts"] = round(pynvml.nvmlDeviceGetPowerUsage(card) / 1000)
        finally:
            pynvml.nvmlShutdown()
    except pynvml.NVMLError:  # 没有英伟达卡，或这张卡不报某一项
        pass
    return out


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

    cards = _vulkan_cards()
    if base["nvml_available"]:
        card = next((c for c in cards if c["name"] == base["gpu_name"]), None)
    elif card := max((c for c in cards if classify_gpu_pool(c["name"], c["vram_bytes"])["pool"] != "cpu"), key=lambda c: c["vram_bytes"], default=None):
        base |= {"gpu_uuid": f"{platform.node()}-Vulkan{card['index']}", "gpu_name": card["name"], "vram_bytes": card["vram_bytes"]}
    base["vulkan_index"] = card["index"] if card else 0

    profile = classify_gpu_pool(base["gpu_name"], base["vram_bytes"])
    return {**base, **profile, "local_engines": profile["engines"]}
