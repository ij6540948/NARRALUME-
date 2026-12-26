"""External-config-driven Specialist AI Agent Registry & SKILL.md Playbook Loader.

Loads all 30 specialist Agent role specs and departments from editable
`config/agent_profiles_defaults.json` (ZERO hardcoded Python agent tables) and
delegates execution to locked LangGraph StateGraph in `adapters.agent_runner`.
"""
from __future__ import annotations

import copy
import json
import re
from pathlib import Path
from typing import Any

from adapters.agent_runner import run_specialist_agent
from adapters.cognition_router import invoke_cognition_json
from adapters.playbook_loader import load_playbook_excerpts
from narralume_controller import config as ctrl_config
from narralume_controller.paths import find_agent_skills_dir, find_config_dir


def _load_agent_defaults_doc() -> dict[str, Any]:
    cfg_dir = find_config_dir()
    if cfg_dir:
        fp = cfg_dir / "agent_profiles_defaults.json"
        if fp.is_file():
            raw = json.loads(fp.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                return raw
    repo_fp = Path(__file__).resolve().parents[3] / "config" / "agent_profiles_defaults.json"
    if repo_fp.is_file():
        return json.loads(repo_fp.read_text(encoding="utf-8"))
    raise FileNotFoundError("缺少外部可编辑 Agent 岗位配置 config/agent_profiles_defaults.json")


_DEFAULTS_DOC = _load_agent_defaults_doc()
AGENT_DEPARTMENTS: dict[str, str] = dict(_DEFAULTS_DOC.get("departments") or {})
AGENT_ROLE_SPECS: dict[str, dict[str, Any]] = copy.deepcopy(_DEFAULTS_DOC.get("role_specs") or {})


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
    return [{"name": fp.stem, "filename": fp.name, "content": fp.read_text(encoding="utf-8", errors="ignore")} for fp in sorted(_custom_skills_dir(role).glob("*.md"))]


def _all_role_specs() -> dict[str, dict[str, Any]]:
    doc = _load_agent_defaults_doc()
    merged = {k: dict(v) for k, v in (doc.get("role_specs") or {}).items()}
    for role, ov in _load_saved_overrides().items():
        if role not in merged and isinstance(ov, dict) and ov.get("is_custom_agent"):
            merged[role] = {
                "title": str(ov.get("title") or f"自定义岗位 {role}"),
                "department": str(ov.get("department") or "ops_growth"),
                "category": str(ov.get("category") or "custom"),
                "screenwriting_task": None,
                "required_keys": list(ov.get("required_keys") or []),
                "default_workflow_stages": list(ov.get("workflow_stages") or ["load_profile_and_skills", "invoke_external_ai", "validate_and_self_correct"]),
                "supports_vision": bool(ov.get("supports_vision", True)),
                "default_timeout_s": float(ov.get("timeout_s", 30.0)),
                "default_max_retries": int(ov.get("max_retries", 2)),
                "is_custom_agent": True,
            }
    return merged


def get_agent_profile(role: str) -> dict[str, Any]:
    from narralume_controller.helpers import load_cognition_role_routing

    specs = _all_role_specs()
    if role not in specs:
        raise KeyError(f"Unknown agent role: {role}")
    spec = specs[role]
    overrides = _load_saved_overrides().get(role) or {}
    factory_md, factory_path = _read_factory_skill_md(role)
    custom_skills = _list_custom_skills(role)
    routing = load_cognition_role_routing()
    upstream_skills = (
        [e["name"] for e in load_playbook_excerpts(str(spec["screenwriting_task"]), "CN", max_skills=5, max_chars_each=200)]
        if spec.get("screenwriting_task")
        else []
    )
    dept = str(overrides.get("department") or spec.get("department") or "ops_growth")
    return {
        "role": role,
        "title": overrides.get("title") or spec["title"],
        "department": dept,
        "department_label": AGENT_DEPARTMENTS.get(dept, dept),
        "category": spec["category"],
        "is_custom_agent": bool(spec.get("is_custom_agent", False)),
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
    return [get_agent_profile(r) for r in _all_role_specs()]


def create_custom_agent(
    role: str,
    title: str,
    *,
    department: str = "ops_growth",
    system_prompt: str = "",
    workflow_stages: list[str] | None = None,
    supports_vision: bool = True,
    preferred_vendor: str = "auto",
) -> dict[str, Any]:
    from narralume_controller.helpers import save_cognition_role_routing

    slug = re.sub(r"[^a-z0-9_]+", "_", (role or "").strip().lower()).strip("_")
    if not slug or slug in AGENT_ROLE_SPECS:
        raise ValueError(f"非法或与内置冲突的岗位标识: {role!r}")
    all_ov = _load_saved_overrides()
    all_ov[slug] = {
        "is_custom_agent": True,
        "title": title.strip() or f"自定义 Agent ({slug})",
        "department": department if department in AGENT_DEPARTMENTS else "ops_growth",
        "enabled": True,
        "supports_vision": bool(supports_vision),
        "system_prompt_override": system_prompt.strip() or f"# {title}\n你是叙光自定义岗位 Agent，请结合输入严格输出合法 JSON。",
        "workflow_stages": workflow_stages or ["load_profile_and_skills", "context_analyzer", "invoke_external_ai", "validate_and_self_correct"],
        "max_retries": 2,
        "timeout_s": 30.0,
    }
    _save_overrides(all_ov)
    if preferred_vendor in {"auto", "google_gemini", "anthropic_claude", "openai_codex", "openai_compatible", "ollama"}:
        save_cognition_role_routing({slug: preferred_vendor})
    return get_agent_profile(slug)


def delete_custom_agent(role: str) -> bool:
    if role in AGENT_ROLE_SPECS:
        raise ValueError("内置标准岗位不可删除（可点击重置或关闭启用）")
    all_ov = _load_saved_overrides()
    if role not in all_ov:
        return False
    all_ov.pop(role, None)
    _save_overrides(all_ov)
    return True


def update_agent_profile(role: str, patch: dict[str, Any]) -> dict[str, Any]:
    from narralume_controller.helpers import save_cognition_role_routing

    if role not in _all_role_specs():
        raise KeyError(f"Unknown agent role: {role}")
    all_ov = _load_saved_overrides()
    cur = dict(all_ov.get(role) or {})
    for k in ("title", "department", "enabled", "system_prompt_override", "custom_instructions", "workflow_stages", "max_retries", "timeout_s"):
        if k in patch and patch[k] is not None:
            cur[k] = patch[k]
    all_ov[role] = cur
    _save_overrides(all_ov)
    if patch.get("preferred_vendor") in {"auto", "google_gemini", "anthropic_claude", "openai_codex", "openai_compatible", "ollama"}:
        save_cognition_role_routing({role: str(patch["preferred_vendor"])})
    return get_agent_profile(role)


def add_custom_agent_skill(role: str, name: str, content: str) -> dict[str, Any]:
    if role not in _all_role_specs():
        raise KeyError(f"Unknown agent role: {role}")
    slug = re.sub(r"[^a-zA-Z0-9_\-\u4e00-\u9fff]+", "_", (name or "custom_skill").strip()).strip("_") or "custom_skill"
    (_custom_skills_dir(role) / f"{slug[:48]}.md").write_text(content.strip() + "\n", encoding="utf-8")
    return get_agent_profile(role)


def delete_custom_agent_skill(role: str, skill_name: str) -> dict[str, Any]:
    if role not in _all_role_specs():
        raise KeyError(f"Unknown agent role: {role}")
    fp = _custom_skills_dir(role) / f"{Path(skill_name).stem}.md"
    if fp.is_file():
        fp.unlink()
    return get_agent_profile(role)


def reset_agent_profile(role: str) -> dict[str, Any]:
    from narralume_controller.helpers import save_cognition_role_routing

    if role not in _all_role_specs():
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
    genre: str | None = None,
    extra_rules: str = "",
    max_screenwriting_skills: int = 5,
) -> tuple[str, list[str], dict[str, Any]]:
    prof = get_agent_profile(role)
    loaded_skills: list[str] = []
    parts: list[str] = []
    if prof["system_prompt_override"].strip():
        parts.append(prof["system_prompt_override"].strip())
        loaded_skills.append(f"override:{role}")
    else:
        parts.append(prof["factory_skill_md"].strip())
        loaded_skills.append(f"factory:{role}/SKILL.md")

    sw_task = (_all_role_specs().get(role) or {}).get("screenwriting_task")
    if sw_task and max_screenwriting_skills > 0:
        excerpts = load_playbook_excerpts(str(sw_task), market, max_skills=max_screenwriting_skills, max_chars_each=600, genre=genre)
        if excerpts:
            parts.append("## 上游专业剧作与视听 Skill 参考\n" + "\n\n".join(f"### [{e['name']}]\n{e['excerpt']}" for e in excerpts))
            loaded_skills.extend(f"screenwriting:{e['name']}" for e in excerpts)

    for cs in prof["custom_skills"]:
        parts.append(f"## 用户扩展岗位 Skill：{cs['name']}\n{cs['content'][:2500]}")
        loaded_skills.append(f"custom:{cs['name']}")
    if prof["custom_instructions"].strip():
        parts.append(f"## 创作者附加长期约束\n{prof['custom_instructions'].strip()}")
    if prof.get("workflow_stages"):
        stages_md = "\n".join(f"{i + 1}. `{st}`" for i, st in enumerate(prof["workflow_stages"]))
        parts.append(f"## 岗位标准执行阶段（按顺序逐项完成）\n{stages_md}")
    if extra_rules.strip():
        parts.append(f"## 本次任务附加契约\n{extra_rules.strip()}")
    return "\n\n".join(parts), loaded_skills, prof


__all__ = [
    "AGENT_DEPARTMENTS",
    "AGENT_ROLE_SPECS",
    "get_agent_profile",
    "list_all_agent_profiles",
    "create_custom_agent",
    "delete_custom_agent",
    "update_agent_profile",
    "add_custom_agent_skill",
    "delete_custom_agent_skill",
    "reset_agent_profile",
    "compose_agent_system_prompt",
    "run_specialist_agent",
]
