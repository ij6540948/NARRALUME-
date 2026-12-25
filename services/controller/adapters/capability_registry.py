"""Dynamic Zero-Hardcoding Capability-Engine Registry & Composable Studio Pipeline Presets.

Loads all factory slot metadata, engines, and pipeline presets from editable
`config/capability_engines_defaults.json` (ZERO hardcoded Python engine dicts).
"""
from __future__ import annotations

import copy
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from narralume_controller import config as ctrl_config
from narralume_controller.paths import find_config_dir


def _load_factory_defaults_doc() -> dict[str, Any]:
    cfg_dir = find_config_dir()
    if cfg_dir:
        fp = cfg_dir / "capability_engines_defaults.json"
        if fp.is_file():
            raw = json.loads(fp.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                return raw
    repo_fp = Path(__file__).resolve().parents[3] / "config" / "capability_engines_defaults.json"
    if repo_fp.is_file():
        return json.loads(repo_fp.read_text(encoding="utf-8"))
    raise FileNotFoundError("缺少外部可编辑能力引擎默认配置 config/capability_engines_defaults.json")


CAPABILITY_SLOT_META: dict[str, dict[str, Any]] = dict(_load_factory_defaults_doc().get("slot_meta") or {})


def _factory_engines() -> dict[str, list[dict[str, Any]]]:
    return copy.deepcopy(_load_factory_defaults_doc().get("engines_by_capability") or {})


def _factory_pipeline_presets() -> list[dict[str, Any]]:
    return copy.deepcopy(_load_factory_defaults_doc().get("pipeline_presets") or [])


def _registry_path() -> Path:
    p = ctrl_config.settings.resolved_data_dir() / "models" / "capability_engines.json"
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


def _default_state() -> dict[str, Any]:
    doc = _load_factory_defaults_doc()
    engines = copy.deepcopy(doc.get("engines_by_capability") or {})
    return {
        "schema_version": str(doc.get("schema_version") or "narralume-capability-registry/v1"),
        "active_defaults": {cap: rows[0]["id"] for cap, rows in engines.items() if rows},
        "active_pipeline_preset": doc.get("active_pipeline_preset"),
        "engines_by_capability": engines,
        "pipeline_presets": copy.deepcopy(doc.get("pipeline_presets") or []),
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }


def load_capability_registry() -> dict[str, Any]:
    fp = _registry_path()
    base = _default_state()
    if not fp.is_file():
        return base
    try:
        saved = json.loads(fp.read_text(encoding="utf-8"))
    except Exception:
        return base
    if not isinstance(saved, dict):
        return base
    engines = dict(saved.get("engines_by_capability") or {})
    defaults = dict(saved.get("active_defaults") or {})
    for cap, rows in base["engines_by_capability"].items():
        if cap not in engines:
            engines[cap] = rows
            defaults.setdefault(cap, rows[0]["id"])
    presets = list(saved.get("pipeline_presets") or base["pipeline_presets"])
    return {
        "schema_version": "narralume-capability-registry/v1",
        "active_defaults": defaults,
        "active_pipeline_preset": saved.get("active_pipeline_preset"),
        "engines_by_capability": engines,
        "pipeline_presets": presets,
        "updated_at": saved.get("updated_at"),
    }


def save_capability_registry(state: dict[str, Any]) -> dict[str, Any]:
    state["updated_at"] = datetime.now(timezone.utc).isoformat()
    _registry_path().write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    return state


def upsert_capability_engine(entry: dict[str, Any], *, set_as_default: bool = True) -> dict[str, Any]:
    cap = str(entry.get("capability") or "").strip()
    eid = str(entry.get("id") or "").strip()
    if not cap or not eid:
        raise ValueError("capability 和 id 不能为空")
    state = load_capability_registry()
    rows = list(state["engines_by_capability"].get(cap) or [])
    clean = {
        "id": eid,
        "name": str(entry.get("name") or eid),
        "capability": cap,
        "pool": str(entry.get("pool") or (CAPABILITY_SLOT_META.get(cap) or {}).get("pool") or "aux_cuda"),
        "runner_kind": str(entry.get("runner_kind") or "cli_template"),
        "builtin_adapter": entry.get("builtin_adapter"),
        "workflow_template_id": entry.get("workflow_template_id"),
        "command_template": entry.get("command_template") or [],
        "working_dir": str(entry.get("working_dir") or ""),
        "endpoint_url": str(entry.get("endpoint_url") or ""),
        "http_method": str(entry.get("http_method") or "POST").upper(),
        "headers_template": dict(entry.get("headers_template") or {}),
        "payload_template": dict(entry.get("payload_template") or {}),
        "response_mode": str(entry.get("response_mode") or "binary"),
        "workflow_json": dict(entry.get("workflow_json") or {}),
        "output_mime": str(entry.get("output_mime") or (CAPABILITY_SLOT_META.get(cap) or {}).get("default_mime") or "application/octet-stream"),
        "default_params": dict(entry.get("default_params") or {}),
        "enabled": bool(entry.get("enabled", True)),
        "builtin": bool(entry.get("builtin", False)),
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    rows = [r for r in rows if r.get("id") != eid]
    rows.insert(0, clean)
    state["engines_by_capability"][cap] = rows
    if set_as_default or not state["active_defaults"].get(cap):
        state["active_defaults"][cap] = eid
    save_capability_registry(state)
    return {"engine": clean, "active_default": state["active_defaults"].get(cap), "capability": cap}


def set_capability_default(capability: str, engine_id: str) -> dict[str, Any]:
    state = load_capability_registry()
    rows = state["engines_by_capability"].get(capability) or []
    matched = next((r for r in rows if r.get("id") == engine_id), None)
    if not matched:
        raise KeyError(f"能力槽位 `{capability}` 中未找到引擎 `{engine_id}`")
    if not matched.get("enabled", True):
        raise ValueError(f"模型 `{engine_id}` 在槽位 `{capability}` 中已被禁用，无法设为默认")
    state["active_defaults"][capability] = engine_id
    save_capability_registry(state)
    return {"capability": capability, "active_default": engine_id, "engine": matched}


def set_capability_enabled(capability: str, engine_id: str, enabled: bool) -> dict[str, Any]:
    state = load_capability_registry()
    rows = state["engines_by_capability"].get(capability) or []
    matched = next((r for r in rows if r.get("id") == engine_id), None)
    if not matched:
        raise KeyError(f"能力槽位 `{capability}` 中未找到引擎 `{engine_id}`")
    matched["enabled"] = bool(enabled)
    matched["updated_at"] = datetime.now(timezone.utc).isoformat()
    if not enabled and state["active_defaults"].get(capability) == engine_id:
        nxt = next((r["id"] for r in rows if r.get("enabled", True)), None)
        state["active_defaults"][capability] = nxt
    save_capability_registry(state)
    return {"capability": capability, "engine_id": engine_id, "enabled": bool(enabled), "active_default": state["active_defaults"].get(capability)}


def delete_capability_engine(capability: str, engine_id: str) -> dict[str, Any]:
    state = load_capability_registry()
    rows = list(state["engines_by_capability"].get(capability) or [])
    nxt = [r for r in rows if r.get("id") != engine_id]
    deleted = len(nxt) != len(rows)
    state["engines_by_capability"][capability] = nxt
    if state["active_defaults"].get(capability) == engine_id:
        state["active_defaults"][capability] = nxt[0]["id"] if nxt else None
    save_capability_registry(state)
    return {"deleted": deleted, "capability": capability, "engine_id": engine_id, "new_default": state["active_defaults"].get(capability)}


def apply_pipeline_preset(preset_id: str) -> dict[str, Any]:
    state = load_capability_registry()
    preset = next((p for p in state["pipeline_presets"] if p.get("id") == preset_id), None)
    if not preset:
        raise KeyError(f"未找到组合方案 `{preset_id}`")
    applied: dict[str, str] = {}
    for cap, eid in (preset.get("slots") or {}).items():
        rows = state["engines_by_capability"].get(cap) or []
        if any(r.get("id") == eid for r in rows):
            state["active_defaults"][cap] = eid
            applied[cap] = eid
    state["active_pipeline_preset"] = preset_id
    save_capability_registry(state)
    return {"preset_id": preset_id, "applied_slots": applied, "active_defaults": state["active_defaults"]}


def save_pipeline_preset(preset: dict[str, Any], *, activate_now: bool = True) -> dict[str, Any]:
    pid = str(preset.get("id") or "").strip()
    if not pid:
        raise ValueError("组合方案 id 不能为空")
    state = load_capability_registry()
    clean = {
        "id": pid,
        "name": str(preset.get("name") or pid),
        "description": str(preset.get("description") or ""),
        "slots": dict(preset.get("slots") or {}),
        "builtin": False,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    presets = [p for p in state["pipeline_presets"] if p.get("id") != pid]
    presets.insert(0, clean)
    state["pipeline_presets"] = presets
    save_capability_registry(state)
    if activate_now:
        apply_pipeline_preset(pid)
    return clean


def reset_capability_registry(capability: str | None = None) -> dict[str, Any]:
    fresh = _default_state()
    if not capability:
        return save_capability_registry(fresh)
    state = load_capability_registry()
    if capability in fresh["engines_by_capability"]:
        state["engines_by_capability"][capability] = fresh["engines_by_capability"][capability]
        state["active_defaults"][capability] = fresh["active_defaults"][capability]
    return save_capability_registry(state)


def resolve_capability_engine(
    capability: str,
    *,
    override_id: str | None = None,
    project_settings: dict[str, Any] | None = None,
    run_inputs: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Dynamically resolve the active model_id + full engine_spec for ANY capability slot (ZERO hardcoding!)."""
    state = load_capability_registry()
    rows = list(state["engines_by_capability"].get(capability) or [])
    by_id = {str(r["id"]): r for r in rows if r.get("id")}

    is_slotted_cap = capability in state["engines_by_capability"]
    explicit_requested = False
    chosen_id: str | None = None
    source = "global_active_registry"
    if override_id and str(override_id).strip():
        chosen_id, source, explicit_requested = str(override_id).strip(), "explicit_override", True
    elif isinstance((run_inputs or {}).get("capability_overrides"), dict) and run_inputs["capability_overrides"].get(capability):
        chosen_id, source, explicit_requested = str(run_inputs["capability_overrides"][capability]).strip(), "run_inputs", True
    elif isinstance((project_settings or {}).get("capability_overrides"), dict) and project_settings["capability_overrides"].get(capability):
        chosen_id, source, explicit_requested = str(project_settings["capability_overrides"][capability]).strip(), "project_settings", True
    elif (project_settings or {}).get("pipeline_preset"):
        pr = next((p for p in state["pipeline_presets"] if p.get("id") == project_settings["pipeline_preset"]), None)
        if pr and (pr.get("slots") or {}).get(capability):
            chosen_id, source, explicit_requested = str(pr["slots"][capability]), f"project_preset:{pr['id']}", True

    if not chosen_id:
        active_id = state["active_defaults"].get(capability)
        if active_id and active_id in by_id and by_id[active_id].get("enabled", True):
            chosen_id, source = active_id, "global_active_registry"
        else:
            first_enabled = next((r for r in rows if r.get("enabled", True)), None)
            if first_enabled:
                chosen_id, source = str(first_enabled["id"]), "slot_first_enabled"
            elif is_slotted_cap:
                raise ValueError(f"能力槽位 `{capability}` 当前无任何已启用模型（禁止静默回退至未配置模型）")

    if chosen_id and chosen_id in by_id:
        if not by_id[chosen_id].get("enabled", True):
            raise ValueError(f"所选模型 `{chosen_id}` 在槽位 `{capability}` 中已被禁用（来源={source}），请先启用或更换可用模型")
        spec = copy.deepcopy(by_id[chosen_id])
        if spec.get("workflow_template_id") and not spec.get("workflow_json"):
            from adapters.studio_config import get_workflow_template

            tpl = get_workflow_template(str(spec["workflow_template_id"]))
            if tpl and isinstance(tpl.get("workflow"), dict):
                spec["workflow_json"] = copy.deepcopy(tpl["workflow"])
    elif explicit_requested and chosen_id != "default":
        raise ValueError(f"未在能力槽位 `{capability}` 中找到指定模型 `{chosen_id}`（来源={source}），禁止静默伪造可执行引擎")
    else:
        chosen_id = chosen_id or "default"
        source = source if chosen_id != "default" else "unconfigured_default"
        spec = {
            "id": chosen_id,
            "name": chosen_id,
            "capability": capability,
            "pool": (CAPABILITY_SLOT_META.get(capability) or {}).get("pool") or "video",
            "runner_kind": "builtin_runner",
            "output_mime": (CAPABILITY_SLOT_META.get(capability) or {}).get("default_mime") or "application/octet-stream",
            "default_params": {},
            "enabled": True,
        }

    return {
        "capability": capability,
        "model_id": chosen_id,
        "model_ids": [chosen_id],
        "engine_spec": spec,
        "resolution_source": source,
    }
