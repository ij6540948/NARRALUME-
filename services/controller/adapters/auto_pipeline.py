"""Real persistent End-to-End Auto-Production DAG pre-production & duration-accurate job dispatcher (P30, P31)."""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from adapters.route_admission import is_gpu_only_task
from adapters.run_progression import advance_runs_on_job_complete, control_run_child_jobs, sync_shots_to_timeline
from adapters.script_storyboard import generate_storyboard_from_script, generate_structured_script
from narralume_controller.helpers import canonical_sha256
from narralume_controller.models import (
    CharacterBibleModel,
    JobModel,
    ProjectModel,
    ShotModel,
    TakeModel,
    WorkerModel,
    WorkflowRunModel,
)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _aspect_to_dims(aspect: str, resolution_mode: str = "fast_draft_then_upscale") -> tuple[int, int]:
    """Studio default generates fast draft resolution (upscaled in post/export); direct_hd & standard_480p remain selectable."""
    mode = str(resolution_mode or "fast_draft_then_upscale").lower()
    if mode in {"direct_hd", "hd", "720p", "1080p", "high"}:
        return (720, 1280) if aspect == "9:16" else ((1024, 1024) if aspect == "1:1" else (1280, 720))
    if mode in {"standard_480p", "480p", "sd"}:
        return (480, 832) if aspect == "9:16" else ((640, 640) if aspect == "1:1" else (832, 480))
    # Default studio workflow: fast low-res generation for high throughput -> NLE edit -> post-production neural upscale
    return (384, 640) if aspect == "9:16" else ((512, 512) if aspect == "1:1" else (640, 384))


def _parse_speaker_and_text(cue: dict[str, Any]) -> tuple[str, str]:
    """Extract explicit speaker name and clean dialogue line from a sound cue."""
    raw_text = str(cue.get("text") or "").strip()
    explicit_spk = str(cue.get("speaker") or "").strip()
    if explicit_spk:
        return explicit_spk, raw_text
    for sep in ("：", ":"):
        if sep in raw_text:
            head, tail = raw_text.split(sep, 1)
            if 1 <= len(head.strip()) <= 20 and tail.strip():
                return head.strip(), tail.strip()
    return "", raw_text


def _resolve_character_voice(
    speaker: str,
    chars: list[CharacterBibleModel],
) -> tuple[str | None, str, dict[str, Any]]:
    """Match each dialogue line to THAT speaker's exact CharacterBibleModel voice_profile (never blindly chars[0])."""
    norm_spk = speaker.strip().lower()
    if norm_spk:
        for c in chars:
            if c.name.strip().lower() == norm_spk:
                vp = dict(c.voice_profile or {})
                hint = str(vp.get("voice_id") or vp.get("note") or vp.get("timbre") or f"character:{c.name}")
                return c.id, hint, vp
        # Partial match if speaker includes role/alias
        for c in chars:
            cname = c.name.strip().lower()
            if cname and (cname in norm_spk or norm_spk in cname):
                vp = dict(c.voice_profile or {})
                hint = str(vp.get("voice_id") or vp.get("note") or vp.get("timbre") or f"character:{c.name}")
                return c.id, hint, vp
        # Unregistered named speaker: assign deterministic speaker-specific voice tag (never overwrite with chars[0]!)
        return None, f"speaker_auto:{speaker.strip()}", {"speaker": speaker.strip(), "auto_assigned": True}
    if chars:
        vp = dict(chars[0].voice_profile or {})
        hint = str(vp.get("voice_id") or vp.get("note") or f"character:{chars[0].name}")
        return chars[0].id, hint, vp
    return None, "narrator_default", {}


def _project_fps(proj: ProjectModel) -> float:
    fps_obj = (proj.timeline_data or {}).get("fps") or (proj.settings or {}).get("fps") or {"num": 24, "den": 1}
    if isinstance(fps_obj, dict):
        return max(1.0, float(fps_obj.get("num", 24)) / max(1.0, float(fps_obj.get("den", 1))))
    return max(1.0, float(fps_obj or 24.0))


def _snap_wan_frames(n: int) -> int:
    """Snap frame count to Wan 2.2 valid 4k+1 cadence (minimum 17)."""
    k = max(4, int(round((max(17, n) - 1) / 4.0)))
    return k * 4 + 1


def plan_video_generation_frames(
    duration_frames: int,
    *,
    project_fps: float = 24.0,
    gen_fps: float = 16.0,
    max_single_pass_frames: int = 81,
    explicit_frames: int | None = None,
) -> dict[str, Any]:
    """Translate shot timeline duration_frames into exact video generation frames & multi-segment extend plan."""
    dur_frames = max(24, int(duration_frames or 144))
    target_seconds = round(dur_frames / max(1.0, project_fps), 3)
    if explicit_frames is not None:
        total_gen = _snap_wan_frames(int(explicit_frames))
        override = True
    else:
        total_gen = _snap_wan_frames(int(round(target_seconds * gen_fps)))
        override = False

    max_chunk = _snap_wan_frames(max(17, max_single_pass_frames))
    segments: list[int] = []
    remaining = total_gen
    while remaining > max_chunk:
        segments.append(max_chunk)
        # Overlap 1 anchor frame consumed from previous clip's last frame
        remaining = max(17, remaining - (max_chunk - 1))
    segments.append(_snap_wan_frames(remaining))

    return {
        "target_timeline_frames": dur_frames,
        "target_duration_seconds": target_seconds,
        "project_fps": project_fps,
        "gen_fps": float(gen_fps),
        "target_frames": total_gen,
        "frames": segments[0],
        "extend_segments": segments[1:],
        "segment_count": len(segments),
        "explicit_override": override,
    }


def _active_provider_dict(db: Session, role: str | None = None) -> dict[str, Any] | None:
    from narralume_controller.helpers import resolve_active_cognition_provider

    return resolve_active_cognition_provider(db, role=role)


def execute_auto_preproduction(db: Session, proj: ProjectModel, run: WorkflowRunModel) -> list[dict[str, Any]]:
    """Run REAL Idea -> AI Script -> AI Storyboard steps and persist real shots & characters."""
    logs = list(run.logs or [])
    script_prov = _active_provider_dict(db, role="scriptwriter")
    sb_prov = _active_provider_dict(db, role="storyboard")
    s = proj.settings or {}
    genre, mood = str(s.get("genre", "short_drama")), str(s.get("style_mood", "电影质感"))
    duration_s, aspect = int(s.get("duration_seconds", 60) or 60), str(s.get("aspect", "16:9"))
    market, lang = str(s.get("market", "CN")), str(s.get("locale", "zh-CN"))

    brief_digest = canonical_sha256({"title": proj.title, "prompt": proj.prompt, "genre": genre, "mood": mood, "duration": duration_s})
    logs.append({"ts": _now_iso(), "level": "info", "step": "idea", "message": f"创意解析完成（{genre} · {aspect} · {duration_s}s，digest={brief_digest[:10]}）"})

    chars = db.scalars(select(CharacterBibleModel).where(CharacterBibleModel.project_id == proj.id)).all()
    char_dicts = [{"name": c.name, "role": c.role, "appearance": c.appearance, "costume": c.costume} for c in chars]
    script_data = proj.script_data if isinstance(proj.script_data, dict) else {}
    if not script_data.get("scenes") or (run.inputs or {}).get("regenerate_script"):
        script_res = generate_structured_script(proj.title, proj.prompt or proj.title, genre=genre, mood=mood, duration_seconds=duration_s, aspect=aspect, market=market, language=lang, character_bible=char_dicts, active_provider=script_prov)
        proj.script_data = script_res
        if not chars:
            for ch in script_res.get("characters") or []:
                db.add(CharacterBibleModel(project_id=proj.id, series_id=proj.series_id, name=str(ch.get("name", "主角")), role=str(ch.get("role", "主角")), appearance=str(ch.get("appearance", "")), costume=str(ch.get("costume", "")), voice_profile={"note": str(ch.get("voice", ""))}))
            db.flush()
            chars = db.scalars(select(CharacterBibleModel).where(CharacterBibleModel.project_id == proj.id)).all()
            char_dicts = [{"name": c.name, "role": c.role, "appearance": c.appearance, "costume": c.costume} for c in chars]
        logs.append({"ts": _now_iso(), "level": "info", "step": "script", "message": f"AI 编剧完成：{len(script_res['scenes'])} 场剧本（来源：{script_res['route_source']}）"})
    else:
        logs.append({"ts": _now_iso(), "level": "info", "step": "script", "message": f"复用已编辑剧本（{len(script_data.get('scenes', []))} 场）"})

    existing_shots = db.scalars(select(ShotModel).where(ShotModel.project_id == proj.id).order_by(ShotModel.order_index)).all()
    if not existing_shots or (run.inputs or {}).get("regenerate_storyboard"):
        sb = generate_storyboard_from_script(proj.title, proj.prompt or proj.title, proj.script_data or {}, char_dicts, duration_seconds=duration_s, aspect=aspect, mood=mood, active_provider=sb_prov)
        locked_shots = [sh for sh in existing_shots if sh.locked]
        unlocked_shots = [sh for sh in existing_shots if not sh.locked]
        for sh in unlocked_shots:
            for tk in db.scalars(select(TakeModel).where(TakeModel.shot_id == sh.id)).all():
                db.delete(tk)
        if unlocked_shots:
            db.flush()
            for sh in unlocked_shots:
                db.delete(sh)
            db.flush()
        for idx, sh_spec in enumerate(sb["shots"], start=1):
            cues: list[dict[str, Any]] = []
            if sh_spec.get("dialogues"):
                for dl in sh_spec["dialogues"]:
                    if isinstance(dl, dict) and str(dl.get("line") or dl.get("text") or "").strip():
                        cues.append({
                            "type": "dialogue",
                            "speaker": str(dl.get("speaker") or sh_spec.get("dialogue_speaker") or ""),
                            "text": str(dl.get("line") or dl.get("text") or "").strip(),
                            "emotion": str(dl.get("emotion") or ""),
                            "est_seconds": float(dl.get("est_seconds") or 0.0),
                        })
            elif sh_spec.get("dialogue_text"):
                spk, line = _parse_speaker_and_text({"speaker": sh_spec.get("dialogue_speaker"), "text": sh_spec["dialogue_text"]})
                cues.append({"type": "dialogue", "speaker": spk, "text": line})
            if sh_spec.get("sfx_text"):
                cues.append({"type": "sfx", "text": sh_spec["sfx_text"]})
            db.add(ShotModel(project_id=proj.id, scene_id=sh_spec["scene_id"], order_index=len(locked_shots) + idx, title=sh_spec["title"], duration_frames=sh_spec["duration_frames"], prompt=sh_spec["prompt"], camera={"shot_size": sh_spec["shot_size"], "movement": sh_spec["movement"]}, sound_cues=cues, status="storyboard_ready"))
        db.flush()
        existing_shots = db.scalars(select(ShotModel).where(ShotModel.project_id == proj.id).order_by(ShotModel.order_index)).all()
        sync_shots_to_timeline(proj, existing_shots)
        logs.append({"ts": _now_iso(), "level": "info", "step": "storyboard", "message": f"AI 分镜完成：{len(existing_shots)} 镜头（{sb['total_frames']} 帧，已同步时间线）"})
    else:
        sync_shots_to_timeline(proj, existing_shots)
        logs.append({"ts": _now_iso(), "level": "info", "step": "storyboard", "message": f"复用当前 {len(existing_shots)} 个镜头（其中 {sum(1 for x in existing_shots if x.locked)} 镜已锁）"})

    run.logs = logs
    return [
        {"step_id": "idea", "title": "创意解析", "subtitle": f"{genre} · {duration_s}s", "state": "SUCCEEDED"},
        {"step_id": "script", "title": "剧本生成", "subtitle": f"{len((proj.script_data or {}).get('scenes', []))} 场剧本", "state": "SUCCEEDED"},
        {"step_id": "storyboard", "title": "分镜设计", "subtitle": f"{len(existing_shots)} 镜头就绪", "state": "SUCCEEDED"},
        {"step_id": "video_gen", "title": "视频生成", "subtitle": "待审批/排队", "state": "WAITING_APPROVAL"},
        {"step_id": "audio_post", "title": "配音与音轨", "subtitle": "对白/音效/配乐对齐", "state": "QUEUED"},
        {"step_id": "qc", "title": "自动质检", "subtitle": "技术+时长+黑场/卡顿校验", "state": "QUEUED"},
        {"step_id": "export", "title": "合成导出", "subtitle": "多轨母版输出", "state": "QUEUED"},
    ]


def dispatch_auto_generation_jobs(db: Session, proj: ProjectModel, run: WorkflowRunModel, capability: str = "video.generate") -> dict[str, Any]:
    """Dispatch duration-accurate GPU & shot-aligned Aux audio jobs with input_digest reuse."""
    shots = db.scalars(select(ShotModel).where(ShotModel.project_id == proj.id).order_by(ShotModel.order_index)).all()
    chars = db.scalars(select(CharacterBibleModel).where(CharacterBibleModel.project_id == proj.id)).all()
    char_ctx = "；".join(f"{c.name}({c.appearance},{c.costume})" for c in chars)
    lora_lock = next((c.lora_lock_id for c in chars if c.lora_lock_id), None)
    video_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
    aux_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "aux_cuda", WorkerModel.health == "online")).all()

    settings_map = proj.settings or {}
    inputs = run.inputs or {}
    res_mode = str(inputs.get("generation_resolution_mode") or settings_map.get("generation_resolution_mode") or "fast_draft_then_upscale")
    post_upscale_enabled = bool(inputs.get("post_upscale_pipeline", settings_map.get("post_upscale_pipeline", res_mode == "fast_draft_then_upscale")))
    w, h = _aspect_to_dims(str(settings_map.get("aspect", "16:9")), res_mode)
    proj_fps = _project_fps(proj)
    gen_fps = float(inputs.get("gen_fps", 16.0))
    explicit_frames = int(inputs["frames"]) if "frames" in inputs and inputs["frames"] is not None else None
    max_single = int(inputs.get("max_single_pass_frames", 81))
    cap = str(inputs.get("generation_capability") or capability)
    lang = str(inputs.get("language") or settings_map.get("locale") or "zh-CN")
    mood = str(settings_map.get("style_mood") or "电影质感")

    job_ids: list[str] = []
    shot_latest_job: dict[str, str] = {}
    reused_count = 0
    cursor_frame = 0
    shot_positions: dict[str, tuple[int, int]] = {}

    from adapters.capability_registry import resolve_capability_engine

    vid_resolved = resolve_capability_engine(cap, project_settings=settings_map, run_inputs=inputs)
    tts_resolved = resolve_capability_engine("audio.tts", project_settings=settings_map, run_inputs=inputs)
    sfx_resolved = resolve_capability_engine("audio.sfx", project_settings=settings_map, run_inputs=inputs)
    bgm_resolved = resolve_capability_engine("audio.music", project_settings=settings_map, run_inputs=inputs)

    for sh in shots:
        dur_f = max(24, int(sh.duration_frames or 144))
        shot_positions[sh.id] = (cursor_frame, dur_f)
        cursor_frame += dur_f

        if sh.locked and sh.status == "generated":
            reused_count += 1
            continue

        fplan = plan_video_generation_frames(dur_f, project_fps=proj_fps, gen_fps=gen_fps, max_single_pass_frames=max_single, explicit_frames=explicit_frames)
        prompt_text = f"{sh.prompt} | 角色一致：{char_ctx}" if (char_ctx and char_ctx not in sh.prompt) else sh.prompt
        params: dict[str, Any] = {
            **(vid_resolved["engine_spec"].get("default_params") or {}),
            "shot_id": sh.id,
            "workflow_run_id": run.id,
            "prompt": prompt_text,
            "width": w,
            "height": h,
            "generation_resolution_mode": res_mode,
            "post_upscale_recommended": post_upscale_enabled,
            "frames": fplan["frames"],
            "target_frames": fplan["target_frames"],
            "extend_segments": fplan["extend_segments"],
            "fps": fplan["gen_fps"],
            "target_duration_seconds": fplan["target_duration_seconds"],
            "target_timeline_frames": dur_f,
            "timeline_start_frame": shot_positions[sh.id][0],
            "camera": sh.camera or {},
            "engine_spec": vid_resolved["engine_spec"],
            **({"lora_name": lora_lock} if lora_lock else {}),
        }
        digest = canonical_sha256({"cap": cap, "model": vid_resolved["model_id"], "prompt": prompt_text, "assets": sh.ref_asset_ids or [], "w": w, "h": h, "target_frames": fplan["target_frames"], "gen_fps": gen_fps})
        prev_ok = db.scalar(select(JobModel).where(JobModel.project_id == proj.id, JobModel.input_digest == digest, JobModel.state == "succeeded"))
        if prev_ok and prev_ok.outputs:
            reused_count += 1
            job_ids.append(prev_ok.id)
            shot_latest_job[sh.id] = prev_ok.id
            continue

        state = "queued" if video_workers or not is_gpu_only_task(cap) else "WAITING_DEVICE"
        job = JobModel(project_id=proj.id, kind=cap, input_digest=digest, input_assets=list(sh.ref_asset_ids or []), model_ids=vid_resolved["model_ids"], params=params, budget=run.budget or {"gpu_seconds": 600, "retries": 2}, state=state, wait_reason=None if state == "queued" else "等待 6×16GB RTX 50 系算力机上线", idempotency_key=f"auto-{run.id}-{sh.id}-{uuid.uuid4().hex[:6]}", events=[{"seq": 0, "state": state, "ts": _now_iso(), "detail": f"由自动流水线 {run.id[:8]} 按动态引擎 {vid_resolved['model_id']} / 目标时长 {fplan['target_duration_seconds']}s（{fplan['target_frames']}帧/{fplan['segment_count']}段）派发"}])
        db.add(job)
        db.flush()
        db.add(TakeModel(shot_id=sh.id, job_id=job.id, input_digest=digest, params=params, model_lock_ids=job.model_ids))
        sh.status = "queued" if state == "queued" else "waiting_device"
        job_ids.append(job.id)
        shot_latest_job[sh.id] = job.id

    audio_jobs = 0
    include_audio = bool(inputs.get("include_audio", True))
    require_aux = bool(inputs.get("require_aux_audio", False))
    include_lipsync = bool(inputs.get("include_lipsync", True))
    existing_a1_clips = next(
        (list(t.get("clips") or []) for t in ((proj.timeline_data or {}).get("tracks") or []) if t.get("id") == "A1"),
        [],
    )
    dialogue_cue_count = sum(
        1 for sh in shots for c in (sh.sound_cues or []) if isinstance(c, dict) and c.get("text") and str(c.get("type") or "dialogue").lower() != "sfx"
    )
    audio_status = "DISABLED"
    speaker_voice_assignments: list[dict[str, Any]] = []
    lipsync_shot_ids: list[str] = []

    if include_audio and (aux_workers or require_aux):
        a_state = "queued" if aux_workers else "WAITING_DEVICE"
        for sh in shots:
            start_f, dur_f = shot_positions[sh.id]
            dur_s = round(dur_f / proj_fps, 2)
            shot_size = str((sh.camera or {}).get("shot_size") or "medium").lower()
            cue_offset_f = 0
            for c_idx, cue in enumerate(sh.sound_cues or []):
                if not isinstance(cue, dict) or not cue.get("text"):
                    continue
                ctype = str(cue.get("type") or "dialogue").lower()
                if ctype == "sfx":
                    sjob = JobModel(
                        project_id=proj.id,
                        kind="audio.sfx",
                        input_digest=canonical_sha256({"sfx": cue["text"], "shot_id": sh.id, "idx": c_idx, "dur_s": dur_s, "model": sfx_resolved["model_id"]}),
                        model_ids=sfx_resolved["model_ids"],
                        params={
                            **(sfx_resolved["engine_spec"].get("default_params") or {}),
                            "shot_id": sh.id,
                            "workflow_run_id": run.id,
                            "prompt": str(cue["text"]),
                            "duration_seconds": dur_s,
                            "timeline_start_frame": start_f,
                            "target_duration_frames": dur_f,
                            "track_id": "A3",
                            "engine_spec": sfx_resolved["engine_spec"],
                        },
                        budget={"retries": 2},
                        state=a_state,
                        wait_reason=None if a_state == "queued" else "等待 RTX 3050 辅助机上线",
                        idempotency_key=f"auto-sfx-{run.id}-{sh.id}-{c_idx}-{uuid.uuid4().hex[:5]}",
                    )
                    db.add(sjob)
                    db.flush()
                    job_ids.append(sjob.id)
                    audio_jobs += 1
                else:
                    spk_name, clean_line = _parse_speaker_and_text(cue)
                    char_id, voice_hint, voice_prof = _resolve_character_voice(spk_name, chars)
                    # Estimate non-overlapping sequential placement inside the shot!
                    est_s = float(cue.get("est_seconds") or max(1.2, min(dur_s, len(clean_line) / 4.5)))
                    est_f = max(12, min(dur_f, int(round(est_s * proj_fps))))
                    cue_start_f = start_f + min(cue_offset_f, max(0, dur_f - 12))
                    rem_f = max(12, (start_f + dur_f) - cue_start_f)
                    slot_dur_f = min(est_f, rem_f)
                    cue_offset_f += slot_dur_f
                    needs_lipsync = bool(include_lipsync and cue.get("lipsync", shot_size in {"closeup", "medium"}))
                    if needs_lipsync and sh.id not in lipsync_shot_ids:
                        lipsync_shot_ids.append(sh.id)
                    tjob = JobModel(
                        project_id=proj.id,
                        kind="audio.tts",
                        input_digest=canonical_sha256({"tts": clean_line, "speaker": spk_name, "voice": voice_hint, "shot_id": sh.id, "idx": c_idx, "lang": lang, "model": tts_resolved["model_id"]}),
                        model_ids=tts_resolved["model_ids"],
                        params={
                            **(tts_resolved["engine_spec"].get("default_params") or {}),
                            "shot_id": sh.id,
                            "workflow_run_id": run.id,
                            "cue_index": c_idx,
                            "speaker": spk_name or "narrator",
                            "character_id": char_id,
                            "voice_hint": voice_hint,
                            "voice_profile": voice_prof,
                            "emotion": str(cue.get("emotion") or ""),
                            "text": clean_line,
                            "language": lang,
                            "lipsync_required": needs_lipsync,
                            "timeline_start_frame": cue_start_f,
                            "target_duration_frames": slot_dur_f,
                            "track_id": "A1",
                            "engine_spec": tts_resolved["engine_spec"],
                        },
                        budget={"retries": 2},
                        state=a_state,
                        wait_reason=None if a_state == "queued" else "等待 RTX 3050 辅助机上线",
                        idempotency_key=f"auto-tts-{run.id}-{sh.id}-{c_idx}-{uuid.uuid4().hex[:5]}",
                    )
                    db.add(tjob)
                    db.flush()
                    job_ids.append(tjob.id)
                    audio_jobs += 1
                    speaker_voice_assignments.append({
                        "shot_id": sh.id,
                        "cue_index": c_idx,
                        "speaker": spk_name or "narrator",
                        "character_id": char_id,
                        "voice_hint": voice_hint,
                        "timeline_start_frame": cue_start_f,
                        "target_duration_frames": slot_dur_f,
                        "lipsync_required": needs_lipsync,
                        "job_id": tjob.id,
                    })
        if bool(inputs.get("include_bgm", True)) and cursor_frame > 0:
            total_s = round(cursor_frame / proj_fps, 2)
            mjob = JobModel(project_id=proj.id, kind="audio.music", input_digest=canonical_sha256({"bgm": proj.title, "mood": mood, "total_s": total_s, "model": bgm_resolved["model_id"]}), model_ids=bgm_resolved["model_ids"], params={**(bgm_resolved["engine_spec"].get("default_params") or {}), "workflow_run_id": run.id, "prompt": f"{mood} cinematic underscore for {proj.title}", "duration_seconds": min(total_s, 90.0), "timeline_start_frame": 0, "target_duration_frames": cursor_frame, "track_id": "A2", "loop": True, "engine_spec": bgm_resolved["engine_spec"]}, budget={"retries": 2}, state=a_state, wait_reason=None if a_state == "queued" else "等待 RTX 3050 辅助机上线", idempotency_key=f"auto-bgm-{run.id}-{uuid.uuid4().hex[:6]}")
            db.add(mjob)
            db.flush()
            job_ids.append(mjob.id)
            audio_jobs += 1
        audio_status = "DISPATCHED" if aux_workers else "WAITING_AUX_WORKER"
    elif include_audio:
        audio_status = "USING_EXISTING_A1" if existing_a1_clips else ("MISSING_AUX_WORKER_DIALOGUE_UNSYNTHESIZED" if dialogue_cue_count > 0 else "SKIPPED_NO_AUX_WORKER")

    outputs = dict(run.outputs or {})
    outputs.update({
        "dispatched_job_ids": job_ids,
        "shot_latest_job": shot_latest_job,
        "shot_retries": outputs.get("shot_retries") or {},
        "reused_shots": reused_count,
        "audio_jobs": audio_jobs,
        "audio_pipeline_status": audio_status,
        "speaker_voice_assignments": speaker_voice_assignments,
        "lipsync_shot_ids": lipsync_shot_ids,
        "generation_resolution_mode": res_mode,
        "generation_dimensions": [w, h],
        "post_upscale_recommended": post_upscale_enabled,
    })
    run.outputs = outputs
    new_state = "RUNNING" if video_workers else "WAITING_DEVICE"
    run.state = new_state
    run.steps = [
        {**st, "state": new_state, "subtitle": f"0/{len(shot_latest_job)} 镜已完成（{w}x{h} {res_mode}，复用 {reused_count} 镜）"} if st.get("step_id") == "video_gen" else (
            {**st, "state": "RUNNING" if audio_jobs and aux_workers else ("WAITING_DEVICE" if audio_status == "WAITING_AUX_WORKER" else ("SUCCEEDED" if audio_status == "USING_EXISTING_A1" else "WARNING")), "subtitle": f"{audio_jobs} 项多角色对白/音效/配乐排队中" if audio_jobs else ("沿用已有 A1 音轨" if audio_status == "USING_EXISTING_A1" else "辅助机离线：对白尚未合成")} if st.get("step_id") == "audio_post" else st
        )
        for st in (run.steps or [])
    ]
    run.logs = [*(run.logs or []), {"ts": _now_iso(), "level": "info", "step": "video_gen", "message": f"已派发 {len(shot_latest_job)} 个真时长视频作业({w}x{h} {res_mode}) + {audio_jobs} 个多角色对齐音轨作业（复用 {reused_count} 镜，音频状态={audio_status}）-> {new_state}"}]
    return {
        "job_ids": job_ids,
        "reused": reused_count,
        "audio_jobs": audio_jobs,
        "audio_pipeline_status": audio_status,
        "speaker_voice_assignments": speaker_voice_assignments,
        "lipsync_shot_ids": lipsync_shot_ids,
        "generation_resolution_mode": res_mode,
        "generation_dimensions": [w, h],
        "state": new_state,
    }


__all__ = ["plan_video_generation_frames", "execute_auto_preproduction", "dispatch_auto_generation_jobs", "control_run_child_jobs", "advance_runs_on_job_complete", "sync_shots_to_timeline"]
