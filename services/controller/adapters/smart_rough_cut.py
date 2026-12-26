"""Smart Rough-Cut Multi-Track Timeline Builder (`补17` 智能粗剪).

Delegates strictly to locked OSS engines (`WyattBlue/auto-editor` CLI, `PySceneDetect`,
`faster-whisper` / FFmpeg `silencedetect`) driven by editable `config/smart_editing_presets.json`.
ALWAYS emits an editable multi-track `project.timeline_data`, NEVER a baked-only MP4.
"""
from __future__ import annotations

import copy
import json
import os
import shutil
import subprocess
import sys
import tempfile
import uuid
from pathlib import Path
from typing import Any

from adapters.media_engine import detect_shot_boundaries, probe_media
from adapters.transcript_clip_editor import detect_ffmpeg_silences, extract_transcript_segments


def load_smart_editing_presets() -> dict[str, Any]:
    """Load editable `config/smart_editing_presets.json` (frozen-aware) with optional `<data_dir>/config/` user override."""
    base_data: dict[str, Any] = {}
    candidates: list[Path] = []
    try:
        from narralume_controller.paths import find_config_dir

        cfg_dir = find_config_dir()
        if cfg_dir is not None:
            candidates.append(cfg_dir / "smart_editing_presets.json")
    except Exception:
        pass
    for root in (Path(__file__).resolve().parents[3], Path.cwd()):
        candidates.append(root / "config" / "smart_editing_presets.json")
    for fp in candidates:
        if fp.is_file():
            try:
                base_data = json.loads(fp.read_text(encoding="utf-8"))
                break
            except Exception:
                pass
    try:
        from narralume_controller import config as ctrl_config

        user_fp = ctrl_config.settings.resolved_data_dir() / "config" / "smart_editing_presets.json"
        if user_fp.is_file():
            override = json.loads(user_fp.read_text(encoding="utf-8"))
            if isinstance(override, dict):
                for k, v in override.items():
                    if isinstance(v, dict) and isinstance(base_data.get(k), dict):
                        base_data[k] = {**base_data[k], **v}
                    else:
                        base_data[k] = v
    except Exception:
        pass
    return base_data


def _find_auto_editor_binary() -> str | None:
    found = shutil.which("auto-editor") or shutil.which("auto-editor.exe")
    if found:
        return found
    py_dir = Path(sys.executable).resolve().parent
    for name in ("auto-editor.exe", "auto-editor"):
        cand = py_dir / name
        if cand.is_file():
            return str(cand)
    return None


def list_rough_cut_presets() -> dict[str, Any]:
    cfg = load_smart_editing_presets()
    modes = dict(cfg.get("smart_rough_cut_modes") or {})
    return {
        "schema_version": cfg.get("schema_version", "narralume-smart-editing-presets/v1"),
        "auto_editor_available": _find_auto_editor_binary() is not None,
        "modes": [{"id": mid, **mcfg} for mid, mcfg in modes.items()],
        "modes_map": modes,
    }


def _stage_with_ext(src: Path, mime: str, orig_name: str, work_dir: Path) -> Path:
    if src.suffix:
        return src
    ext = Path(orig_name or "").suffix.lower()
    if not ext:
        ext = ".wav" if (mime or "").startswith("audio/") else ".mp4"
    dst = work_dir / f"in_{src.name[:16]}{ext}"
    try:
        os.link(src, dst)
    except OSError:
        shutil.copyfile(src, dst)
    return dst


def _run_auto_editor_intervals(src: Path, mime: str, orig_name: str, preset: dict[str, Any]) -> list[tuple[float, float]] | None:
    ae = _find_auto_editor_binary()
    if not ae or not src.is_file():
        return None
    thresh_db = float(preset.get("silence_threshold_db", -32.0))
    margin_s = max(0.0, float(preset.get("margin_s", 0.12)))
    min_sil = max(0.05, float(preset.get("min_silence_duration_s", 0.45)))
    min_clip = max(0.1, float(preset.get("min_clip_s", 0.5)))
    with tempfile.TemporaryDirectory(prefix="narralume_ae_") as tmp:
        work = Path(tmp)
        staged = _stage_with_ext(src, mime, orig_name, work)
        out_v3 = work / "rough.v3"
        cmd = [ae, str(staged), "--edit", f"audio:threshold={thresh_db}dB", "--margin", f"{margin_s}s", "--smooth", f"{min_sil}s,{min_clip}s", "--export", "v3", "-o", str(out_v3)]
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=120, check=False)
        if res.returncode != 0 or not out_v3.is_file():
            return None
        data = json.loads(out_v3.read_text(encoding="utf-8"))
        tb_raw = str(data.get("timebase") or "24/1")
        tb = float(tb_raw.split("/")[0]) / max(1.0, float(tb_raw.split("/")[1])) if "/" in tb_raw else float(tb_raw)
        tracks = data.get("v") or data.get("a") or []
        clips = tracks[0] if tracks and isinstance(tracks[0], list) else []
        intervals: list[tuple[float, float]] = []
        for c in clips:
            s = max(0.0, float(c.get("offset", 0)) / tb)
            d = float(c.get("dur", 0)) / tb
            if d >= min_clip * 0.5:
                intervals.append((round(s, 3), round(s + d, 3)))
        return intervals or None


def _active_from_silences(dur_s: float, silences: list[tuple[float, float]], margin_s: float, min_clip_s: float) -> list[tuple[float, float]]:
    active: list[tuple[float, float]] = []
    cursor = 0.0
    for s, e in sorted(silences):
        s_pad = max(cursor, min(dur_s, s + margin_s))
        e_pad = max(s_pad, min(dur_s, e - margin_s))
        if s_pad - cursor >= min_clip_s:
            active.append((round(cursor, 3), round(s_pad, 3)))
        cursor = max(cursor, e_pad)
    if dur_s - cursor >= min_clip_s:
        active.append((round(cursor, 3), round(dur_s, 3)))
    return active


def _apply_scene_and_pacing(
    active: list[tuple[float, float]],
    shots: list[dict[str, Any]],
    mode: str,
    min_clip_s: float,
    max_clip_s: float | None,
) -> list[tuple[float, float, str]]:
    spans: list[tuple[float, float, str]] = []
    if shots:
        for sh in shots:
            ss, se = float(sh["start_s"]), float(sh["end_s"])
            for a_s, a_e in active:
                os_s, os_e = max(ss, a_s), min(se, a_e)
                if os_e - os_s >= min_clip_s:
                    spans.append((os_s, os_e, f"scene_cut:{sh['shot_id']}"))
    if not spans:
        spans = [(s, e, "silence_trimmed") for s, e in active]
    paced: list[tuple[float, float, str]] = []
    for idx, (s, e, reason) in enumerate(spans):
        if mode == "batch_ad" and idx == 0 and e - s > 3.0:
            paced.append((round(s, 3), round(s + 3.0, 3), "ad_3s_hook"))
            s += 3.0
        if max_clip_s and (e - s) > max_clip_s:
            cur = s
            while e - cur >= min_clip_s:
                nxt = min(e, cur + max_clip_s)
                if nxt - cur >= min_clip_s:
                    paced.append((round(cur, 3), round(nxt, 3), f"{reason}+paced"))
                cur = nxt
                if mode == "montage_mix" and len(paced) >= 12:
                    break
        elif e - s >= min_clip_s:
            paced.append((round(s, 3), round(e, 3), reason))
    return paced


def run_smart_rough_cut(mode: str, media_entries: list[dict[str, Any]], *, fps: int = 24) -> dict[str, Any]:
    """Execute config-driven smart rough cut and emit an editable multi-track `timeline_data`."""
    presets = dict(load_smart_editing_presets().get("smart_rough_cut_modes") or {})
    if mode not in presets:
        raise ValueError(f"未知粗剪模式 `{mode}`，可选：{', '.join(presets.keys())}")
    preset = copy.deepcopy(presets[mode])
    min_clip_s = float(preset.get("min_clip_s", 0.5))
    max_clip_s = float(preset["max_clip_s"]) if preset.get("max_clip_s") else None
    thresh_db = float(preset.get("silence_threshold_db", -32.0))
    min_sil = float(preset.get("min_silence_duration_s", 0.45))
    margin_s = float(preset.get("margin_s", 0.1))

    v1_clips: list[dict[str, Any]] = []
    a1_clips: list[dict[str, Any]] = []
    t1_clips: list[dict[str, Any]] = []
    engines_used: list[str] = []
    total_orig_s = 0.0
    total_kept_s = 0.0
    cursor_f = 0

    for m_idx, entry in enumerate(media_entries or [], start=1):
        path = Path(entry["path"])
        aid = str(entry.get("asset_id") or f"asset-{m_idx}")
        label_base = str(entry.get("name") or path.stem or f"素材 {m_idx}")
        mime = str(entry.get("mime") or "")
        info = probe_media(path)
        dur_s = float(info.get("duration_s") or 0.0)
        if dur_s <= 0:
            continue
        total_orig_s += dur_s
        active: list[tuple[float, float]] | None = None
        if preset.get("prefer_auto_editor", True):
            active = _run_auto_editor_intervals(path, mime, label_base, preset)
            if active:
                engines_used.append("auto-editor")
        if not active:
            silences = detect_ffmpeg_silences(path, noise_db=thresh_db, min_duration_s=min_sil)
            active = _active_from_silences(dur_s, silences, margin_s, min_clip_s)
            engines_used.append("ffmpeg_silencedetect")
        shots: list[dict[str, Any]] = []
        if preset.get("detect_scenes"):
            try:
                shots = detect_shot_boundaries(path)
                engines_used.append("pyscenedetect")
            except Exception:
                shots = []
        spans = _apply_scene_and_pacing(active, shots, mode, min_clip_s, max_clip_s)
        if not spans:
            spans = [(0.0, round(min(dur_s, max_clip_s or dur_s), 3), "fallback_full_clip")]

        speech_segs: list[dict[str, Any]] = []
        if preset.get("auto_transcribe", True):
            tx = extract_transcript_segments(path, existing_subtitles=entry.get("existing_subtitles"))
            speech_segs = [s for s in tx.get("segments") or [] if not s.get("is_silence") and str(s.get("text") or "").strip()]
            engines_used.append(str(tx.get("engine") or "transcript"))

        for c_idx, (s_s, e_s, reason) in enumerate(spans, start=1):
            src_f = max(0, int(round(s_s * fps)))
            dur_f = max(1, int(round((e_s - s_s) * fps)))
            total_kept_s += dur_f / fps
            base = {
                "timeline_start_frame": cursor_f, "timeline_duration_frames": dur_f, "source_pts": src_f,
                "source_time_base": {"num": 1, "den": fps}, "speed": {"num": 1, "den": 1, "reverse": False},
                "effects": [], "transitions": [], "keyframes": [], "rough_cut_reason": reason,
            }
            preview_u = f"/api/v1/assets/{aid}/content"
            v1_clips.append({"id": f"rc-v1-{m_idx}-{c_idx}", "asset_id": aid, "preview_url": preview_u, "label": f"{label_base} #{c_idx}", **base})
            a1_clips.append({"id": f"rc-a1-{m_idx}-{c_idx}", "asset_id": aid, "preview_url": preview_u, "label": f"{label_base} 音轨 #{c_idx}", **base})
            for s_idx, seg in enumerate(speech_segs, start=1):
                ov_s, ov_e = max(s_s, float(seg["start_s"])), min(e_s, float(seg["end_s"]))
                if ov_e - ov_s < 0.12:
                    continue
                sub_start = cursor_f + int(round((ov_s - s_s) * fps))
                sub_dur = max(1, min(int(round((ov_e - ov_s) * fps)), (cursor_f + dur_f) - sub_start))
                txt = str(seg["text"]).strip()
                t1_clips.append({
                    "id": f"rc-t1-{m_idx}-{c_idx}-{s_idx}", "asset_id": f"sub-{m_idx}-{c_idx}-{s_idx}",
                    "label": txt[:24], "text": txt, "timeline_start_frame": sub_start,
                    "timeline_duration_frames": sub_dur, "source_pts": int(round(ov_s * fps)),
                    "source_time_base": {"num": 1, "den": fps}, "effects": [], "transitions": [],
                    "keyframes": [], "rough_cut_reason": reason,
                })
            cursor_f += dur_f

    engine_str = "+".join(dict.fromkeys(engines_used)) or "ffmpeg_silencedetect"
    timeline_data = {
        "id": f"tl-rc-{uuid.uuid4().hex[:8]}",
        "fps": {"num": fps, "den": 1},
        "audio_sample_rate": 48000,
        "color_config": {"ocio_profile": "ACEScg-Rec709", "exposure": 0.0, "contrast": 0.0, "highlights": 0.0, "shadows": 0.0, "saturation": 0.0},
        "markers": [],
        "smart_rough_cut_meta": {"mode": mode, "preset_label": preset.get("label", mode), "engine_used": engine_str, "editable": True},
        "tracks": [
            {"id": "V2", "name": "叠加轨", "kind": "graphic", "order": 0, "locked": False, "muted": False, "clips": []},
            {"id": "V1", "name": "视频轨", "kind": "video", "order": 1, "locked": False, "muted": False, "clips": v1_clips},
            {"id": "T1", "name": "字幕轨", "kind": "subtitle", "order": 2, "locked": False, "muted": False, "clips": t1_clips},
            {"id": "A1", "name": "对话轨", "kind": "audio", "order": 3, "locked": False, "muted": False, "clips": a1_clips},
            {"id": "A2", "name": "音乐轨", "kind": "audio", "order": 4, "locked": False, "muted": False, "clips": []},
            {"id": "A3", "name": "音效轨", "kind": "audio", "order": 5, "locked": False, "muted": False, "clips": []},
        ],
    }
    return {
        "mode": mode, "preset": preset, "timeline_data": timeline_data,
        "clips_created": len(v1_clips), "subtitles_created": len(t1_clips),
        "original_duration_s": round(total_orig_s, 3), "rough_cut_duration_s": round(total_kept_s, 3),
        "removed_silence_s": round(max(0.0, total_orig_s - total_kept_s), 3),
        "engine_used": engine_str, "editable": True,
    }
