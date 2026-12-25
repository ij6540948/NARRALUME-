"""用 NVML、LibreHardwareMonitor、llama.cpp 和 psutil 读本机硬件与遥测，按配置归类。"""
from __future__ import annotations

import json
import logging
import os
import platform
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

import httpx
import psutil

log = logging.getLogger("narralume.gpu_discovery")
_IO_STATE: dict[str, Any] = {}


def config_path(name: str) -> Path:
    root = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[3]))
    return root / "config" / name


def classify_gpu_pool(gpu_name: str, vram_bytes: int) -> dict[str, Any]:
    """按 config/device_pools.json 的规则归类，第一个符合的生效。"""
    vram_gb = vram_bytes / (1024**3)
    rules = json.loads(config_path("device_pools.json").read_text(encoding="utf-8"))["rules"]
    return next(r["profile"] for r in rules if re.search(r["name_pattern"], gpu_name, re.IGNORECASE) and vram_gb >= r["min_vram_gb"])


def _vulkan_cards() -> list[dict[str, Any]]:
    """llama.cpp 自带的命令，任何牌子的显卡都列得出来，编号和别的 Vulkan 程序一致。"""
    program = shutil.which("llama-server")
    said = subprocess.run([program, "--list-devices"], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60, check=False).stdout if program else ""
    return [{"index": int(i), "name": name, "vram_bytes": int(mib) * 2**20} for i, name, mib in re.findall(r"Vulkan(\d+): (.+) \((\d+) MiB", said)]


def probe_amd_backend(cards: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """Probe Windows AMD backend readiness (Vulkan/CPU/media tools; never default ROCm, never fabricated)."""
    found_cards = _vulkan_cards() if cards is None else cards
    vulkan_ok = any(re.search(r"radeon.*(rx|pro)", str(c.get("name") or ""), re.IGNORECASE) for c in found_cards)
    tools = [t for t in ("llama-server", "sd-cli", "ffmpeg") if shutil.which(t)]
    verified = vulkan_ok and bool(tools)
    return {"vulkan_detected": vulkan_ok, "backend_verified": verified, "windows_backend": "vulkan_or_cpu", "rocm_default": False, "checked_tools": tools, "reason": "" if verified else "未检测到可用的 Windows Vulkan/AMD 后端工具链，默认保持关闭"}


def _parse_lhm_float(raw: Any) -> float | None:
    m = re.search(r"-?\d+(?:\.\d+)?", raw) if isinstance(raw, str) else None
    return float(m.group(0)) if m else None


def _extract_amd_from_lhm(node: dict[str, Any], in_amd_gpu: bool = False) -> dict[str, float]:
    """Traverse LibreHardwareMonitor JSON tree to extract AMD GPU temperature and power."""
    text = str(node.get("Text") or "")
    is_amd = in_amd_gpu or bool(re.search(r"(amd|radeon)", text, re.IGNORECASE))
    found: dict[str, float] = {}
    if is_amd and "Value" in node and (val := _parse_lhm_float(node.get("Value"))) is not None:
        low, val_low = text.lower(), str(node.get("Value")).lower()
        if "gpu core" in low and "°c" in val_low and "heat" not in found:
            found["heat"] = round(val, 1)
        elif ("gpu package" in low or "gpu power" in low) and "w" in val_low and "watts" not in found:
            found["watts"] = round(val, 1)
    for child in node.get("Children") or []:
        if isinstance(child, dict):
            for k, v in _extract_amd_from_lhm(child, is_amd).items():
                found.setdefault(k, v)
    return found


def query_amd_lhm_telemetry(lhm_url: str | None = None) -> dict[str, Any]:
    """Query local LibreHardwareMonitor HTTP JSON for AMD GPU temp & watts without fabricating data."""
    url = lhm_url or os.getenv("NARRALUME_LHM_URL") or "http://127.0.0.1:8085/data.json"
    try:
        resp = httpx.get(url, timeout=1.0, trust_env=False)
        resp.raise_for_status()
        parsed = _extract_amd_from_lhm(resp.json())
        return {**parsed, "amd_telemetry": "librehardwaremonitor"} if parsed else {"amd_telemetry": "unavailable"}
    except (httpx.HTTPError, ValueError) as exc:
        log.debug("LibreHardwareMonitor unavailable at %s: %s", url, exc)
        return {"amd_telemetry": "unavailable"}


def _query_amd_rocm_smi() -> dict[str, Any]:
    """Read AMD GPU temp/power/util via official rocm-smi --json when installed."""
    if not (exe := shutil.which("rocm-smi")):
        return {}
    try:
        res = subprocess.run([exe, "--showtemp", "--showpower", "--showuse", "--showmemuse", "--json"], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=5, check=False)
        data = json.loads(res.stdout) if res.returncode == 0 and res.stdout.strip().startswith("{") else {}
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        log.debug("rocm-smi telemetry failed: %s", exc)
        return {}
    out: dict[str, Any] = {}
    for card in (v for v in data.values() if isinstance(v, dict)):
        for k, v in card.items():
            kl, num = k.lower(), _parse_lhm_float(str(v))
            if num is None:
                continue
            for pat, target in (("temp", "heat"), ("power", "watts"), ("gpu use", "gpu"), ("gpu memory", "vram")):
                if pat in kl and target not in out:
                    out[target] = round(num, 1)
        if out:
            return {**out, "amd_telemetry": "rocm-smi"}
    return {}


def _query_amd_windows_wmi() -> dict[str, Any]:
    """Fallback Windows CIM/WMI probe for 3D GPU engine util & ACPI thermal zone (never mislabels ACPI as GPU diode)."""
    if platform.system() != "Windows" or not (ps := shutil.which("powershell") or shutil.which("pwsh")):
        return {}
    cmd = "$o=@{};$g=Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -ErrorAction SilentlyContinue|Where-Object{$_.Name -like '*engtype_3D*'};if($g){$o.gpu=[math]::Round([math]::Min(100,[math]::Max(0,($g|Measure-Object UtilizationPercentage -Sum).Sum)),1)};$t=Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction SilentlyContinue|Select-Object -First 1;if($t -and $t.CurrentTemperature){$o.temp_k=[double]$t.CurrentTemperature};$o|ConvertTo-Json -Compress"
    try:
        res = subprocess.run([ps, "-NoProfile", "-NonInteractive", "-Command", cmd], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=5, check=False)
        raw = json.loads(res.stdout) if res.returncode == 0 and res.stdout.strip().startswith("{") else {}
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        log.debug("Windows WMI/CIM AMD telemetry unavailable: %s", exc)
        return {}
    out: dict[str, Any] = {}
    if isinstance(raw.get("gpu"), (int, float)) and float(raw["gpu"]) >= 0.0:
        out["gpu"] = round(min(100.0, max(0.0, float(raw["gpu"]))), 1)
    if isinstance(raw.get("temp_k"), (int, float)) and 0.0 < (c := (float(raw["temp_k"]) / 10.0) - 273.15) < 130.0:
        out["acpi_temp_c"] = round(c, 1)
    return {**out, "amd_telemetry": "windows_wmi"} if out else {}


def query_amd_telemetry(lhm_url: str | None = None) -> dict[str, Any]:
    """Multi-source Windows AMD telemetry (rocm-smi -> LibreHardwareMonitor -> Windows WMI/CIM); returns honest None when unavailable."""
    for probe in (_query_amd_rocm_smi, lambda: query_amd_lhm_telemetry(lhm_url), _query_amd_windows_wmi):
        got = probe()
        if got and got.get("amd_telemetry") not in (None, "unavailable"):
            return {"heat": None, "watts": None, **got}
    return {"heat": None, "watts": None, "amd_telemetry": "unavailable"}


def _sample_io_rates() -> dict[str, float]:
    now = time.monotonic()
    net = psutil.net_io_counters()
    disk = psutil.disk_io_counters()
    prev_t = _IO_STATE.get("ts")
    rates = {"net_mbps": 0.0, "disk_io_mbps": 0.0}
    if prev_t is not None and now > prev_t:
        dt = now - prev_t
        if net is not None and _IO_STATE.get("net_bytes") is not None:
            delta_net = max(0, (net.bytes_sent + net.bytes_recv) - _IO_STATE["net_bytes"])
            rates["net_mbps"] = round((delta_net * 8.0) / (dt * 1_000_000.0), 2)
        if disk is not None and _IO_STATE.get("disk_bytes") is not None:
            delta_disk = max(0, (disk.read_bytes + disk.write_bytes) - _IO_STATE["disk_bytes"])
            rates["disk_io_mbps"] = round(delta_disk / (dt * 1_000_000.0), 2)
    _IO_STATE["ts"] = now
    if net is not None:
        _IO_STATE["net_bytes"] = net.bytes_sent + net.bytes_recv
    if disk is not None:
        _IO_STATE["disk_bytes"] = disk.read_bytes + disk.write_bytes
    return rates


def vitals(engines_dir: Path | None = None, lhm_url: str | None = None) -> dict[str, Any]:
    """实时健康指标：CPU/RAM、工作目录与引擎目录磁盘余量、网卡/磁盘 I/O、NVML 或 AMD LHM 温控功耗。"""
    target_engines = engines_dir or (Path(os.environ["NARRALUME_ENGINES_DIR"]) if os.getenv("NARRALUME_ENGINES_DIR") else Path.cwd())
    disk_path = target_engines if target_engines.exists() else Path.cwd()
    out: dict[str, Any] = {
        "cpu": psutil.cpu_percent(),
        "ram": psutil.virtual_memory().percent,
        "disk_free": psutil.disk_usage(str(Path.cwd())).free,
        "engines_disk_free": psutil.disk_usage(str(disk_path)).free,
        **_sample_io_rates(),
    }
    nvml_ok = False
    try:
        import pynvml

        pynvml.nvmlInit()
        try:
            card = pynvml.nvmlDeviceGetHandleByIndex(0)
            memory = pynvml.nvmlDeviceGetMemoryInfo(card)
            out |= {
                "vram": round(100 * memory.used / memory.total, 1),
                "gpu": pynvml.nvmlDeviceGetUtilizationRates(card).gpu,
                "heat": pynvml.nvmlDeviceGetTemperature(card, pynvml.NVML_TEMPERATURE_GPU),
                "heat_limit": pynvml.nvmlDeviceGetTemperatureThreshold(card, pynvml.NVML_TEMPERATURE_THRESHOLD_SLOWDOWN),
                "watts": round(pynvml.nvmlDeviceGetPowerUsage(card) / 1000),
            }
            nvml_ok = True
        finally:
            pynvml.nvmlShutdown()
    except (ImportError, OSError, RuntimeError) as exc:
        log.debug("NVML vitals skipped: %s", exc)
    except Exception as exc:
        if "NVML" not in type(exc).__name__:
            raise
        log.debug("NVML vitals skipped: %s", exc)
    if not nvml_ok and any("radeon" in c["name"].lower() for c in _vulkan_cards()):
        out |= query_amd_telemetry(lhm_url)
    return out


def probe_local_hardware() -> dict[str, Any]:
    """Probe real local GPU via NVML (`pynvml`) / Vulkan (`llama-server`) and RAM/Disk via `psutil`."""
    vm = psutil.virtual_memory()
    engines_env = os.getenv("NARRALUME_ENGINES_DIR")
    disk_target = Path(engines_env) if engines_env and Path(engines_env).exists() else Path.cwd()
    disk = psutil.disk_usage(str(disk_target))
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
        import pynvml

        pynvml.nvmlInit()
        try:
            if pynvml.nvmlDeviceGetCount() > 0:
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
    except (ImportError, OSError, RuntimeError) as exc:
        log.debug("NVML hardware probe unavailable: %s", exc)
    except Exception as exc:
        if "NVML" not in type(exc).__name__:
            raise
        log.debug("NVML hardware probe unavailable: %s", exc)

    cards = _vulkan_cards()
    if base["nvml_available"]:
        card = next((c for c in cards if c["name"] == base["gpu_name"]), None)
    elif card := max((c for c in cards if classify_gpu_pool(c["name"], c["vram_bytes"])["pool"] != "cpu"), key=lambda c: c["vram_bytes"], default=None):
        base |= {"gpu_uuid": f"{platform.node()}-Vulkan{card['index']}", "gpu_name": card["name"], "vram_bytes": card["vram_bytes"]}
    base["vulkan_index"] = card["index"] if card else 0

    profile = classify_gpu_pool(base["gpu_name"], base["vram_bytes"])
    extra_amd: dict[str, Any] = {}
    if profile["pool"] == "aux_amd":
        amd_probe = probe_amd_backend(cards)
        opt_in = bool(profile.get("opt_in_enabled", False)) or os.getenv("NARRALUME_ENABLE_AMD_NODE") == "1"
        extra_amd = {
            "amd_probe": amd_probe,
            "amd_opt_in_enabled": opt_in,
            "amd_admitted": bool(opt_in and amd_probe["backend_verified"]),
        }
    return {**base, **profile, **extra_amd, "local_engines": profile["engines"]}
