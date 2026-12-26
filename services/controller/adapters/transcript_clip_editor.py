"""Text-Based Non-Destructive Video Editor (`补18` 按文字剪视频).

Delegates ASR to locked `SYSTRAN/faster-whisper` (or optional `funclip` CLI) with honest fallback
to existing `T1` subtitles + FFmpeg `silencedetect` in offline/test mode, and applies frame-aligned
ripple cuts simultaneously across `V1`, `A1`, and `T1` (preserving `V2`/`A2`/`A3` + full Undo).
"""
from __future__ import annotations

import copy
import importlib.util
import os
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any

from adapters.media_engine import find_ffmpeg_binary, probe_media
from adapters.voice_dictation import load_voice_dictation_config

_SIL_START = re.compile(r"silence_start:\s*([0-9.+-]+)")
_SIL_END = re.compile(r"silence_end:\s*([0-9.+-]+)")
_CACHED_FW: Any = None


def _is_test_or_offline() -> tuple[bool, bool]:
    t = {"1", "true", "yes"}
    return os.getenv("NARRALUME_TEST_MODE", "").lower() in t, os.getenv("NARRALUME_OFFLINE_MODE", "").lower() in t


def _media_duration_s(media_path: Path) -> float:
    dur = probe_media(media_path).get("duration_s")
    return float(dur) if dur and float(dur) > 0 else 0.0


def detect_ffmpeg_silences(media_path: Path, noise_db: float = -32.0, min_duration_s: float = 0.4) -> list[tuple[float, float]]:
    """Run FFmpeg `silencedetect` filter and return sorted `(start_s, end_s)` silence intervals."""
    ff = find_ffmpeg_binary("ffmpeg")
    if not ff or not media_path.is_file():
        return []
    res = subprocess.run(
        [ff, "-nostdin", "-i", str(media_path), "-af", f"silencedetect=noise={noise_db}dB:d={min_duration_s}", "-f", "null", "-"],
        capture_output=True, text=True, timeout=90, check=False,
    )
    silences: list[tuple[float, float]] = []
    cur_start: float | None = None
    for line in (res.stderr or "").splitlines():
        ms = _SIL_START.search(line)
        if ms:
            cur_start = max(0.0, float(ms.group(1)))
            continue
        me = _SIL_END.search(line)
        if me and cur_start is not None:
            end_v = max(cur_start, float(me.group(1)))
            if end_v - cur_start >= 0.05:
                silences.append((round(cur_start, 3), round(end_v, 3)))
            cur_start = None
    if cur_start is not None:
        dur = _media_duration_s(media_path)
        if dur > cur_start + 0.05:
            silences.append((round(cur_start, 3), round(dur, 3)))
    return silences


def _normalize_existing_subtitles(existing_subtitles: list[dict[str, Any]], fps: float = 24.0) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for item in existing_subtitles or []:
        txt = str(item.get("text") or item.get("label") or "").strip()
        if not txt:
            continue
        if "start_s" in item and "end_s" in item:
            s, e = float(item["start_s"]), float(item["end_s"])
        else:
            sf = int(item.get("timeline_start_frame", 0))
            df = max(1, int(item.get("timeline_duration_frames", int(fps))))
            s, e = sf / fps, (sf + df) / fps
        if e > s + 0.02:
            out.append({"start_s": round(max(0.0, s), 3), "end_s": round(e, 3), "text": txt, "is_silence": False, "confidence": 0.92})
    return sorted(out, key=lambda x: x["start_s"])


def _segments_from_silences(duration_s: float, silences: list[tuple[float, float]]) -> list[dict[str, Any]]:
    segs: list[dict[str, Any]] = []
    cursor, speech_idx = 0.0, 0
    for s, e in sorted(silences):
        sc, ec = max(cursor, min(duration_s, s)), max(cursor, min(duration_s, e))
        if sc - cursor >= 0.08:
            speech_idx += 1
            segs.append({"start_s": round(cursor, 3), "end_s": round(sc, 3), "text": f"语音片段 {speech_idx}", "is_silence": False, "confidence": 0.72})
        if ec - sc >= 0.08:
            segs.append({"start_s": round(sc, 3), "end_s": round(ec, 3), "text": "[静音停顿]", "is_silence": True, "confidence": 0.95})
        cursor = max(cursor, ec)
    if duration_s - cursor >= 0.08:
        speech_idx += 1
        segs.append({"start_s": round(cursor, 3), "end_s": round(duration_s, 3), "text": f"语音片段 {speech_idx}", "is_silence": False, "confidence": 0.72})
    return segs or ([{"start_s": 0.0, "end_s": round(duration_s, 3), "text": "语音片段 1", "is_silence": False, "confidence": 0.6}] if duration_s > 0 else [])


def _interleave_silences(speech_segs: list[dict[str, Any]], duration_s: float, min_gap_s: float = 0.35) -> list[dict[str, Any]]:
    merged: list[dict[str, Any]] = []
    cursor = 0.0
    for seg in sorted(speech_segs, key=lambda x: x["start_s"]):
        s, e = max(cursor, float(seg["start_s"])), float(seg["end_s"])
        if s - cursor >= min_gap_s:
            merged.append({"start_s": round(cursor, 3), "end_s": round(s, 3), "text": "[静音停顿]", "is_silence": True, "confidence": 0.9})
        if e > s + 0.02:
            merged.append({**seg, "start_s": round(s, 3), "end_s": round(e, 3)})
            cursor = e
    if duration_s - cursor >= min_gap_s:
        merged.append({"start_s": round(cursor, 3), "end_s": round(duration_s, 3), "text": "[静音停顿]", "is_silence": True, "confidence": 0.9})
    return merged


def _run_faster_whisper(media_path: Path, language: str | None, allow_download: bool) -> list[dict[str, Any]]:
    global _CACHED_FW
    import numpy as np
    from faster_whisper import WhisperModel

    ff = find_ffmpeg_binary("ffmpeg")
    if not ff:
        return []
    cfg = load_voice_dictation_config()
    size, dev, ctype = str(cfg.get("whisper_model_size") or "base"), str(cfg.get("whisper_device") or "cpu"), str(cfg.get("whisper_compute_type") or "int8")
    if _CACHED_FW is None:
        try:
            _CACHED_FW = WhisperModel(size, device=dev, compute_type=ctype, local_files_only=True)
        except Exception:
            if not allow_download:
                return []
            mirror = str(cfg.get("hf_mirror_fallback") or "").strip()
            if mirror and not os.getenv("HF_ENDPOINT"):
                os.environ["HF_ENDPOINT"] = mirror
            _CACHED_FW = WhisperModel(size, device=dev, compute_type=ctype)
    proc = subprocess.run([ff, "-nostdin", "-threads", "0", "-i", str(media_path), "-vn", "-f", "f32le", "-ac", "1", "-acodec", "pcm_f32le", "-ar", "16000", "pipe:1"], capture_output=True, timeout=60, check=False)
    if proc.returncode != 0 or not proc.stdout:
        return []
    pcm = np.frombuffer(proc.stdout, dtype=np.float32)
    lang = (language or str(cfg.get("default_language") or "zh")).split("-")[0].strip().lower() or None
    raw_segs, _ = _CACHED_FW.transcribe(pcm, language=lang, vad_filter=True)
    return [
        {"start_s": round(float(s.start), 3), "end_s": round(float(s.end), 3), "text": str(s.text or "").strip(), "is_silence": False, "confidence": max(0.1, min(0.99, round(1.0 + float(getattr(s, "avg_logprob", -0.25)) * 0.5, 3)))}
        for s in raw_segs if str(s.text or "").strip() and float(s.end) > float(s.start)
    ]


def extract_transcript_segments(media_path: Path, *, language: str | None = None, existing_subtitles: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """Extract timestamped transcript + silence segments without hanging in test/offline mode."""
    is_test, is_offline = _is_test_or_offline()
    duration_s = _media_duration_s(media_path)
    norm_subs = _normalize_existing_subtitles(existing_subtitles or [])
    if norm_subs and duration_s <= 0:
        duration_s = max(s["end_s"] for s in norm_subs)
    engine, raw = ("funclip_faster_whisper" if (not is_test and not is_offline and shutil.which("funclip")) else "ffmpeg_silencedetect"), []
    if not is_test and importlib.util.find_spec("faster_whisper") and media_path.is_file():
        try:
            fw = _run_faster_whisper(media_path, language, allow_download=not is_offline)
            if fw:
                raw, engine = _interleave_silences(fw, max(duration_s, fw[-1]["end_s"])), "faster-whisper"
        except Exception:
            raw = []
    if not raw and norm_subs:
        raw, engine = _interleave_silences(norm_subs, max(duration_s, norm_subs[-1]["end_s"])), "existing_subtitles+ffmpeg_silencedetect"
    elif not raw:
        raw, engine = _segments_from_silences(max(duration_s, 0.5), detect_ffmpeg_silences(media_path) if media_path.is_file() else []), "ffmpeg_silencedetect"
    segments = [
        {"segment_id": f"seg_{i:03d}", "start_s": round(float(s["start_s"]), 3), "end_s": round(float(s["end_s"]), 3), "text": str(s.get("text") or ""), "is_silence": bool(s.get("is_silence", False)), "confidence": float(s.get("confidence", 0.85))}
        for i, s in enumerate(raw, start=1)
    ]
    return {
        "segments": segments, "duration_s": round(max(duration_s, max((s["end_s"] for s in segments), default=0.0)), 4),
        "engine": engine, "language": language or "zh",
        "speech_segment_count": sum(1 for s in segments if not s["is_silence"]),
        "silence_segment_count": sum(1 for s in segments if s["is_silence"]),
    }


def apply_transcript_cuts_to_timeline(timeline_data: dict[str, Any], segments: list[dict[str, Any]], deleted_segment_ids: list[str], *, asset_id: str | None = None, fps: int = 24, ripple_subtitles: bool = True) -> dict[str, Any]:
    """Rebuild `V1`, `A1`, `T1` simultaneously with exact sequential ripple frame alignment, preserving `V2`/`A2`/`A3`."""
    tl = copy.deepcopy(timeline_data or {})
    fps_obj = tl.get("fps")
    if isinstance(fps_obj, dict):
        fps = max(1, int(round(float(fps_obj.get("num", fps)) / max(1.0, float(fps_obj.get("den", 1))))))
    deleted_set = {str(x).strip() for x in (deleted_segment_ids or []) if str(x).strip()}
    ordered = sorted(list(segments or []), key=lambda s: float(s.get("start_s", 0.0)))
    kept = [s for s in ordered if str(s.get("segment_id") or "") not in deleted_set]

    tracks = list(tl.get("tracks") or [])
    by_id = {str(t.get("id")): t for t in tracks}
    v1_prev = list((by_id.get("V1") or {}).get("clips") or [])
    a1_prev = list((by_id.get("A1") or {}).get("clips") or [])
    v1_aid = str(asset_id or (v1_prev[0].get("asset_id") if v1_prev else "") or "media-v1")
    a1_aid = str((a1_prev[0].get("asset_id") if a1_prev else "") or asset_id or v1_aid)
    base_label = str((v1_prev[0].get("label") if v1_prev else "") or "主体镜头")

    merged: list[dict[str, Any]] = []
    for seg in kept:
        sf = max(0, int(round(float(seg.get("start_s", 0.0)) * fps)))
        ef = max(sf + 1, int(round(float(seg.get("end_s", 0.0)) * fps)))
        if merged and sf <= merged[-1]["src_end"] + 1:
            merged[-1]["src_end"] = max(merged[-1]["src_end"], ef)
            merged[-1]["segs"].append((sf, ef, seg))
        else:
            merged.append({"src_start": sf, "src_end": ef, "segs": [(sf, ef, seg)]})

    v1_clips, a1_clips, t1_clips, cursor_f = [], [], [], 0
    for idx, grp in enumerate(merged, start=1):
        dur_f = max(1, grp["src_end"] - grp["src_start"])
        grp["tl_start"] = cursor_f
        common = {
            "timeline_start_frame": cursor_f, "timeline_duration_frames": dur_f, "source_pts": grp["src_start"],
            "source_time_base": {"num": 1, "den": fps}, "speed": {"num": 1, "den": 1, "reverse": False},
            "effects": [], "transitions": [], "keyframes": [],
        }
        v1_clips.append({"id": f"clip-v1-tx-{idx}", "asset_id": v1_aid, "preview_url": f"/api/v1/assets/{v1_aid}/content", "label": f"{base_label} #{idx}", **common})
        a1_clips.append({"id": f"clip-a1-tx-{idx}", "asset_id": a1_aid, "preview_url": f"/api/v1/assets/{a1_aid}/content", "label": f"对白 #{idx}", **common})
        for sf, ef, seg in grp["segs"]:
            txt = str(seg.get("text") or "").strip()
            if not txt or seg.get("is_silence"):
                continue
            sub_start = cursor_f + max(0, sf - grp["src_start"])
            sub_dur = max(1, min(ef - sf, (cursor_f + dur_f) - sub_start))
            t1_clips.append({
                "id": f"clip-t1-{seg.get('segment_id', idx)}", "asset_id": f"sub-{seg.get('segment_id', idx)}",
                "segment_id": str(seg.get("segment_id") or f"seg_{idx}"), "label": txt[:24], "text": txt,
                "timeline_start_frame": sub_start, "timeline_duration_frames": sub_dur, "source_pts": sf,
                "source_time_base": {"num": 1, "den": fps}, "effects": [], "transitions": [], "keyframes": [],
            })
        cursor_f += dur_f

    for tid, name, kind, order in [("V2", "叠加轨", "graphic", 0), ("V1", "视频轨", "video", 1), ("T1", "字幕轨", "subtitle", 2), ("A1", "对话轨", "audio", 3), ("A2", "音乐轨", "audio", 4), ("A3", "音效轨", "audio", 5)]:
        if tid not in by_id:
            trk = {"id": tid, "name": name, "kind": kind, "order": order, "locked": False, "muted": False, "clips": []}
            tracks.append(trk)
            by_id[tid] = trk
    by_id["V1"]["clips"], by_id["A1"]["clips"] = v1_clips, a1_clips
    if ripple_subtitles:
        by_id["T1"]["clips"] = t1_clips
    tracks.sort(key=lambda t: int(t.get("order", 0)))

    orig_total = sum(max(1, int(round((float(s["end_s"]) - float(s["start_s"])) * fps))) for s in ordered) if ordered else cursor_f
    removed_f = max(0, orig_total - cursor_f)
    tl["fps"] = {"num": fps, "den": 1}
    tl["tracks"] = tracks
    tl["transcript_edit_meta"] = {
        "deleted_segment_ids": sorted(deleted_set),
        "kept_intervals_frames": [{"src_start": g["src_start"], "src_end": g["src_end"], "tl_start": g["tl_start"]} for g in merged],
        "removed_frames": removed_f, "removed_seconds": round(removed_f / fps, 3), "total_timeline_frames": cursor_f, "fps": fps,
    }
    return {
        "timeline_data": tl,
        "kept_intervals": [{"start_s": round(g["src_start"] / fps, 3), "end_s": round(g["src_end"] / fps, 3)} for g in merged],
        "deleted_segment_ids": sorted(deleted_set),
        "v1_clips": len(v1_clips), "a1_clips": len(a1_clips), "t1_clips": len(by_id["T1"]["clips"]),
        "ripple_subtitles": bool(ripple_subtitles),
        "total_frames": cursor_f, "removed_frames": removed_f, "removed_seconds": round(removed_f / fps, 3),
    }
