"""Structured AI FilmPlan, Script, Storyboard & Prompt Optimization engine (P27).

Invokes `cognition_router` with real vendored `screenwriting-skills` craft excerpts and falls back
to prompt-grounded deterministic synthesis (never hardcoding unrelated lighthouse demos).
"""
from __future__ import annotations

from typing import Any

from adapters.cognition_router import invoke_cognition_json
from adapters.playbook_loader import (
    CAMERA_PRESET_ZH,
    balance_shot_frames,
    clean_subject,
    list_screenwriting_skills,
    load_playbook_excerpts,
)


def ideate_concepts(
    prompt: str,
    genre: str = "short_drama",
    market: str = "CN",
    active_provider: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Generate 3 distinct, editable creative concepts (A10-01) grounded in screenwriting playbooks."""
    seed_idea = clean_subject(prompt, "都市悬疑反转短剧")
    playbooks = load_playbook_excerpts("ideate", market, max_skills=3, max_chars_each=600)
    pb_text = "\n\n".join(f"[{p['name']}]\n{p['excerpt']}" for p in playbooks)
    sys_p = (
        "你是叙光 NARRALUME 首席短剧策划师。结合下方专业剧作规则，基于用户灵感产出 3 个差异化商业短片/短剧立意方案。\n"
        f"{pb_text}\n\n"
        '严格返回 JSON：{"concepts":[{"concept_id":"c1","title":"...","logline":"...","hook_3s":"...","visual_style":"...","conflict":"..."}]}'
    )
    res = invoke_cognition_json(sys_p, f"题材：{genre}；目标市场：{market}；原始灵感：{seed_idea}", active_provider=active_provider)
    if res["ok"] and isinstance((res["data"] or {}).get("concepts"), list) and res["data"]["concepts"]:
        return {"concepts": res["data"]["concepts"][:4], "route_source": res["route_source"], "skill_refs": [p["name"] for p in playbooks]}

    short = seed_idea[:28]
    return {
        "concepts": [
            {"concept_id": "c1", "title": f"{short} · 强钩子悬疑版", "logline": f"围绕「{seed_idea}」，开场 3 秒直接抛出核心危机与反转线索，以高密度情绪冲突推动单集高潮。", "hook_3s": f"倒叙特写切入「{short}」最致命瞬间，悬念留白。", "visual_style": "高反差冷暖碰撞 · 手持近景", "conflict": "表面平静与隐藏真相正面碰撞"},
            {"concept_id": "c2", "title": f"{short} · 情感共鸣电影版", "logline": f"以人物内心抉择切入「{seed_idea}」，用克制对白与环境光影放大人物弧光。", "hook_3s": f"环境远景转入主角眼神特写，潜台词点破「{short}」执念。", "visual_style": "胶片质感自然光 · 舒缓推镜", "conflict": "个人执念与现实代价拉扯"},
            {"concept_id": "c3", "title": f"{short} · 快节奏多集爽感版", "logline": f"将「{seed_idea}」拆成高频反转短剧结构，每 15 秒一次信息升级，结尾留强钩子。", "hook_3s": "双人对峙中景直切核心矛盾，台词短促有力。", "visual_style": "明快商业高质感 · 竖屏构图优化", "conflict": "弱势开局与当场反击逆转"},
        ],
        "route_source": res["route_source"],
        "skill_refs": [p["name"] for p in playbooks],
    }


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
    active_provider: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Generate structured multi-scene script + cast bible + dialogue timing checks (A10-02/04/11)."""
    idea = clean_subject(prompt, title)
    playbooks = load_playbook_excerpts("script", market, max_skills=3, max_chars_each=700)
    pb_text = "\n\n".join(f"[{p['name']}]\n{p['excerpt']}" for p in playbooks)
    char_ctx = ", ".join(f"{c.get('name')}({c.get('costume', '')})" for c in (character_bible or [])) or "自动设计核心角色"
    sys_p = (
        "你是叙光 NARRALUME 影视总编剧。遵循下方专业编剧规则，编写可直接拆镜的结构化分场剧本。\n"
        f"{pb_text}\n\n"
        '严格输出 JSON：{"logline":"...","characters":[{"name":"...","role":"主角","appearance":"...","costume":"...","voice":"..."}],'
        '"scenes":[{"scene_id":"scene-01","title":"第一场 · ...","location":"...","summary":"...","dialogues":[{"speaker":"...","line":"...","emotion":"...","est_seconds":3.5}]}]}'
    )
    user_p = f"片名：《{title}》\n创意：{idea}\n题材：{genre}\n影调：{mood}\n目标时长：{duration_seconds}秒\n画幅：{aspect}\n市场/语言：{market}/{language}\n已有角色：{char_ctx}"
    res = invoke_cognition_json(sys_p, user_p, active_provider=active_provider)
    data = res["data"] if res["ok"] and isinstance(res["data"], dict) and res["data"].get("scenes") else None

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
    return {"logline": str(data.get("logline") or idea), "characters": data.get("characters") or [], "scenes": outline, "outline": outline, "dialogue_est_seconds": round(total_dlg_s, 1), "timing_warnings": warnings, "route_source": res["route_source"], "skill_refs": [p["name"] for p in playbooks]}


def generate_storyboard_from_script(
    title: str,
    prompt: str,
    script_data: dict[str, Any],
    characters: list[dict[str, Any]] | None = None,
    *,
    duration_seconds: int = 60,
    aspect: str = "16:9",
    mood: str = "电影质感",
    active_provider: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Compile structured script + character bible into duration-balanced FilmPlan shots (A10-05/10/13, A28-09)."""
    scenes = script_data.get("scenes") or script_data.get("outline") or []
    char_summary = "；".join(f"{c.get('name')}：{c.get('appearance', '')}，穿着{c.get('costume', '')}" for c in (characters or [])) or "主角形象前后保持一致"
    playbooks = load_playbook_excerpts("storyboard", "CN", max_skills=2, max_chars_each=600)
    sys_p = (
        "你是叙光 NARRALUME 电影分镜导演。将剧本拆成可直接送入图/视频生成引擎的分镜清单，每镜头具备明确景别、运镜、人物一致性和画面提示词。\n"
        '严格输出 JSON：{"shots":[{"scene_id":"scene-01","title":"...","shot_size":"wide|medium|closeup|over_shoulder","movement":"static|tracking|push_in|orbit|overhead","duration_frames":144,"prompt":"...","dialogue_text":"..."}]}'
    )
    res = invoke_cognition_json(sys_p, f"片名：《{title}》\n画幅：{aspect}\n影调：{mood}\n目标总时长：{duration_seconds}秒({duration_seconds*24}帧)\n角色锁：{char_summary}\n剧本：{scenes}", active_provider=active_provider)

    raw_shots: list[dict[str, Any]] = []
    if res["ok"] and isinstance((res["data"] or {}).get("shots"), list) and res["data"]["shots"]:
        for idx, sh in enumerate(res["data"]["shots"][:16], start=1):
            raw_shots.append({
                "scene_id": str(sh.get("scene_id") or f"scene-{min(idx, max(1, len(scenes))):02d}"),
                "title": str(sh.get("title") or f"镜 {idx:02d}"),
                "shot_size": str(sh.get("shot_size") or "medium"),
                "movement": str(sh.get("movement") or "tracking"),
                "duration_frames": int(sh.get("duration_frames") or 120),
                "prompt": str(sh.get("prompt") or prompt),
                "dialogue_speaker": str(sh.get("dialogue_speaker") or sh.get("speaker") or ""),
                "dialogue_text": str(sh.get("dialogue_text") or ""),
                "dialogues": list(sh.get("dialogues") or []),
            })
    else:
        idea = clean_subject(prompt, title)
        sizes, moves = ["wide", "medium", "closeup", "over_shoulder", "medium", "closeup"], ["slow_pan", "tracking", "push_in", "static", "orbit", "push_in"]
        src_scenes = scenes or [{"scene_id": "scene-01", "title": "开场建立", "summary": idea, "dialogues": []}]
        idx = 0
        for sc in src_scenes:
            sid, sc_sum, dlgs = str(sc.get("scene_id") or f"scene-{idx+1:02d}"), str(sc.get("summary") or idea), (sc.get("dialogues") or [])
            for sub in range(2):
                sz, mv = sizes[idx % len(sizes)], moves[idx % len(moves)]
                dlg_obj = dlgs[sub] if sub < len(dlgs) and isinstance(dlgs[sub], dict) else None
                dlg_line = str(dlg_obj.get("line", "")) if dlg_obj else ""
                dlg_spk = str(dlg_obj.get("speaker", "")) if dlg_obj else ""
                dlg_emo = str(dlg_obj.get("emotion", "")) if dlg_obj else ""
                dlg_sec = float(dlg_obj.get("est_seconds") or 0.0) if dlg_obj else 0.0
                shot_dlgs = [{"speaker": dlg_spk, "line": dlg_line, "emotion": dlg_emo, "est_seconds": dlg_sec or max(1.8, round(len(dlg_line) / 4.5, 2))}] if dlg_line else []
                raw_shots.append({
                    "scene_id": sid,
                    "title": f"镜 {idx+1:02d} · {CAMERA_PRESET_ZH.get(sz, '中景')}（{'建立与动作推进' if sub == 0 else '情绪反应与特写'}）",
                    "shot_size": sz,
                    "movement": mv,
                    "duration_frames": 144 if sub == 0 else 120,
                    "prompt": f"{aspect} {mood}电影质感，{CAMERA_PRESET_ZH.get(sz, '中景')}，{CAMERA_PRESET_ZH.get(mv, '平稳运镜')}；{sc_sum}；角色一致性约束：{char_summary}。",
                    "dialogue_speaker": dlg_spk,
                    "dialogue_text": f"{dlg_spk}：{dlg_line}".strip("：") if dlg_line else "",
                    "dialogues": shot_dlgs,
                })
                idx += 1

    balanced = balance_shot_frames(raw_shots, duration_seconds, fps=24)
    return {"shots": balanced, "total_frames": sum(s["duration_frames"] for s in balanced), "target_frames": duration_seconds * 24, "route_source": res["route_source"], "skill_refs": [p["name"] for p in playbooks]}


def optimize_shot_prompt(
    original_prompt: str,
    camera: dict[str, Any] | None = None,
    characters: list[dict[str, Any]] | None = None,
    mood: str = "电影质感",
    active_provider: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Optimize a shot prompt while preserving the exact original prompt (A14-06, A15-03)."""
    cam_desc = f"{CAMERA_PRESET_ZH.get(str((camera or {}).get('shot_size', 'medium')), '中景')} / {CAMERA_PRESET_ZH.get(str((camera or {}).get('movement', 'tracking')), '跟拍')}"
    char_desc = "；".join(f"{c.get('name')}({c.get('appearance','')},{c.get('costume','')})" for c in (characters or []))
    res = invoke_cognition_json(
        '你是影视画面提示词精修师。保留创作者原意并补全镜头景别、光影、材质与角色一致性描述，禁止输出底层技术参数。严格返回 JSON：{"optimized_prompt":"...","highlights":["..."]}',
        f"原始描述：{original_prompt}\n运镜：{cam_desc}\n影调：{mood}\n角色锁：{char_desc or '无'}",
        active_provider=active_provider,
    )
    if res["ok"] and isinstance((res["data"] or {}).get("optimized_prompt"), str):
        return {"original_prompt": original_prompt, "optimized_prompt": res["data"]["optimized_prompt"], "highlights": res["data"].get("highlights") or [], "route_source": res["route_source"]}
    suffix = f"；镜头语言：{cam_desc}；光影质感：{mood}、自然景深与真实纹理" + (f"；保持角色一致性：{char_desc}" if char_desc else "")
    return {"original_prompt": original_prompt, "optimized_prompt": f"{original_prompt.strip()}{suffix}", "highlights": ["补全景别与运镜描述", "注入影调光影层次", "绑定故事圣经角色一致性"], "route_source": res["route_source"]}
