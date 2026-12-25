"""Objective video perceptual quality adapter backed by FFmpeg native libvmaf (zero hand-written metrics)."""
from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any

from adapters.media_engine import find_ffmpeg_binary, probe_media
from adapters.route_admission import REPO_ROOT


def locate_ffmpeg_with_vmaf() -> str | None:
    """Prefer bundled Shotcut FFmpeg (ships with libvmaf + VMAF models), then PATH fallback."""
    for cand in (
        REPO_ROOT / "runtime" / "shotcut" / "Shotcut" / "ffmpeg.exe",
        REPO_ROOT / "runtime" / "shotcut" / "Shotcut" / "ffmpeg",
    ):
        if cand.is_file():
            return str(cand)
    return find_ffmpeg_binary("ffmpeg")


def locate_vmaf_model(is_4k: bool = False, model_name: str | None = None) -> Path | None:
    """Locate bundled VMAF model JSON under Shotcut share/vmaf."""
    vmaf_dir = REPO_ROOT / "runtime" / "shotcut" / "Shotcut" / "share" / "vmaf"
    if not vmaf_dir.is_dir():
        return None
    wanted = model_name or ("vmaf_4k_v0.6.1.json" if is_4k else "vmaf_v0.6.1.json")
    cand = vmaf_dir / wanted
    if cand.is_file():
        return cand
    fallback = vmaf_dir / "vmaf_v0.6.1.json"
    return fallback if fallback.is_file() else None


def compute_vmaf(
    distorted_path: Path | str,
    reference_path: Path | str,
    *,
    model_name: str | None = None,
    timeout_s: int = 180,
) -> dict[str, Any]:
    """Compute real objective VMAF perceptual quality score via FFmpeg libvmaf."""
    dist, ref = Path(distorted_path), Path(reference_path)
    if not dist.is_file() or not ref.is_file():
        return {"ok": False, "tool": "ffmpeg_libvmaf", "error": "待评片或参考片文件不存在"}
    ffmpeg = locate_ffmpeg_with_vmaf()
    if not ffmpeg:
        return {"ok": False, "tool": "ffmpeg_libvmaf", "error": "未找到支持 libvmaf 的 ffmpeg 二进制"}

    ref_info = probe_media(ref).get("video") or {}
    ref_w, ref_h = int(ref_info.get("width") or 0), int(ref_info.get("height") or 0)
    is_4k = max(ref_w, ref_h) >= 3840
    model_file = locate_vmaf_model(is_4k=is_4k, model_name=model_name)

    with tempfile.TemporaryDirectory(prefix="narralume-vmaf-") as tmp:
        tmp_dir = Path(tmp)
        log_name = "vmaf.json"
        if model_file is not None:
            local_model = tmp_dir / model_file.name
            shutil.copy2(model_file, local_model)
            model_arg = f"model=path={local_model.name}:"
            used_model = model_file.name
        else:
            model_arg = ""
            used_model = "builtin_default"

        scale_chain = f"scale={ref_w}:{ref_h}:flags=bicubic," if (ref_w > 0 and ref_h > 0) else ""
        graph = (
            f"[0:v]{scale_chain}setpts=PTS-STARTPTS[dist];"
            f"[1:v]setpts=PTS-STARTPTS[ref];"
            f"[dist][ref]libvmaf={model_arg}log_fmt=json:log_path={log_name}"
        )
        proc = subprocess.run(
            [ffmpeg, "-v", "error", "-i", str(dist), "-i", str(ref), "-lavfi", graph, "-f", "null", "-"],
            cwd=str(tmp_dir),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
            timeout=timeout_s,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        report_path = tmp_dir / log_name
        if proc.returncode != 0 or not report_path.is_file():
            return {
                "ok": False,
                "tool": "ffmpeg_libvmaf",
                "model": used_model,
                "error": (proc.stderr or proc.stdout).strip()[-400:] or f"ffmpeg exit {proc.returncode}",
            }
        data = json.loads(report_path.read_text(encoding="utf-8"))
        vmaf_stats = (data.get("pooled_metrics") or {}).get("vmaf") or {}
        mean_score = round(float(vmaf_stats.get("mean") or 0.0), 4)
        return {
            "ok": True,
            "tool": "ffmpeg_libvmaf",
            "model": used_model,
            "score": mean_score,
            "mean": mean_score,
            "min": round(float(vmaf_stats.get("min") or 0.0), 4),
            "max": round(float(vmaf_stats.get("max") or 0.0), 4),
            "harmonic_mean": round(float(vmaf_stats.get("harmonic_mean") or 0.0), 4),
            "frames": len(data.get("frames") or []),
        }
