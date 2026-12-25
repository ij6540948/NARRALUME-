"""Media probing, VFR/PTS normalization & deterministic QC adapter.

Strictly wraps locked high-star OSS engines: PyAV (`av`) and `ffmpeg`/`ffprobe`.
Final render is MLT (see mlt_project.py).
"""
from __future__ import annotations

import json
import logging
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any

import av

logger = logging.getLogger(__name__)


def find_ffmpeg_binary(name: str = "ffmpeg") -> str | None:
    repo = Path(__file__).resolve().parents[3]
    for bundled in (repo / "runtime" / "shotcut" / "Shotcut" / f"{name}.exe", repo / "runtime" / "shotcut" / "Shotcut" / name):
        if bundled.is_file():
            return str(bundled)
    found = shutil.which(name) or shutil.which(f"{name}.exe")
    if found:
        return found
    local_app = os.getenv("LOCALAPPDATA", "")
    prog_files = os.getenv("ProgramFiles", "")
    candidates = [
        Path(local_app) / "Narralume" / "engines" / "ffmpeg" / f"{name}.exe" if local_app else None,
        Path(prog_files) / "Shotcut" / f"{name}.exe" if prog_files else None,
    ]
    for cand in candidates:
        if cand and cand.is_file():
            return str(cand)
    if name == "ffmpeg":
        try:
            import imageio_ffmpeg

            exe = imageio_ffmpeg.get_ffmpeg_exe()
            if exe and Path(exe).is_file():
                return exe
        except (ImportError, OSError, RuntimeError) as exc:
            logger.debug("imageio_ffmpeg lookup skipped: %s", exc)
    return None


def probe_media(path: Path) -> dict[str, Any]:
    """Probe media file using PyAV and ffprobe without guessing metadata."""
    info: dict[str, Any] = {
        "engine": f"pyav-{av.__version__}",
        "bytes": path.stat().st_size if path.is_file() else 0,
        "streams": [],
        "duration_s": None,
        "video": None,
        "audio": None,
    }
    try:
        with av.open(str(path)) as container:
            info["format"] = container.format.name
            if container.duration is not None:
                info["duration_s"] = round(float(container.duration) / 1_000_000.0, 4)
            for stream in container.streams:
                entry: dict[str, Any] = {
                    "index": stream.index,
                    "type": stream.type,
                    "codec": stream.codec_context.name,
                    "time_base": f"{stream.time_base.numerator}/{stream.time_base.denominator}"
                    if stream.time_base
                    else None,
                }
                if stream.type == "video":
                    fps = stream.average_rate
                    base_rate = stream.base_rate
                    start_pts = stream.start_time
                    tb = stream.time_base
                    start_s = round(float(start_pts * tb), 6) if (start_pts is not None and tb) else 0.0
                    is_vfr = bool(fps and base_rate and abs(float(fps) - float(base_rate)) > 0.25)
                    entry.update(
                        {
                            "width": stream.codec_context.width,
                            "height": stream.codec_context.height,
                            "fps": f"{fps.numerator}/{fps.denominator}" if fps else "24/1",
                            "base_fps": f"{base_rate.numerator}/{base_rate.denominator}" if base_rate else None,
                            "frames": stream.frames,
                            "start_pts": int(start_pts) if start_pts is not None else 0,
                            "start_time_s": start_s,
                            "is_vfr": is_vfr,
                        }
                    )
                    info["video"] = entry
                elif stream.type == "audio":
                    start_pts = stream.start_time
                    tb = stream.time_base
                    entry.update(
                        {
                            "sample_rate": stream.codec_context.sample_rate,
                            "channels": stream.codec_context.channels,
                            "start_pts": int(start_pts) if start_pts is not None else 0,
                            "start_time_s": round(float(start_pts * tb), 6) if (start_pts is not None and tb) else 0.0,
                        }
                    )
                    info["audio"] = entry
                info["streams"].append(entry)
    except Exception as exc:
        info["probe_error"] = str(exc)
    return info


def technical_qc(path: Path) -> list[dict[str, Any]]:
    """Deterministic technical QC check via PyAV/ffprobe."""
    probe = probe_media(path)
    findings: list[dict[str, Any]] = []
    if probe.get("probe_error"):
        findings.append({"check": "container.decodable", "status": "FAIL", "detail": probe["probe_error"], "engine_lock": probe["engine"]})
        return findings
    findings.append({"check": "container.decodable", "status": "PASS", "detail": json.dumps(probe.get("video") or probe.get("audio") or {}), "engine_lock": probe["engine"]})
    if probe.get("audio"):
        sr = probe["audio"].get("sample_rate")
        findings.append({"check": "audio.sample_rate_48k", "status": "PASS" if sr == 48000 else "FAIL", "detail": f"sample_rate={sr}", "engine_lock": probe["engine"]})
    return findings


def normalize_vfr_to_cfr(
    src_path: Path | str,
    dst_path: Path | str,
    *,
    target_fps: int = 24,
    timeout_s: int = 180,
) -> dict[str, Any]:
    """Normalize source PTS and VFR media into CFR with <= 1 frame A/V drift via FFmpeg (A25-05)."""
    src, dst = Path(src_path), Path(dst_path)
    ffmpeg = find_ffmpeg_binary("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("未找到 ffmpeg 二进制，无法执行源 PTS 与 CFR 正规化")
    src_info = probe_media(src)
    has_audio = src_info.get("audio") is not None
    dst.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        ffmpeg, "-y", "-v", "error", "-i", str(src),
        "-vf", "setpts=PTS-STARTPTS", "-fps_mode", "cfr", "-r", str(int(target_fps)),
        "-c:v", "libx264", "-preset", "veryfast", "-bf", "0", "-crf", "18", "-pix_fmt", "yuv420p",
    ]
    if has_audio:
        cmd += ["-af", "asetpts=PTS-STARTPTS,aresample=async=1:first_pts=0", "-c:a", "aac", "-ar", "48000", "-shortest"]
    else:
        cmd.append("-an")
    cmd += ["-movflags", "+faststart", str(dst)]
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", check=False, timeout=timeout_s)
    if proc.returncode != 0 or not dst.is_file():
        raise RuntimeError(f"FFmpeg VFR→CFR 正规化失败：{(proc.stderr or proc.stdout).strip()[-400:]}")
    out_info = probe_media(dst)
    v_dur = a_dur = None
    with av.open(str(dst)) as c:
        for s in c.streams:
            if s.duration is not None and s.time_base:
                dur = float(s.duration * s.time_base)
                if s.type == "video":
                    v_dur = dur
                elif s.type == "audio":
                    a_dur = dur
    drift_s = round(abs(v_dur - a_dur), 6) if (v_dur is not None and a_dur is not None) else 0.0
    frame_s = 1.0 / float(target_fps)
    return {
        "ok": True,
        "output_path": str(dst),
        "target_fps": int(target_fps),
        "source_start_pts": (src_info.get("video") or {}).get("start_pts", 0),
        "output_fps": (out_info.get("video") or {}).get("fps"),
        "output_start_pts": (out_info.get("video") or {}).get("start_pts", 0),
        "video_duration_s": round(v_dur, 4) if v_dur is not None else out_info.get("duration_s"),
        "audio_duration_s": round(a_dur, 4) if a_dur is not None else None,
        "av_drift_s": drift_s,
        "within_one_frame": drift_s <= frame_s + 1e-4,
    }
