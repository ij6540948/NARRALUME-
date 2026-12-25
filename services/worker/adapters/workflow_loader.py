"""External editable JSON template & studio-settings loader for Worker adapters (ZERO hardcoded workflows/models)."""
from __future__ import annotations

import copy
import json
import os
import sys
from pathlib import Path
from typing import Any


def _candidate_config_roots() -> list[Path]:
    roots: list[Path] = []
    env_dir = os.getenv("NARRALUME_CONFIG_DIR", "").strip()
    if env_dir:
        roots.append(Path(env_dir))
    data_dir = os.getenv("NARRALUME_DATA_DIR", "").strip()
    if data_dir:
        roots.append(Path(data_dir) / "config")
    roots.append(Path.home() / ".narralume" / "data" / "config")
    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        roots.append(Path(getattr(sys, "_MEIPASS")) / "config")
    repo_cfg = Path(__file__).resolve().parents[3] / "config"
    roots.append(repo_cfg)
    return roots


def _deep_merge(base: dict[str, Any], patch: dict[str, Any]) -> dict[str, Any]:
    out = copy.deepcopy(base)
    for k, v in (patch or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _deep_merge(out[k], v)
        else:
            out[k] = copy.deepcopy(v)
    return out


def load_worker_studio_settings() -> dict[str, Any]:
    merged: dict[str, Any] = {}
    seen: set[Path] = set()
    for root in reversed(_candidate_config_roots()):
        try:
            key = root.resolve()
        except Exception:
            key = root
        if key in seen:
            continue
        seen.add(key)
        fp = root / "studio_settings.json"
        if fp.is_file():
            try:
                data = json.loads(fp.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    merged = _deep_merge(merged, data)
            except Exception:
                pass
    return merged


def load_workflow_template(template_id: str, override_workflow: dict[str, Any] | None = None) -> dict[str, Any]:
    safe = template_id.replace("/", "").replace("\\", "").strip()
    if not safe.endswith(".json"):
        safe = f"{safe}.json"
    loaded: dict[str, Any] | None = None
    for root in _candidate_config_roots():
        fp = root / "workflow_templates" / safe
        if fp.is_file():
            data = json.loads(fp.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                loaded = data
                break
    if isinstance(override_workflow, dict) and override_workflow:
        if loaded is None:
            return copy.deepcopy(override_workflow) if isinstance(override_workflow.get("workflow"), dict) else {"id": template_id, "workflow": copy.deepcopy(override_workflow)}
        if isinstance(override_workflow.get("workflow"), dict):
            merged = _deep_merge(loaded, override_workflow)
            merged["workflow"] = copy.deepcopy(override_workflow["workflow"])
            return merged
        return {**copy.deepcopy(loaded), "workflow": copy.deepcopy(override_workflow)}
    if loaded is not None:
        return loaded
    raise FileNotFoundError(f"未找到可编辑 ComfyUI 工作流模板：{safe}（搜索路径：{[str(r) for r in _candidate_config_roots()]}）")


def render_template_obj(obj: Any, tokens: dict[str, Any]) -> Any:
    """Recursively replace exact `__TOKEN__` values (preserving native int/float/list/bool types)."""
    if isinstance(obj, str):
        if obj in tokens:
            return copy.deepcopy(tokens[obj])
        out = obj
        for k, v in tokens.items():
            if k in out and isinstance(v, (str, int, float)):
                out = out.replace(k, str(v))
        return out
    if isinstance(obj, list):
        return [render_template_obj(item, tokens) for item in obj]
    if isinstance(obj, dict):
        return {k: render_template_obj(v, tokens) for k, v in obj.items()}
    return copy.deepcopy(obj)


def pick_by_patterns(items: list[str], patterns: list[str] | tuple[str, ...]) -> str | None:
    for pat in patterns:
        p_low = str(pat).lower()
        for it in items:
            if p_low in it.lower():
                return it
    return None
