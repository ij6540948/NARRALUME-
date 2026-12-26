"""4-Stage LangGraph StateGraph runner for NARRALUME specialist AI Agents (locked `langgraph` upstream)."""
from __future__ import annotations

from pathlib import Path
from typing import Any, Callable, TypedDict

from langgraph.graph import END, START, StateGraph
from sqlalchemy.orm import Session

from adapters.cognition_router import invoke_cognition_json


class SpecialistAgentState(TypedDict, total=False):
    role: str
    user_prompt: str
    market: str
    genre: str | None
    extra_rules: str
    active_provider: dict[str, Any] | None
    provider_model: str | None
    session_id: str | None
    allow_handoff: bool | None
    raise_on_scoped_rate_limit: bool
    history: list[dict[str, str]] | None
    image_paths: list[Path] | None
    media_paths: list[Path] | None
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
    from adapters.agent_registry import compose_agent_system_prompt

    sys_p, skills, prof = compose_agent_system_prompt(
        state["role"],
        market=state.get("market") or "CN",
        genre=state.get("genre"),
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

    from adapters import agent_registry as _ar

    _invoker = getattr(_ar, "invoke_cognition_json", invoke_cognition_json)
    extra_kw: dict[str, Any] = {}
    if state.get("media_paths"):
        extra_kw["media_paths"] = state["media_paths"]
    if state.get("provider_model"):
        extra_kw["provider_model"] = state["provider_model"]
    if state.get("session_id"):
        extra_kw["session_id"] = state["session_id"]
    if state.get("allow_handoff") is not None:
        extra_kw["allow_handoff"] = state["allow_handoff"]
    if state.get("raise_on_scoped_rate_limit"):
        extra_kw["raise_on_scoped_rate_limit"] = True
    res = _invoker(
        state["system_prompt"],
        state["user_prompt"] + err_feedback,
        active_provider=state.get("active_provider"),
        history=state.get("history"),
        image_paths=state.get("image_paths"),
        timeout_s=float(state.get("timeout_s") or 30.0),
        task_role=state["role"],
        **extra_kw,
    )
    trace = [
        *(state.get("stage_trace") or []),
        {"stage": "invoke_external_ai", "attempt": attempt, "ok": bool(res.get("ok")), "route_source": res.get("route_source"), "multimodal": bool(state.get("image_paths") or state.get("media_paths"))},
    ]
    return {"result": res, "attempts": attempt, "stage_trace": trace}


def _st_validate_output(state: SpecialistAgentState) -> SpecialistAgentState:
    res = state.get("result") or {}
    if not res.get("ok") or not isinstance(res.get("data"), dict):
        return {
            "validation_errors": [],
            "stage_trace": [*(state.get("stage_trace") or []), {"stage": "validate_and_self_correct", "status": "fallback_ready", "route_source": res.get("route_source")}],
        }
    data = res["data"]
    errs: list[str] = [f"缺少必需字段 `{k}`" for k in (state.get("required_keys") or []) if k not in data or data[k] is None]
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
    genre: str | None = None,
    extra_rules: str = "",
    history: list[dict[str, str]] | None = None,
    image_paths: list[Path] | None = None,
    media_paths: list[Path] | None = None,
    provider_model: str | None = None,
    session_id: str | None = None,
    allow_handoff: bool | None = None,
    raise_on_scoped_rate_limit: bool = False,
    required_keys: list[str] | None = None,
    validator: Callable[[dict[str, Any]], list[str]] | None = None,
    timeout_s: float | None = None,
) -> dict[str, Any]:
    """Execute ANY built-in or user-defined specialist Agent via locked LangGraph StateGraph."""
    prov = active_provider
    if prov is None and db is not None:
        from narralume_controller.helpers import resolve_active_cognition_provider

        prov = resolve_active_cognition_provider(db, role=role)

    final_state = _SPECIALIST_AGENT_GRAPH.invoke({
        "role": role,
        "user_prompt": user_prompt,
        "market": market,
        "genre": genre,
        "extra_rules": extra_rules,
        "active_provider": prov,
        "provider_model": provider_model,
        "session_id": session_id,
        "allow_handoff": allow_handoff,
        "raise_on_scoped_rate_limit": bool(raise_on_scoped_rate_limit),
        "history": history,
        "image_paths": image_paths,
        "media_paths": media_paths,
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
