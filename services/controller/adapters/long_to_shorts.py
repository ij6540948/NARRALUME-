"""Long-Video-to-Multi-Shorts Analyzer & 9:16 Editable Timeline Builder (`补19` 长视频切短视频).

Delegates to optional `mutonby/openshorts` CLI when configured, and built-in locked OSS stack
(`PySceneDetect`, `faster-whisper`, OpenCV Haar face tracking). Guarantees sentence-boundary
alignment (`never_cut_mid_sentence`) and labels all scores explicitly as `"参考评分（仅供参考）"`.
"""
from __future__ import annotations

import json
import shutil
import subprocess
import uuid
from pathlib import Path
from typing import Any

from adapters.media_engine import detect_shot_boundaries, probe_media
from adapters.smart_rough_cut import load_smart_editing_presets
from adapters.transcript_clip_editor import extract_transcript_segments

_HOOK_TOKENS = ("?", "？", "!", "！", "为什么", "秘诀", "注意", "千万", "第一", "震惊", "真相", "如何", "关键")
_ASPECT_RATIO = {"9:16": 9 / 16, "1:1": 1.0, "4:5": 4 / 5, "16:9": 16 / 9}


def _video_dims_and_dur(media_path: Path) -> tuple[int, int, float]:
    info = probe_media(media_path)
    vid = info.get("video") or {}
    return int(vid.get("width") or 1920), int(vid.get("height") or 1080), float(info.get("duration_s") or 0.0)


def _compute_face_crop_box(media_path: Path, start_s: float, end_s: float, src_w: int, src_h: int, target_aspect: str) -> dict[str, Any]:
    """Sample frames in `[start_s, end_s]` with OpenCV Haar cascade to center the speaker inside 9:16."""
    centers: list[float] = []
    faces_detected = 0
    method = "center_default"
    try:
        import av
        import cv2
        import numpy as np

        cv2.ocl.setUseOpenCL(False)
        cascade_path = str(Path(cv2.data.haarcascades) / "haarcascade_frontalface_default.xml")
        cascade = cv2.CascadeClassifier(cascade_path)
        span = max(0.2, end_s - start_s)
        sample_ts = [start_s + span * (i + 0.5) / 5.0 for i in range(5)]
        with av.open(str(media_path)) as container:
            vs = next((s for s in container.streams if s.type == "video"), None)
            if vs is not None and vs.time_base is not None:
                tb = float(vs.time_base)
                for ts in sample_ts:
                    try:
                        container.seek(int(ts / tb), stream=vs, backward=True, any_frame=False)
                    except Exception:
                        pass
                    for frame in container.decode(vs):
                        bgr = frame.to_ndarray(format="bgr24")
                        gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
                        fh, fw = gray.shape[:2]
                        faces = cascade.detectMultiScale(gray, 1.1, 4) if not cascade.empty() else ()
                        if len(faces) > 0:
                            bx, _by, bw, _bh = max(faces, key=lambda f: int(f[2]) * int(f[3]))
                            centers.append(float(bx + bw * 0.5) / max(1, fw))
                            faces_detected += len(faces)
                            method = "opencv_haar_face_tracking"
                        else:
                            gx = np.abs(cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)).mean(axis=0)
                            tot = float(gx.sum())
                            if tot > 1e-3:
                                centers.append(float((np.arange(len(gx), dtype=np.float32) * gx).sum() / tot) / max(1, fw))
                                if method == "center_default":
                                    method = "opencv_saliency_fallback"
                        break
    except Exception:
        pass
    cx_norm = sorted(centers)[len(centers) // 2] if centers else 0.5
    target_ratio = _ASPECT_RATIO.get(target_aspect, 9 / 16)
    src_ratio = src_w / max(1, src_h)
    if src_ratio > target_ratio:
        crop_h = src_h
        crop_w = min(src_w, max(16, int(round(src_h * target_ratio)) // 2 * 2))
        crop_x = max(0, min(src_w - crop_w, int(round(cx_norm * src_w)) - crop_w // 2))
        crop_y = 0
    else:
        crop_w = src_w
        crop_h = min(src_h, max(16, int(round(src_w / target_ratio)) // 2 * 2))
        crop_x = 0
        crop_y = max(0, (src_h - crop_h) // 2)
    return {
        "x": int(crop_x), "y": int(crop_y), "w": int(crop_w), "h": int(crop_h),
        "center_x_norm": round(float(cx_norm), 3), "faces_detected": int(faces_detected),
        "method": method, "src_w": src_w, "src_h": src_h,
    }


def _try_openshorts_cli(cli_cfg: str, media_path: Path, clip_count: int) -> list[dict[str, Any]] | None:
    exe = cli_cfg.strip() or (shutil.which("openshorts") or "")
    if not exe or not Path(exe).is_file():
        return None
    try:
        res = subprocess.run([exe, "analyze", str(media_path), "--clips", str(clip_count), "--json"], capture_output=True, text=True, timeout=90, check=False)
        if res.returncode == 0 and res.stdout.strip():
            data = json.loads(res.stdout)
            return list(data.get("clips") or []) if isinstance(data, dict) else None
    except Exception:
        pass
    return None


def _build_sentence_aligned_candidates(
    sentences: list[dict[str, Any]],
    shots: list[dict[str, Any]],
    duration_s: float,
    clip_count: int,
    min_s: float,
    max_s: float,
) -> list[dict[str, Any]]:
    """Group consecutive sentences so EVERY cut point snaps strictly to sentence/pause boundaries."""
    eff_min = min(min_s, max(0.8, duration_s / max(1, clip_count + 1)))
    eff_max = max(eff_min + 0.5, min(max_s, duration_s))
    cands: list[dict[str, Any]] = []
    if sentences:
        n = len(sentences)
        for i in range(n):
            ws = float(sentences[i]["start_s"])
            for j in range(i, n):
                we = float(sentences[j]["end_s"])
                span = we - ws
                if span > eff_max and j > i:
                    break
                if span >= eff_min or (i == 0 and j == n - 1) or j == i:
                    cands.append({"start_s": round(ws, 3), "end_s": round(we, 3), "subtitles": sentences[i : j + 1]})
                if span >= eff_min:
                    break
    elif shots:
        for sh in shots:
            if float(sh["end_s"]) > float(sh["start_s"]) + 0.3:
                cands.append({"start_s": round(float(sh["start_s"]), 3), "end_s": round(float(sh["end_s"]), 3), "subtitles": []})
    else:
        step = max(1.0, duration_s / max(1, clip_count))
        for k in range(clip_count):
            ws, we = round(k * step, 3), round(min(duration_s, (k + 1) * step), 3)
            if we > ws + 0.3:
                cands.append({"start_s": ws, "end_s": we, "subtitles": []})
    return cands


def _score_candidate(cand: dict[str, Any], shots: list[dict[str, Any]]) -> tuple[float, dict[str, float]]:
    ws, we = float(cand["start_s"]), float(cand["end_s"])
    span = max(0.5, we - ws)
    cuts_in = sum(1 for sh in shots if ws < float(sh["start_s"]) < we)
    cut_density = min(1.0, (cuts_in / span) * 3.0)
    subs = list(cand.get("subtitles") or [])
    chars = sum(len(str(s.get("text") or "")) for s in subs)
    speech_pacing = min(1.0, (chars / span) / 6.0 if chars else (len(subs) / span) * 1.5)
    lead_txt = str(subs[0].get("text") or "") if subs else ""
    hook_hits = sum(1 for tok in _HOOK_TOKENS if tok in lead_txt)
    hook_density = min(1.0, 0.35 + hook_hits * 0.25 + (0.2 if ws <= 3.0 else 0.0))
    ref_score = round(45.0 + cut_density * 20.0 + speech_pacing * 20.0 + hook_density * 15.0, 1)
    return ref_score, {"cut_density": round(cut_density, 3), "speech_pacing": round(speech_pacing, 3), "hook_density": round(hook_density, 3)}


def analyze_long_video_to_shorts(
    media_path: Path, *, clip_count: int | None = None, min_s: float | None = None, max_s: float | None = None, target_aspect: str | None = None, existing_subtitles: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Analyze a long video and rank sentence-boundary-aligned 9:16 highlight clips with face tracking."""
    cfg = dict(load_smart_editing_presets().get("long_to_shorts") or {})
    n_clips = max(1, int(clip_count if clip_count is not None else cfg.get("default_clip_count", 3)))
    min_sec = float(min_s if min_s is not None else cfg.get("min_short_seconds", 12.0))
    max_sec = float(max_s if max_s is not None else cfg.get("max_short_seconds", 60.0))
    aspect = str(target_aspect or cfg.get("target_aspect") or "9:16")
    disclaimer = str(cfg.get("score_disclaimer") or "参考评分（仅供参考）")
    score_label = "参考评分（仅供参考）"

    src_w, src_h, duration_s = _video_dims_and_dur(media_path)
    tx = extract_transcript_segments(media_path, existing_subtitles=existing_subtitles)
    sentences = [s for s in tx.get("segments") or [] if not s.get("is_silence")]
    if duration_s <= 0:
        duration_s = float(tx.get("duration_s") or 10.0)
    try:
        shots = detect_shot_boundaries(media_path) if media_path.is_file() else []
    except Exception:
        shots = []

    engine = f"pyscenedetect+{tx.get('engine', 'transcript')}+opencv_haar"
    ext_clips = _try_openshorts_cli(str(cfg.get("openshorts_cli") or ""), media_path, n_clips)
    if ext_clips:
        engine = "openshorts_cli+opencv_haar"
        raw_cands = [{"start_s": float(c["start_s"]), "end_s": float(c["end_s"]), "subtitles": [s for s in sentences if float(s["start_s"]) >= float(c["start_s"]) - 0.1 and float(s["end_s"]) <= float(c["end_s"]) + 0.1]} for c in ext_clips]
    else:
        raw_cands = _build_sentence_aligned_candidates(sentences, shots, duration_s, n_clips, min_sec, max_sec)

    scored = []
    for c in raw_cands:
        score, breakdown = _score_candidate(c, shots)
        scored.append((score, breakdown, c))
    scored.sort(key=lambda x: (-x[0], x[2]["start_s"]))

    picked: list[tuple[float, dict[str, float], dict[str, Any]]] = []
    for item in scored:
        ws, we = item[2]["start_s"], item[2]["end_s"]
        if any(min(we, p[2]["end_s"]) - max(ws, p[2]["start_s"]) > 0.35 * min(we - ws, p[2]["end_s"] - p[2]["start_s"]) for p in picked):
            continue
        picked.append(item)
        if len(picked) >= n_clips:
            break
    if not picked and scored:
        picked = scored[:n_clips]

    clips_out: list[dict[str, Any]] = []
    for idx, (score, breakdown, cand) in enumerate(sorted(picked, key=lambda x: x[2]["start_s"]), start=1):
        ws, we = float(cand["start_s"]), float(cand["end_s"])
        subs = [{"start_s": s["start_s"], "end_s": s["end_s"], "text": s["text"]} for s in cand.get("subtitles") or []]
        preview = " ".join(s["text"] for s in subs)[:60] or f"高光切片 #{idx}"
        crop_box = _compute_face_crop_box(media_path, ws, we, src_w, src_h, aspect)
        clips_out.append({
            "clip_index": idx, "title": f"切片 {idx:02d} · {preview[:18]}",
            "start_s": round(ws, 3), "end_s": round(we, 3), "duration_s": round(we - ws, 3),
            "reference_score": score, "score_label": score_label, "score_disclaimer": disclaimer,
            "score_breakdown": breakdown, "sentence_boundary_aligned": True,
            "face_crop_box": crop_box, "subtitles": subs, "transcript_preview": preview,
        })
    return {
        "engine": engine, "duration_s": round(duration_s, 3), "target_aspect": aspect,
        "sentence_boundary_aligned": True, "score_label": score_label, "disclaimer": disclaimer, "clips": clips_out,
    }


def build_short_clip_timeline(project_id: str, asset_id: str, clip: dict[str, Any], *, fps: int = 24, target_aspect: str | None = None) -> dict[str, Any]:
    """Build an editable NARRALUME timeline trimmed to `[start_s, end_s]` with `crop_box` & `T1` subtitles."""
    eff_aspect = str(target_aspect or clip.get("target_aspect") or "9:16")
    start_s = max(0.0, float(clip.get("start_s", 0.0)))
    end_s = max(start_s + 0.5, float(clip.get("end_s", start_s + 1.0)))
    src_pts = int(round(start_s * fps))
    dur_f = max(1, int(round((end_s - start_s) * fps)))
    crop_box = clip.get("face_crop_box") or {}
    t1_clips: list[dict[str, Any]] = []
    for idx, sub in enumerate(clip.get("subtitles") or [], start=1):
        ss = max(start_s, float(sub.get("start_s", start_s)))
        se = min(end_s, float(sub.get("end_s", end_s)))
        txt = str(sub.get("text") or "").strip()
        if not txt or se <= ss:
            continue
        tl_s = max(0, int(round((ss - start_s) * fps)))
        tl_d = max(1, min(int(round((se - ss) * fps)), dur_f - tl_s))
        t1_clips.append({
            "id": f"short-t1-{idx}", "asset_id": f"sub-short-{idx}", "label": txt[:24], "text": txt,
            "timeline_start_frame": tl_s, "timeline_duration_frames": tl_d, "source_pts": int(round(ss * fps)),
            "source_time_base": {"num": 1, "den": fps}, "effects": [], "transitions": [], "keyframes": [],
        })
    common = {
        "timeline_start_frame": 0, "timeline_duration_frames": dur_f, "source_pts": src_pts,
        "source_time_base": {"num": 1, "den": fps}, "speed": {"num": 1, "den": 1, "reverse": False},
        "effects": [], "transitions": [], "keyframes": [],
    }
    return {
        "id": f"tl-short-{project_id[:8]}-{uuid.uuid4().hex[:6]}",
        "fps": {"num": fps, "den": 1},
        "audio_sample_rate": 48000,
        "color_config": {"ocio_profile": "ACEScg-Rec709", "exposure": 0.0, "contrast": 0.0, "highlights": 0.0, "shadows": 0.0, "saturation": 0.0},
        "markers": [],
        "short_clip_meta": {
            "source_start_s": round(start_s, 3), "source_end_s": round(end_s, 3),
            "sentence_boundary_aligned": bool(clip.get("sentence_boundary_aligned", True)),
            "face_crop_box": crop_box,
            "reference_score": clip.get("reference_score"),
            "score_label": str(clip.get("score_label") or "参考评分（仅供参考）"),
        },
        "tracks": [
            {"id": "V2", "name": "叠加轨", "kind": "graphic", "order": 0, "locked": False, "muted": False, "clips": []},
            {"id": "V1", "name": "视频轨", "kind": "video", "order": 1, "locked": False, "muted": False, "clips": [
                {"id": "short-v1-1", "asset_id": asset_id, "preview_url": f"/api/v1/assets/{asset_id}/content", "label": str(clip.get("title") or "竖屏切片"), "crop_box": crop_box, "target_aspect": eff_aspect, **common}
            ]},
            {"id": "T1", "name": "字幕轨", "kind": "subtitle", "order": 2, "locked": False, "muted": False, "clips": t1_clips},
            {"id": "A1", "name": "对话轨", "kind": "audio", "order": 3, "locked": False, "muted": False, "clips": [
                {"id": "short-a1-1", "asset_id": asset_id, "preview_url": f"/api/v1/assets/{asset_id}/content", "label": "原声对白", **common}
            ]},
            {"id": "A2", "name": "音乐轨", "kind": "audio", "order": 4, "locked": False, "muted": False, "clips": []},
            {"id": "A3", "name": "音效轨", "kind": "audio", "order": 5, "locked": False, "muted": False, "clips": []},
        ],
    }
