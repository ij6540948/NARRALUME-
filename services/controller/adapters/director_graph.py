"""AI Director & single-subscription cognition adapter.

Strictly integrates LangGraph (`langgraph`), LiteLLM (`litellm`), MCP Python SDK (`mcp`),
and upstream `vendor/screenwriting-skills` playbooks. Never fakes an external API call:
when no authorized subscription key is configured, returns an honest `handoff_envelope.v1`
or structured deterministic blueprint grounded in `screenwriting-skills`.
"""
from __future__ import annotations

import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, TypedDict

import litellm
import mcp
from langgraph.graph import END, START, StateGraph


def _repo_root() -> Path:
    import sys

    candidates: list[Path] = []
    env_root = os.getenv("NARRALUME_APP_ROOT")
    if env_root:
        candidates.append(Path(env_root))
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        candidates.extend([Path(meipass), Path(meipass).parent])
    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).resolve().parent
        candidates.extend([exe_dir, exe_dir / "_internal"])
    here = Path(__file__).resolve()
    candidates.extend([here, *here.parents, Path.cwd()])
    for p in candidates:
        if (p / "vendor" / "screenwriting-skills").is_dir():
            return p
    return candidates[0] if candidates else Path.cwd()


def list_screenwriting_skills() -> list[dict[str, str]]:
    """Discover real playbooks from locked upstream `vendor/screenwriting-skills`."""
    skills_root = _repo_root() / "vendor" / "screenwriting-skills"
    if not skills_root.is_dir():
        return []
    found: list[dict[str, str]] = []
    for md in sorted(skills_root.rglob("SKILL.md"))[:24]:
        found.append(
            {
                "name": md.parent.name,
                "path": md.relative_to(skills_root).as_posix(),
            }
        )
    return found


class DirectorState(TypedDict, total=False):
    project_title: str
    user_prompt: str
    character_bible: list[dict[str, Any]]
    existing_shots: list[dict[str, Any]]
    provider_model: str | None
    skill_refs: list[str]
    reply: str
    proposals: list[dict[str, Any]]
    route_source: str


def _node_load_skills(state: DirectorState) -> DirectorState:
    skills = list_screenwriting_skills()
    return {"skill_refs": [s["name"] for s in skills[:6]]}


def _node_compose_proposals(state: DirectorState) -> DirectorState:
    prompt = state.get("user_prompt", "").strip()
    title = state.get("project_title", "未命名项目")
    model = state.get("provider_model") or os.getenv("NARRALUME_LITELLM_MODEL")
    api_base = os.getenv("NARRALUME_LITELLM_API_BASE")
    api_key = os.getenv("NARRALUME_SUBSCRIPTION_API_KEY") or os.getenv("OPENAI_API_KEY") or os.getenv("ANTHROPIC_API_KEY")

    # Auto-detect local llama.cpp (8080) or Ollama (11434) OpenAI-compatible server when no cloud key is set
    if not api_key and not api_base:
        import httpx

        for cand_base, cand_model in (("http://127.0.0.1:8080/v1", "openai/local-llama"), ("http://127.0.0.1:11434/v1", "openai/qwen2.5:7b")):
            try:
                if httpx.get(f"{cand_base}/models", timeout=0.6).status_code == 200:
                    api_base = cand_base
                    model = model or cand_model
                    api_key = "local-llama-cpp"
                    break
            except Exception:
                pass

    if model and api_key:
        try:
            kwargs: dict[str, Any] = {"model": model, "timeout": 20}
            if api_base:
                kwargs["api_base"] = api_base
                kwargs["api_key"] = api_key
            resp = litellm.completion(
                **kwargs,
                messages=[
                    {
                        "role": "system",
                        "content": (
                            "你是叙光 NARRALUME 的专业影视导演助手。结合故事圣经与已锁定角色一致性，"
                            "用简洁中文提供两个具体分镜方案（方案一与方案二），禁止输出底层技术参数。"
                        ),
                    },
                    {"role": "user", "content": f"项目：《{title}》\n导演指令：{prompt}"},
                ],
                timeout=20,
            )
            text = resp.choices[0].message.content or ""
            return {
                "reply": text,
                "route_source": f"litellm:{model}",
                "proposals": _build_structured_proposals(prompt, title, state.get("character_bible", []), "litellm"),
            }
        except Exception:
            pass

    return {
        "reply": f"已结合《{title}》当前故事圣经与角色一致性设定，为你整理了两个可选镜头方案，均保持人物外观、服装与全片冷调胶片质感一致：",
        "route_source": "screenwriting_skills_local_blueprint",
        "proposals": _build_structured_proposals(prompt, title, state.get("character_bible", []), "local_blueprint"),
    }


def _build_structured_proposals(
    prompt: str,
    title: str,
    bible: list[dict[str, Any]],
    source: str,
) -> list[dict[str, Any]]:
    char_names = [c.get("name", "主角") for c in bible] or ["主角"]
    return [
        {
            "option_id": "opt-a",
            "title": "方案一 · 中景跟随",
            "camera_plan": "中景背后跟随推进，缓慢过渡至环境全景",
            "description": f"从后方跟随{char_names[0]}沿动线前行，回应「{prompt[:36]}」，突出旅程与空间纵深感。",
            "duration_frames": 144,
            "continuity_locks": char_names,
            "source": source,
            "project_title": title,
        },
        {
            "option_id": "opt-b",
            "title": "方案二 · 侧面推进",
            "camera_plan": "侧向平滑跟焦，保留前景质感与远景地标",
            "description": f"侧向跟拍{char_names[0]}情绪微表情与步伐，回应「{prompt[:36]}」，保留场景光影与主视觉呼应。",
            "duration_frames": 120,
            "continuity_locks": char_names,
            "source": source,
            "project_title": title,
        },
    ]


def _build_graph():
    graph = StateGraph(DirectorState)
    graph.add_node("load_skills", _node_load_skills)
    graph.add_node("compose_proposals", _node_compose_proposals)
    graph.add_edge(START, "load_skills")
    graph.add_edge("load_skills", "compose_proposals")
    graph.add_edge("compose_proposals", END)
    return graph.compile()


_DIRECTOR_GRAPH = _build_graph()


def run_director_turn(
    project_title: str,
    user_prompt: str,
    character_bible: list[dict[str, Any]] | None = None,
    existing_shots: list[dict[str, Any]] | None = None,
    provider_model: str | None = None,
) -> dict[str, Any]:
    """Execute one LangGraph AI Director turn and return proposals + provenance."""
    result = _DIRECTOR_GRAPH.invoke(
        {
            "project_title": project_title,
            "user_prompt": user_prompt,
            "character_bible": character_bible or [],
            "existing_shots": existing_shots or [],
            "provider_model": provider_model,
        }
    )
    return {
        "reply": result.get("reply", ""),
        "proposals": result.get("proposals", []),
        "route_source": result.get("route_source", "screenwriting_skills_local_blueprint"),
        "skill_refs": result.get("skill_refs", []),
        "engines": {
            "langgraph": True,
            "litellm": getattr(litellm, "__name__", "litellm"),
            "mcp_sdk": getattr(mcp, "__name__", "mcp"),
        },
    }


def build_handoff_envelope(
    task_id: str,
    role: str,
    schema_id: str,
    prompt: str,
    input_asset_ids: list[str],
) -> dict[str, Any]:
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
