"""Deterministic technical, duration, black/freeze & audio QC adapter (A24-04, P31)."""
from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any


def technical_qc(
    path: Path,
    *,
    expected_duration_s: float | None = None,
    expected_width: int | None = None,
    expected_height: int | None = None,
    require_audio: bool = False,
) -> list[dict[str, Any]]:
    """Run real PyAV + FFmpeg blackdetect/freezedetect/duration/audio QC on a media file."""
    from adapters.media_engine import analyze_audio_features, find_ffmpeg_binary, probe_media

    probe = probe_media(path)
    findings: list[dict[str, Any]] = []
    if probe.get("probe_error"):
        findings.append({"check": "container.decodable", "status": "FAIL", "detail": probe["probe_error"], "engine_lock": probe["engine"]})
        return findings

    findings.append({"check": "container.decodable", "status": "PASS", "detail": json.dumps(probe.get("video") or probe.get("audio") or {}), "engine_lock": probe["engine"]})

    dur_s = probe.get("duration_s")
    if expected_duration_s is not None and expected_duration_s > 0 and probe.get("video"):
        if dur_s is None or dur_s <= 0.05:
            findings.append({"check": "video.duration_match", "status": "FAIL", "detail": f"实测时长={dur_s}s，目标={expected_duration_s:.2f}s", "engine_lock": probe["engine"]})
        else:
            ratio = float(dur_s) / float(expected_duration_s)
            if ratio < 0.5:
                st = "FAIL"
            elif ratio < 0.75 or ratio > 1.5:
                st = "WARN"
            else:
                st = "PASS"
            findings.append({"check": "video.duration_match", "status": st, "detail": f"实测 {dur_s:.2f}s / 目标 {expected_duration_s:.2f}s（比值 {ratio:.2f}）", "engine_lock": probe["engine"]})

    if probe.get("video"):
        v = probe["video"]
        vw, vh = int(v.get("width") or 0), int(v.get("height") or 0)
        min_w = min(256, int(expected_width)) if expected_width else 256
        min_h = min(256, int(expected_height)) if expected_height else 256
        ok_res = vw >= min_w and vh >= min_h
        findings.append({"check": "video.resolution_valid", "status": "PASS" if ok_res else "FAIL", "detail": f"{vw}x{vh} @ {v.get('fps')}", "engine_lock": probe["engine"]})

        ffmpeg = find_ffmpeg_binary("ffmpeg")
        if ffmpeg and path.suffix.lower() in {".mp4", ".mov", ".webm"} and path.stat().st_size > 1024:
            r_blk = subprocess.run([ffmpeg, "-i", str(path), "-vf", "blackdetect=d=0.5:pix_th=0.08", "-an", "-f", "null", "-"], capture_output=True, text=True, timeout=20, check=False)
            has_black = "black_start:" in (r_blk.stderr or "")
            findings.append({"check": "video.black_frame_scan", "status": "WARN" if has_black else "PASS", "detail": "检测到连续黑场片段" if has_black else "无异常黑场", "engine_lock": "ffmpeg-blackdetect"})

            if dur_s is not None and float(dur_s) >= 2.0:
                r_frz = subprocess.run([ffmpeg, "-i", str(path), "-vf", "freezedetect=n=-60dB:d=1.5", "-an", "-f", "null", "-"], capture_output=True, text=True, timeout=20, check=False)
                has_freeze = "freeze_start:" in (r_frz.stderr or "")
                findings.append({"check": "video.freeze_frame_scan", "status": "WARN" if has_freeze else "PASS", "detail": "检测到超过 1.5s 画面卡顿/定格" if has_freeze else "无异常画面卡顿", "engine_lock": "ffmpeg-freezedetect"})

    if probe.get("audio"):
        sr = probe["audio"].get("sample_rate")
        findings.append({"check": "audio.sample_rate_48k", "status": "PASS" if sr == 48000 else "WARN", "detail": f"sample_rate={sr}", "engine_lock": probe["engine"]})
        if path.suffix.lower() in {".wav", ".flac", ".ogg"}:
            try:
                af = analyze_audio_features(path)
                rms = float(af.get("rms_level") or 0.0)
                findings.append({"check": "audio.rms_valid", "status": "PASS" if rms > 1e-4 else "FAIL", "detail": f"rms={rms:.5f}, duration={af.get('duration_s')}s", "engine_lock": af.get("engine")})
            except Exception as exc:
                findings.append({"check": "audio.rms_valid", "status": "WARN", "detail": f"音频能量检测跳过：{exc}", "engine_lock": "librosa"})
    elif require_audio:
        findings.append({"check": "audio.stream_present", "status": "FAIL", "detail": "要求含音轨，但产物无音频流", "engine_lock": probe["engine"]})

    return findings
