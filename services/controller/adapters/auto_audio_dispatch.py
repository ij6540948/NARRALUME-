"""Thin multi-character dialogue TTS, Foley SFX & BGM audio job dispatcher for Auto-Production."""
from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy.orm import Session

from adapters.capability_registry import resolve_capability_engine
from narralume_controller.helpers import canonical_sha256
from narralume_controller.models import CharacterBibleModel, JobModel, ProjectModel, ShotModel, WorkerModel, WorkflowRunModel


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
    existing_a1 = next((list(t.get("clips") or []) for t in ((proj.timeline_data or {}).get("tracks") or []) if t.get("id") == "A1"), [])
    dialogue_cnt = sum(1 for sh in shots for c in (sh.sound_cues or []) if isinstance(c, dict) and c.get("text") and str(c.get("type") or "dialogue").lower() != "sfx")

    job_ids: list[str] = []
    speaker_voice_assignments: list[dict[str, Any]] = []
    lipsync_shot_ids: list[str] = []
    audio_jobs = 0
    audio_status = "DISABLED"

    if include_audio and (aux_workers or require_aux):
        tts_res = resolve_capability_engine("audio.tts", project_settings=settings_map, run_inputs=inputs)
        sfx_res = resolve_capability_engine("audio.sfx", project_settings=settings_map, run_inputs=inputs)
        bgm_res = resolve_capability_engine("audio.music", project_settings=settings_map, run_inputs=inputs)
        a_state = "queued" if aux_workers else "WAITING_DEVICE"
        for sh in shots:
            start_f, dur_f = shot_positions[sh.id]
            dur_s = round(dur_f / proj_fps, 2)
            shot_size = str((sh.camera or {}).get("shot_size") or "medium").lower()
            cue_offset_f = 0
            for c_idx, cue in enumerate(sh.sound_cues or []):
                if not isinstance(cue, dict) or not cue.get("text"):
                    continue
                if str(cue.get("type") or "dialogue").lower() == "sfx":
                    sjob = JobModel(
                        project_id=proj.id, kind="audio.sfx",
                        input_digest=canonical_sha256({"sfx": cue["text"], "shot_id": sh.id, "idx": c_idx, "dur_s": dur_s, "model": sfx_res["model_id"]}),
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
                    char_id, voice_hint, voice_prof = resolve_character_voice(spk_name, chars)
                    est_s = float(cue.get("est_seconds") or max(1.2, min(dur_s, len(clean_line) / 4.5)))
                    est_f = max(12, min(dur_f, int(round(est_s * proj_fps))))
                    cue_start_f = start_f + min(cue_offset_f, max(0, dur_f - 12))
                    slot_dur_f = min(est_f, max(12, (start_f + dur_f) - cue_start_f))
                    cue_offset_f += slot_dur_f
                    needs_lip = bool(include_lipsync and cue.get("lipsync", shot_size in {"closeup", "medium"}))
                    if needs_lip and sh.id not in lipsync_shot_ids:
                        lipsync_shot_ids.append(sh.id)
                    tjob = JobModel(
                        project_id=proj.id, kind="audio.tts",
                        input_digest=canonical_sha256({"tts": clean_line, "speaker": spk_name, "voice": voice_hint, "shot_id": sh.id, "idx": c_idx, "lang": lang, "model": tts_res["model_id"]}),
                        model_ids=tts_res["model_ids"],
                        params={**(tts_res["engine_spec"].get("default_params") or {}), "shot_id": sh.id, "workflow_run_id": run.id, "cue_index": c_idx, "speaker": spk_name or "narrator", "character_id": char_id, "voice_hint": voice_hint, "voice_profile": voice_prof, "emotion": str(cue.get("emotion") or ""), "text": clean_line, "language": lang, "lipsync_required": needs_lip, "timeline_start_frame": cue_start_f, "target_duration_frames": slot_dur_f, "track_id": "A1", "engine_spec": tts_res["engine_spec"]},
                        budget={"retries": 2}, state=a_state, wait_reason=None if a_state == "queued" else "等待 RTX 3050 辅助机上线",
                        idempotency_key=f"auto-tts-{run.id}-{sh.id}-{c_idx}-{uuid.uuid4().hex[:5]}",
                    )
                    db.add(tjob)
                    db.flush()
                    job_ids.append(tjob.id)
                    audio_jobs += 1
                    speaker_voice_assignments.append({"shot_id": sh.id, "cue_index": c_idx, "speaker": spk_name or "narrator", "character_id": char_id, "voice_hint": voice_hint, "timeline_start_frame": cue_start_f, "target_duration_frames": slot_dur_f, "lipsync_required": needs_lip, "job_id": tjob.id})
        if bool(inputs.get("include_bgm", True)) and cursor_frame > 0:
            total_s = round(cursor_frame / proj_fps, 2)
            mjob = JobModel(project_id=proj.id, kind="audio.music", input_digest=canonical_sha256({"bgm": proj.title, "mood": mood, "total_s": total_s, "model": bgm_res["model_id"]}), model_ids=bgm_res["model_ids"], params={**(bgm_res["engine_spec"].get("default_params") or {}), "workflow_run_id": run.id, "prompt": f"{mood} cinematic underscore for {proj.title}", "duration_seconds": min(total_s, 90.0), "timeline_start_frame": 0, "target_duration_frames": cursor_frame, "track_id": "A2", "loop": True, "engine_spec": bgm_res["engine_spec"]}, budget={"retries": 2}, state=a_state, wait_reason=None if a_state == "queued" else "等待 RTX 3050 辅助机上线", idempotency_key=f"auto-bgm-{run.id}-{uuid.uuid4().hex[:6]}")
            db.add(mjob)
            db.flush()
            job_ids.append(mjob.id)
            audio_jobs += 1
        audio_status = "DISPATCHED" if aux_workers else "WAITING_AUX_WORKER"
    elif include_audio:
        audio_status = "USING_EXISTING_A1" if existing_a1 else ("MISSING_AUX_WORKER_DIALOGUE_UNSYNTHESIZED" if dialogue_cnt > 0 else "SKIPPED_NO_AUX_WORKER")

    return {"job_ids": job_ids, "audio_jobs": audio_jobs, "audio_status": audio_status, "speaker_voice_assignments": speaker_voice_assignments, "lipsync_shot_ids": lipsync_shot_ids}
