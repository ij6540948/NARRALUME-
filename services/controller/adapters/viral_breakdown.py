"""Viral creative factory adapter: upstream `vendor/rea-video` decomposition + full-film batched VLM semantics."""
from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any

from adapters.cognition_router import invoke_cognition_json, is_live_cognition_available, max_vlm_images
from adapters.media_engine import analyze_audio_features, detect_shot_boundaries, find_ffmpeg_binary, probe_media
from adapters.rea_video_bridge import run_rea_video_decompose as _run_rea_video_decompose, vendor_engine_status
run_rea_video_decompose = _run_rea_video_decompose
from adapters.timeline_compositor import extract_frame_png
from adapters.viral_series_breakdown import select_shots_for_deep_analysis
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


def _unobserved_result(source_sha256: str, shot_id: str, reason: str, status: str, probe: dict[str, Any], method: str, engine_lock: str) -> dict[str, Any]:
    return {
        "media_observed": False,
        "shots": [{"shot_id": shot_id, "start_tick": 0, "end_tick": 0, "start_s": 0.0, "end_s": 0.0, "keyframe_asset_ids": []}],
        "keyframe_files": [], "keyframe_dhashes": [], "audio_features": None, "probe": probe, "timebase": "24/1",
        "evidence": [{"field": "media_availability" if status == "NOT_RUN" else "media_decode", "source_sha256": source_sha256, "start_tick": 0, "end_tick": 0, "kind": "unknown", "text": reason, "confidence": None, "method": method, "engine_lock": engine_lock, "asset_ids": [], "documented_source": None}],
        "narrative_summary": {"status": status, "reason": method},
        "semantics_status": status,
    }


def analyze_reference_media(
    video_path: Path | None,
    work_dir: Path,
    source_sha256: str,
    active_provider: dict[str, Any] | None = None,
    *,
    lang: str = "zh",
    requested_tracks: list[str] | None = None,
    run_vlm: bool = True,
    goal_profile: str | None = None,
    force_full_shot: bool = False,
) -> dict[str, Any]:
    """Run upstream `vendor/rea-video` decomposition + keyframe dHash + librosa audio + full-film batched VLM semantics."""
    work_dir.mkdir(parents=True, exist_ok=True)
    if not video_path or not video_path.is_file():
        return _unobserved_result(source_sha256, "unobserved_media_missing", "未提供本地可解码参考视频文件，镜头切分、音画节奏与语义拆解均未执行（NOT_RUN），严禁伪造实测镜头或置信度", "NOT_RUN", {"media_present": False}, "unobserved_missing_media", "pyav-probe")

    probe_info = probe_media(video_path)
    if probe_info.get("probe_error") or not probe_info.get("video"):
        return _unobserved_result(source_sha256, "unreadable_video", f"参考视频无法解码或无视频轨：{probe_info.get('probe_error') or 'no video stream'}", "BLOCKED", probe_info, "pyav_probe_error", str(probe_info.get("engine") or "pyav"))

    timebase = str(probe_info["video"].get("fps") or "24/1")
    fps_val, dur_s = parse_fps(timebase), float(probe_info.get("duration_s") or 0.0)
    rea_out = _run_rea_video_decompose(video_path, work_dir / "rea_video_run", lang=lang, requested_tracks=requested_tracks)
    rea_shots = ((rea_out or {}).get("result") or {}).get("shots") or []
    rea_used, rea_video_md = bool(rea_shots), (rea_out or {}).get("video_md")

    detected: list[dict[str, Any]] = []
    if rea_used:
        for idx, rs in enumerate(rea_shots, start=1):
            st_s, en_s = float(rs.get("start", 0.0)), float(rs.get("end", dur_s))
            detected.append({
                "shot_id": f"shot_{idx:03d}", "start_tick": int(round(st_s * fps_val)),
                "end_tick": max(int(round(st_s * fps_val)) + 1, int(round(en_s * fps_val))),
                "start_s": round(st_s, 3), "end_s": round(en_s, 3), "transition_in": rs.get("transition_in") or "cut",
                "rea_forensics": {"label": (rs.get("deterministic") or {}).get("label"), "aspects": rs.get("aspects") or {}, "faces": rs.get("faces") or {}, "motion_events": len(((rs.get("motion") or {}).get("events") or []))},
            })
    else:
        detected = detect_shot_boundaries(video_path)

    single_take = not detected
    if single_take:
        detected = [{"shot_id": "shot_001", "start_tick": 0, "end_tick": max(1, int(round(max(0.1, dur_s) * fps_val))), "start_s": 0.0, "end_s": round(dur_s, 3), "transition_in": "start"}]

    ffmpeg = find_ffmpeg_binary("ffmpeg")
    max_keyframes = 256
    shots, keyframe_files, keyframe_dhashes = [], [], []
    for idx, d in enumerate(detected):
        s_start, s_end = float(d.get("start_s", 0.0)), float(d.get("end_s", dur_s))
        sh_obj: dict[str, Any] = {
            "shot_id": d["shot_id"], "start_tick": int(d["start_tick"]), "end_tick": int(d["end_tick"]),
            "start_s": round(s_start, 3), "end_s": round(s_end, 3), "duration_s": round(max(0.0, s_end - s_start), 3),
            "transition_in": d.get("transition_in", "cut"), "keyframe_asset_ids": [], "asr_lines": [], "ocr_lines": [],
            **({"rea_forensics": d["rea_forensics"]} if d.get("rea_forensics") else {}),
        }
        if ffmpeg and idx < max_keyframes:
            kf = work_dir / f"ref_kf_{idx + 1:03d}.png"
            try:
                extract_frame_png(ffmpeg, video_path, max(0.0, (s_start + s_end) / 2.0), kf)
                keyframe_files.append((idx, kf))
                if (dh := compute_image_dhash(kf)):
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

    batch_size, max_vlm_batches = max_vlm_images(), 16
    all_ai_evidence, merged_summary, failed_batches, vlm_batches_ok = [], {}, [], 0
    vlm_targets = [] if not run_vlm else (select_shots_for_deep_analysis(shots, goal_profile=goal_profile, force_full_shot=force_full_shot) if goal_profile else list(shots))
    batches_total = (len(vlm_targets) + batch_size - 1) // batch_size if vlm_targets else 0
    deferred_vlm_shot_ids = [s["shot_id"] for s in vlm_targets[batch_size * max_vlm_batches :]]
    shots_by_id = {str(s["shot_id"]): s for s in shots}
    kf_by_shot_id = {shots[idx]["shot_id"]: p for idx, p in keyframe_files if 0 <= idx < len(shots)}
    if run_vlm and vlm_targets:
        from adapters.agent_registry import run_specialist_agent

        for batch_idx, b_start in enumerate(range(0, min(len(vlm_targets), batch_size * max_vlm_batches), batch_size)):
            batch_shots = vlm_targets[b_start : b_start + batch_size]
            batch_kfs = [kf_by_shot_id[s["shot_id"]] for s in batch_shots if s["shot_id"] in kf_by_shot_id]
            ai_res = run_specialist_agent(
                "viral_breakdown",
                f"全片总长 {dur_s:.2f}s（共 {len(shots)} 镜，本批抽样/深析 {len(batch_shots)} 镜，序号 {b_start + 1}..{b_start + len(batch_shots)}）：{json.dumps(batch_shots, ensure_ascii=False)[:4000]}\n音频实测特征：{audio_features or '无音轨'}",
                active_provider=active_provider,
                extra_rules='严格按本批次格式返回 JSON：{"narrative_arc":"...","hook_strategy":"...","structural_attribution":["..."],"shot_semantics":[{"shot_id":"shot_001","framing":"...","emotion":"...","function":"hook|escalation|turning_point|payoff"}],"evidence":[{"shot_id":"shot_001","field":"hook_pacing|camera_rhythm|turning_point|emotional_arc","text":"...","confidence":0.82}]}',
                image_paths=batch_kfs or None,
                required_keys=["shot_semantics"],
            )
            if ai_res["ok"] and isinstance(ai_res["data"], dict):
                vlm_batches_ok += 1
                data = ai_res["data"]
                sem_by_id = {str(x.get("shot_id")): x for x in (data.get("shot_semantics") or []) if isinstance(x, dict)}
                for sh in batch_shots:
                    if sh["shot_id"] in sem_by_id:
                        sh["semantics"] = sem_by_id[sh["shot_id"]]
                if not merged_summary:
                    merged_summary = dict(data)
                else:
                    merged_summary.setdefault("structural_attribution", []).extend(data.get("structural_attribution") or [])
                for ev in (data.get("evidence") or [])[:8]:
                    if not isinstance(ev, dict):
                        continue
                    matched_sh = shots_by_id.get(str(ev.get("shot_id") or "").strip())
                    all_ai_evidence.append({
                        "field": str(ev.get("field") or "narrative_beat"), "shot_id": matched_sh["shot_id"] if matched_sh else None,
                        "source_sha256": source_sha256,
                        "start_tick": matched_sh["start_tick"] if matched_sh else batch_shots[0]["start_tick"],
                        "end_tick": matched_sh["end_tick"] if matched_sh else batch_shots[-1]["end_tick"],
                        "kind": "inferred", "text": str(ev.get("text") or ""),
                        "confidence": max(0.1, min(0.95, float(ev.get("confidence") or 0.75))),
                        "method": ai_res["route_source"], "engine_lock": "rea-video+cognition", "asset_ids": [], "documented_source": "vendor/rea-video",
                    })
            else:
                failed_batches.append({"batch_index": batch_idx, "shot_ids": [s["shot_id"] for s in batch_shots], "reason": str(ai_res.get("error") or ai_res.get("route_source") or "cognition_failed")})
                if batch_idx == 0 and (not is_live_cognition_available(active_provider) or str(ai_res.get("route_source", "")).startswith("local_")):
                    break

    semantics_status = "NOT_APPLICABLE" if (not run_vlm or not vlm_targets) else ("COMPLETE" if (batches_total > 0 and vlm_batches_ok == batches_total and not deferred_vlm_shot_ids) else ("PARTIAL" if vlm_batches_ok > 0 else "OBSERVED_ONLY"))
    avg_dur = round(sum(max(0.01, s["duration_s"]) for s in shots) / max(1, len(shots)), 2)
    first_dur = round(shots[0]["duration_s"], 2)
    engine_label = (rea_out or {}).get("engine", "scenedetect-0.7.4") if rea_used else "scenedetect-0.7.4"
    obs_text = f"实测解码总长 {dur_s:.2f}s，由 `{engine_label}` 检测到 {len(shots)} 镜" + ("（连续单镜头无硬切）" if single_take else f"（平均单镜 {avg_dur}s，首镜 {first_dur}s）") + (f"，音频 BPM≈{audio_features['estimated_bpm']} / RMS={audio_features['rms_level']}" if audio_features else "，无音轨")
    evidence = [{"field": "hook_pacing", "shot_id": shots[0]["shot_id"], "source_sha256": source_sha256, "start_tick": shots[0]["start_tick"], "end_tick": shots[0]["end_tick"], "kind": "observed", "text": obs_text, "confidence": 1.0, "method": "rea-video+pyav+librosa" if rea_used else "pyav+pyscenedetect+librosa", "engine_lock": engine_label, "asset_ids": [], "documented_source": "vendor/rea-video"}, *all_ai_evidence]
    summary = {**merged_summary, "vlm_batches_ok": vlm_batches_ok, "vlm_batches_total": batches_total, "failed_batches": failed_batches, "deferred_vlm_shots_count": len(deferred_vlm_shot_ids)} if vlm_batches_ok > 0 else {"avg_shot_seconds": avg_dur, "first_shot_seconds": first_dur, "shot_count": len(shots), "single_continuous_shot": single_take, "rea_video_executed": rea_used, "rea_video_error": (rea_out or {}).get("error") if not rea_used else None, "vlm_batches_ok": 0, "vlm_batches_total": batches_total, "failed_batches": failed_batches, "deferred_vlm_shots_count": len(deferred_vlm_shot_ids), "structural_attribution": [f"首镜时长 {first_dur}s（{'强3秒快切钩子' if first_dur <= 3.2 else '慢入叙事镜头'}）", f"全片切镜密度 {round(len(shots) / max(1.0, dur_s), 2)} 镜/秒"]}
    return {"media_observed": True, "rea_video_executed": rea_used, "rea_video_md": rea_video_md, "shots": shots, "keyframe_files": keyframe_files, "keyframe_dhashes": keyframe_dhashes, "audio_features": audio_features, "probe": probe_info, "timebase": timebase, "evidence": evidence, "narrative_summary": summary, "semantics_status": semantics_status, "semantics_coverage": {"batches_ok": vlm_batches_ok, "batches_total": batches_total, "failed_batches": failed_batches, "deferred_vlm_shot_ids": deferred_vlm_shot_ids}}


__all__ = ["vendor_engine_status", "compute_cohort_ranking", "analyze_reference_media", "merge_reference_aux_result", "render_video_md_blueprint", "render_remotion_variant", "adapt_recipe_cross_market", "check_originality_similarity", "check_multimodal_originality", "expand_svml_variants"]
