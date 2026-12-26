"""Jianying / CapCut Portable Draft ZIP Exporter backed by locked `GuanYixuan/pyJianYingDraft`.

Exports multi-track NARRALUME timelines (`V1`, `V2`, `A1`-`A3`, `T1`) into portable Jianying draft
archives (`draft_content.json`, `draft_meta_info.json`, `materials/*`, `compatibility_report.json`).
"""
from __future__ import annotations

import importlib.metadata
import json
import re
import shutil
import subprocess
import tempfile
import uuid
import zipfile
from pathlib import Path
from typing import Any

import pyJianYingDraft as jy

from adapters.media_engine import find_ffmpeg_binary
from adapters.mlt_exporter import flatten_compound_clips, parse_clip_speed

_MIME_EXT = {
    "video/mp4": ".mp4", "video/quicktime": ".mov", "video/webm": ".webm", "video/x-matroska": ".mkv",
    "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/bmp": ".bmp",
    "audio/wav": ".wav", "audio/x-wav": ".wav", "audio/mpeg": ".mp3", "audio/mp4": ".m4a", "audio/aac": ".m4a", "audio/ogg": ".ogg",
}
_VIDEO_EXTS = {".mp4", ".mov", ".webm", ".mkv", ".avi"}
_JY_DRAFT_PLACEHOLDER = "##_draftpath_placeholder_0E685133-18CE-45ED-8CB8-2904A212EC80_##/materials/"
_TRANSITION_MAP = {
    "dissolve": "叠化", "crossfade": "叠化", "fade": "叠化",
    "fade_black": "闪黑", "fadeblack": "闪黑", "dip_to_black": "闪黑",
    "fade_white": "闪白", "fadewhite": "闪白", "dip_to_white": "闪白",
    "wipe_left": "向左擦除", "wipeleft": "向左擦除",
    "wipe_right": "向右擦除", "wiperight": "向右擦除",
    "wipe_up": "向上擦除", "wipeup": "向上擦除",
    "wipe_down": "向下擦除", "wipedown": "向下擦除",
    "slide_left": "左移", "slideleft": "左移", "smoothleft": "左移", "smooth_left": "左移",
    "slide_right": "右移", "slideright": "右移", "smoothright": "右移", "smooth_right": "右移",
    "push": "推近", "zoom": "推近",
}


def _jy_track_sort_key(trk: dict[str, Any]) -> tuple[int, int]:
    """Bottom-to-top track order: V1 base (0) under V2/Graphic overlays (1), then Subtitle (2), Audio (3)."""
    tid, kind = str(trk.get("id") or "").upper(), str(trk.get("kind") or "video").lower()
    order = int(trk.get("order", 0) or 0)
    if tid == "V1" or (kind == "video" and not tid.startswith("V2") and order >= 1):
        return (0, order)
    if kind in {"video", "graphic"}:
        return (1, -order)
    if kind == "subtitle":
        return (2, order)
    return (3, order)


def _load_jianying_cfg() -> dict[str, Any]:
    from adapters.smart_rough_cut import load_smart_editing_presets

    return dict(load_smart_editing_presets().get("jianying_export") or {})


def _safe_name(raw: str, fallback: str = "item", limit: int = 36) -> str:
    txt = re.sub(r"[^0-9A-Za-z\u4e00-\u9fff_-]+", "_", str(raw or "")).strip("_")
    return (txt[:limit] or fallback)


def _infer_ext(src: Path, meta: dict[str, Any], kind: str) -> str:
    orig_ext = Path(str(meta.get("original_name") or "")).suffix.lower()
    if orig_ext and len(orig_ext) <= 6:
        return orig_ext
    mime = str(meta.get("mime") or "").split(";")[0].strip().lower()
    if mime in _MIME_EXT:
        return _MIME_EXT[mime]
    if src.suffix and len(src.suffix) <= 6:
        return src.suffix.lower()
    try:
        head = src.read_bytes()[:12]
        if head.startswith(b"\x89PNG"):
            return ".png"
        if head.startswith(b"\xff\xd8\xff"):
            return ".jpg"
        if head[:4] == b"RIFF" and head[8:12] == b"WAVE":
            return ".wav"
        if head[:3] == b"ID3":
            return ".mp3"
    except Exception:
        pass
    return ".wav" if kind == "audio" else ".mp4"


def _fps_int(timeline_data: dict[str, Any], default_fps: int) -> int:
    fps_obj = timeline_data.get("fps")
    if isinstance(fps_obj, dict):
        return max(1, int(round(float(fps_obj.get("num", default_fps)) / max(1.0, float(fps_obj.get("den", 1))))))
    if isinstance(fps_obj, (int, float)) and fps_obj > 0:
        return max(1, int(round(float(fps_obj))))
    return max(1, int(default_fps))


def _resolve_canvas(aspect: str, cfg: dict[str, Any]) -> tuple[int, int]:
    pair = (cfg.get("default_canvas_9x16") or [1080, 1920]) if aspect == "9:16" else ([1080, 1080] if aspect == "1:1" else (cfg.get("default_canvas_16x9") or [1920, 1080]))
    return int(pair[0]), int(pair[1])


def _extract_wav_from_video(src_vid: Path, dst_wav: Path) -> bool:
    ff = find_ffmpeg_binary("ffmpeg")
    if not ff:
        return False
    res = subprocess.run([ff, "-y", "-i", str(src_vid), "-vn", "-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2", str(dst_wav)], capture_output=True, text=True, timeout=60, check=False)
    return res.returncode == 0 and dst_wav.is_file() and dst_wav.stat().st_size > 44


def _resolve_transition(name: str) -> Any | None:
    zh = _TRANSITION_MAP.get(str(name or "").strip().lower())
    return getattr(jy.TransitionType, zh, None) if zh else None


def export_jianying_draft_zip(
    project_title: str, timeline_data: dict[str, Any], asset_resolver: dict[str, Path], asset_meta: dict[str, dict[str, Any]], out_zip: Path, *, aspect: str = "16:9",
) -> dict[str, Any]:
    """Build a portable Jianying draft ZIP via `pyJianYingDraft` with copied materials & compatibility report."""
    cfg = _load_jianying_cfg()
    try:
        lib_ver = importlib.metadata.version("pyJianYingDraft")
    except Exception:
        lib_ver = str(cfg.get("tested_library_version") or "0.3.1")
    fps = _fps_int(timeline_data or {}, int(cfg.get("default_fps") or 24))
    width, height = _resolve_canvas(aspect, cfg)
    draft_name = f"NARRALUME_{_safe_name(project_title, 'draft', 28)}_{uuid.uuid4().hex[:6]}"
    unsupported: list[str] = list(cfg.get("unsupported_features_template") or [])
    tracks_exported, materials_copied, missing_assets = [], [], []
    clips_exported = subtitles_exported = 0

    with tempfile.TemporaryDirectory(prefix="narralume_jy_") as tmp:
        tmp_root = Path(tmp)
        folder = jy.DraftFolder(str(tmp_root))
        script = folder.create_draft(draft_name, width, height, fps=fps, maintrack_adsorb=False, allow_replace=True)
        draft_dir = tmp_root / draft_name
        mat_dir = draft_dir / "materials"
        mat_dir.mkdir(parents=True, exist_ok=True)
        mat_cache: dict[tuple[str, str], tuple[Any, str]] = {}

        def _stage(aid: str, kind: str) -> Any | None:
            key = (aid, kind)
            if key in mat_cache:
                return mat_cache[key][0]
            src = asset_resolver.get(aid)
            if not src or not src.is_file():
                if aid and aid not in missing_assets:
                    missing_assets.append(aid)
                return None
            meta = asset_meta.get(aid) or {}
            ext = _infer_ext(src, meta, kind)
            stem = _safe_name(Path(str(meta.get("original_name") or aid)).stem, aid[:8], 24)
            dst = mat_dir / f"{stem}_{aid[:6]}{ext}"
            if kind == "audio" and (ext in _VIDEO_EXTS or str(meta.get("mime") or "").startswith("video/")):
                dst = mat_dir / f"{stem}_{aid[:6]}_audio.wav"
                if not dst.is_file() and not _extract_wav_from_video(src, dst):
                    unsupported.append(f"音频片段源素材 {aid} 不含可提取音轨，已跳过")
                    return None
            elif not dst.is_file():
                shutil.copyfile(src, dst)
            try:
                mat = jy.AudioMaterial(str(dst)) if kind == "audio" else jy.VideoMaterial(str(dst))
            except Exception as exc:
                unsupported.append(f"素材 {dst.name} 无法被剪映草稿直接解析 ({type(exc).__name__})")
                return None
            rel = f"materials/{dst.name}"
            if rel not in materials_copied:
                materials_copied.append(rel)
            mat_cache[key] = (mat, rel)
            return mat

        raw_tracks = sorted(list((timeline_data or {}).get("tracks") or []), key=_jy_track_sort_key)
        default_sub_size = float((timeline_data or {}).get("subtitle_font_size") or 24)
        for idx, trk in enumerate(raw_tracks):
            tid = str(trk.get("id") or f"T{idx}")
            tkind = str(trk.get("kind") or ("audio" if tid.startswith("A") else "subtitle" if tid.startswith("T") else "video"))
            raw_clips = flatten_compound_clips(timeline_data or {}, list(trk.get("clips") or []))
            clips = sorted(raw_clips, key=lambda c: int(c.get("timeline_start_frame", 0)))
            if not clips:
                continue
            jy_type = jy.TrackType.audio if tkind == "audio" else (jy.TrackType.text if tkind == "subtitle" else jy.TrackType.video)
            tref = script.append_track(jy.TrackSpec(jy_type, name=tid, mute=bool(trk.get("muted"))))
            added_on_track = 0
            last_end_us = 0
            for clip in clips:
                start_us = max(last_end_us, int(round(max(0, int(clip.get("timeline_start_frame", 0))) / fps * 1_000_000)))
                dur_us = max(40_000, int(round(max(1, int(clip.get("timeline_duration_frames", fps))) / fps * 1_000_000)))
                if jy_type == jy.TrackType.text:
                    txt = str(clip.get("text") or clip.get("label") or "").strip()
                    if not txt:
                        continue
                    fsize = max(4.0, min(24.0, float(clip.get("font_size") or default_sub_size) / 3.0))
                    t_style = jy.TextStyle(size=fsize, align=1, auto_wrapping=True)
                    t_cs = jy.ClipSettings(transform_y=-0.78)
                    script.add_segment(jy.TextSegment(txt, jy.Timerange(start_us, dur_us), style=t_style, clip_settings=t_cs), track=tref)
                    last_end_us = start_us + dur_us
                    subtitles_exported += 1
                    added_on_track += 1
                    continue
                aid = str(clip.get("asset_id") or "")
                mat = _stage(aid, "audio" if jy_type == jy.TrackType.audio else "video")
                if mat is None:
                    continue
                speed, is_rev = parse_clip_speed(clip)
                if is_rev:
                    unsupported.append(f"片段 {clip.get('id', aid)} 倒放属性未 1:1 映射到剪映草稿")
                src_start_us = max(0, int(round(max(0, int(clip.get("source_pts", 0))) / fps * 1_000_000)))
                if src_start_us >= mat.duration:
                    src_start_us = 0
                src_dur_us = min(max(40_000, int(round(dur_us * speed))), max(40_000, mat.duration - src_start_us))
                eff_dur_us = max(40_000, int(round(src_dur_us / speed)))
                vol = max(0.0, min(2.0, float(clip.get("gain", clip.get("volume", 1.0)) or 1.0) * float(trk.get("gain", 1.0) or 1.0)))
                if jy_type == jy.TrackType.audio:
                    seg = jy.AudioSegment(mat, jy.Timerange(start_us, eff_dur_us), source_timerange=jy.Timerange(src_start_us, src_dur_us), speed=speed, volume=vol)
                    fi_us = max(0, min(eff_dur_us // 2, int(round(float(clip.get("fade_in_s", 0.0) or 0.0) * 1_000_000))))
                    fo_us = max(0, min(eff_dur_us // 2, int(round(float(clip.get("fade_out_s", 0.0) or 0.0) * 1_000_000))))
                    if fi_us > 0 or fo_us > 0:
                        seg.add_fade(fi_us, fo_us)
                else:
                    tr = clip.get("transform") or {}
                    pip = str(clip.get("pip") or tr.get("pip") or "").lower()
                    cs = None
                    if tr or pip:
                        sc = max(0.05, min(4.0, float(tr.get("scale", 0.35 if pip else 1.0))))
                        tx = 0.6 if pip in {"tr", "br", "pip_tr", "pip_br"} else (-0.6 if pip in {"tl", "bl", "pip_tl", "pip_bl"} else (float(tr.get("x", 0.0) or 0.0) / max(1.0, width / 2.0)))
                        ty = 0.6 if pip in {"tl", "tr", "pip_tl", "pip_tr"} else (-0.6 if pip in {"bl", "br", "pip_bl", "pip_br"} else (-float(tr.get("y", 0.0) or 0.0) / max(1.0, height / 2.0)))
                        cs = jy.ClipSettings(alpha=max(0.0, min(1.0, float(tr.get("opacity", 1.0)))), rotation=float(tr.get("rotation", 0.0) or 0.0), scale_x=sc, scale_y=sc, transform_x=max(-2.0, min(2.0, tx)), transform_y=max(-2.0, min(2.0, ty)))
                    seg = jy.VideoSegment(mat, jy.Timerange(start_us, eff_dur_us), source_timerange=jy.Timerange(src_start_us, src_dur_us), speed=speed, volume=vol, clip_settings=cs)
                    for tr_raw in list(clip.get("transitions") or []):
                        tr_name = str(tr_raw.get("type") if isinstance(tr_raw, dict) else tr_raw)
                        jy_tr = _resolve_transition(tr_name)
                        if jy_tr is not None and seg.transition is None:
                            seg.add_transition(jy_tr)
                        elif tr_name:
                            unsupported.append(f"片段 {clip.get('id', aid)} 自定义转场 `{tr_name}` 未找到剪映 1:1 映射")
                for eff in list(clip.get("effects") or []):
                    ename = str(eff.get("type") or eff.get("name") if isinstance(eff, dict) else eff)
                    if ename:
                        unsupported.append(f"片段 {clip.get('id', aid)} 特效/滤镜 `{ename}` 需在剪映内按需重配")
                if clip.get("keyframes"):
                    unsupported.append(f"片段 {clip.get('id', aid)} 自定义关键帧动画未 1:1 导入剪映")
                script.add_segment(seg, track=tref)
                last_end_us = start_us + eff_dur_us
                clips_exported += 1
                added_on_track += 1
            if added_on_track > 0:
                tracks_exported.append(tid)

        script.save()
        content_path = draft_dir / "draft_content.json"
        content_obj = json.loads(content_path.read_text(encoding="utf-8"))
        for bucket in ("videos", "audios"):
            for item in (content_obj.get("materials") or {}).get(bucket) or []:
                raw_p = str(item.get("path") or "")
                if raw_p:
                    item["path"] = f"{_JY_DRAFT_PLACEHOLDER}{Path(raw_p).name}"
        content_path.write_text(json.dumps(content_obj, ensure_ascii=False, indent=2), encoding="utf-8")

        meta_path = draft_dir / "draft_meta_info.json"
        meta_obj = json.loads(meta_path.read_text(encoding="utf-8")) if meta_path.is_file() else {}
        meta_obj.update({"draft_id": uuid.uuid4().hex.upper(), "draft_name": project_title or draft_name, "draft_fold_path": "", "draft_root_path": "", "tm_duration": int(script.duration)})
        meta_path.write_text(json.dumps(meta_obj, ensure_ascii=False, indent=2), encoding="utf-8")

        compat_report = {
            "library": "pyJianYingDraft", "library_version": lib_ver,
            "upstream_library": str(cfg.get("upstream_library") or "GuanYixuan/pyJianYingDraft"),
            "tested_jianying_versions": list(cfg.get("tested_jianying_versions") or []),
            "draft_name": draft_name, "aspect": aspect, "canvas": [width, height], "fps": fps,
            "tracks_exported": tracks_exported, "clips_exported": clips_exported, "subtitles_exported": subtitles_exported,
            "materials_copied": materials_copied, "missing_assets": missing_assets,
            "supported_items": list(cfg.get("supported_features") or []),
            "unsupported_effects_list": list(dict.fromkeys(unsupported)),
        }
        (draft_dir / "compatibility_report.json").write_text(json.dumps(compat_report, ensure_ascii=False, indent=2), encoding="utf-8")

        out_zip.parent.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            for fp in sorted(draft_dir.rglob("*")):
                if fp.is_file():
                    zf.write(fp, arcname=f"{draft_name}/{fp.relative_to(draft_dir).as_posix()}")

    return {
        "zip_path": str(out_zip), "bytes": out_zip.stat().st_size if out_zip.is_file() else 0,
        "draft_name": draft_name, "tracks_exported": tracks_exported, "clips_exported": clips_exported,
        "subtitles_exported": subtitles_exported, "materials_count": len(materials_copied), "compatibility_report": compat_report,
    }
