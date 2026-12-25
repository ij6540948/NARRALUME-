"""Thin multi-character dialogue TTS, Foley SFX & BGM audio job dispatcher for Auto-Production."""
from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from adapters.agent_registry import run_specialist_agent
from adapters.capability_registry import resolve_capability_engine
from adapters.series_continuity import authorized_asset_ids_for_project
from adapters.studio_config import load_studio_settings
from narralume_controller.helpers import canonical_sha256, resolve_active_cognition_provider
from narralume_controller.models import AssetModel, CharacterBibleModel, JobModel, ProjectModel, ShotModel, TakeModel, WorkerModel, WorkflowRunModel

_AUDIO_EXTS = (".wav", ".mp3", ".flac", ".ogg", ".m4a")


def parse_speaker_and_text(cue: dict[str, Any]) -> tuple[str, str]:
    raw_text = str(cue.get("text") or "").strip()
    if (explicit_spk := str(cue.get("speaker") or "").strip()):
        return explicit_spk, raw_text
    for sep in ("：", ":"):
        if sep in raw_text:
            head, tail = raw_text.split(sep, 1)
            if 1 <= len(head.strip()) <= 20 and tail.strip():
                return head.strip(), tail.strip()
    return "", raw_text


def resolve_character_voice(speaker: str, chars: list[CharacterBibleModel]) -> tuple[str | None, str, dict[str, Any]]:
    norm_spk = speaker.strip().lower()
    if norm_spk:
        for exact in (True, False):
            for c in chars:
                cn = c.name.strip().lower()
                if (cn == norm_spk) if exact else (cn and (cn in norm_spk or norm_spk in cn)):
                    vp = dict(c.voice_profile or {})
                    return c.id, str(vp.get("voice_id") or vp.get("note") or vp.get("timbre") or f"character:{c.name}"), vp
        return None, f"speaker_auto:{speaker.strip()}", {"speaker": speaker.strip(), "auto_assigned": True}
    if chars:
        vp = dict(chars[0].voice_profile or {})
        return chars[0].id, str(vp.get("voice_id") or vp.get("note") or f"character:{chars[0].name}"), vp
    return None, "narrator_default", {}


def _effective_audio_characters(db: Session, proj: ProjectModel, passed_chars: list[CharacterBibleModel]) -> list[CharacterBibleModel]:
    cond = (
        (CharacterBibleModel.project_id == proj.id) | (CharacterBibleModel.series_id == proj.series_id)
        if proj.series_id
        else (CharacterBibleModel.project_id == proj.id)
    )
    db_rows = list(db.scalars(select(CharacterBibleModel).where(cond)).all())
    by_name: dict[str, CharacterBibleModel] = {}
    ordered: list[CharacterBibleModel] = []
    for c in [*db_rows, *(passed_chars or [])]:
        key = (c.name or "").strip().lower()
        if key and key in by_name:
            if c.project_id == proj.id or c in (passed_chars or []):
                ordered[ordered.index(by_name[key])] = c
                by_name[key] = c
        else:
            if key:
                by_name[key] = c
            ordered.append(c)
    return ordered


def _character_voice_ref_assets(
    db: Session,
    char_obj: CharacterBibleModel | None,
    voice_prof: dict[str, Any],
    auth_ids: set[str],
) -> list[str]:
    out: list[str] = []
    for key in ("voice_ref_asset_id", "ref_audio_asset_id", "voice_clone_ref_asset_id"):
        val = str(voice_prof.get(key) or "").strip()
        if val and val not in out:
            a = db.get(AssetModel, val)
            if a is None or val in auth_ids:
                out.append(val)
    if char_obj:
        for raw_aid in char_obj.ref_asset_ids or []:
            aid = str(raw_aid or "").strip()
            if not aid or aid in out:
                continue
            a = db.get(AssetModel, aid)
            if a is not None and aid in auth_ids and (
                (a.mime or "").lower().startswith("audio/")
                or (a.original_name or "").lower().endswith(_AUDIO_EXTS)
            ):
                out.append(aid)
    return out


def _consult_voice_casting_director(db: Session, proj: ProjectModel, eff_chars: list[CharacterBibleModel], shots: list[ShotModel], lang: str) -> tuple[dict[str, dict[str, Any]], dict[str, Any]]:
    cast_lines = [f"{c.name}（{c.role or '角色'}，音色设定：{c.voice_profile or '待定'}）" for c in eff_chars[:12]]
    sample_dlgs = [f"{parse_speaker_and_text(c)[0] or '旁白'}：{parse_speaker_and_text(c)[1][:36]}" for sh in shots[:8] for c in (sh.sound_cues or []) if isinstance(c, dict) and c.get("text") and str(c.get("type") or "dialogue").lower() != "sfx"][:12]
    prov = resolve_active_cognition_provider(db, role="voice_casting_director")
    res = run_specialist_agent("voice_casting_director", f"作品：《{proj.title}》｜语种：{lang}\n角色表：{'；'.join(cast_lines) or '待定'}\n代表台词：{'；'.join(sample_dlgs)}", db=db, active_provider=prov, required_keys=["voice_assignments"], timeout_s=20.0)
    cast_map: dict[str, dict[str, Any]] = {}
    if res.get("ok") and isinstance(res.get("data"), dict):
        for item in res["data"].get("voice_assignments") or []:
            if isinstance(item, dict) and (nm := str(item.get("character_name") or item.get("speaker") or "").strip()):
                cast_map[nm.lower()] = {"voice_hint": str(item.get("voice_hint") or "").strip(), "emotion_style": str(item.get("emotion_style") or "").strip(), "speaking_rate": item.get("speaking_rate")}
    rs = str(res.get("route_source") or "local_template_fallback")
    return cast_map, {"agent_role": "voice_casting_director", "route_source": rs, "mode": "live_llm" if (res.get("ok") and rs.startswith(("official_cli:", "litellm:", "local_llm:"))) else "local_template_fallback", "assigned_count": len(cast_map)}


def _consult_music_sfx_supervisor(db: Session, proj: ProjectModel, shots: list[ShotModel], mood: str, total_s: float) -> tuple[str, dict[str, Any]]:
    audio_cfg = dict(load_studio_settings().get("audio_defaults") or {})
    mood_zh = str(mood or audio_cfg.get("default_mood") or "电影叙事").strip()
    shot_brief = "；".join(f"第{i}镜《{sh.title or f'镜头{i}'}》" for i, sh in enumerate(shots[:10], start=1))
    prov = resolve_active_cognition_provider(db, role="music_sfx_supervisor")
    res = run_specialist_agent("music_sfx_supervisor", f"作品：《{proj.title}》｜影调氛围：{mood_zh}｜总时长：{total_s}秒\n分镜节奏：{shot_brief or '常规短剧三幕节奏'}", db=db, active_provider=prov, required_keys=["bgm_cues", "sfx_cues"], timeout_s=20.0)
    rs = str(res.get("route_source") or "local_template_fallback")
    if res.get("ok") and isinstance(res.get("data"), dict):
        cues = [c for c in (res["data"].get("bgm_cues") or []) if isinstance(c, dict) and str(c.get("music_prompt") or "").strip()]
        if cues:
            return str(cues[0]["music_prompt"]).strip(), {"agent_role": "music_sfx_supervisor", "route_source": rs, "mode": "live_llm" if rs.startswith(("official_cli:", "litellm:", "local_llm:")) else "local_template_fallback", "mix_policy": res["data"].get("mix_policy") or {}}
    tpl = str(audio_cfg.get("bgm_prompt_template") or "为作品《{title}》定制的{mood}氛围原声配乐，贴合叙事节奏起伏并预留清晰人声对白空间")
    return tpl.format(title=proj.title or "当前作品", mood=mood_zh, duration_seconds=total_s), {"agent_role": "music_sfx_supervisor", "route_source": rs, "mode": "local_template_fallback", "mix_policy": {"target_lufs": float((load_studio_settings().get("timeline_defaults") or {}).get("default_loudness_lufs") or -14.0), "enable_dialogue_ducking": True}}


def dispatch_auto_audio_jobs(
    db: Session,
    proj: ProjectModel,
    run: WorkflowRunModel,
    shots: list[ShotModel],
    chars: list[CharacterBibleModel],
    shot_positions: dict[str, tuple[int, int]],
    aux_workers: list[WorkerModel],
    *,
    proj_fps: float,
    cursor_frame: int,
    lang: str,
    mood: str,
) -> dict[str, Any]:
    inputs, settings_map = run.inputs or {}, proj.settings or {}
    include_audio = bool(inputs.get("include_audio", True))
    require_aux = bool(inputs.get("require_aux_audio", False))
    include_lipsync = bool(inputs.get("include_lipsync", True))
    eff_chars = _effective_audio_characters(db, proj, chars)
    char_by_id = {c.id: c for c in eff_chars}
    auth_ids = authorized_asset_ids_for_project(db, proj)
    existing_a1 = next((list(t.get("clips") or []) for t in ((proj.timeline_data or {}).get("tracks") or []) if t.get("id") == "A1"), [])
    dialogue_cnt = sum(1 for sh in shots for c in (sh.sound_cues or []) if isinstance(c, dict) and c.get("text") and str(c.get("type") or "dialogue").lower() != "sfx")

    job_ids: list[str] = []
    speaker_voice_assignments: list[dict[str, Any]] = []
    lipsync_shot_ids: list[str] = []
    pending_sfx_cues: list[dict[str, Any]] = []
    audio_jobs = 0
    audio_status = "DISABLED"
    audio_agents: dict[str, Any] = {}

    if include_audio and (aux_workers or require_aux):
        tts_res = resolve_capability_engine("audio.tts", project_settings=settings_map, run_inputs=inputs)
        sfx_res = resolve_capability_engine("audio.sfx", project_settings=settings_map, run_inputs=inputs)
        bgm_res = resolve_capability_engine("audio.music", project_settings=settings_map, run_inputs=inputs)
        cast_map: dict[str, dict[str, Any]] = {}
        if dialogue_cnt > 0:
            cast_map, audio_agents["voice_casting_director"] = _consult_voice_casting_director(db, proj, eff_chars, shots, lang)
        a_state = "queued" if aux_workers else "WAITING_DEVICE"
        eager_sfx = bool(inputs.get("eager_sfx_without_video", False))
        for sh in shots:
            start_f, dur_f = shot_positions[sh.id]
            dur_s = round(dur_f / proj_fps, 2)
            shot_size = str((sh.camera or {}).get("shot_size") or "medium").lower()
            sel_take = db.get(TakeModel, sh.selected_take_id) if sh.selected_take_id else None
            existing_vid_aid = (sel_take.output_asset_ids or [None])[0] if sel_take else None
            cue_offset_f = 0
            for c_idx, cue in enumerate(sh.sound_cues or []):
                if not isinstance(cue, dict) or not cue.get("text"):
                    continue
                if str(cue.get("type") or "dialogue").lower() == "sfx":
                    if not existing_vid_aid and not eager_sfx:
                        pending_sfx_cues.append({"shot_id": sh.id, "cue_index": c_idx, "text": str(cue["text"]), "duration_seconds": dur_s, "timeline_start_frame": start_f, "target_duration_frames": dur_f})
                        continue
                    sjob = JobModel(
                        project_id=proj.id, kind="audio.sfx",
                        input_digest=canonical_sha256({"sfx": cue["text"], "shot_id": sh.id, "idx": c_idx, "dur_s": dur_s, "vid": existing_vid_aid, "model": sfx_res["model_id"]}),
                        input_assets=[existing_vid_aid] if existing_vid_aid else [],
                        model_ids=sfx_res["model_ids"],
                        params={**(sfx_res["engine_spec"].get("default_params") or {}), "shot_id": sh.id, "workflow_run_id": run.id, "prompt": str(cue["text"]), "duration_seconds": dur_s, "timeline_start_frame": start_f, "target_duration_frames": dur_f, "track_id": "A3", "engine_spec": sfx_res["engine_spec"]},
                        budget={"retries": 2}, state=a_state, wait_reason=None if a_state == "queued" else "等待 RTX 3050 辅助机上线",
                        idempotency_key=f"auto-sfx-{run.id}-{sh.id}-{c_idx}-{uuid.uuid4().hex[:5]}",
                    )
                    db.add(sjob)
                    db.flush()
                    job_ids.append(sjob.id)
                    audio_jobs += 1
                else:
                    spk_name, clean_line = parse_speaker_and_text(cue)
                    char_id, voice_hint, voice_prof = resolve_character_voice(spk_name, eff_chars)
                    ai_cast = cast_map.get(spk_name.strip().lower()) if spk_name else None
                    if ai_cast:
                        if ai_cast.get("voice_hint") and (voice_prof.get("auto_assigned") or voice_hint.startswith(("speaker_auto:", "character:", "narrator_"))):
                            voice_hint = str(ai_cast["voice_hint"])
                        voice_prof = {**voice_prof, "casting_agent": "voice_casting_director", **({"emotion_style": ai_cast["emotion_style"]} if ai_cast.get("emotion_style") else {})}
                    voice_ref_assets = _character_voice_ref_assets(db, char_by_id.get(char_id) if char_id else None, voice_prof, auth_ids)
                    est_s = float(cue.get("est_seconds") or max(1.2, min(dur_s, len(clean_line) / 4.5)))
                    est_f = max(12, min(dur_f, int(round(est_s * proj_fps))))
                    cue_start_f = start_f + min(cue_offset_f, max(0, dur_f - 12))
                    slot_dur_f = min(est_f, max(12, (start_f + dur_f) - cue_start_f))
                    cue_offset_f += slot_dur_f
                    needs_lip = bool(include_lipsync and cue.get("lipsync", shot_size in {"closeup", "medium"}))
                    if needs_lip and sh.id not in lipsync_shot_ids:
                        lipsync_shot_ids.append(sh.id)
                    cue_emotion = str(cue.get("emotion") or (ai_cast.get("emotion_style") if ai_cast else "") or "")
                    tjob = JobModel(
                        project_id=proj.id, kind="audio.tts",
                        input_digest=canonical_sha256({"tts": clean_line, "speaker": spk_name, "voice": voice_hint, "voice_refs": voice_ref_assets, "shot_id": sh.id, "idx": c_idx, "lang": lang, "model": tts_res["model_id"]}),
                        input_assets=voice_ref_assets,
                        model_ids=tts_res["model_ids"],
                        params={**(tts_res["engine_spec"].get("default_params") or {}), "shot_id": sh.id, "workflow_run_id": run.id, "cue_index": c_idx, "speaker": spk_name or "narrator", "character_id": char_id, "voice_hint": voice_hint, "voice_profile": voice_prof, **({"voice_ref_asset_id": voice_ref_assets[0]} if voice_ref_assets else {}), "emotion": cue_emotion, "text": clean_line, "language": lang, "lipsync_required": needs_lip, "timeline_start_frame": cue_start_f, "target_duration_frames": slot_dur_f, "track_id": "A1", "engine_spec": tts_res["engine_spec"]},
                        budget={"retries": 2}, state=a_state, wait_reason=None if a_state == "queued" else "等待 RTX 3050 辅助机上线",
                        idempotency_key=f"auto-tts-{run.id}-{sh.id}-{c_idx}-{uuid.uuid4().hex[:5]}",
                    )
                    db.add(tjob)
                    db.flush()
                    job_ids.append(tjob.id)
                    audio_jobs += 1
                    speaker_voice_assignments.append({"shot_id": sh.id, "cue_index": c_idx, "speaker": spk_name or "narrator", "character_id": char_id, "voice_hint": voice_hint, "voice_ref_asset_ids": voice_ref_assets, "timeline_start_frame": cue_start_f, "target_duration_frames": slot_dur_f, "lipsync_required": needs_lip, "job_id": tjob.id})
        if bool(inputs.get("include_bgm", True)) and cursor_frame > 0:
            total_s = round(cursor_frame / proj_fps, 2)
            bgm_prompt, bgm_meta = _consult_music_sfx_supervisor(db, proj, shots, mood, total_s)
            audio_agents["music_sfx_supervisor"] = bgm_meta
            mjob = JobModel(project_id=proj.id, kind="audio.music", input_digest=canonical_sha256({"bgm": bgm_prompt, "mood": mood, "total_s": total_s, "model": bgm_res["model_id"]}), model_ids=bgm_res["model_ids"], params={**(bgm_res["engine_spec"].get("default_params") or {}), "workflow_run_id": run.id, "prompt": bgm_prompt, "agent_role": "music_sfx_supervisor", "duration_seconds": min(total_s, 90.0), "timeline_start_frame": 0, "target_duration_frames": cursor_frame, "track_id": "A2", "loop": True, "engine_spec": bgm_res["engine_spec"]}, budget={"retries": 2}, state=a_state, wait_reason=None if a_state == "queued" else "等待 RTX 3050 辅助机上线", idempotency_key=f"auto-bgm-{run.id}-{uuid.uuid4().hex[:6]}")
            db.add(mjob)
            db.flush()
            job_ids.append(mjob.id)
            audio_jobs += 1
        audio_status = "DISPATCHED" if aux_workers else "WAITING_AUX_WORKER"
    elif include_audio:
        audio_status = "USING_EXISTING_A1" if existing_a1 else ("MISSING_AUX_WORKER_DIALOGUE_UNSYNTHESIZED" if dialogue_cnt > 0 else "SKIPPED_NO_AUX_WORKER")

    return {"job_ids": job_ids, "audio_jobs": audio_jobs, "audio_status": audio_status, "speaker_voice_assignments": speaker_voice_assignments, "lipsync_shot_ids": lipsync_shot_ids, "pending_sfx_cues": pending_sfx_cues, "audio_agents": audio_agents}


def dispatch_deferred_sfx_for_shot(db: Session, run: WorkflowRunModel, video_job: JobModel) -> list[JobModel]:
    """Chain deferred video-synchronized Foley `audio.sfx` jobs once the shot's video asset succeeds."""
    if video_job.kind not in {"video.generate", "enhance.video", "video.retake"} or video_job.state != "succeeded" or not video_job.outputs:
        return []
    outs = dict(run.outputs or {})
    if video_job.id in set(outs.get("superseded_job_ids") or []):
        return []
    shot_id = str((video_job.params or {}).get("shot_id") or "")
    pending = list(outs.get("pending_sfx_cues") or [])
    dispatched_keys = set(outs.get("dispatched_sfx_keys") or [])
    matched = [c for c in pending if str(c.get("shot_id") or "") == shot_id]
    if not shot_id or not matched:
        return []
    proj = db.get(ProjectModel, run.project_id)
    sfx_res = resolve_capability_engine("audio.sfx", project_settings=(proj.settings if proj else None), run_inputs=(run.inputs or {}))
    aux_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "aux_cuda", WorkerModel.health == "online")).all()
    if not aux_workers and not bool((run.inputs or {}).get("require_aux_audio", False)):
        outs["pending_sfx_cues"] = [c for c in pending if str(c.get("shot_id") or "") != shot_id]
        run.outputs = outs
        return []
    a_state = "queued" if aux_workers else "WAITING_DEVICE"
    created: list[JobModel] = []
    for cue in matched:
        dedup_key = f"{shot_id}:{cue.get('cue_index', 0)}:{video_job.outputs[0]}"
        if dedup_key in dispatched_keys:
            continue
        dispatched_keys.add(dedup_key)
        sjob = JobModel(
            project_id=run.project_id, kind="audio.sfx",
            input_digest=canonical_sha256({"sfx": cue["text"], "shot_id": shot_id, "idx": cue.get("cue_index", 0), "vid": video_job.outputs[0], "model": sfx_res["model_id"]}),
            input_assets=[video_job.outputs[0]], model_ids=sfx_res["model_ids"],
            params={**(sfx_res["engine_spec"].get("default_params") or {}), "shot_id": shot_id, "workflow_run_id": run.id, "prompt": str(cue["text"]), "duration_seconds": float(cue.get("duration_seconds") or 4.0), "timeline_start_frame": int(cue.get("timeline_start_frame") or 0), "target_duration_frames": int(cue.get("target_duration_frames") or 96), "track_id": "A3", "engine_spec": sfx_res["engine_spec"]},
            budget={"retries": 2}, state=a_state, wait_reason=None if a_state == "queued" else "等待 RTX 3050 辅助机执行画面同步音效",
            idempotency_key=f"auto-sfx-vid-{run.id[:8]}-{shot_id[:8]}-{cue.get('cue_index', 0)}-{uuid.uuid4().hex[:4]}",
        )
        db.add(sjob)
        db.flush()
        created.append(sjob)
    outs["pending_sfx_cues"] = [c for c in pending if str(c.get("shot_id") or "") != shot_id]
    outs["dispatched_sfx_keys"] = sorted(dispatched_keys)
    outs["dispatched_job_ids"] = [*list(outs.get("dispatched_job_ids") or []), *(j.id for j in created)]
    outs["audio_jobs"] = int(outs.get("audio_jobs") or 0) + len(created)
    run.outputs = outs
    if created:
        run.state = "RUNNING" if aux_workers else "WAITING_DEVICE"
    return created
