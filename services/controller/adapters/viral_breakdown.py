"""Viral creative factory adapter: zero-fabrication REA-Video shot/audio/multimodal decomposition."""
from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Any

from adapters.cognition_router import invoke_cognition_json
from adapters.media_engine import analyze_audio_features, detect_shot_boundaries, find_ffmpeg_binary, probe_media
from adapters.playbook_loader import repo_root
from adapters.timeline_compositor import extract_frame_png
from adapters.viral_adapt_svml import (
    adapt_recipe_cross_market,
    check_multimodal_originality,
    check_originality_similarity,
    compute_image_dhash,
    expand_svml_variants,
)
from adapters.viral_cohorts_io import (
    compute_cohort_ranking,
    merge_reference_aux_result,
    parse_fps,
    render_remotion_variant,
    render_video_md_blueprint,
)


def vendor_engine_status() -> dict[str, Any]:
    """Report actual presence of locked upstream REA-Video, Hypit, Screenwriting & OpenReel repos."""
    root = repo_root() / "vendor"
    return {
        "rea_video_present": (root / "rea-video" / "rea_video" / "videomd.py").is_file(),
        "hypit_present": (root / "hypit" / "packages").is_dir(),
        "screenwriting_skills_present": (root / "screenwriting-skills").is_dir(),
        "openreel_core_present": (root / "openreel-video" / "packages" / "core" / "src" / "index.ts").is_file(),
    }


def analyze_reference_media(
    video_path: Path | None,
    work_dir: Path,
    source_sha256: str,
    active_provider: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Run REAL shot detection, keyframe dHash extraction, librosa audio analysis & honest missingness reporting.

    STRICT HONESTY RULE: NEVER fabricate 0-3s/3-9s/9-15s shots or 0.96 confidence when no video file exists!
    """
    work_dir.mkdir(parents=True, exist_ok=True)
    if not video_path or not video_path.is_file():
        return {
            "media_observed": False,
            "shots": [{"shot_id": "unobserved_media_missing", "start_tick": 0, "end_tick": 0, "start_s": 0.0, "end_s": 0.0, "keyframe_asset_ids": []}],
            "keyframe_files": [],
            "keyframe_dhashes": [],
            "audio_features": None,
            "probe": {"media_present": False},
            "timebase": "24/1",
            "evidence": [
                {
                    "field": "media_availability",
                    "source_sha256": source_sha256,
                    "start_tick": 0,
                    "end_tick": 0,
                    "kind": "unknown",
                    "text": "未提供本地可解码参考视频文件，镜头切分、音画节奏与语义拆解均未执行（NOT_RUN），严禁伪造实测镜头或置信度",
                    "confidence": None,
                    "method": "unobserved_missing_media",
                    "engine_lock": "pyav-probe",
                    "asset_ids": [],
                    "documented_source": None,
                }
            ],
            "narrative_summary": {"status": "NOT_RUN", "reason": "missing_local_video_file"},
            "semantics_status": "NOT_RUN",
        }

    probe_info = probe_media(video_path)
    if probe_info.get("probe_error") or not probe_info.get("video"):
        return {
            "media_observed": False,
            "shots": [{"shot_id": "unreadable_video", "start_tick": 0, "end_tick": 0, "start_s": 0.0, "end_s": 0.0, "keyframe_asset_ids": []}],
            "keyframe_files": [],
            "keyframe_dhashes": [],
            "audio_features": None,
            "probe": probe_info,
            "timebase": "24/1",
            "evidence": [
                {
                    "field": "media_decode",
                    "source_sha256": source_sha256,
                    "start_tick": 0,
                    "end_tick": 0,
                    "kind": "unknown",
                    "text": f"参考视频无法解码或无视频轨：{probe_info.get('probe_error') or 'no video stream'}",
                    "confidence": None,
                    "method": "pyav_probe_error",
                    "engine_lock": str(probe_info.get("engine") or "pyav"),
                    "asset_ids": [],
                    "documented_source": None,
                }
            ],
            "narrative_summary": {"status": "BLOCKED", "reason": probe_info.get("probe_error") or "no_video_stream"},
            "semantics_status": "BLOCKED",
        }

    timebase = str(probe_info["video"].get("fps") or "24/1")
    fps_val = parse_fps(timebase)
    dur_s = float(probe_info.get("duration_s") or 0.0)
    detected = detect_shot_boundaries(video_path)
    single_take = False
    if not detected:
        single_take = True
        end_t = max(1, int(round(max(0.1, dur_s) * fps_val)))
        detected = [{"shot_id": "shot_001", "start_tick": 0, "end_tick": end_t, "start_s": 0.0, "end_s": round(dur_s, 3), "keyframe_asset_ids": []}]

    ffmpeg = find_ffmpeg_binary("ffmpeg")
    shots: list[dict[str, Any]] = []
    keyframe_files: list[tuple[int, Path]] = []
    keyframe_dhashes: list[str] = []
    for idx, d in enumerate(detected[:32]):
        s_start, s_end = float(d.get("start_s", 0.0)), float(d.get("end_s", dur_s))
        sh_obj: dict[str, Any] = {
            "shot_id": d["shot_id"],
            "start_tick": int(d["start_tick"]),
            "end_tick": int(d["end_tick"]),
            "start_s": round(s_start, 3),
            "end_s": round(s_end, 3),
            "duration_s": round(max(0.0, s_end - s_start), 3),
            "keyframe_asset_ids": [],
            "asr_lines": [],
            "ocr_lines": [],
        }
        if ffmpeg:
            mid_s = max(0.0, (s_start + s_end) / 2.0)
            kf = work_dir / f"ref_kf_{idx + 1:03d}.png"
            try:
                extract_frame_png(ffmpeg, video_path, mid_s, kf)
                keyframe_files.append((idx, kf))
                dh = compute_image_dhash(kf)
                if dh:
                    sh_obj["keyframe_dhash"] = dh
                    keyframe_dhashes.append(dh)
            except Exception:
                pass
        shots.append(sh_obj)

    audio_features: dict[str, Any] | None = None
    if probe_info.get("audio"):
        try:
            audio_src = video_path
            if ffmpeg and video_path.suffix.lower() not in {".wav", ".flac", ".ogg"}:
                extracted_wav = work_dir / "ref_audio.wav"
                res = subprocess.run([ffmpeg, "-y", "-i", str(video_path), "-vn", "-ac", "1", "-ar", "22050", str(extracted_wav)], capture_output=True, timeout=60, check=False)
                if res.returncode == 0 and extracted_wav.is_file() and extracted_wav.stat().st_size > 100:
                    audio_src = extracted_wav
            audio_features = analyze_audio_features(audio_src)
        except Exception:
            audio_features = None

    kf_paths = [p for _, p in keyframe_files[:6]]
    ai_res = invoke_cognition_json(
        '你是 REA-Video 爆款结构逆向分析师（仅提取抽象节奏、景别与情绪曲线，严禁复制原片台词或画面）。严格输出 JSON：{"narrative_arc":"...","hook_strategy":"...","structural_attribution":["..."],"shot_semantics":[{"shot_id":"shot_001","framing":"...","emotion":"...","function":"hook|escalation|turning_point|payoff"}],"evidence":[{"field":"hook_pacing|camera_rhythm|turning_point|emotional_arc","text":"...","confidence":0.82}]}',
        f"实测镜头列表（共{len(shots)}镜，总长{dur_s:.2f}s，fps={timebase}）：{shots}\n音频实测特征：{audio_features or '无音轨'}\n视频流元数据：{probe_info.get('video')}",
        active_provider=active_provider,
        image_paths=kf_paths if kf_paths else None,
    )

    evidence: list[dict[str, Any]] = []
    avg_dur = round(sum(max(0.01, s["duration_s"]) for s in shots) / max(1, len(shots)), 2)
    first_dur = round(shots[0]["duration_s"], 2)
    obs_text = (
        f"实测解码总长 {dur_s:.2f}s，检测到 {len(shots)} 镜"
        + ("（连续单镜头无硬切）" if single_take else f"（平均单镜 {avg_dur}s，首镜 {first_dur}s）")
        + (f"，音频 BPM≈{audio_features['estimated_bpm']} / RMS={audio_features['rms_level']}" if audio_features else "，无音轨")
    )
    evidence.append({
        "field": "hook_pacing",
        "source_sha256": source_sha256,
        "start_tick": shots[0]["start_tick"],
        "end_tick": shots[0]["end_tick"],
        "kind": "observed",
        "text": obs_text,
        "confidence": 1.0,
        "method": "pyav+pyscenedetect+librosa",
        "engine_lock": "scenedetect-0.7.4",
        "asset_ids": [],
        "documented_source": "vendor/rea-video",
    })

    if ai_res["ok"] and isinstance(ai_res["data"], dict):
        sem_by_id = {str(x.get("shot_id")): x for x in (ai_res["data"].get("shot_semantics") or []) if isinstance(x, dict)}
        for sh in shots:
            if sh["shot_id"] in sem_by_id:
                sh["semantics"] = sem_by_id[sh["shot_id"]]
        for i, ev in enumerate((ai_res["data"].get("evidence") or [])[:8]):
            sh = shots[min(i, len(shots) - 1)]
            conf = max(0.1, min(0.95, float(ev.get("confidence") or 0.75)))
            evidence.append({
                "field": str(ev.get("field") or "narrative_beat"),
                "source_sha256": source_sha256,
                "start_tick": sh["start_tick"],
                "end_tick": sh["end_tick"],
                "kind": "inferred",
                "text": str(ev.get("text") or ""),
                "confidence": conf,
                "method": ai_res["route_source"],
                "engine_lock": "rea-video+cognition",
                "asset_ids": [],
                "documented_source": "vendor/rea-video",
            })

    summary = (ai_res["data"] or {}) if ai_res["ok"] else {
        "avg_shot_seconds": avg_dur,
        "first_shot_seconds": first_dur,
        "shot_count": len(shots),
        "single_continuous_shot": single_take,
        "structural_attribution": [
            f"首镜时长 {first_dur}s（{'强3秒快切钩子' if first_dur <= 3.2 else '慢入叙事镜头'}）",
            f"全片切镜密度 {round(len(shots) / max(1.0, dur_s), 2)} 镜/秒",
        ],
    }
    return {
        "media_observed": True,
        "shots": shots,
        "keyframe_files": keyframe_files,
        "keyframe_dhashes": keyframe_dhashes,
        "audio_features": audio_features,
        "probe": probe_info,
        "timebase": timebase,
        "evidence": evidence,
        "narrative_summary": summary,
        "semantics_status": "COMPLETE" if ai_res["ok"] else "OBSERVED_ONLY",
    }


__all__ = [
    "vendor_engine_status",
    "compute_cohort_ranking",
    "analyze_reference_media",
    "merge_reference_aux_result",
    "render_video_md_blueprint",
    "render_remotion_variant",
    "adapt_recipe_cross_market",
    "check_originality_similarity",
    "check_multimodal_originality",
    "expand_svml_variants",
]
