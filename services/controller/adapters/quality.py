"""Objective video perceptual quality (FFmpeg libvmaf) & EBU R128 loudness (FFmpeg ebur128) adapter (zero hand-written metrics)."""
from __future__ import annotations

import hashlib
import json
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any

from adapters.media_engine import find_ffmpeg_binary, probe_media
from adapters.route_admission import REPO_ROOT

_EBU_INTEGRATED_RE = re.compile(r"\bI[:]\s*(-?\d+(?:\.\d+)?)\s*LUFS")
_EBU_LRA_RE = re.compile(r"LRA:\s*(-?\d+(?:\.\d+)?)\s*LU")
_EBU_TRUE_PEAK_RE = re.compile(r"True peak:\s*(?:\r?\n\s*)?Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS", re.I)


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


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
    reference_path: Path | str | None = None,
    *,
    model_name: str | None = None,
    timeout_s: int = 180,
) -> dict[str, Any]:
    """Compute real objective VMAF perceptual quality score via FFmpeg libvmaf (strictly reference-required & distinct source)."""
    if reference_path is None or not str(reference_path).strip():
        return {"ok": False, "code": "reference_required", "reference_required": True, "tool": "ffmpeg_libvmaf", "error": "libvmaf 仅适用于有参考源对比（如转码/超分前后），缺少参考视频 reference_path"}
    dist, ref = Path(distorted_path), Path(reference_path)
    if not ref.is_file():
        return {"ok": False, "code": "reference_required", "reference_required": True, "tool": "ffmpeg_libvmaf", "error": f"参考视频不存在：{ref}"}
    if not dist.is_file():
        return {"ok": False, "code": "distorted_missing", "reference_required": False, "tool": "ffmpeg_libvmaf", "error": f"待评视频不存在：{dist}"}
    if dist.resolve() == ref.resolve() or _sha256_file(dist) == _sha256_file(ref):
        return {"ok": False, "code": "same_source_rejected", "reference_required": True, "tool": "ffmpeg_libvmaf", "error": "libvmaf 禁止同源视频自对比（待评视频与参考视频相同）"}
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


def measure_loudness_ebur128(
    media_path: Path | str,
    *,
    target_lufs: float = -14.0,
    tolerance_lu: float = 2.0,
    max_true_peak_dbtp: float = -1.0,
    timeout_s: int = 120,
) -> dict[str, Any]:
    """Measure real EBU R128 / ITU-R BS.1770 integrated loudness (LUFS) & true peak (dBTP) via FFmpeg ebur128."""
    target = Path(media_path)
    if not target.is_file():
        return {"ok": False, "tool": "ffmpeg_ebur128", "error": f"音频或视频文件不存在：{target}"}
    ffmpeg = locate_ffmpeg_with_vmaf()
    if not ffmpeg:
        return {"ok": False, "tool": "ffmpeg_ebur128", "error": "未找到支持 ebur128 滤镜的 ffmpeg 二进制"}
    proc = subprocess.run(
        [ffmpeg, "-hide_banner", "-nostats", "-i", str(target), "-af", "ebur128=peak=true", "-f", "null", "-"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
        timeout=timeout_s,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    output = f"{proc.stderr or ''}\n{proc.stdout or ''}"
    if proc.returncode != 0:
        return {"ok": False, "tool": "ffmpeg_ebur128", "error": output.strip()[-400:] or f"ffmpeg exit {proc.returncode}"}
    i_matches = _EBU_INTEGRATED_RE.findall(output)
    if not i_matches:
        return {"ok": False, "tool": "ffmpeg_ebur128", "error": "未能从 FFmpeg ebur128 输出解析集成响度（可能无音轨）"}
    integrated_lufs = round(float(i_matches[-1]), 2)
    lra_matches = _EBU_LRA_RE.findall(output)
    lra_lu = round(float(lra_matches[-1]), 2) if lra_matches else None
    tp_matches = _EBU_TRUE_PEAK_RE.findall(output)
    true_peak_dbtp = round(float(tp_matches[-1]), 2) if tp_matches else None
    lufs_ok = abs(integrated_lufs - float(target_lufs)) <= float(tolerance_lu)
    peak_ok = true_peak_dbtp is None or true_peak_dbtp <= float(max_true_peak_dbtp)
    return {
        "ok": True,
        "tool": "ffmpeg_ebur128",
        "integrated_lufs": integrated_lufs,
        "lra_lu": lra_lu,
        "true_peak_dbtp": true_peak_dbtp,
        "target_lufs": float(target_lufs),
        "tolerance_lu": float(tolerance_lu),
        "max_true_peak_dbtp": float(max_true_peak_dbtp),
        "lufs_ok": lufs_ok,
        "peak_ok": peak_ok,
        "within_target": lufs_ok and peak_ok,
    }
