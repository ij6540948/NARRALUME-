"""Unified 10-Role Specialist AI Agent Registry, SKILL.md Playbook Loader & 4-Stage LangGraph Runner.

Every core cognitive, creative, analytical, and QC position in NARRALUME runs through a real,
inspectable, user-editable specialist Agent with:
  1. Factory production SKILL.md playbook (`agents/skills/<role>/SKILL.md`, bundled into .exe)
  2. Automatic upstream craft playbook augmentation (`vendor/screenwriting-skills` where relevant)
  3. User-editable system prompt, custom uploaded `.md` skills, workflow params & vendor routing (ZERO hardcoding!)
  4. Real 4-stage LangGraph StateGraph execution with schema/rubric validation & automatic self-correction loop:
       load_profile_and_skills -> assemble_prompt_and_context -> invoke_external_ai -> validate_and_self_correct
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, Callable, TypedDict

from langgraph.graph import END, START, StateGraph
from sqlalchemy.orm import Session

from adapters.cognition_router import invoke_cognition_json
from adapters.playbook_loader import load_playbook_excerpts
from narralume_controller import config as ctrl_config
from narralume_controller.paths import find_agent_skills_dir

AGENT_ROLE_SPECS: dict[str, dict[str, Any]] = {
    "director": {
        "title": "总导演与创意策划 Agent",
        "category": "creative",
        "screenwriting_task": "director",
        "required_keys": ["reply", "proposals"],
        "default_workflow_stages": [
            "context_loader",
            "skill_and_playbook_loader",
            "intent_and_continuity_planner",
            "proposal_composer",
            "locked_shot_and_schema_critic",
        ],
        "supports_vision": True,
        "default_timeout_s": 35.0,
        "default_max_retries": 2,
    },
    "scriptwriter": {
        "title": "首席编剧与台词架构 Agent",
        "category": "creative",
        "screenwriting_task": "script",
        "required_keys": ["logline", "scenes"],
        "default_workflow_stages": [
            "brief_and_market_parser",
            "screenwriting_skill_loader",
            "dramatic_arc_architect",
            "dialogue_and_timing_calibrator",
            "schema_validator",
        ],
        "supports_vision": False,
        "default_timeout_s": 40.0,
        "default_max_retries": 2,
    },
    "storyboard": {
        "title": "分镜与电影运镜导演 Agent",
        "category": "creative",
        "screenwriting_task": "storyboard",
        "required_keys": ["shots"],
        "default_workflow_stages": [
            "script_and_bible_ingestion",
            "cinematography_skill_loader",
            "shot_and_camera_planner",
            "duration_frame_balancer",
            "visual_prompt_validator",
        ],
        "supports_vision": False,
        "default_timeout_s": 40.0,
        "default_max_retries": 2,
    },
    "viral_breakdown": {
        "title": "爆款视频多模态逆向拆解 Agent",
        "category": "viral_factory",
        "screenwriting_task": None,
        "required_keys": ["shots"],
        "default_workflow_stages": [
            "media_evidence_loader",
            "multimodal_frame_inspector",
            "audio_ocr_asr_correlator",
            "narrative_hook_attributor",
            "honesty_and_schema_guard",
        ],
        "supports_vision": True,
        "default_timeout_s": 45.0,
        "default_max_retries": 2,
    },
    "adaptation": {
        "title": "跨文化原创改编与多语本土化 Agent",
        "category": "viral_factory",
        "screenwriting_task": "adapt",
        "required_keys": ["scenes"],
        "default_workflow_stages": [
            "recipe_and_brief_loader",
            "cultural_localization_planner",
            "original_script_rewriter",
            "lip_duration_and_subtitle_adapter",
            "originality_redline_guard",
        ],
        "supports_vision": False,
        "default_timeout_s": 40.0,
        "default_max_retries": 2,
    },
    "qc_inspector": {
        "title": "成片自动视觉质检官 Agent",
        "category": "quality_control",
        "screenwriting_task": None,
        "required_keys": ["verdict", "score"],
        "default_workflow_stages": [
            "frame_and_reference_sampler",
            "artifact_and_anatomy_audit",
            "script_and_continuity_check",
            "verdict_and_retune_composer",
            "strict_schema_validator",
        ],
        "supports_vision": True,
        "default_timeout_s": 25.0,
        "default_max_retries": 2,
    },
    "take_critic": {
        "title": "多候选审片与演技选优 Agent",
        "category": "quality_control",
        "screenwriting_task": None,
        "required_keys": ["acting_expression", "prompt_adherence", "composition_camera", "aesthetic_quality"],
        "default_workflow_stages": [
            "candidate_keyframe_loader",
            "acting_and_narrative_evaluator",
            "camera_and_aesthetic_grader",
            "comparative_rationale_writer",
            "schema_validator",
        ],
        "supports_vision": True,
        "default_timeout_s": 25.0,
        "default_max_retries": 2,
    },
    "consistency_auditor": {
        "title": "角色与画风连续性复审 Agent",
        "category": "quality_control",
        "screenwriting_task": None,
        "required_keys": ["consistency_score"],
        "default_workflow_stages": [
            "character_reference_loader",
            "cross_shot_visual_comparator",
            "stylized_and_costume_auditor",
            "drift_diagnosis_composer",
            "schema_validator",
        ],
        "supports_vision": True,
        "default_timeout_s": 25.0,
        "default_max_retries": 2,
    },
    "workflow_architect": {
        "title": "工作流自然语言架构师 Agent",
        "category": "orchestration",
        "screenwriting_task": None,
        "required_keys": ["nodes", "edges"],
        "default_workflow_stages": [
            "instruction_and_graph_parser",
            "allowed_node_catalog_loader",
            "dag_topology_synthesizer",
            "cycle_and_contract_validator",
            "diff_summary_composer",
        ],
        "supports_vision": False,
        "default_timeout_s": 30.0,
        "default_max_retries": 2,
    },
    "trend_analyst": {
        "title": "全球热点商业归因分析 Agent",
        "category": "viral_factory",
        "screenwriting_task": None,
        "required_keys": ["winning_patterns", "next_drama_pitches"],
        "default_workflow_stages": [
            "cohort_metrics_ingestor",
            "cross_platform_spread_analyzer",
            "hit_vs_flop_contrast_extractor",
            "drama_pitch_synthesizer",
            "anti_fabrication_guard",
        ],
        "supports_vision": False,
        "default_timeout_s": 30.0,
        "default_max_retries": 2,
    },
}


def _profiles_path() -> Path:
    p = ctrl_config.settings.resolved_data_dir() / "agent_profiles.json"
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


def _custom_skills_dir(role: str) -> Path:
    safe_role = re.sub(r"[^a-z0-9_]+", "", role.lower())
    d = ctrl_config.settings.resolved_data_dir() / "custom_agent_skills" / safe_role
    d.mkdir(parents=True, exist_ok=True)
    return d


def _load_saved_overrides() -> dict[str, dict[str, Any]]:
    p = _profiles_path()
    if p.is_file():
        try:
            raw = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                return raw
        except Exception:
            pass
    return {}


def _save_overrides(data: dict[str, dict[str, Any]]) -> None:
    _profiles_path().write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def _read_factory_skill_md(role: str) -> tuple[str, str | None]:
    base_dir = find_agent_skills_dir()
    if base_dir:
        f = base_dir / role / "SKILL.md"
        if f.is_file():
            return f.read_text(encoding="utf-8", errors="ignore"), str(f)
    return f"# {role} Agent\n遵循叙光 NARRALUME 专业影视制作规范并严格输出合法 JSON。", None


def _list_custom_skills(role: str) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    d = _custom_skills_dir(role)
    for fp in sorted(d.glob("*.md")):
        out.append({"name": fp.stem, "filename": fp.name, "content": fp.read_text(encoding="utf-8", errors="ignore")})
    return out


def get_agent_profile(role: str) -> dict[str, Any]:
    """Return full editable configuration, factory SKILL.md, custom skills, workflow stages & vendor binding."""
    from narralume_controller.helpers import load_cognition_role_routing

    if role not in AGENT_ROLE_SPECS:
        raise KeyError(f"Unknown agent role: {role}")
    spec = AGENT_ROLE_SPECS[role]
    overrides = _load_saved_overrides().get(role) or {}
    factory_md, factory_path = _read_factory_skill_md(role)
    custom_skills = _list_custom_skills(role)
    routing = load_cognition_role_routing()

    upstream_skills: list[str] = []
    if spec.get("screenwriting_task"):
        upstream_skills = [e["name"] for e in load_playbook_excerpts(str(spec["screenwriting_task"]), "CN", max_skills=4, max_chars_each=200)]

    return {
        "role": role,
        "title": overrides.get("title") or spec["title"],
        "category": spec["category"],
        "enabled": bool(overrides.get("enabled", True)),
        "preferred_vendor": routing.get(role, "auto"),
        "supports_vision": bool(spec["supports_vision"]),
        "workflow_stages": list(overrides.get("workflow_stages") or spec["default_workflow_stages"]),
        "max_retries": int(overrides.get("max_retries", spec["default_max_retries"])),
        "timeout_s": float(overrides.get("timeout_s", spec["default_timeout_s"])),
        "required_keys": list(spec["required_keys"]),
        "factory_skill_path": factory_path,
        "factory_skill_md": factory_md,
        "system_prompt_override": str(overrides.get("system_prompt_override") or ""),
        "custom_instructions": str(overrides.get("custom_instructions") or ""),
        "custom_skills": custom_skills,
        "upstream_screenwriting_skills": upstream_skills,
        "total_loaded_skills": (1 if factory_path else 0) + len(custom_skills) + len(upstream_skills),
    }


def list_all_agent_profiles() -> list[dict[str, Any]]:
    return [get_agent_profile(r) for r in AGENT_ROLE_SPECS]


def update_agent_profile(role: str, patch: dict[str, Any]) -> dict[str, Any]:
    from narralume_controller.helpers import save_cognition_role_routing

    if role not in AGENT_ROLE_SPECS:
        raise KeyError(f"Unknown agent role: {role}")
    all_ov = _load_saved_overrides()
    cur = dict(all_ov.get(role) or {})
    for k in ("title", "enabled", "system_prompt_override", "custom_instructions", "workflow_stages", "max_retries", "timeout_s"):
        if k in patch and patch[k] is not None:
            cur[k] = patch[k]
    all_ov[role] = cur
    _save_overrides(all_ov)
    if patch.get("preferred_vendor") in {"auto", "google_gemini", "anthropic_claude", "openai_codex"}:
        save_cognition_role_routing({role: str(patch["preferred_vendor"])})
    return get_agent_profile(role)


def add_custom_agent_skill(role: str, name: str, content: str) -> dict[str, Any]:
    if role not in AGENT_ROLE_SPECS:
        raise KeyError(f"Unknown agent role: {role}")
    slug = re.sub(r"[^a-zA-Z0-9_\-\u4e00-\u9fff]+", "_", (name or "custom_skill").strip()).strip("_") or "custom_skill"
    fp = _custom_skills_dir(role) / f"{slug[:48]}.md"
    fp.write_text(content.strip() + "\n", encoding="utf-8")
    return get_agent_profile(role)


def delete_custom_agent_skill(role: str, skill_name: str) -> dict[str, Any]:
    if role not in AGENT_ROLE_SPECS:
        raise KeyError(f"Unknown agent role: {role}")
    safe = Path(skill_name).stem
    fp = _custom_skills_dir(role) / f"{safe}.md"
    if fp.is_file():
        fp.unlink()
    return get_agent_profile(role)


def reset_agent_profile(role: str) -> dict[str, Any]:
    from narralume_controller.helpers import save_cognition_role_routing

    if role not in AGENT_ROLE_SPECS:
        raise KeyError(f"Unknown agent role: {role}")
    all_ov = _load_saved_overrides()
    all_ov.pop(role, None)
    _save_overrides(all_ov)
    save_cognition_role_routing({role: "auto"})
    return get_agent_profile(role)


def compose_agent_system_prompt(
    role: str,
    *,
    market: str = "CN",
    extra_rules: str = "",
    max_screenwriting_skills: int = 3,
) -> tuple[str, list[str], dict[str, Any]]:
    """Build complete System Prompt from factory SKILL.md + upstream playbooks + custom skills + user prompt override."""
    prof = get_agent_profile(role)
    loaded_skills: list[str] = []
    parts: list[str] = []

    if prof["system_prompt_override"].strip():
        parts.append(prof["system_prompt_override"].strip())
        loaded_skills.append(f"override:{role}")
    else:
        parts.append(prof["factory_skill_md"].strip())
        loaded_skills.append(f"factory:{role}/SKILL.md")

    sw_task = AGENT_ROLE_SPECS[role].get("screenwriting_task")
    if sw_task and max_screenwriting_skills > 0:
        excerpts = load_playbook_excerpts(str(sw_task), market, max_skills=max_screenwriting_skills, max_chars_each=600)
        if excerpts:
            parts.append("## 上游专业剧作与视听 Skill 参考\n" + "\n\n".join(f"### [{e['name']}]\n{e['excerpt']}" for e in excerpts))
            loaded_skills.extend(f"screenwriting:{e['name']}" for e in excerpts)

    for cs in prof["custom_skills"]:
        parts.append(f"## 用户扩展岗位 Skill：{cs['name']}\n{cs['content'][:2500]}")
        loaded_skills.append(f"custom:{cs['name']}")

    if prof["custom_instructions"].strip():
        parts.append(f"## 创作者附加长期约束\n{prof['custom_instructions'].strip()}")

    if extra_rules.strip():
        parts.append(f"## 本次任务附加契约\n{extra_rules.strip()}")

    return "\n\n".join(parts), loaded_skills, prof


# --- Real 4-Stage LangGraph Specialist Agent Workflow ---
class SpecialistAgentState(TypedDict, total=False):
    role: str
    user_prompt: str
    market: str
    extra_rules: str
    active_provider: dict[str, Any] | None
    history: list[dict[str, str]] | None
    image_paths: list[Path] | None
    required_keys: list[str]
    custom_validator: Any
    profile: dict[str, Any]
    system_prompt: str
    loaded_skills: list[str]
    attempts: int
    max_retries: int
    timeout_s: float
    validation_errors: list[str]
    stage_trace: list[dict[str, Any]]
    result: dict[str, Any]


def _st_load_profile(state: SpecialistAgentState) -> SpecialistAgentState:
    role = state["role"]
    sys_p, skills, prof = compose_agent_system_prompt(
        role,
        market=state.get("market") or "CN",
        extra_rules=state.get("extra_rules") or "",
    )
    req_keys = list(state.get("required_keys") or prof.get("required_keys") or [])
    trace = [
        *(state.get("stage_trace") or []),
        {
            "stage": "load_profile_and_skills",
            "status": "ok",
            "skills_loaded": len(skills),
            "skill_refs": skills,
            "prompt_chars": len(sys_p),
            "workflow_stages": prof["workflow_stages"],
        },
    ]
    return {
        "profile": prof,
        "system_prompt": sys_p,
        "loaded_skills": skills,
        "required_keys": req_keys,
        "max_retries": int(state.get("max_retries") or prof.get("max_retries") or 2),
        "timeout_s": float(state.get("timeout_s") or prof.get("timeout_s") or 30.0),
        "attempts": 0,
        "validation_errors": [],
        "stage_trace": trace,
    }


def _st_invoke_brain(state: SpecialistAgentState) -> SpecialistAgentState:
    prof = state.get("profile") or {}
    if not prof.get("enabled", True):
        res = {"ok": False, "data": None, "raw_text": "", "route_source": "agent_disabled", "errors": ["agent disabled by user"]}
        return {"result": res, "attempts": int(state.get("attempts") or 0) + 1, "stage_trace": [*(state.get("stage_trace") or []), {"stage": "invoke_external_ai", "status": "skipped_disabled"}]}

    attempt = int(state.get("attempts") or 0) + 1
    err_feedback = ""
    if state.get("validation_errors"):
        err_feedback = "\n\n【上一次输出未通过规则校验，请立即修正】：\n- " + "\n- ".join(state["validation_errors"])

    res = invoke_cognition_json(
        state["system_prompt"],
        state["user_prompt"] + err_feedback,
        active_provider=state.get("active_provider"),
        history=state.get("history"),
        image_paths=state.get("image_paths"),
        timeout_s=float(state.get("timeout_s") or 30.0),
    )
    trace = [
        *(state.get("stage_trace") or []),
        {
            "stage": "invoke_external_ai",
            "attempt": attempt,
            "ok": bool(res.get("ok")),
            "route_source": res.get("route_source"),
            "multimodal": bool(state.get("image_paths")),
        },
    ]
    return {"result": res, "attempts": attempt, "stage_trace": trace}


def _st_validate_output(state: SpecialistAgentState) -> SpecialistAgentState:
    res = state.get("result") or {}
    if not res.get("ok") or not isinstance(res.get("data"), dict):
        return {
            "validation_errors": [],  # transport/offline failure shouldn't burn retries
            "stage_trace": [*(state.get("stage_trace") or []), {"stage": "validate_and_self_correct", "status": "fallback_ready", "route_source": res.get("route_source")}],
        }
    data = res["data"]
    errs: list[str] = []
    for k in state.get("required_keys") or []:
        if k not in data or data[k] is None:
            errs.append(f"缺少必需字段 `{k}`")
    validator: Callable[[dict[str, Any]], list[str]] | None = state.get("custom_validator")
    if validator and not errs:
        try:
            errs.extend(validator(data) or [])
        except Exception as exc:
            errs.append(f"规则校验异常：{exc}")
    status = "passed" if not errs else "needs_self_correction"
    return {
        "validation_errors": errs,
        "stage_trace": [*(state.get("stage_trace") or []), {"stage": "validate_and_self_correct", "status": status, "errors": errs}],
    }


def _route_after_validate(state: SpecialistAgentState) -> str:
    if state.get("validation_errors") and int(state.get("attempts") or 0) < max(1, int(state.get("max_retries") or 2)):
        return "retry"
    return "done"


def _build_specialist_graph():
    g = StateGraph(SpecialistAgentState)
    g.add_node("load_profile_and_skills", _st_load_profile)
    g.add_node("invoke_external_ai", _st_invoke_brain)
    g.add_node("validate_and_self_correct", _st_validate_output)
    g.add_edge(START, "load_profile_and_skills")
    g.add_edge("load_profile_and_skills", "invoke_external_ai")
    g.add_edge("invoke_external_ai", "validate_and_self_correct")
    g.add_conditional_edges("validate_and_self_correct", _route_after_validate, {"retry": "invoke_external_ai", "done": END})
    return g.compile()


_SPECIALIST_AGENT_GRAPH = _build_specialist_graph()


def run_specialist_agent(
    role: str,
    user_prompt: str,
    *,
    db: Session | None = None,
    active_provider: dict[str, Any] | None = None,
    market: str = "CN",
    extra_rules: str = "",
    history: list[dict[str, str]] | None = None,
    image_paths: list[Path] | None = None,
    required_keys: list[str] | None = None,
    validator: Callable[[dict[str, Any]], list[str]] | None = None,
    timeout_s: float | None = None,
) -> dict[str, Any]:
    """Execute ANY of the 10 NARRALUME specialist Agents through the unified 4-stage LangGraph workflow."""
    prov = active_provider
    if prov is None and db is not None:
        from narralume_controller.helpers import resolve_active_cognition_provider

        prov = resolve_active_cognition_provider(db, role=role)

    final_state = _SPECIALIST_AGENT_GRAPH.invoke({
        "role": role,
        "user_prompt": user_prompt,
        "market": market,
        "extra_rules": extra_rules,
        "active_provider": prov,
        "history": history,
        "image_paths": image_paths,
        "required_keys": required_keys or [],
        "custom_validator": validator,
        **({"timeout_s": timeout_s} if timeout_s is not None else {}),
    })
    res = dict(final_state.get("result") or {})
    if final_state.get("validation_errors"):
        res["ok"] = False
        res["errors"] = [*(res.get("errors") or []), *final_state["validation_errors"]]
    res["agent_role"] = role
    res["loaded_skills"] = final_state.get("loaded_skills") or []
    res["workflow_stages"] = (final_state.get("profile") or {}).get("workflow_stages") or []
    res["stage_trace"] = final_state.get("stage_trace") or []
    res["prompt_chars"] = len(final_state.get("system_prompt") or "")
    return res
