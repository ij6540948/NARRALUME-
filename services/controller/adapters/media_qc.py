"""Deterministic technical, duration (±1 frame A28-09), black/freeze & audio QC adapter (A24-04, P31).

Works identically on extensionless SHA-256 AssetVault blobs AND regular named files:
NEVER gates blackdetect/freezedetect/librosa RMS checks on filename extensions!
"""
from __future__ import annotations

import json
import subprocess
import tempfile
from pathlib import Path
from typing import Any


def _parse_fps_str(raw: Any) -> float:
    try:
        s = str(raw or "24/1")
        if "/" in s:
            n, d = s.split("/", 1)
            return max(1.0, float(n) / max(1.0, float(d)))
        return max(1.0, float(s))
    except Exception:
        return 24.0


def _is_still_image(probe: dict[str, Any]) -> bool:
    fmt = str(probe.get("format") or "").lower()
    if any(tok in fmt for tok in ("image2", "png_pipe", "jpeg_pipe", "webp_pipe", "bmp_pipe", "mjpeg")):
        return True
    v = probe.get("video") or {}
    dur = probe.get("duration_s")
    return bool(v) and (v.get("frames") == 1 or (dur is not None and float(dur) <= 0.05 and not probe.get("audio")))


def technical_qc(
    path: Path,
    *,
    expected_duration_s: float | None = None,
    expected_width: int | None = None,
    expected_height: int | None = None,
    require_audio: bool = False,
    strict_frame_tolerance: bool = False,
) -> list[dict[str, Any]]:
    """Run real PyAV + FFmpeg blackdetect/freezedetect/duration/audio QC using thresholds from `config/studio_settings.json`."""
    from adapters.media_engine import analyze_audio_features, find_ffmpeg_binary, probe_media
    from adapters.studio_config import load_studio_settings

    qc_cfg = (load_studio_settings().get("qc_thresholds") or {})
    strict_frames_tol = max(1, int(qc_cfg.get("strict_frame_tolerance_frames", 1)))
    pass_ratio = float(qc_cfg.get("shot_duration_pass_ratio", 0.08))
    warn_ratio = float(qc_cfg.get("shot_duration_warn_ratio", 0.15))
    blk_min_s = float(qc_cfg.get("black_frame_min_s", 0.5))
    blk_pix_th = float(qc_cfg.get("black_frame_pix_th", 0.08))

    probe = probe_media(path)
    findings: list[dict[str, Any]] = []
    if probe.get("probe_error"):
        findings.append({"check": "container.decodable", "status": "FAIL", "detail": probe["probe_error"], "engine_lock": probe["engine"]})
        return findings

    findings.append({"check": "container.decodable", "status": "PASS", "detail": json.dumps(probe.get("video") or probe.get("audio") or {}), "engine_lock": probe["engine"]})

    dur_s = probe.get("duration_s")
    still_img = _is_still_image(probe)
    if expected_duration_s is not None and expected_duration_s > 0 and probe.get("video") and not still_img:
        if dur_s is None or dur_s <= 0.05:
            findings.append({"check": "video.duration_match", "status": "FAIL", "detail": f"实测时长={dur_s}s，目标={expected_duration_s:.3f}s", "engine_lock": probe["engine"]})
        else:
            delta_s = abs(float(dur_s) - float(expected_duration_s))
            fps_v = _parse_fps_str((probe.get("video") or {}).get("fps"))
            frame_tol = (float(strict_frames_tol) / fps_v) + 0.006
            if strict_frame_tolerance:
                st = "PASS" if delta_s <= frame_tol else "FAIL"
                tol_note = f"严格 ±{strict_frames_tol} 帧容差 ({frame_tol:.3f}s)"
            else:
                pass_tol = max(0.25, float(expected_duration_s) * pass_ratio)
                warn_tol = max(0.50, float(expected_duration_s) * warn_ratio)
                if delta_s <= pass_tol:
                    st = "PASS"
                elif delta_s <= warn_tol:
                    st = "WARN"
                else:
                    st = "FAIL"
                tol_note = f"偏差 {delta_s:.3f}s（通过≤{pass_tol:.2f}s）"
            findings.append({
                "check": "video.duration_match",
                "status": st,
                "detail": f"实测 {dur_s:.3f}s / 目标 {expected_duration_s:.3f}s（{tol_note}）",
                "engine_lock": probe["engine"],
            })

    ffmpeg = find_ffmpeg_binary("ffmpeg")
    file_size = path.stat().st_size if path.is_file() else 0

    if probe.get("video"):
        v = probe["video"]
        vw, vh = int(v.get("width") or 0), int(v.get("height") or 0)
        min_w = min(256, int(expected_width)) if expected_width else 256
        min_h = min(256, int(expected_height)) if expected_height else 256
        ok_res = vw >= min_w and vh >= min_h
        findings.append({"check": "video.resolution_valid", "status": "PASS" if ok_res else "FAIL", "detail": f"{vw}x{vh} @ {v.get('fps')}", "engine_lock": probe["engine"]})

        # Stream-based scan: works identically on extensionless SHA-256 AssetVault blobs AND .mp4/.mov/.webm files!
        if ffmpeg and not still_img and file_size > 256:
            r_blk = subprocess.run([ffmpeg, "-i", str(path), "-vf", f"blackdetect=d={blk_min_s}:pix_th={blk_pix_th}", "-an", "-f", "null", "-"], capture_output=True, text=True, timeout=25, check=False)
            blk_err = r_blk.stderr or ""
            has_black = "black_start:" in blk_err
            severe_black = False
            if has_black:
                import re as _re

                durs = [float(m.group(1)) for m in _re.finditer(r"black_duration:([0-9.]+)", blk_err)]
                if not durs and dur_s is not None:
                    starts = [float(m.group(1)) for m in _re.finditer(r"black_start:([0-9.]+)", blk_err)]
                    if starts:
                        durs = [max(0.0, float(dur_s) - starts[-1])]
                severe_black = any(d >= float(qc_cfg.get("black_frame_fail_s", 1.0)) for d in durs) or (dur_s is not None and sum(durs) >= float(dur_s) * 0.5)
            findings.append({"check": "video.black_frame_scan", "status": "FAIL" if severe_black else ("WARN" if has_black else "PASS"), "detail": "检测到严重黑场片段（触发自动重拍）" if severe_black else ("检测到连续黑场片段" if has_black else "无异常黑场"), "engine_lock": "ffmpeg-blackdetect"})

            if dur_s is not None and float(dur_s) >= 2.0:
                frz_min_s = float(qc_cfg.get("freeze_min_seconds", 1.5))
                r_frz = subprocess.run([ffmpeg, "-i", str(path), "-vf", f"freezedetect=n=-60dB:d={frz_min_s}", "-an", "-f", "null", "-"], capture_output=True, text=True, timeout=25, check=False)
                frz_err = r_frz.stderr or ""
                has_freeze = "freeze_start:" in frz_err
                severe_freeze = False
                if has_freeze:
                    import re as _re

                    fdurs = [float(m.group(1)) for m in _re.finditer(r"freeze_duration:([0-9.]+)", frz_err)]
                    if not fdurs and dur_s is not None:
                        fstarts = [float(m.group(1)) for m in _re.finditer(r"freeze_start:\s*([0-9.]+)", frz_err)]
                        if fstarts:
                            fdurs = [max(0.0, float(dur_s) - fstarts[-1])]
                    severe_freeze = any(d >= float(qc_cfg.get("freeze_fail_seconds", 2.5)) for d in fdurs) or (dur_s is not None and sum(fdurs) >= float(dur_s) * 0.6)
                findings.append({"check": "video.freeze_frame_scan", "status": "FAIL" if severe_freeze else ("WARN" if has_freeze else "PASS"), "detail": "检测到严重画面冻结（触发自动重拍）" if severe_freeze else ("检测到超过 1.5s 画面卡顿/定格" if has_freeze else "无异常画面卡顿"), "engine_lock": "ffmpeg-freezedetect"})

    if probe.get("audio"):
        sr = probe["audio"].get("sample_rate")
        findings.append({"check": "audio.sample_rate_48k", "status": "PASS" if sr == 48000 else "WARN", "detail": f"sample_rate={sr}", "engine_lock": probe["engine"]})
        # Stream-based audio RMS scan: NEVER skip on extensionless AssetVault blobs or MP4/AAC containers!
        af: dict[str, Any] | None = None
        last_err: str | None = None
        if path.suffix.lower() in {".wav", ".flac", ".ogg"}:
            try:
                af = analyze_audio_features(path)
            except Exception as exc:
                last_err = str(exc)
        if af is None and ffmpeg and file_size > 64:
            try:
                with tempfile.TemporaryDirectory(prefix="narralume_qc_aud_") as td:
                    tmp_wav = Path(td) / "qc_audio.wav"
                    ext = subprocess.run(
                        [ffmpeg, "-y", "-i", str(path), "-vn", "-ac", "1", "-ar", "48000", "-f", "wav", str(tmp_wav)],
                        capture_output=True,
                        text=True,
                        timeout=25,
                        check=False,
                    )
                    if ext.returncode == 0 and tmp_wav.is_file() and tmp_wav.stat().st_size > 44:
                        af = analyze_audio_features(tmp_wav)
                    else:
                        last_err = (ext.stderr or "ffmpeg audio extract failed")[-160:]
            except Exception as exc:
                last_err = str(exc)
        if af is None:
            try:
                af = analyze_audio_features(path)
            except Exception as exc:
                last_err = str(exc)

        if af is not None:
            rms = float(af.get("rms_level") or 0.0)
            findings.append({
                "check": "audio.rms_valid",
                "status": "PASS" if rms > 1e-4 else "FAIL",
                "detail": f"rms={rms:.5f}, duration={af.get('duration_s')}s",
                "engine_lock": af.get("engine") or "librosa",
            })
        else:
            findings.append({
                "check": "audio.rms_valid",
                "status": "FAIL",
                "detail": f"音频能量检测执行失败：{last_err or '无法解码音频流'}",
                "engine_lock": "librosa",
            })
    elif require_audio:
        findings.append({"check": "audio.stream_present", "status": "FAIL", "detail": "要求含音轨，但产物无音频流", "engine_lock": probe["engine"]})

    return findings
