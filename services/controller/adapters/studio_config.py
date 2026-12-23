"""External JSON-Driven Studio Settings, Commercial Model Catalog & Workflow Templates Registry.

Eliminates ALL hardcoded studio settings (resolution tiers, FPS, frame cadence, QC thresholds,
LUFS loudness, subtitle typography), commercial model lists, and ComfyUI / Pipeline DAG workflow
definitions from Python source code.

Read hierarchy:
  1. User-persisted overrides in `<data_dir>/config/` (freely editable via REST API or Settings UI)
  2. Bundled factory JSON defaults in `<repo_or_MEIPASS>/config/` (never hardcoded in Python!)
"""
from __future__ import annotations

import copy
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from narralume_controller import config as ctrl_config
from narralume_controller.paths import find_resource


def _bundled_config_dir() -> Path | None:
    p = find_resource("config")
    return p if (p and p.is_dir()) else None


def _user_config_dir() -> Path:
    p = ctrl_config.settings.resolved_data_dir() / "config"
    p.mkdir(parents=True, exist_ok=True)
    return p


def _deep_merge(base: dict[str, Any], patch: dict[str, Any]) -> dict[str, Any]:
    out = copy.deepcopy(base)
    for k, v in (patch or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _deep_merge(out[k], v)
        else:
            out[k] = copy.deepcopy(v)
    return out


def _read_json(path: Path | None, default: Any) -> Any:
    if path and path.is_file():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            return copy.deepcopy(default)
    return copy.deepcopy(default)


# ---------------------------------------------------------------------------
# 1. Editable Global Studio Settings (`config/studio_settings.json`)
# ---------------------------------------------------------------------------
def load_studio_settings() -> dict[str, Any]:
    bdir = _bundled_config_dir()
    base = _read_json(bdir / "studio_settings.json" if bdir else None, {})
    user_fp = _user_config_dir() / "studio_settings.json"
    saved = _read_json(user_fp, {})
    merged = _deep_merge(base if isinstance(base, dict) else {}, saved if isinstance(saved, dict) else {})
    merged.setdefault("schema_version", "narralume-studio-settings/v1")
    return merged


def update_studio_settings(patch: dict[str, Any]) -> dict[str, Any]:
    cur = load_studio_settings()
    nxt = _deep_merge(cur, patch or {})
    nxt["updated_at"] = datetime.now(timezone.utc).isoformat()
    (_user_config_dir() / "studio_settings.json").write_text(json.dumps(nxt, ensure_ascii=False, indent=2), encoding="utf-8")
    return nxt


def reset_studio_settings() -> dict[str, Any]:
    fp = _user_config_dir() / "studio_settings.json"
    if fp.is_file():
        fp.unlink()
    return load_studio_settings()


# ---------------------------------------------------------------------------
# 2. Editable Commercial Model Catalog (`config/commercial_model_catalog.json`)
# ---------------------------------------------------------------------------
def load_commercial_model_catalog() -> list[dict[str, Any]]:
    user_fp = _user_config_dir() / "commercial_model_catalog.json"
    if user_fp.is_file():
        data = _read_json(user_fp, [])
        if isinstance(data, list) and data:
            return data
    bdir = _bundled_config_dir()
    data = _read_json(bdir / "commercial_model_catalog.json" if bdir else None, [])
    return data if isinstance(data, list) else []


def save_commercial_model_catalog(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    (_user_config_dir() / "commercial_model_catalog.json").write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")
    return items


# ---------------------------------------------------------------------------
# 3. Editable Workflow Templates (`config/workflow_templates/*.json`)
#    Covers BOTH Pipeline DAG JSON templates AND ComfyUI API Workflow JSONs!
# ---------------------------------------------------------------------------
def _user_templates_dir() -> Path:
    p = _user_config_dir() / "workflow_templates"
    p.mkdir(parents=True, exist_ok=True)
    return p


def _deleted_marker_file() -> Path:
    return _user_templates_dir() / "_deleted_ids.json"


def _load_deleted_template_ids() -> set[str]:
    raw = _read_json(_deleted_marker_file(), [])
    return {str(x) for x in raw} if isinstance(raw, list) else set()


def _save_deleted_template_ids(ids: set[str]) -> None:
    _deleted_marker_file().write_text(json.dumps(sorted(ids), ensure_ascii=False, indent=2), encoding="utf-8")


def list_workflow_templates(kind: str | None = None) -> list[dict[str, Any]]:
    by_id: dict[str, dict[str, Any]] = {}
    deleted = _load_deleted_template_ids()
    bdir = _bundled_config_dir()
    if bdir and (bdir / "workflow_templates").is_dir():
        for fp in sorted((bdir / "workflow_templates").glob("*.json")):
            obj = _read_json(fp, None)
            if isinstance(obj, dict) and obj.get("id") and str(obj["id"]) not in deleted:
                by_id[str(obj["id"])] = {**obj, "source": "bundled_editable"}
    for fp in sorted(_user_templates_dir().glob("*.json")):
        if fp.name.startswith("_"):
            continue
        obj = _read_json(fp, None)
        if isinstance(obj, dict) and obj.get("id"):
            by_id[str(obj["id"])] = {**obj, "source": "user_custom"}
    items = list(by_id.values())
    if kind:
        items = [x for x in items if str(x.get("kind") or "") == kind]
    return items


def get_workflow_template(template_id: str) -> dict[str, Any] | None:
    tid = str(template_id or "").strip()
    if not tid:
        return None
    for item in list_workflow_templates():
        if str(item.get("id")) == tid:
            return copy.deepcopy(item)
    return None


def upsert_workflow_template(template: dict[str, Any]) -> dict[str, Any]:
    tid = str(template.get("id") or "").strip()
    if not tid:
        raise ValueError("工作流模板 id 不能为空")
    safe_name = "".join(c if (c.isalnum() or c in "-_.") else "_" for c in tid)
    clean = {
        **copy.deepcopy(template),
        "id": tid,
        "name": str(template.get("name") or tid),
        "kind": str(template.get("kind") or "comfyui_workflow"),
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    (_user_templates_dir() / f"{safe_name}.json").write_text(json.dumps(clean, ensure_ascii=False, indent=2), encoding="utf-8")
    deleted = _load_deleted_template_ids()
    if tid in deleted:
        deleted.discard(tid)
        _save_deleted_template_ids(deleted)
    return clean


def delete_workflow_template(template_id: str) -> dict[str, Any]:
    tid = str(template_id or "").strip()
    safe_name = "".join(c if (c.isalnum() or c in "-_.") else "_" for c in tid)
    fp = _user_templates_dir() / f"{safe_name}.json"
    existed = fp.is_file() or (get_workflow_template(tid) is not None)
    if fp.is_file():
        fp.unlink()
    deleted = _load_deleted_template_ids()
    deleted.add(tid)
    _save_deleted_template_ids(deleted)
    return {"deleted": existed, "template_id": tid}


def reset_workflow_templates() -> list[dict[str, Any]]:
    for fp in _user_templates_dir().glob("*.json"):
        fp.unlink()
    return list_workflow_templates()
