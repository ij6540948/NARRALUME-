"""Native Shotcut / MLT XML multi-track timeline serializer with correct bottom-to-top compositing
(`V1=0 < V2/Alpha < T1 < Audio`), CJK dynamictext font, real `avfilter.*` effects, dialogue EQ,
keyframed music ducking, A/B `luma` transitions, and `loop=True` audio tiling.
"""
from __future__ import annotations

import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

from adapters.mlt_filters import affine_geometry_str, attach_audio_volume_and_fades, attach_color_filters, attach_dialogue_eq_and_ducking, attach_real_mlt_effects, mlt_consumer_codec_args
try:
    from adapters.studio_config import load_studio_settings
except ImportError:
    try:
        from adapters.workflow_loader import load_worker_studio_settings as load_studio_settings
    except ImportError:
        def load_studio_settings() -> dict[str, Any]:
            return {}


def flatten_compound_clips(timeline: dict[str, Any], clips: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Expand nested compound clips while faithfully propagating outer time offset, asset substitution, effects & trim."""
    compounds = timeline.get("compound_clips") or {}
    if not compounds:
        return clips
    out: list[dict[str, Any]] = []
    for c in clips:
        cid = c.get("compound_clip_id")
        comp = compounds.get(cid) if cid else None
        sub = (comp or {}).get("clips") if isinstance(comp, dict) else None
        if cid and sub:
            base_start = min(int(sc.get("timeline_start_frame", 0)) for sc in sub)
            outer_start = int(c.get("timeline_start_frame", base_start))
            delta = outer_start - base_start
            outer_end = outer_start + int(c["timeline_duration_frames"]) if c.get("timeline_duration_frames") else None
            outer_effects = list(c.get("effects") or [])
            rep_id = c.get("replacement_asset_id") or c.get("substitute_asset_id") or comp.get("substitute_asset_id")
            for sc in sub:
                child = dict(sc)
                new_start = max(0, int(sc.get("timeline_start_frame", 0)) + delta)
                new_dur = max(1, int(sc.get("timeline_duration_frames", 72)))
                if outer_end is not None:
                    if new_start >= outer_end:
                        continue
                    new_dur = max(1, min(new_dur, outer_end - new_start))
                child["timeline_start_frame"] = new_start
                child["timeline_duration_frames"] = new_dur
                if rep_id:
                    child["original_asset_id"] = sc.get("asset_id")
                    child["asset_id"] = str(rep_id)
                if outer_effects:
                    child["effects"] = [*(sc.get("effects") or []), *outer_effects]
                if c.get("color_config") and not sc.get("color_config"):
                    child["color_config"] = c["color_config"]
                if c.get("transform") and not sc.get("transform"):
                    child["transform"] = c["transform"]
                out.append(child)
        else:
            out.append(c)
    return out


def find_missing_timeline_assets(render_plan: dict[str, Any], asset_resolver: dict[str, Path]) -> list[dict[str, Any]]:
    """Return every non-muted video/graphic/audio clip whose referenced source file is missing on disk."""
    missing: list[dict[str, Any]] = []
    for trk in render_plan.get("tracks", []):
        if trk.get("muted"):
            continue
        tkind = str(trk.get("kind") or "video")
        if tkind == "subtitle":
            continue
        for c in flatten_compound_clips(render_plan, list(trk.get("clips", []))):
            aid = str(c.get("asset_id") or "")
            p = asset_resolver.get(aid)
            if not p or not p.is_file():
                missing.append({"track_id": str(trk.get("id") or ""), "kind": tkind, "clip_id": str(c.get("id") or ""), "asset_id": aid})
    return missing


def parse_clip_speed(clip: dict[str, Any]) -> tuple[float, bool]:
    sp = clip.get("speed")
    if isinstance(sp, dict):
        ratio = max(0.25, min(4.0, float(sp["rate"]))) if sp.get("rate") is not None else max(0.25, min(4.0, float(sp.get("num", 1) or 1) / max(0.01, float(sp.get("den", 1) or 1))))
        return ratio, bool(sp.get("reverse", False))
    if isinstance(sp, (int, float)) and sp > 0:
        return max(0.25, min(4.0, float(sp))), False
    return 1.0, False


def _build_media_producer(pid: str, path: Path, clip: dict[str, Any], trk: dict[str, Any], tkind: str, src_in: int, src_out: int, dur_f: int, width: int, height: int, fps: float, effect_map: dict[str, Any], out_dir: Path, *, mute_embedded_audio: bool = False) -> ET.Element:
    speed, is_rev = parse_clip_speed(clip)
    prod = ET.Element("producer", id=pid, **{"in": "0", "out": str(src_out)})
    ET.SubElement(prod, "property", name="length").text = str(src_out + 1)
    if abs(speed - 1.0) > 0.005 or is_rev:
        ET.SubElement(prod, "property", name="mlt_service").text = "timewarp"
        ET.SubElement(prod, "property", name="warp_speed").text = f"{(-speed if is_rev else speed):.4f}"
        ET.SubElement(prod, "property", name="resource").text = f"{(-speed if is_rev else speed):.4f}:{path}"
    else:
        ET.SubElement(prod, "property", name="mlt_service").text = "avformat"
        ET.SubElement(prod, "property", name="resource").text = str(path)
        ET.SubElement(prod, "property", name="eof").text = "pause"
    if mute_embedded_audio:
        ET.SubElement(prod, "property", name="audio_index").text = "-1"
    attach_real_mlt_effects(prod, list(clip.get("effects") or []), effect_map, pid)
    attach_color_filters(prod, clip.get("color_config"), f"cc_{pid}", out_dir=out_dir)
    if clip.get("transform") or clip.get("pip") or clip.get("keyframes"):
        tr_el = ET.SubElement(prod, "filter", id=f"affine_{pid}")
        ET.SubElement(tr_el, "property", name="mlt_service").text = "affine"
        if tkind == "graphic" or str(trk.get("id") or "").upper() != "V1":
            ET.SubElement(tr_el, "property", name="background").text = "colour:0x00000000"
        ET.SubElement(tr_el, "property", name="transition.geometry").text = affine_geometry_str(clip, width, height, fps)
        if abs(rot := float((clip.get("transform") or {}).get("rotation", 0.0) or 0.0)) > 0.01:
            ET.SubElement(tr_el, "property", name="transition.fix_rotate_x").text = f"{rot:.2f}"
    if tkind == "audio":
        gain = float(clip.get("gain", 1.0) or 1.0) * float(trk.get("gain", 1.0) or 1.0)
        attach_audio_volume_and_fades(prod, pid, gain, float(clip.get("fade_in_s", 0.0) or 0.0), float(clip.get("fade_out_s", 0.0) or 0.0), src_in, src_out, fps)
    return prod


def _mlt_track_sort_key(trk: dict[str, Any]) -> tuple[int, int]:
    """Strict bottom-to-top MLT compositing order: V1 base (0) < V2/Graphic overlays (1) < Subtitles (2) < Audio (3)."""
    tid, kind = str(trk.get("id") or "").upper(), str(trk.get("kind") or "video").lower()
    order = int(trk.get("order", 0) or 0)
    if tid == "V1" or (kind == "video" and not tid.startswith("V2") and order >= 1):
        return (0, order)
    if kind in {"video", "graphic"}:
        return (1, -order)
    if kind == "subtitle":
        return (2, order)
    return (3, order)


def export_mlt_xml(
    render_plan: dict[str, Any], asset_resolver: dict[str, Path], out_mlt: Path, width: int = 1920, height: int = 1080, fps: float = 24.0,
    *, title: str | None = None, burn_subtitles: bool = True, loudness_lufs: float | None = None, allow_missing_assets: bool = False,
) -> Path:
    """Serialize multi-track RenderPlan into strict Shotcut MLT XML (`V1=0 < V2/Alpha < T1/T2 < Audio`)."""
    if not allow_missing_assets:
        missing_assets = find_missing_timeline_assets(render_plan, asset_resolver)
        if missing_assets:
            ids = ", ".join(m["asset_id"] or m["clip_id"] for m in missing_assets[:5])
            raise FileNotFoundError(f"MISSING_SOURCE_ASSETS: 时间线包含 {len(missing_assets)} 个缺失源素材，拒绝静默缩短导出: {ids}")
    full_cfg = load_studio_settings()
    effect_map = (full_cfg.get("nle_presets") or {}).get("effect_filter_map") or {}
    tl_cfg = full_cfg.get("timeline_defaults") or {}
    sub_font = str(render_plan.get("subtitle_font_name") or tl_cfg.get("subtitle_font_name") or "Microsoft YaHei")
    sub_size = int(render_plan.get("subtitle_font_size") or tl_cfg.get("subtitle_font_size") or 42)
    root = ET.Element("mlt", LC_NUMERIC="C", version="7.0.0", title=str(title or render_plan.get("id", "narralume")))
    out_sp = str((render_plan.get("color_config") or {}).get("output_space") or (render_plan.get("color_config") or {}).get("color_space") or "709").lower()
    prof_cs = "2020" if "2020" in out_sp else ("601" if "601" in out_sp else "709")
    ET.SubElement(root, "profile", width=str(width), height=str(height), frame_rate_num=str(int(round(fps))), frame_rate_den="1", sample_aspect_num="1", sample_aspect_den="1", progressive="1", colorspace=prof_cs)
    audio_cfg = render_plan.get("audio_config") if isinstance(render_plan.get("audio_config"), dict) else {}
    enable_eq, enable_duck = bool(audio_cfg.get("dialogue_eq", True)), bool(audio_cfg.get("sidechain_ducking", True))
    dialogue_windows, a1_asset_ids = [], set()
    for trk in render_plan.get("tracks", []):
        if trk.get("muted") or str(trk.get("kind") or "") != "audio":
            continue
        if str(trk.get("id") or "").upper() == "A1" or "对话" in str(trk.get("name") or ""):
            for c in flatten_compound_clips(render_plan, list(trk.get("clips", []))):
                st = max(0, int(c.get("timeline_start_frame", 0)))
                dialogue_windows.append((st, st + max(1, int(c.get("timeline_duration_frames", 48)))))
                if c.get("asset_id"):
                    a1_asset_ids.add(str(c["asset_id"]))

    producers, playlists, track_entries, luma_windows = [], [], [], []
    p_idx, max_end_frame, sub_trk_idx = 0, 0, 0
    for trk in sorted(render_plan.get("tracks", []), key=_mlt_track_sort_key):
        if trk.get("muted"):
            continue
        tkind, tid = str(trk.get("kind") or "video"), str(trk.get("id", p_idx))
        if tkind == "subtitle" and not burn_subtitles:
            continue
        flat_clips = sorted(flatten_compound_clips(render_plan, list(trk.get("clips", []))), key=lambda c: int(c.get("timeline_start_frame", 0)))
        if tkind == "video" and len(flat_clips) >= 2 and any(bool(c.get("transitions")) for c in flat_clips[:-1]):
            pl_a, pl_b = ET.Element("playlist", id=f"playlist_{tid}_a"), ET.Element("playlist", id=f"playlist_{tid}_b")
            ET.SubElement(pl_a, "property", name="narralume:track_kind").text = "video"
            ET.SubElement(pl_b, "property", name="narralume:track_kind").text = "video_b_transition"
            cur_a, cur_b, cnt_a, cnt_b, pending_trans = 0, 0, 0, 0, None
            idx_a, idx_b = len(track_entries), len(track_entries) + 1
            for c_i, clip in enumerate(flat_clips):
                p = asset_resolver.get(str(clip.get("asset_id", "")))
                if not p or not p.is_file():
                    pending_trans = None
                    continue
                start_f, dur_f = max(0, int(clip.get("timeline_start_frame", 0))), max(1, int(clip.get("timeline_duration_frames", 72)))
                ov_f = 0
                if pending_trans is not None and start_f > 0:
                    ov_f = max(2, min(pending_trans[1], dur_f // 2, start_f))
                    luma_windows.append((idx_a, idx_b, start_f - ov_f, start_f - 1, (c_i % 2 == 0), pending_trans[0]))
                actual_start, actual_dur = start_f - ov_f, dur_f + ov_f
                src_in, src_out = max(0, int(clip.get("source_pts", 0))), max(0, int(clip.get("source_pts", 0))) + actual_dur - 1
                p_idx += 1
                pid = f"producer_{p_idx}"
                producers.append(_build_media_producer(pid, p, clip, trk, tkind, src_in, src_out, actual_dur, width, height, fps, effect_map, out_mlt.parent, mute_embedded_audio=(str(clip.get("asset_id", "")) in a1_asset_ids)))
                if c_i % 2 == 0:
                    if actual_start > cur_a:
                        ET.SubElement(pl_a, "blank", length=str(actual_start - cur_a))
                    ET.SubElement(pl_a, "entry", producer=pid, **{"in": str(src_in), "out": str(src_out)})
                    cur_a, cnt_a = actual_start + actual_dur, cnt_a + 1
                else:
                    if actual_start > cur_b:
                        ET.SubElement(pl_b, "blank", length=str(actual_start - cur_b))
                    ET.SubElement(pl_b, "entry", producer=pid, **{"in": str(src_in), "out": str(src_out)})
                    cur_b, cnt_b = actual_start + actual_dur, cnt_b + 1
                max_end_frame = max(max_end_frame, start_f + dur_f)
                t0 = (clip.get("transitions") or [None])[0]
                pending_trans = (str(t0.get("type") if isinstance(t0, dict) else t0), int(t0.get("duration_frames", 12)) if isinstance(t0, dict) else 12) if t0 else None
            if cnt_a > 0:
                playlists.append(pl_a)
                track_entries.append((len(track_entries), f"{tid}_a", "video"))
            if cnt_b > 0:
                playlists.append(pl_b)
                track_entries.append((len(track_entries), f"{tid}_b", "video_b_transition"))
            continue

        pl = ET.Element("playlist", id=f"playlist_{tid}")
        ET.SubElement(pl, "property", name="narralume:track_kind").text = tkind
        cursor_f, entry_count = 0, 0
        for clip in flat_clips:
            start_f, dur_f = max(0, int(clip.get("timeline_start_frame", 0))), max(1, int(clip.get("timeline_duration_frames", 72)))
            if start_f > cursor_f:
                ET.SubElement(pl, "blank", length=str(start_f - cursor_f))
                cursor_f = start_f
            if tkind == "subtitle":
                p_idx += 1
                pid = f"producer_{p_idx}"
                prod = ET.Element("producer", id=pid, **{"in": "0", "out": str(dur_f - 1)})
                ET.SubElement(prod, "property", name="length").text = str(dur_f)
                ET.SubElement(prod, "property", name="mlt_service").text = "color"
                ET.SubElement(prod, "property", name="resource").text = "0x00000000"
                f_txt = ET.SubElement(prod, "filter", id=f"sub_{p_idx}")
                sub_y = max(int(height * 0.06), int(height * (0.82 - sub_trk_idx * 0.14)))
                for k, v in (("mlt_service", "dynamictext"), ("family", str(clip.get("font_family") or sub_font)), ("size", str(int(clip.get("font_size") or sub_size))), ("fgcolour", "#ffffffff"), ("olcolour", "#cc000000"), ("outline", "2"), ("argument", str(clip.get("text") or clip.get("label") or "")), ("geometry", f"0/{sub_y}:{width}x{int(height * 0.14)}:100")):
                    ET.SubElement(f_txt, "property", name=k).text = v
                producers.append(prod)
                ET.SubElement(pl, "entry", producer=pid, **{"in": "0", "out": str(dur_f - 1)})
            else:
                p = asset_resolver.get(str(clip.get("asset_id", "")))
                if not p or not p.is_file():
                    continue
                p_idx += 1
                pid = f"producer_{p_idx}"
                src_in, src_out = max(0, int(clip.get("source_pts", 0))), max(0, int(clip.get("source_pts", 0))) + dur_f - 1
                producers.append(_build_media_producer(pid, p, clip, trk, tkind, src_in, src_out, dur_f, width, height, fps, effect_map, out_mlt.parent, mute_embedded_audio=(tkind == "video" and str(clip.get("asset_id", "")) in a1_asset_ids)))
                ET.SubElement(pl, "entry", producer=pid, **{"in": str(src_in), "out": str(src_out)})
                if tkind == "audio" and bool(clip.get("loop")) and max_end_frame > start_f + dur_f:
                    rem_cur = start_f + dur_f
                    while rem_cur < max_end_frame:
                        seg = min(dur_f, max_end_frame - rem_cur)
                        ET.SubElement(pl, "entry", producer=pid, **{"in": str(src_in), "out": str(src_in + seg - 1)})
                        rem_cur += seg
                    cursor_f, entry_count = rem_cur, entry_count + 1
                    continue
            entry_count, cursor_f = entry_count + 1, start_f + dur_f
            max_end_frame = max(max_end_frame, cursor_f)
        if entry_count > 0:
            if tkind == "subtitle":
                sub_trk_idx += 1
            attach_dialogue_eq_and_ducking(pl, tid, tkind, str(trk.get("name") or ""), dialogue_windows, enable_eq=enable_eq, enable_ducking=enable_duck)
            playlists.append(pl)
            track_entries.append((len(track_entries), tid, tkind))

    for el in (*producers, *playlists):
        root.append(el)

    tractor = ET.SubElement(root, "tractor", id="tractor0", **({"in": "0", "out": str(max_end_frame - 1)} if max_end_frame > 0 else {}))
    multitrack = ET.SubElement(tractor, "multitrack")
    for _, tid, _ in track_entries:
        ET.SubElement(multitrack, "track", producer=f"playlist_{tid}")

    attach_color_filters(tractor, render_plan.get("color_config"), "filter_global", out_dir=out_mlt.parent)
    if loudness_lufs is not None and any(k == "audio" for _, _, k in track_entries):
        ln = ET.SubElement(tractor, "filter", id="filter_global_loudnorm")
        for k, v in (("mlt_service", "avfilter.loudnorm"), ("av.I", f"{float(loudness_lufs):.1f}"), ("av.TP", "-1.0")):
            ET.SubElement(ln, "property", name=k).text = v

    base_video_idx = next((idx for idx, _, k in track_entries if k == "video"), 0)
    b_trans_indices = {b_i for _, b_i, *_ in luma_windows}
    for lw_i, (a_i, b_i, in_f, out_f, rev, t_type) in enumerate(luma_windows):
        tr = ET.SubElement(tractor, "transition", id=f"trans_luma_{lw_i}", **{"in": str(in_f), "out": str(out_f)})
        for k, v in (("a_track", str(a_i)), ("b_track", str(b_i)), ("mlt_service", "luma"), ("softness", "0.02" if "wipe" in t_type.lower() else "0.1")):
            ET.SubElement(tr, "property", name=k).text = v
        if rev:
            ET.SubElement(tr, "property", name="reverse").text = "1"
    for b_i in sorted(b_trans_indices):
        wins, cur = sorted((in_f, out_f) for _, bi, in_f, out_f, _, _ in luma_windows if bi == b_i), 0
        for s_i, (w_in, w_out) in enumerate(wins):
            if w_in > cur:
                tr = ET.SubElement(tractor, "transition", id=f"trans_b_blend_{b_i}_{s_i}", **{"in": str(cur), "out": str(w_in - 1)})
                for k, v in (("a_track", str(base_video_idx)), ("b_track", str(b_i)), ("mlt_service", "frei0r.cairoblend")):
                    ET.SubElement(tr, "property", name=k).text = v
            cur = w_out + 1
        if max_end_frame > cur:
            tr = ET.SubElement(tractor, "transition", id=f"trans_b_blend_{b_i}_tail", **{"in": str(cur), "out": str(max_end_frame - 1)})
            for k, v in (("a_track", str(base_video_idx)), ("b_track", str(b_i)), ("mlt_service", "frei0r.cairoblend")):
                ET.SubElement(tr, "property", name=k).text = v
        tr_am = ET.SubElement(tractor, "transition", id=f"trans_b_mix_{b_i}")
        for k, v in (("a_track", str(base_video_idx)), ("b_track", str(b_i)), ("mlt_service", "mix"), ("always_active", "1")):
            ET.SubElement(tr_am, "property", name=k).text = v

    for idx, _, tkind in track_entries:
        if idx == base_video_idx or idx in b_trans_indices:
            continue
        a_t, b_t = (base_video_idx, idx) if idx > base_video_idx else (idx, base_video_idx)
        if tkind in {"video", "graphic", "subtitle"}:
            tr = ET.SubElement(tractor, "transition", id=f"trans_blend_{idx}")
            for k, v in (("a_track", str(a_t)), ("b_track", str(b_t)), ("mlt_service", "frei0r.cairoblend")):
                ET.SubElement(tr, "property", name=k).text = v
        elif tkind == "audio":
            tr = ET.SubElement(tractor, "transition", id=f"trans_mix_{idx}")
            for k, v in (("a_track", str(a_t)), ("b_track", str(b_t)), ("mlt_service", "mix"), ("always_active", "1")):
                ET.SubElement(tr, "property", name=k).text = v

    out_mlt.parent.mkdir(parents=True, exist_ok=True)
    ET.ElementTree(root).write(out_mlt, encoding="utf-8", xml_declaration=True)
    return out_mlt


__all__ = ["flatten_compound_clips", "find_missing_timeline_assets", "parse_clip_speed", "mlt_consumer_codec_args", "export_mlt_xml"]
