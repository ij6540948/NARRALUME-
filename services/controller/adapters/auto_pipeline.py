"""End-to-End Auto-Production pre-production & duration-accurate GPU job dispatcher (reads studio_settings.json)."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from adapters.ai_qc_triage import is_live_cognition_ready
from adapters.auto_audio_dispatch import dispatch_auto_audio_jobs, parse_speaker_and_text as _parse_speaker_and_text, resolve_character_voice as _resolve_character_voice
from adapters.capability_registry import resolve_capability_engine
from adapters.playbook_loader import resolve_gpu_shot_pacing
from adapters.route_admission import allowed_pools_for_task, is_gpu_only_task
from adapters.run_progression import advance_runs_on_job_complete, control_run_child_jobs, sync_shots_to_timeline
from adapters.script_storyboard import build_shot_sound_cues, generate_storyboard_from_script, generate_structured_script
from adapters.studio_config import load_studio_settings
from narralume_controller.helpers import canonical_sha256
from narralume_controller.models import CharacterBibleModel, JobModel, ProjectModel, ReferencePackModel, ShotModel, TakeModel, WorkerModel, WorkflowRunModel


def _project_characters(db: Session, proj: ProjectModel) -> list[CharacterBibleModel]:
    from adapters.series_continuity import resolve_effective_characters

    return resolve_effective_characters(db, proj)


def _is_placeholder_only_shots(shots: list[ShotModel]) -> bool:
    return bool(shots) and all(
        (not sh.locked) and (not sh.selected_take_id) and bool((sh.camera or {}).get("is_placeholder_default"))
        for sh in shots
    )


def _authorized_ref_ids(db: Session, proj: ProjectModel, raw_ids: list[str]) -> list[str]:
    from narralume_controller.models import AssetModel

    allowed_pids = {proj.id}
    if proj.series_id:
        allowed_pids.update(db.scalars(select(ProjectModel.id).where(ProjectModel.series_id == proj.series_id)).all())
    out: list[str] = []
    for aid in raw_ids:
        if not aid or aid in out:
            continue
        a = db.get(AssetModel, aid)
        if a is None or a.project_id is None or a.project_id in allowed_pids:
            out.append(aid)
    return out


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _aspect_to_dims(aspect: str, resolution_mode: str | None = None) -> tuple[int, int]:
    cfg = load_studio_settings()
    presets = cfg.get("resolution_presets") or {}
    default_mode = str((cfg.get("timeline_defaults") or {}).get("default_resolution_mode") or "fast_draft_then_upscale")
    raw_mode = str(resolution_mode or default_mode).lower()
    alias = {"hd": "direct_hd", "720p": "direct_hd", "1080p": "direct_hd", "high": "direct_hd", "480p": "standard_480p", "sd": "standard_480p", "draft": "fast_draft_then_upscale"}
    mode_key = raw_mode if raw_mode in presets else alias.get(raw_mode, default_mode)
    tier = presets.get(mode_key) or presets.get(default_mode) or next(iter(presets.values()), {"16:9": [640, 384]})
    pair = tier.get(aspect) or tier.get("16:9") or [640, 384]
    return int(pair[0]), int(pair[1])


def _project_fps(proj: ProjectModel) -> float:
    default_fps = float((load_studio_settings().get("timeline_defaults") or {}).get("project_fps") or 24.0)
    fps_obj = (proj.timeline_data or {}).get("fps") or (proj.settings or {}).get("fps") or {"num": int(round(default_fps)), "den": 1}
    return max(1.0, float(fps_obj.get("num", default_fps)) / max(1.0, float(fps_obj.get("den", 1)))) if isinstance(fps_obj, dict) else max(1.0, float(fps_obj or default_fps))


def _snap_wan_frames(n: int, *, cadence: int | None = None, min_frames: int | None = None) -> int:
    td = load_studio_settings().get("timeline_defaults") or {}
    step = max(1, int(cadence if cadence is not None else td.get("frame_cadence", 4)))
    floor_f = max(1, int(min_frames if min_frames is not None else td.get("min_frames", 17)))
    if step == 1:
        return max(floor_f, int(n))
    return max(floor_f, max(1, int(round((max(floor_f, n) - 1) / float(step)))) * step + 1)


def plan_video_generation_frames(duration_frames: int, *, project_fps: float | None = None, gen_fps: float | None = None, max_single_pass_frames: int | None = None, explicit_frames: int | None = None) -> dict[str, Any]:
    td = load_studio_settings().get("timeline_defaults") or {}
    p_fps, g_fps = float(project_fps if project_fps is not None else td.get("project_fps", 24.0)), float(gen_fps if gen_fps is not None else td.get("gen_fps", 16.0))
    max_single, min_f, cadence = int(max_single_pass_frames if max_single_pass_frames is not None else td.get("max_single_pass_frames", 81)), int(td.get("min_frames", 17)), int(td.get("frame_cadence", 4))
    dur_frames = max(24, int(duration_frames or td.get("default_shot_frames", 144)))
    target_seconds, override = round(dur_frames / max(1.0, p_fps), 3), explicit_frames is not None
    total_gen = _snap_wan_frames(int(explicit_frames) if override else int(round(target_seconds * g_fps)), cadence=cadence, min_frames=min_f)
    max_chunk = _snap_wan_frames(max(min_f, max_single), cadence=cadence, min_frames=min_f)
    segments, remaining = [], total_gen
    while remaining > max_chunk:
        segments.append(max_chunk); remaining = max(min_f, remaining - (max_chunk - 1))
    segments.append(_snap_wan_frames(remaining, cadence=cadence, min_frames=min_f))
    return {"target_timeline_frames": dur_frames, "target_duration_seconds": target_seconds, "project_fps": p_fps, "gen_fps": float(g_fps), "target_frames": total_gen, "frames": segments[0], "extend_segments": segments[1:], "segment_count": len(segments), "explicit_override": override}


def _handoff_steps(genre: str, duration_s: int, stage: str, scene_cnt: int = 0) -> list[dict[str, Any]]:
    return [
        {"step_id": "idea", "title": "创意解析", "subtitle": f"{genre} · {duration_s}s", "state": "SUCCEEDED"},
        {"step_id": "script", "title": "剧本生成", "subtitle": "等待 AI 授权或人工接管" if stage == "script" else f"{scene_cnt} 场剧本", "state": "WAITING_AI_HANDOFF" if stage == "script" else "SUCCEEDED"},
        {"step_id": "storyboard", "title": "分镜设计", "subtitle": "等待剧本确认" if stage == "script" else "等待 AI 授权或人工接管", "state": "QUEUED" if stage == "script" else "WAITING_AI_HANDOFF"},
        {"step_id": "video_gen", "title": "视频生成", "subtitle": "待审批/排队", "state": "QUEUED"},
        {"step_id": "audio_post", "title": "配音与音轨", "subtitle": "对白/音效/配乐对齐", "state": "QUEUED"},
        {"step_id": "qc", "title": "自动质检", "subtitle": "技术+时长+黑场/卡顿校验", "state": "QUEUED"},
        {"step_id": "export", "title": "合成导出", "subtitle": "多轨母版输出", "state": "QUEUED"},
    ]


def _shot_chars(sh: ShotModel, chars: list[CharacterBibleModel], run_in: dict[str, Any]) -> list[CharacterBibleModel]:
    tokens = {str(x).strip().lower() for x in ((sh.camera or {}).get("cast_character_ids") or []) if str(x or "").strip()}
    for st in (sh.character_states or []):
        if isinstance(st, str) and st.strip():
            tokens.add(st.strip().lower())
        elif isinstance(st, dict):
            tokens.update(str(st[k]).strip().lower() for k in ("character_id", "id", "name", "character") if st.get(k))
    if not tokens and run_in.get("character_ids"):
        tokens.update(str(x).strip().lower() for x in (run_in.get("character_ids") or []) if str(x or "").strip())
    return ([c for c in chars if c.id.lower() in tokens or (c.name or "").strip().lower() in tokens] or chars) if tokens else chars


def _active_provider_dict(db: Session, role: str | None = None) -> dict[str, Any] | None:
    from narralume_controller.helpers import resolve_active_cognition_provider

    return resolve_active_cognition_provider(db, role=role)


def execute_auto_preproduction(db: Session, proj: ProjectModel, run: WorkflowRunModel) -> list[dict[str, Any]]:
    logs = list(run.logs or [])
    script_prov, sb_prov = _active_provider_dict(db, role="scriptwriter"), _active_provider_dict(db, role="storyboard")
    s = proj.settings or {}
    genre, mood = str(s.get("genre", "short_drama")), str(s.get("style_mood", "电影质感"))
    duration_s, aspect = int(s.get("duration_seconds", 60) or 60), str(s.get("aspect", "16:9"))
    market, lang = str(s.get("market", "CN")), str(s.get("locale", "zh-CN"))

    brief_digest = canonical_sha256({"title": proj.title, "prompt": proj.prompt, "genre": genre, "mood": mood, "duration": duration_s})
    logs.append({"ts": _now_iso(), "level": "info", "step": "idea", "message": f"创意解析完成（{genre} · {aspect} · {duration_s}s，digest={brief_digest[:10]}）"})
    chars = _project_characters(db, proj)
    char_dicts = [{"name": c.name, "role": c.role, "appearance": c.appearance, "costume": c.costume} for c in chars]
    strict_ai = bool((run.inputs or {}).get("require_real_ai", False)) or (bool((run.inputs or {}).get("unattended_batch_id")) and not bool((run.inputs or {}).get("allow_template_draft", False)))
    used_template_draft = False
    script_data = proj.script_data if isinstance(proj.script_data, dict) else {}
    if not script_data.get("scenes") or (run.inputs or {}).get("regenerate_script"):
        script_res = generate_structured_script(proj.title, proj.prompt or proj.title, genre=genre, mood=mood, duration_seconds=duration_s, aspect=aspect, market=market, language=lang, character_bible=char_dicts, style_bible=s.get("shooting_style_bible"), active_provider=script_prov)
        if script_res.get("is_template_draft"):
            used_template_draft = True
            if strict_ai:
                run.state = "WAITING_AI_HANDOFF"
                run.outputs = {**(run.outputs or {}), "waiting_ai_handoff": True, "is_template_draft": True, "handoff_reason": "NO_LIVE_AI_PROVIDER_FOR_UNATTENDED_SCRIPT"}
                logs.append({"ts": _now_iso(), "level": "warn", "step": "script", "message": "未连接可用 AI 编剧且未允许模板草稿，已暂停等待 AI 授权或人工交接（绝不以模板充当 AI 完成）"})
                run.logs = logs
                return _handoff_steps(genre, duration_s, "script")
        proj.script_data = script_res
        if not chars:
            for ch in script_res.get("characters") or []:
                db.add(CharacterBibleModel(project_id=proj.id, series_id=proj.series_id, name=str(ch.get("name", "主角")), role=str(ch.get("role", "主角")), appearance=str(ch.get("appearance", "")), costume=str(ch.get("costume", "")), voice_profile={"note": str(ch.get("voice", ""))}))
            db.flush()
            chars = _project_characters(db, proj)
            char_dicts = [{"name": c.name, "role": c.role, "appearance": c.appearance, "costume": c.costume} for c in chars]
        logs.append({"ts": _now_iso(), "level": "info", "step": "script", "message": f"{'本地模板草稿' if script_res.get('is_template_draft') else 'AI 编剧'}生成：{len(script_res['scenes'])} 场剧本（来源：{script_res['route_source']}）"})
    else:
        logs.append({"ts": _now_iso(), "level": "info", "step": "script", "message": f"复用已编辑剧本（{len(script_data.get('scenes', []))} 场）"})

    existing_shots = db.scalars(select(ShotModel).where(ShotModel.project_id == proj.id).order_by(ShotModel.order_index)).all()
    replace_placeholder = _is_placeholder_only_shots(existing_shots) and not bool((run.inputs or {}).get("keep_placeholder_shots", False))
    if not existing_shots or replace_placeholder or (run.inputs or {}).get("regenerate_storyboard"):
        online_vid = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
        gpu_pacing = resolve_gpu_shot_pacing(online_vid, genre=genre)
        sb = generate_storyboard_from_script(proj.title, proj.prompt or proj.title, proj.script_data or {}, char_dicts, duration_seconds=duration_s, aspect=aspect, mood=mood, genre=genre, style_bible=s.get("shooting_style_bible"), gpu_pacing=gpu_pacing, active_provider=sb_prov)
        if sb.get("is_template_draft"):
            used_template_draft = True
            if strict_ai:
                run.state = "WAITING_AI_HANDOFF"
                run.outputs = {**(run.outputs or {}), "waiting_ai_handoff": True, "is_template_draft": True, "handoff_reason": "NO_LIVE_AI_PROVIDER_FOR_UNATTENDED_STORYBOARD"}
                logs.append({"ts": _now_iso(), "level": "warn", "step": "storyboard", "message": "无人值守模式未连接可用 AI 分镜且未允许模板草稿，已暂停等待 AI 授权或人工交接（不生成模板分镜、不派发 GPU 作业）"})
                run.logs = logs
                return _handoff_steps(genre, duration_s, "storyboard", len((proj.script_data or {}).get("scenes", [])))
        if (sb.get("dialogue_coverage") or {}).get("missing"):
            logs.append({"ts": _now_iso(), "level": "error", "step": "storyboard", "message": f"分镜对白覆盖不完整：缺失 {sb['dialogue_coverage']['missing']} 句"})
        locked_shots, unlocked_shots = [sh for sh in existing_shots if sh.locked], [sh for sh in existing_shots if not sh.locked]
        for sh in unlocked_shots:
            for tk in db.scalars(select(TakeModel).where(TakeModel.shot_id == sh.id)).all():
                db.delete(tk)
        if unlocked_shots:
            db.flush()
            for sh in unlocked_shots:
                db.delete(sh)
            db.flush()
        for idx, sh_spec in enumerate(sb["shots"], start=1):
            cues = build_shot_sound_cues(sh_spec)
            db.add(ShotModel(project_id=proj.id, scene_id=sh_spec["scene_id"], order_index=len(locked_shots) + idx, title=sh_spec["title"], duration_frames=sh_spec["duration_frames"], prompt=sh_spec["prompt"], camera={"shot_size": sh_spec["shot_size"], "movement": sh_spec["movement"]}, sound_cues=cues, status="storyboard_ready"))
        db.flush()
        existing_shots = db.scalars(select(ShotModel).where(ShotModel.project_id == proj.id).order_by(ShotModel.order_index)).all()
        sync_shots_to_timeline(proj, existing_shots)
        logs.append({"ts": _now_iso(), "level": "info", "step": "storyboard", "message": f"{'模板分镜草稿' if sb.get('is_template_draft') else 'AI 分镜'}完成：{len(existing_shots)} 镜头（{sb['total_frames']} 帧，已同步时间线）"})
    else:
        sync_shots_to_timeline(proj, existing_shots)
        logs.append({"ts": _now_iso(), "level": "info", "step": "storyboard", "message": f"复用当前 {len(existing_shots)} 个镜头（其中 {sum(1 for x in existing_shots if x.locked)} 镜已锁）"})

    if used_template_draft:
        run.outputs = {**(run.outputs or {}), "is_template_draft": True}
    run.logs = logs
    return [
        {"step_id": "idea", "title": "创意解析", "subtitle": f"{genre} · {duration_s}s", "state": "SUCCEEDED"},
        {"step_id": "script", "title": "剧本生成", "subtitle": f"{len((proj.script_data or {}).get('scenes', []))} 场{'模板草稿' if used_template_draft else '剧本'}", "state": "DRAFT_READY" if used_template_draft else "SUCCEEDED"},
        {"step_id": "storyboard", "title": "分镜设计", "subtitle": f"{len(existing_shots)} 镜头{'草稿' if used_template_draft else '就绪'}", "state": "DRAFT_READY" if used_template_draft else "SUCCEEDED"},
        {"step_id": "video_gen", "title": "视频生成", "subtitle": "待审批/排队", "state": "WAITING_APPROVAL"},
        {"step_id": "audio_post", "title": "配音与音轨", "subtitle": "对白/音效/配乐对齐", "state": "QUEUED"},
        {"step_id": "qc", "title": "自动质检", "subtitle": "技术+时长+黑场/卡顿校验", "state": "QUEUED"},
        {"step_id": "export", "title": "合成导出", "subtitle": "多轨母版输出", "state": "QUEUED"},
    ]


def dispatch_auto_generation_jobs(db: Session, proj: ProjectModel, run: WorkflowRunModel, capability: str = "video.generate", *, skip_auto_audio: bool = False) -> dict[str, Any]:
    from adapters.series_continuity import get_entity_locks, is_shot_protected, resolve_effective_creative_instructions, resolve_effective_reference_packs, resolve_effective_style_bible

    shots, chars = db.scalars(select(ShotModel).where(ShotModel.project_id == proj.id).order_by(ShotModel.order_index)).all(), _project_characters(db, proj)
    settings_map, inputs = proj.settings or {}, run.inputs or {}
    packs = list(resolve_effective_reference_packs(db, proj))
    if (ov_pids := [str(x).strip() for x in (inputs.get("reference_pack_ids") or []) if str(x or "").strip()]):
        seen_p = {pk.id for pk in packs}
        packs.extend(pk for pk in db.scalars(select(ReferencePackModel).where(ReferencePackModel.id.in_(ov_pids))).all() if pk.id not in seen_p)
    proj_locks = get_entity_locks(db, proj)
    pack_ref_ids = _authorized_ref_ids(db, proj, [aid for pk in packs for aid in (pk.ref_asset_ids or []) if aid])
    pack_notes = "；".join(f"{pk.pack_type}:{pk.name}({pk.description})" for pk in packs if pk.description or pk.name)
    video_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
    aux_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool.in_(allowed_pools_for_task("audio.tts") or ["aux_cuda"]), WorkerModel.health == "online")).all()
    gen_mode, candidates_n = str(inputs.get("generation_mode") or settings_map.get("generation_mode") or "auto_by_model").strip().lower(), max(1, min(6, int(inputs.get("candidates_per_shot") or settings_map.get("candidates_per_shot") or 1)))
    studio_td = load_studio_settings().get("timeline_defaults") or {}
    res_mode = str(inputs.get("generation_resolution_mode") or settings_map.get("generation_resolution_mode") or studio_td.get("default_resolution_mode") or "fast_draft_then_upscale")
    post_upscale_enabled = bool(inputs.get("post_upscale_pipeline", settings_map.get("post_upscale_pipeline", res_mode == "fast_draft_then_upscale")))
    w, h = _aspect_to_dims(str(settings_map.get("aspect", "16:9")), res_mode)
    proj_fps, gen_fps = _project_fps(proj), float(inputs.get("gen_fps", studio_td.get("gen_fps", 16.0)))
    explicit_frames = int(inputs["frames"]) if "frames" in inputs and inputs["frames"] is not None else None
    gpu_pacing = resolve_gpu_shot_pacing(video_workers, genre=str(settings_map.get("genre", "short_drama")))
    max_single = int(inputs.get("max_single_pass_frames", gpu_pacing.get("max_single_pass_frames", studio_td.get("max_single_pass_frames", 81))))
    cap = str(inputs.get("generation_capability") or capability)
    vid_resolved = resolve_capability_engine(cap, project_settings=settings_map, run_inputs=inputs)
    from adapters.script_storyboard import optimize_shot_prompt
    from narralume_controller.helpers import resolve_active_cognition_provider
    raw_pp = resolve_active_cognition_provider(db, role="prompt_engineer") if bool(inputs.get("auto_optimize_prompts", True)) else None
    prompt_prov = raw_pp if is_live_cognition_ready(raw_pp) else None
    sb_doc = resolve_effective_style_bible(db, proj)
    sb_tags, sb_neg_base = "；".join(str(sb_doc[k]) for k in ("visual_tone", "lighting_rules", "lens_language") if sb_doc.get(k)), ", ".join(str(x) for x in (sb_doc.get("forbidden_elements") or []) if x)
    job_ids, shot_latest_job, shot_positions, reused_count, cursor_frame, staged = [], {}, {}, 0, 0, []
    for sh in shots:
        dur_f = max(24, int(sh.duration_frames or studio_td.get("default_shot_frames", 144)))
        shot_positions[sh.id], cursor_frame = (cursor_frame, dur_f), cursor_frame + dur_f
        if gen_mode == "audio_lipsync_only":
            continue
        if is_shot_protected(sh, proj_locks):
            reused_count += 1; continue
        sh_chars = _shot_chars(sh, chars, inputs)
        char_ctx = "；".join(f"{c.name}({c.appearance},{c.costume})" for c in sh_chars)
        char_ref_ids = _authorized_ref_ids(db, proj, [aid for c in sh_chars for aid in (c.ref_asset_ids or []) if aid])
        lora_lock = str(inputs.get("lora_name") or next((c.lora_lock_id for c in sh_chars if c.lora_lock_id), "") or "") or None
        prompt_text = f"{sh.prompt} | 角色一致：{char_ctx}" if (char_ctx and char_ctx not in sh.prompt) else sh.prompt
        for lbl, val in (("连续性", resolve_effective_creative_instructions(db, proj, shot=sh)), ("风格圣经", sb_tags), ("资产参考", pack_notes)):
            if val and val not in prompt_text:
                prompt_text = f"{prompt_text} | {lbl}：{val}"
        staged.append((sh, dur_f, sh_chars, char_ref_ids, lora_lock, prompt_text))
    opt_map: dict[str, dict[str, Any]] = {}
    if prompt_prov is not None and staged:
        mood_s, tgt_e = str(settings_map.get("style_mood") or "电影质感"), f"{cap} / {vid_resolved['model_id']}"
        with ThreadPoolExecutor(max_workers=min(4, len(staged))) as pool:
            for sid, fut in [(sh.id, pool.submit(optimize_shot_prompt, pt, camera=sh.camera or {}, characters=[{"name": c.name, "appearance": c.appearance, "costume": c.costume} for c in sc], mood=mood_s, style_bible=sb_doc, active_provider=prompt_prov, target_engine=tgt_e)) for sh, _, sc, _, _, pt in staged]:
                try:
                    opt_map[sid] = fut.result(timeout=25.0)
                except Exception:
                    pass
    for sh, dur_f, _sc, char_ref_ids, lora_lock, prompt_text in staged:
        fplan, sb_neg, opt_res = plan_video_generation_frames(dur_f, project_fps=proj_fps, gen_fps=gen_fps, max_single_pass_frames=max_single, explicit_frames=explicit_frames), sb_neg_base, opt_map.get(sh.id)
        if opt_res and opt_res.get("mode") == "live_llm" and str(opt_res.get("optimized_prompt") or "").strip():
            prompt_text = str(opt_res["optimized_prompt"]).strip()
            if opt_neg := str(opt_res.get("negative_prompt") or "").strip():
                sb_neg = f"{sb_neg}, {opt_neg}" if sb_neg else opt_neg
        merged_refs = list(dict.fromkeys([*(sh.ref_asset_ids or []), *char_ref_ids, *pack_ref_ids]))
        base_params = {**(vid_resolved["engine_spec"].get("default_params") or {}), "shot_id": sh.id, "workflow_run_id": run.id, "prompt": prompt_text, **({"negative_prompt": sb_neg} if sb_neg else {}), "width": w, "height": h, "generation_resolution_mode": res_mode, "post_upscale_recommended": post_upscale_enabled, "frames": fplan["frames"], "target_frames": fplan["target_frames"], "extend_segments": fplan["extend_segments"], "fps": fplan["gen_fps"], "target_duration_seconds": fplan["target_duration_seconds"], "target_timeline_frames": dur_f, "timeline_start_frame": shot_positions[sh.id][0], "camera": sh.camera or {}, "character_ref": bool(char_ref_ids or pack_ref_ids), "character_ref_asset_ids": char_ref_ids, "reference_pack_ids": [pk.id for pk in packs], "engine_spec": vid_resolved["engine_spec"], **({"lora_name": lora_lock} if lora_lock else {})}
        base_digest_payload = {"cap": cap, "model": vid_resolved["model_id"], "prompt": prompt_text, "assets": merged_refs, "w": w, "h": h, "target_frames": fplan["target_frames"], "gen_fps": gen_fps}
        for cand_idx in range(candidates_n):
            params = dict(base_params)
            if candidates_n > 1:
                params["candidate_index"], params["candidates_per_shot"] = cand_idx, candidates_n
                if cand_idx > 0:
                    params["seed"] = (int(params.get("seed") or 42) + cand_idx * 1009) % 2_000_000_000
            digest = canonical_sha256(base_digest_payload if cand_idx == 0 else {**base_digest_payload, "cand": cand_idx})
            prev_ok = db.scalar(select(JobModel).where(JobModel.project_id == proj.id, JobModel.input_digest == digest, JobModel.state == "succeeded"))
            if prev_ok and prev_ok.outputs:
                reused_count += 1; job_ids.append(prev_ok.id); shot_latest_job[sh.id] = prev_ok.id; continue
            state = "queued" if video_workers or not is_gpu_only_task(cap) else "WAITING_DEVICE"
            job = JobModel(project_id=proj.id, kind=cap, input_digest=digest, input_assets=merged_refs, model_ids=vid_resolved["model_ids"], seed=int(params.get("seed") or 0), params=params, budget=run.budget or {"gpu_seconds": 600, "retries": 2}, state=state, wait_reason=None if state == "queued" else "等待 6×16GB RTX 50 系算力机上线", idempotency_key=f"auto-{run.id}-{sh.id}-c{cand_idx}-{uuid.uuid4().hex[:6]}", events=[{"seq": 0, "state": state, "ts": _now_iso(), "detail": f"由自动流水线 {run.id[:8]} 按动态引擎 {vid_resolved['model_id']} / 目标时长 {fplan['target_duration_seconds']}s（{fplan['target_frames']}帧/{fplan['segment_count']}段，候选 {cand_idx + 1}/{candidates_n}）派发"}])
            db.add(job)
            db.flush()
            db.add(TakeModel(shot_id=sh.id, job_id=job.id, input_digest=digest, params=params, actual_seed=params.get("seed"), model_lock_ids=job.model_ids))
            sh.status = "queued" if state == "queued" else "waiting_device"
            job_ids.append(job.id)
            shot_latest_job[sh.id] = job.id

    if skip_auto_audio:
        aud = {"job_ids": [], "audio_jobs": 0, "audio_status": "DEFERRED_TO_DAG_AUDIO_NODES", "speaker_voice_assignments": [], "lipsync_shot_ids": [], "pending_sfx_cues": []}
    else:
        aud = dispatch_auto_audio_jobs(db, proj, run, shots, chars, shot_positions, aux_workers, proj_fps=proj_fps, cursor_frame=cursor_frame, lang=str(inputs.get("language") or settings_map.get("locale") or "zh-CN"), mood=str(settings_map.get("style_mood") or "电影质感"))
    job_ids.extend(aud["job_ids"])
    audio_jobs, audio_status = aud["audio_jobs"], aud["audio_status"]

    outputs = {**(run.outputs or {}), "dispatched_job_ids": job_ids, "shot_latest_job": shot_latest_job, "shot_retries": (run.outputs or {}).get("shot_retries") or {}, "reused_shots": reused_count, "audio_jobs": audio_jobs, "audio_pipeline_status": audio_status, "speaker_voice_assignments": aud["speaker_voice_assignments"], "lipsync_shot_ids": aud["lipsync_shot_ids"], "pending_sfx_cues": aud.get("pending_sfx_cues") or [], "generation_resolution_mode": res_mode, "generation_dimensions": [w, h], "post_upscale_recommended": post_upscale_enabled, "generation_mode": gen_mode, "candidates_per_shot": candidates_n}
    run.outputs = outputs
    new_state = (("RUNNING" if aux_workers else "WAITING_DEVICE") if audio_jobs else ("WAITING_DEVICE" if audio_status == "WAITING_AUX_WORKER" else "SUCCEEDED")) if gen_mode == "audio_lipsync_only" else ("RUNNING" if video_workers else "WAITING_DEVICE")
    run.state = new_state
    run.steps = [
        {**st, "state": "SKIPPED" if gen_mode == "audio_lipsync_only" else new_state, "subtitle": "纯译制配音模式（跳过画面重生成）" if gen_mode == "audio_lipsync_only" else f"0/{len(shot_latest_job)} 镜已完成（{w}x{h} {res_mode}，复用 {reused_count} 镜）"} if st.get("step_id") == "video_gen" else (
            {**st, "state": "RUNNING" if audio_jobs and aux_workers else ("WAITING_DEVICE" if audio_status == "WAITING_AUX_WORKER" else ("SUCCEEDED" if audio_status == "USING_EXISTING_A1" else "WARNING")), "subtitle": f"{audio_jobs} 项多角色对白/音效/配乐排队中" if audio_jobs else ("沿用已有 A1 音轨" if audio_status == "USING_EXISTING_A1" else "辅助机离线：对白尚未合成")} if st.get("step_id") == "audio_post" else st
        )
        for st in (run.steps or [])
    ]
    run.logs = [*(run.logs or []), {"ts": _now_iso(), "level": "info", "step": "video_gen", "message": f"已派发 {len(shot_latest_job)} 个真时长视频作业({w}x{h} {res_mode}, mode={gen_mode}, takes={candidates_n}) + {audio_jobs} 个多角色对齐音轨作业（复用 {reused_count} 镜，音频状态={audio_status}）-> {new_state}"}]
    return {"job_ids": job_ids, "reused": reused_count, "audio_jobs": audio_jobs, "audio_pipeline_status": audio_status, "speaker_voice_assignments": aud["speaker_voice_assignments"], "lipsync_shot_ids": aud["lipsync_shot_ids"], "generation_resolution_mode": res_mode, "generation_dimensions": [w, h], "generation_mode": gen_mode, "candidates_per_shot": candidates_n, "state": new_state}


__all__ = ["plan_video_generation_frames", "execute_auto_preproduction", "dispatch_auto_generation_jobs", "control_run_child_jobs", "advance_runs_on_job_complete", "sync_shots_to_timeline", "_aspect_to_dims", "_parse_speaker_and_text", "_resolve_character_voice"]
