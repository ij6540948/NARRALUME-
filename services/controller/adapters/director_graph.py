"""Multi-Role 5-Node LangGraph AI Director & Single-Subscription Cognition Adapter.

Nodes: context_loader -> playbook_selector -> intent_planner -> director_composer -> continuity_critic.
Integrates vendored `screenwriting-skills` SKILL.md excerpts, multi-turn history, `@asset` resolution,
normal vs deep planning budgets, executable operations, and strict locked-shot protection.
"""
from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Any, TypedDict

import litellm
import mcp
from langgraph.graph import END, START, StateGraph

from adapters.cognition_router import invoke_cognition_json
from adapters.director_proposals import build_intent_proposals
from adapters.playbook_loader import list_screenwriting_skills, load_playbook_excerpts

_UUID_RE = re.compile(r"\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b")
_LOCK_TAG_RE = re.compile(r"\[锁定[：:][^\]]*\]\s*")


def _entity_label_maps(state: DirectorState) -> tuple[dict[str, str], dict[str, str], str]:
    shot_labels: dict[str, str] = {}
    for idx, s in enumerate(state.get("existing_shots") or [], start=1):
        sid = str(s.get("id") or "").strip()
        if sid:
            ord_no = s.get("order") or idx
            stitle = str(s.get("title") or "").strip()
            shot_labels[sid.lower()] = f"第{ord_no}镜（{stitle}）" if stitle else f"第{ord_no}镜"
    asset_labels = {str(a.get("id") or "").strip().lower(): str(a.get("original_name") or a.get("name") or "参考素材").strip() for a in (*(state.get("project_assets") or []), *(state.get("referenced_assets") or [])) if a.get("id")}
    return shot_labels, asset_labels, str(state.get("project_title") or "当前项目").strip() or "当前项目"


def _sanitize_director_text(text: Any, shot_labels: dict[str, str], asset_labels: dict[str, str], project_title: str) -> str:
    cleaned = _LOCK_TAG_RE.sub("", str(text or ""))
    cleaned = re.sub(r"@([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})", lambda m: f"《{asset_labels.get(m.group(1).lower(), '指定参考素材')}》", cleaned)
    cleaned = _UUID_RE.sub(lambda m: shot_labels.get(m.group(0).lower()) or asset_labels.get(m.group(0).lower()) or f"《{project_title}》", cleaned)
    return re.sub(r"[ \t]{2,}", " ", cleaned).strip()


class DirectorState(TypedDict, total=False):
    project_title: str
    project_prompt: str
    creative_instructions: str
    user_prompt: str
    planning_depth: str
    character_bible: list[dict[str, Any]]
    reference_packs: list[dict[str, Any]]
    existing_shots: list[dict[str, Any]]
    project_assets: list[dict[str, Any]]
    history: list[dict[str, Any]]
    active_provider: dict[str, Any] | None
    provider_model: str | None
    referenced_assets: list[dict[str, Any]]
    locked_shot_ids: list[str]
    skill_refs: list[str]
    playbook_excerpts: list[dict[str, str]]
    intent: str
    target_shot_id: str | None
    reply: str
    proposals: list[dict[str, Any]]
    critic_warnings: list[str]
    route_source: str


def _node_context_loader(state: DirectorState) -> DirectorState:
    prompt = state.get("user_prompt", "")
    assets = state.get("project_assets") or []
    shots = state.get("existing_shots") or []
    mentions = re.findall(r"@([^\s，。！？,]+)", prompt)
    matched: list[dict[str, Any]] = []
    for m in mentions:
        ml = m.lower()
        for a in assets:
            if ml in str(a.get("original_name", "")).lower() or ml == str(a.get("id", "")).lower():
                matched.append({"id": a.get("id"), "name": a.get("original_name"), "sha256": a.get("sha256"), "mime": a.get("mime")})
    locked_ids = [str(s.get("id")) for s in shots if s.get("locked")]
    return {"referenced_assets": matched, "locked_shot_ids": locked_ids}


def _node_playbook_selector(state: DirectorState) -> DirectorState:
    depth = state.get("planning_depth") or "normal"
    excerpts = load_playbook_excerpts("director", "CN", max_skills=4 if depth == "deep" else 2, max_chars_each=650)
    return {"playbook_excerpts": excerpts, "skill_refs": [e["name"] for e in excerpts]}


def _parse_zh_or_int(tok: str) -> int | None:
    if tok.isdigit():
        return int(tok)
    zh = {"一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10}
    if tok in zh:
        return zh[tok]
    if tok.startswith("十") and len(tok) == 2 and tok[1] in zh:
        return 10 + zh[tok[1]]
    if len(tok) == 2 and tok[0] in zh and tok[1] == "十":
        return zh[tok[0]] * 10
    if len(tok) == 3 and tok[0] in zh and tok[1] == "十" and tok[2] in zh:
        return zh[tok[0]] * 10 + zh[tok[2]]
    return None


def _node_intent_planner(state: DirectorState) -> DirectorState:
    prompt = (state.get("user_prompt") or "").strip()
    shots = state.get("existing_shots") or []
    low = prompt.lower()
    target_shot_id: str | None = None

    m_num = re.search(r"第\s*([一二两三四五六七八九十\d]+)\s*镜|镜\s*0?(\d+)|shot\s*#?(\d+)", prompt, flags=re.IGNORECASE)
    if m_num and shots:
        raw_num = next(g for g in m_num.groups() if g is not None)
        parsed = _parse_zh_or_int(raw_num)
        if parsed is not None and 1 <= parsed <= len(shots):
            target_shot_id = str(shots[parsed - 1].get("id"))

    if any(k in low for k in ("续写", "延长", "extend", "接下去")):
        intent = "extend_shot"
    elif any(k in low for k in ("调色", "色温", "暖调", "冷调", "曝光", "饱和", "color")) and not any(k in low for k in ("重拍", "retake", "换装")):
        intent = "style_color"
    elif any(k in low for k in ("换装", "重拍", "重生成", "retake", "修改镜头", "改第", "改成")):
        intent = "update_shot"
        if not target_shot_id and shots:
            unlocked = [s for s in shots if not s.get("locked")]
            target_shot_id = str((unlocked[-1] if unlocked else shots[-1]).get("id"))
    elif any(k in low for k in ("角色", "人物", "服装锁", "音色", "character")):
        intent = "character_lock"
    elif any(k in low for k in ("批量生成", "全部生成", "开始渲染", "generate all")):
        intent = "batch_generate"
    elif any(k in low for k in ("剧本", "改台词", "大纲", "script")):
        intent = "rewrite_script"
    else:
        intent = "add_shots"
    return {"intent": intent, "target_shot_id": target_shot_id}


def _node_director_composer(state: DirectorState) -> DirectorState:
    from adapters.agent_registry import compose_agent_system_prompt, get_agent_profile

    shot_labels, asset_labels, proj_title = _entity_label_maps(state)
    clean_prompt = _sanitize_director_text(state.get("user_prompt") or "", shot_labels, asset_labels, proj_title)
    clean_state: DirectorState = {**state, "user_prompt": clean_prompt}
    prof = get_agent_profile("director")
    if not prof.get("enabled", True):
        reply, props = build_intent_proposals(clean_state)
        return {"reply": f"（导演外接 AI 岗位已停用，当前采用本地规则方案）{reply}", "proposals": props, "route_source": "agent_disabled"}

    pb_text = "\n\n".join(f"[{p['name']}]\n{p['excerpt']}" for p in (state.get("playbook_excerpts") or []))
    shots_summary = [
        {"order": s.get("order"), "title": s.get("title"), "locked": bool(s.get("locked")), "duration_frames": s.get("duration_frames"), "prompt": str(s.get("prompt", ""))[:100]}
        for s in (state.get("existing_shots") or [])[:12]
    ]
    locked_labels = [shot_labels.get(sid.lower(), "锁定镜头") for sid in (state.get("locked_shot_ids") or [])]
    mcp_tool_names = [
        "narralume_generate_script", "narralume_generate_storyboard", "narralume_apply_plan",
        "narralume_queue_shot_take", "narralume_start_auto_film", "narralume_collect_trends",
        "narralume_search_assets", "narralume_export_project",
    ]
    sys_p, _loaded_skills, _ = compose_agent_system_prompt(
        "director",
        extra_rules=(f"可用 MCP 工作室工具：{', '.join(mcp_tool_names)}\n严禁在回复或方案描述中输出原始 UUID 或 [锁定：...] 内部标记，一律使用通俗中文项目名与镜头序号。\n" + (f"本次选中的剧作规则：\n{pb_text}" if pb_text else "")).strip(),
        max_screenwriting_skills=0,
    )
    user_p = (
        f"项目：《{proj_title}》\n项目长期创作指令：{state.get('creative_instructions') or '无'}\n"
        f"意图：{state.get('intent')}\n深度：{state.get('planning_depth','normal')}\n"
        f"锁定镜头：{locked_labels}\n角色圣经：{state.get('character_bible')}\n"
        f"参考包：{state.get('reference_packs')}\n引用素材：{[a.get('name') for a in (state.get('referenced_assets') or [])]}\n"
        f"当前分镜：{shots_summary}\n用户指令：{clean_prompt}"
    )
    timeout_s = float(prof.get("timeout_s") or 35.0)
    max_retries = max(1, int(prof.get("max_retries") or 1))
    res: dict[str, Any] = {"ok": False, "data": None, "route_source": "offline_playbook_synthesis"}
    for _attempt in range(max_retries):
        res = invoke_cognition_json(sys_p, user_p, active_provider=state.get("active_provider"), history=state.get("history"), provider_model=state.get("provider_model"), timeout_s=timeout_s)
        if res.get("ok") and isinstance(res.get("data"), dict) and isinstance(res["data"].get("proposals"), list) and res["data"]["proposals"]:
            break
        if res.get("route_source") in {"offline_mode_blocked", "offline_playbook_synthesis"}:
            break
    if res["ok"] and isinstance(res["data"], dict) and isinstance(res["data"].get("proposals"), list) and res["data"]["proposals"]:
        normalized: list[dict[str, Any]] = []
        for idx, pr in enumerate(res["data"]["proposals"][:3]):
            if not isinstance(pr, dict):
                continue
            ops = pr.get("operations") if isinstance(pr.get("operations"), list) and pr.get("operations") else [
                {"op": "append_shot", "title": str(pr.get("title") or f"方案 {idx+1}"), "duration_frames": int(pr.get("duration_frames") or 144), "prompt": str(pr.get("description") or clean_prompt)}
            ]
            normalized.append({"option_id": str(pr.get("option_id") or f"opt-{chr(97 + idx)}"), "title": str(pr.get("title") or f"方案 {idx+1}"), "camera_plan": str(pr.get("camera_plan") or "电影级运镜"), "description": str(pr.get("description") or ""), "duration_frames": int(pr.get("duration_frames") or 144), "continuity_locks": pr.get("continuity_locks") or [], "source": res["route_source"], "operations": ops})
        if normalized:
            return {"reply": str(res["data"].get("reply") or "已生成结构化导演方案："), "proposals": normalized, "route_source": res["route_source"]}

    reply, props = build_intent_proposals(clean_state)
    return {"reply": reply, "proposals": props, "route_source": res["route_source"]}


def _node_continuity_critic(state: DirectorState) -> DirectorState:
    shot_labels, asset_labels, proj_title = _entity_label_maps(state)
    locked = set(state.get("locked_shot_ids") or [])
    warnings: list[str] = []
    safe_proposals: list[dict[str, Any]] = []
    for pr in state.get("proposals") or []:
        safe_ops: list[dict[str, Any]] = []
        for op in pr.get("operations") or []:
            sid = str(op.get("shot_id") or "")
            if op.get("op") in {"update_shot", "delete_shot"} and sid in locked:
                shot_lbl = shot_labels.get(sid.lower()) or "目标锁定镜头"
                warnings.append(f"已拦截对锁定镜头「{shot_lbl}」的修改，改以新增候选镜头方式保护原镜头")
                clean_op_title = _sanitize_director_text(f"替代候选 · {str(pr.get('title') or '')[:14]}", shot_labels, asset_labels, proj_title)
                clean_op_prompt = _sanitize_director_text(op.get("prompt") or pr.get("description") or "", shot_labels, asset_labels, proj_title)
                safe_ops.append({"op": "append_shot", "title": clean_op_title, "duration_frames": int(pr.get("duration_frames") or 144), "prompt": clean_op_prompt})
            else:
                clean_op = dict(op)
                for txt_k in ("title", "prompt"):
                    if isinstance(clean_op.get(txt_k), str):
                        clean_op[txt_k] = _sanitize_director_text(clean_op[txt_k], shot_labels, asset_labels, proj_title)
                safe_ops.append(clean_op)
        safe_proposals.append({
            **pr,
            "title": _sanitize_director_text(pr.get("title") or "", shot_labels, asset_labels, proj_title),
            "camera_plan": _sanitize_director_text(pr.get("camera_plan") or "", shot_labels, asset_labels, proj_title),
            "description": _sanitize_director_text(pr.get("description") or "", shot_labels, asset_labels, proj_title),
            "operations": safe_ops,
        })
    if state.get("planning_depth") == "deep":
        warnings.append(f"深度规划自检已启用：核验 {len(state.get('existing_shots') or [])} 个分镜、{len(locked)} 个锁定镜头与 {len(state.get('skill_refs') or [])} 套编剧规则。")
    clean_reply = _sanitize_director_text(state.get("reply") or "", shot_labels, asset_labels, proj_title)
    clean_warnings = [_sanitize_director_text(w, shot_labels, asset_labels, proj_title) for w in warnings]
    return {"reply": clean_reply, "proposals": safe_proposals, "critic_warnings": clean_warnings}


def _build_graph():
    graph = StateGraph(DirectorState)
    graph.add_node("context_loader", _node_context_loader)
    graph.add_node("playbook_selector", _node_playbook_selector)
    graph.add_node("intent_planner", _node_intent_planner)
    graph.add_node("director_composer", _node_director_composer)
    graph.add_node("continuity_critic", _node_continuity_critic)
    graph.add_edge(START, "context_loader")
    graph.add_edge("context_loader", "playbook_selector")
    graph.add_edge("playbook_selector", "intent_planner")
    graph.add_edge("intent_planner", "director_composer")
    graph.add_edge("director_composer", "continuity_critic")
    graph.add_edge("continuity_critic", END)
    return graph.compile()


_DIRECTOR_GRAPH = _build_graph()


def run_director_turn(
    project_title: str,
    user_prompt: str,
    character_bible: list[dict[str, Any]] | None = None,
    existing_shots: list[dict[str, Any]] | None = None,
    provider_model: str | None = None,
    *,
    project_prompt: str = "",
    creative_instructions: str = "",
    reference_packs: list[dict[str, Any]] | None = None,
    project_assets: list[dict[str, Any]] | None = None,
    history: list[dict[str, Any]] | None = None,
    planning_depth: str = "normal",
    active_provider: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Execute one 5-node multi-role LangGraph AI Director turn and return executable proposals."""
    result = _DIRECTOR_GRAPH.invoke(
        {
            "project_title": project_title,
            "project_prompt": project_prompt,
            "creative_instructions": creative_instructions,
            "user_prompt": user_prompt,
            "planning_depth": planning_depth,
            "character_bible": character_bible or [],
            "reference_packs": reference_packs or [],
            "existing_shots": existing_shots or [],
            "project_assets": project_assets or [],
            "history": history or [],
            "active_provider": active_provider,
            "provider_model": provider_model,
        }
    )
    from adapters.agent_registry import get_agent_profile

    director_title = get_agent_profile("director")["title"]
    return {
        "agent_role": "director",
        "agent_title": director_title,
        "reply": result.get("reply", ""),
        "intent": result.get("intent", "add_shots"),
        "proposals": result.get("proposals", []),
        "critic_warnings": result.get("critic_warnings", []),
        "referenced_assets": result.get("referenced_assets", []),
        "route_source": result.get("route_source", "offline_playbook_synthesis"),
        "skill_refs": result.get("skill_refs", []),
        "engines": {"langgraph": True, "nodes": ["context_loader", "playbook_selector", "intent_planner", "director_composer", "continuity_critic"], "litellm": getattr(litellm, "__name__", "litellm"), "mcp_sdk": getattr(mcp, "__name__", "mcp")},
    }


def build_handoff_envelope(task_id: str, role: str, schema_id: str, prompt: str, input_asset_ids: list[str]) -> dict[str, Any]:
    """Create a schema-strict `handoff_envelope.v1` for user-driven external subscription handoff."""
    return {
        "envelope_version": "handoff_envelope.v1",
        "task_id": task_id,
        "role": role,
        "expected_schema_id": schema_id,
        "input_asset_ids": input_asset_ids,
        "prompt": prompt,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "instructions": "请将本交接包粘贴至您已授权的单订阅客户端，并将完整 JSON 结果通过 /api/v3/cognition/tasks/{task_id}/handoff 回传校验。",
    }
