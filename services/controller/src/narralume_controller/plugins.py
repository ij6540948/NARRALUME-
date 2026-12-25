"""Strict Draft 2020-12 plugin manifest validation, API range gating & non-destructive registry (A27-13)."""
from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import jsonschema
from packaging.specifiers import InvalidSpecifier, SpecifierSet
from packaging.version import InvalidVersion, Version

from .config import settings
from .paths import find_resource


def _schema() -> dict[str, Any]:
    path = find_resource("config", "plugin_manifest.schema.json")
    if path is None or not path.is_file():
        raise FileNotFoundError("缺少 config/plugin_manifest.schema.json")
    return json.loads(path.read_text(encoding="utf-8"))


def _registry_path() -> Path:
    d = settings.resolved_data_dir() / "plugins"
    d.mkdir(parents=True, exist_ok=True)
    return d / "registry.json"


def _load_registry() -> dict[str, Any]:
    fp = _registry_path()
    if fp.is_file():
        return json.loads(fp.read_text(encoding="utf-8"))
    return {"active": {}, "uninstalled_metadata": {}}


def _save_registry(reg: dict[str, Any]) -> None:
    _registry_path().write_text(json.dumps(reg, ensure_ascii=False, indent=2), encoding="utf-8")


def validate_plugin_manifest(manifest: dict[str, Any], *, controller_api_version: str | None = None) -> dict[str, Any]:
    """Validate manifest against strict Draft 2020-12 schema (rejects unknown fields) & API range."""
    validator = jsonschema.Draft202012Validator(_schema())
    errors = [f"{'.'.join(str(p) for p in err.path) or '<root>'}: {err.message}" for err in validator.iter_errors(manifest)]
    api_ver_str = controller_api_version or settings.schema_version
    if not errors:
        try:
            Version(str(manifest["version"]))
        except InvalidVersion as exc:
            errors.append(f"version: 非法版本号 {manifest['version']} ({exc})")
        try:
            spec = SpecifierSet(str(manifest["api_version_range"]))
            api_ver = Version(api_ver_str)
            if api_ver not in spec:
                errors.append(f"api_version_range: 主控接口版本 {api_ver_str} 不在插件兼容区间 {manifest['api_version_range']}")
        except (InvalidSpecifier, InvalidVersion) as exc:
            errors.append(f"api_version_range: 非法版本区间 ({exc})")
    return {"valid": not errors, "errors": errors, "controller_api_version": api_ver_str}


def list_plugins() -> dict[str, Any]:
    reg = _load_registry()
    return {
        "plugins": list((reg.get("active") or {}).values()),
        "uninstalled_metadata": reg.get("uninstalled_metadata") or {},
    }


def register_plugin(manifest: dict[str, Any], *, controller_api_version: str | None = None) -> dict[str, Any]:
    check = validate_plugin_manifest(manifest, controller_api_version=controller_api_version)
    if not check["valid"]:
        raise ValueError("；".join(check["errors"]))
    reg = _load_registry()
    pid = str(manifest["id"])
    entry = {**manifest, "registered_at": datetime.now(UTC).isoformat(), "status": "active"}
    reg.setdefault("active", {})[pid] = entry
    _save_registry(reg)
    return entry


def unregister_plugin(plugin_id: str) -> dict[str, Any]:
    """Uninstall plugin while preserving readable metadata for legacy projects (A27-13)."""
    reg = _load_registry()
    active = reg.setdefault("active", {})
    if plugin_id not in active:
        raise KeyError(f"插件 {plugin_id} 未安装")
    removed = active.pop(plugin_id)
    legacy_meta = {
        "id": removed["id"],
        "name": removed["name"],
        "version": removed["version"],
        "legacy_project_metadata": removed.get("legacy_project_metadata") or {"schema_version": removed["version"], "fallback_label": removed["name"]},
        "uninstalled_at": datetime.now(UTC).isoformat(),
    }
    reg.setdefault("uninstalled_metadata", {})[plugin_id] = legacy_meta
    _save_registry(reg)
    return {"uninstalled": plugin_id, "preserved_metadata": legacy_meta}
