"""Structured AI FilmPlan, Script, Storyboard & Prompt Optimization engine (P27).

Invokes `cognition_router` with real vendored `screenwriting-skills` craft excerpts and falls back
to prompt-grounded deterministic synthesis (never hardcoding unrelated lighthouse demos).
"""
from __future__ import annotations

from typing import Any

from adapters.cognition_router import invoke_cognition_json
from adapters.studio_config import load_studio_settings
from adapters.playbook_loader import (
    CAMERA_PRESET_ZH,
    balance_shot_frames,
    chunk_evenly,
    clean_subject,
    dialogue_text_of,
    list_screenwriting_skills,
    load_playbook_excerpts,
    normalize_dialogues,
    resolve_gpu_shot_pacing,
)


def _norm_line(txt: str) -> str:
    return "".join(ch for ch in str(txt or "") if ch.isalnum())


def reconcile_dialogue_coverage(shots: list[dict[str, Any]], scenes: list[dict[str, Any]]) -> dict[str, int]:
    """Guarantee every structured script dialogue line lands in exactly one shot (never silently dropped)."""
    script_lines = [(str(sc.get("scene_id") or f"scene-{i:02d}"), d) for i, sc in enumerate(scenes, start=1) for d in normalize_dialogues(sc.get("dialogues") or sc.get("dialogue") or [])]
    present = {_norm_line(d["line"]) for s in shots for d in normalize_dialogues(s.get("dialogues") or [])}
    restored = unplaced = 0
    for sid, d in script_lines:
        if _norm_line(d["line"]) in present:
            continue
        target = next((s for s in reversed(shots) if str(s.get("scene_id")) == sid), shots[-1] if shots else None)
        if target is None:
            unplaced += 1
            continue
        target["dialogues"] = [*normalize_dialogues(target.get("dialogues") or []), d]
        target["dialogue_text"] = dialogue_text_of(target["dialogues"])
        present.add(_norm_line(d["line"]))
        restored += 1
    return {"script_lines": len(script_lines), "restored": restored, "unplaced": unplaced}


def build_shot_sound_cues(sh_spec: dict[str, Any]) -> list[dict[str, Any]]:
    """Persist ALL structured dialogue lines (+ sfx) of a storyboard shot as sound cues."""
    dlgs = normalize_dialogues(sh_spec.get("dialogues") or []) or normalize_dialogues([sh_spec["dialogue_text"]] if sh_spec.get("dialogue_text") else [])
    cues = [{"type": "dialogue", "speaker": d["speaker"] or str(sh_spec.get("dialogue_speaker") or ""), "text": d["line"], "emotion": d["emotion"], "est_seconds": d["est_seconds"]} for d in dlgs]
    if sh_spec.get("sfx_text"):
        cues.append({"type": "sfx", "text": sh_spec["sfx_text"]})
    return cues


def ideate_concepts(
    prompt: str,
    genre: str = "short_drama",
    market: str = "CN",
    active_provider: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Generate 3 distinct, editable creative concepts (A10-01) grounded in screenwriting playbooks."""
    from adapters.agent_registry import run_specialist_agent

    seed_idea = clean_subject(prompt, "都市悬疑反转短剧")
    res = run_specialist_agent(
        "creative_ideator",
        f"题材：{genre}；目标市场：{market}；原始灵感：{seed_idea}",
        active_provider=active_provider,
        market=market,
        genre=genre,
        required_keys=["concepts"],
    )
    skill_refs = res.get("loaded_skills") or []
    if res["ok"] and isinstance((res["data"] or {}).get("concepts"), list) and res["data"]["concepts"]:
        return {"concepts": res["data"]["concepts"][:4], "route_source": res["route_source"], "is_template_draft": False, "ai_handoff_required": False, "skill_refs": skill_refs}

    short = seed_idea[:28]
    return {
        "concepts": [
            {"concept_id": "c1", "title": f"{short} · 强钩子悬疑版", "logline": f"围绕「{seed_idea}」，开场 3 秒直接抛出核心危机与反转线索，以高密度情绪冲突推动单集高潮。", "hook_3s": f"倒叙特写切入「{short}」最致命瞬间，悬念留白。", "visual_style": "高反差冷暖碰撞 · 手持近景", "conflict": "表面平静与隐藏真相正面碰撞"},
            {"concept_id": "c2", "title": f"{short} · 情感共鸣电影版", "logline": f"以人物内心抉择切入「{seed_idea}」，用克制对白与环境光影放大人物弧光。", "hook_3s": f"环境远景转入主角眼神特写，潜台词点破「{short}」执念。", "visual_style": "胶片质感自然光 · 舒缓推镜", "conflict": "个人执念与现实代价拉扯"},
            {"concept_id": "c3", "title": f"{short} · 快节奏多集爽感版", "logline": f"将「{seed_idea}」拆成高频反转短剧结构，每 15 秒一次信息升级，结尾留强钩子。", "hook_3s": "双人对峙中景直切核心矛盾，台词短促有力。", "visual_style": "明快商业高质感 · 竖屏构图优化", "conflict": "弱势开局与当场反击逆转"},
        ],
        "route_source": "local_template_draft",
        "is_template_draft": True,
        "ai_handoff_required": True,
        "skill_refs": skill_refs,
    }


def _format_style_bible(style_bible: dict[str, Any] | None) -> str:
    if not isinstance(style_bible, dict) or not style_bible:
        return ""
    parts: list[str] = []
    if style_bible.get("visual_tone"):
        parts.append(f"影调={style_bible['visual_tone']}")
    if style_bible.get("lighting_rules"):
        parts.append(f"布光={style_bible['lighting_rules']}")
    if style_bible.get("lens_language"):
        parts.append(f"镜头语言={style_bible['lens_language']}")
    if style_bible.get("color_palette"):
        parts.append(f"色板={','.join(str(c) for c in style_bible['color_palette'])}")
    if style_bible.get("forbidden_elements"):
        parts.append(f"禁忌元素={','.join(str(x) for x in style_bible['forbidden_elements'])}")
    return "；".join(parts)


def generate_structured_script(
    title: str,
    prompt: str,
    *,
    genre: str = "short_drama",
    mood: str = "电影质感",
    duration_seconds: int = 60,
    aspect: str = "16:9",
    market: str = "CN",
    language: str = "zh-CN",
    character_bible: list[dict[str, Any]] | None = None,
    style_bible: dict[str, Any] | None = None,
    active_provider: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Generate structured multi-scene script + cast bible + dialogue timing checks (A10-02/04/11)."""
    from adapters.agent_registry import run_specialist_agent

    idea = clean_subject(prompt, title)
    char_ctx = ", ".join(f"{c.get('name')}({c.get('costume', '')})" for c in (character_bible or [])) or "自动设计核心角色"
    sb_ctx = _format_style_bible(style_bible)
    user_p = f"片名：《{title}》\n创意：{idea}\n题材：{genre}\n影调：{mood}\n目标时长：{duration_seconds}秒\n画幅：{aspect}\n市场/语言：{market}/{language}\n已有角色：{char_ctx}" + (f"\n拍摄风格圣经：{sb_ctx}" if sb_ctx else "")
    res = run_specialist_agent("scriptwriter", user_p, active_provider=active_provider, market=market, genre=genre, required_keys=["logline", "scenes"])
    skill_refs = res.get("loaded_skills") or []
    data = res["data"] if res["ok"] and isinstance(res["data"], dict) and res["data"].get("scenes") else None
    is_template_draft = data is None

    if data is None:
        chars = list(character_bible or []) or [
            {"name": "主角", "role": "主角", "appearance": "轮廓鲜明、眼神坚定、贴合题材气质", "costume": f"贴合「{mood}」基调的标志性着装", "voice": "自然克制叙事音色"},
            {"name": "关键对手", "role": "配角", "appearance": "神情莫测、气场鲜明", "costume": "与主角形成视觉反差的深色着装", "voice": "低沉压迫感音色"},
        ]
        lead, foil = chars[0]["name"], (chars[1]["name"] if len(chars) > 1 else "对方")
        scene_count = 3 if duration_seconds >= 45 else 2
        per_sec = round(duration_seconds / scene_count, 1)
        scenes = [
            {"scene_id": "scene-01", "title": f"第一场 · 钩子建立（{title[:12]}）", "location": f"主场景 · {mood} · 开场时刻", "summary": f"开场 3 秒以视觉焦点切入「{idea}」，迅速建立主角处境与眼前危机。", "dialogues": [{"speaker": lead, "line": f"关于「{title}」，真正的局从这一刻才开始。", "emotion": "克制紧张", "est_seconds": min(4.0, per_sec * 0.35)}]},
            {"scene_id": "scene-02", "title": "第二场 · 冲突升级与正面交锋", "location": f"核心冲突空间 · {mood}", "summary": f"{lead}与{foil}围绕「{idea[:40]}」正面博弈，关键反转线索出现，节奏提速。", "dialogues": [{"speaker": foil, "line": "你以为事情还能按你想的收场吗？", "emotion": "冷峻施压", "est_seconds": 3.0}, {"speaker": lead, "line": "正好相反，我等的就是你露出破绽。", "emotion": "果断反击", "est_seconds": 3.5}]},
        ]
        if scene_count >= 3:
            scenes.append({"scene_id": "scene-03", "title": "第三场 · 情绪反转与下集悬念", "location": f"高潮空间 · {mood} · 尾声", "summary": f"局势完成关键逆转，镜头定格在{lead}眼神与核心意象上，留下强钩子。", "dialogues": [{"speaker": lead, "line": "记住今天这一幕，故事还没完。", "emotion": "笃定留白", "est_seconds": 3.5}]})
        data = {"logline": f"《{title}》：{idea}", "characters": chars, "scenes": scenes}

    total_dlg_s = sum(float(d.get("est_seconds") or max(2.0, len(str(d.get("line", ""))) / 4.5)) for sc in data.get("scenes", []) for d in (sc.get("dialogues") or []))
    warnings = [f"对白预估时长 {total_dlg_s:.1f}s 接近片长 {duration_seconds}s，建议精简台词或拉长片长"] if total_dlg_s > duration_seconds * 0.85 else []
    outline = [{"scene_id": sc.get("scene_id", f"scene-{i:02d}"), "title": sc.get("title", f"第 {i} 场"), "summary": sc.get("summary", ""), "location": sc.get("location", ""), "dialogues": sc.get("dialogues", [])} for i, sc in enumerate(data.get("scenes", []), start=1)]
    return {"logline": str(data.get("logline") or idea), "characters": data.get("characters") or [], "scenes": outline, "outline": outline, "dialogue_est_seconds": round(total_dlg_s, 1), "timing_warnings": warnings, "route_source": "local_template_draft" if is_template_draft else res["route_source"], "is_template_draft": is_template_draft, "ai_handoff_required": is_template_draft, "skill_refs": skill_refs}


def generate_storyboard_from_script(
    title: str,
    prompt: str,
    script_data: dict[str, Any],
    characters: list[dict[str, Any]] | None = None,
    *,
    duration_seconds: int = 60,
    aspect: str = "16:9",
    mood: str = "电影质感",
    genre: str = "short_drama",
    market: str | None = None,
    style_bible: dict[str, Any] | None = None,
    gpu_pacing: dict[str, Any] | None = None,
    active_provider: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Compile structured script + character bible into duration-balanced, GPU-VRAM-aware FilmPlan shots."""
    from adapters.agent_registry import run_specialist_agent

    eff_market = str(market or (script_data.get("market") if isinstance(script_data, dict) else None) or "CN")
    pacing = gpu_pacing or resolve_gpu_shot_pacing([], genre=genre)
    max_shot_s = float(pacing.get("max_single_pass_seconds") or 5.0)
    pref_shot_s = float(pacing.get("preferred_shot_seconds") or 4.0)
    est_shots = max(4, int(round(max(12, duration_seconds) / max(2.5, pref_shot_s))))
    scenes = script_data.get("scenes") or script_data.get("outline") or []
    char_summary = "；".join(f"{c.get('name')}：{c.get('appearance', '')}，穿着{c.get('costume', '')}" for c in (characters or [])) or "主角形象前后保持一致"
    sb_ctx = _format_style_bible(style_bible)
    gpu_hint = f"显卡单次直出约束：{pacing.get('gpu_name')}（单镜严格不超过 {max_shot_s:.1f} 秒，建议每镜约 {pref_shot_s:.1f} 秒，预计拆为约 {est_shots} 镜）"
    res = run_specialist_agent(
        "storyboard",
        f"片名：《{title}》\n画幅：{aspect}\n题材：{genre}\n影调：{mood}\n整集目标总时长：{duration_seconds}秒({duration_seconds*24}帧)\n{gpu_hint}\n角色锁：{char_summary}" + (f"\n拍摄风格圣经：{sb_ctx}" if sb_ctx else "") + f"\n剧本：{scenes}",
        active_provider=active_provider,
        market=eff_market,
        genre=genre,
        required_keys=["shots"],
    )
    playbooks = [{"name": n} for n in (res.get("loaded_skills") or [])]

    raw_shots: list[dict[str, Any]] = []
    sb_template_draft = False
    if res["ok"] and isinstance((res["data"] or {}).get("shots"), list) and res["data"]["shots"]:
        for idx, sh in enumerate(res["data"]["shots"][:60], start=1):
            raw_shots.append({
                "scene_id": str(sh.get("scene_id") or f"scene-{min(idx, max(1, len(scenes))):02d}"),
                "title": str(sh.get("title") or f"镜 {idx:02d}"),
                "shot_size": str(sh.get("shot_size") or "medium"),
                "movement": str(sh.get("movement") or "tracking"),
                "duration_frames": int(sh.get("duration_frames") or 120),
                "prompt": str(sh.get("prompt") or prompt),
                "dialogue_speaker": str(sh.get("dialogue_speaker") or sh.get("speaker") or ""),
                "dialogue_text": str(sh.get("dialogue_text") or ""),
                "dialogues": normalize_dialogues(sh.get("dialogues") or ([f"{sh.get('dialogue_speaker') or ''}：{sh.get('dialogue_text')}".lstrip("：")] if sh.get("dialogue_text") else [])),
            })
    else:
        sb_template_draft = True
        idea = clean_subject(prompt, title)
        sizes, moves = ["wide", "medium", "closeup", "over_shoulder", "medium", "closeup"], ["slow_pan", "tracking", "push_in", "static", "orbit", "push_in"]
        src_scenes = scenes or [{"scene_id": "scene-01", "title": "开场建立", "summary": idea, "dialogues": []}]
        idx = 0
        for sc in src_scenes:
            sid, sc_sum = str(sc.get("scene_id") or f"scene-{idx+1:02d}"), str(sc.get("summary") or idea)
            dlgs = normalize_dialogues(sc.get("dialogues") or sc.get("dialogue") or [])
            n_sub = max(2, min(6, len(dlgs)))
            for sub, shot_dlgs in enumerate(chunk_evenly(dlgs, n_sub)):
                sz, mv = sizes[idx % len(sizes)], moves[idx % len(moves)]
                dlg_sec = sum(float(d.get("est_seconds") or 0.0) for d in shot_dlgs)
                raw_shots.append({
                    "scene_id": sid,
                    "title": f"镜 {idx+1:02d} · {CAMERA_PRESET_ZH.get(sz, '中景')}（{'建立与动作推进' if sub == 0 else '情绪反应与对白'}）",
                    "shot_size": sz,
                    "movement": mv,
                    "duration_frames": max(144 if sub == 0 else 120, int(round((dlg_sec + 0.8) * 24))),
                    "prompt": f"{aspect} {mood}电影质感，{CAMERA_PRESET_ZH.get(sz, '中景')}，{CAMERA_PRESET_ZH.get(mv, '平稳运镜')}；{sc_sum}；角色一致性约束：{char_summary}" + (f"；风格圣经：{sb_ctx}" if sb_ctx else "") + "。",
                    "dialogue_speaker": str(shot_dlgs[0].get("speaker") or "") if shot_dlgs else "",
                    "dialogue_text": dialogue_text_of(shot_dlgs),
                    "dialogues": shot_dlgs,
                })
                idx += 1

    recon = reconcile_dialogue_coverage(raw_shots, scenes)
    balanced = balance_shot_frames(
        raw_shots,
        duration_seconds,
        fps=24,
        max_shot_seconds=max_shot_s,
        preferred_shot_seconds=pref_shot_s,
    )
    final_lines = {_norm_line(d["line"]) for s in balanced for d in normalize_dialogues(s.get("dialogues") or [])}
    script_set = {_norm_line(d["line"]) for sc in scenes for d in normalize_dialogues(sc.get("dialogues") or sc.get("dialogue") or [])}
    timing_warnings = [f"{s.get('title')}：对白约 {sum(float(d.get('est_seconds') or 0) for d in s['dialogues']):.1f}s 超过镜长 {s['duration_frames'] / 24:.1f}s" for s in balanced if s.get("dialogues") and sum(float(d.get("est_seconds") or 0) for d in s["dialogues"]) > s["duration_frames"] / 24 + 0.3]
    return {
        "shots": balanced,
        "total_frames": sum(s["duration_frames"] for s in balanced),
        "target_frames": duration_seconds * 24,
        "gpu_pacing": {**pacing, "shot_count": len(balanced)},
        "dialogue_coverage": {"script_lines": recon["script_lines"], "storyboard_lines": len(final_lines), "restored_by_reconcile": recon["restored"], "missing": len(script_set - final_lines)},
        "dialogue_timing_warnings": timing_warnings,
        "route_source": "local_template_draft" if sb_template_draft else res["route_source"],
        "is_template_draft": sb_template_draft,
        "ai_handoff_required": sb_template_draft,
        "skill_refs": [p["name"] for p in playbooks],
    }


def optimize_shot_prompt(
    original_prompt: str,
    camera: dict[str, Any] | None = None,
    characters: list[dict[str, Any]] | None = None,
    mood: str = "电影质感",
    style_bible: dict[str, Any] | None = None,
    active_provider: dict[str, Any] | None = None,
    target_engine: str | None = None,
    genre: str | None = None,
    market: str = "CN",
) -> dict[str, Any]:
    """Optimize a shot prompt while preserving the exact original prompt (A14-06, A15-03)."""
    cam_desc = f"{CAMERA_PRESET_ZH.get(str((camera or {}).get('shot_size', 'medium')), '中景')} / {CAMERA_PRESET_ZH.get(str((camera or {}).get('movement', 'tracking')), '跟拍')}"
    char_desc = "；".join(f"{c.get('name')}({c.get('appearance','')},{c.get('costume','')})" for c in (characters or []))
    sb_ctx = _format_style_bible(style_bible)
    from adapters.agent_registry import run_specialist_agent

    res = run_specialist_agent(
        "prompt_engineer",
        f"原始描述：{original_prompt}\n运镜：{cam_desc}\n影调：{mood}\n角色锁：{char_desc or '无'}" + (f"\n目标工具与引擎：{target_engine}" if target_engine else "") + (f"\n风格圣经：{sb_ctx}" if sb_ctx else ""),
        active_provider=active_provider,
        market=market,
        genre=genre,
        required_keys=["optimized_prompt"],
    )
    if res["ok"] and isinstance((res["data"] or {}).get("optimized_prompt"), str):
        d = res["data"]
        return {"original_prompt": original_prompt, "optimized_prompt": d["optimized_prompt"], "negative_prompt": str(d.get("negative_prompt") or ""), "highlights": d.get("highlights") or ([str(d.get("lighting_note"))] if d.get("lighting_note") else []), "mode": "live_llm", "agent_role": "prompt_engineer", "route_source": res.get("route_source") or "live_llm"}
    suffix = f"；镜头语言：{cam_desc}；光影质感：{mood}、自然景深与真实纹理" + (f"；风格圣经：{sb_ctx}" if sb_ctx else "") + (f"；保持角色一致性：{char_desc}" if char_desc else "")
    default_neg = str((load_studio_settings().get("comfyui_defaults") or {}).get("default_negative_prompt") or "")
    return {"original_prompt": original_prompt, "optimized_prompt": f"{original_prompt.strip()}{suffix}", "negative_prompt": default_neg, "highlights": ["补全景别与运镜描述", "注入影调光影层次", "绑定故事圣经角色一致性"], "mode": "local_template_fallback", "agent_role": "prompt_engineer", "route_source": res.get("route_source") or "local_template_fallback"}
