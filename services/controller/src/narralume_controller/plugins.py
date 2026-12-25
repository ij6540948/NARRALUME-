"""Strict Draft 2020-12 plugin manifest validation, API range gating & Pluggy lifecycle manager (A27-13)."""
from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import jsonschema
import pluggy
from packaging.specifiers import InvalidSpecifier, SpecifierSet
from packaging.version import InvalidVersion, Version

from .config import settings
from .paths import find_resource

hookspec = pluggy.HookspecMarker("narralume")
hookimpl = pluggy.HookimplMarker("narralume")


class NarralumePluginSpec:
    """Pluggy hook specification for NARRALUME plugin lifecycle and manifest discovery."""

    @hookspec
    def narralume_manifest(self) -> dict[str, Any]:
        """Return the plugin's registered manifest dictionary."""

    @hookspec
    def narralume_on_register(self, manifest: dict[str, Any]) -> dict[str, Any]:
        """Lifecycle hook called when a plugin is registered."""

    @hookspec
    def narralume_on_unregister(self, manifest: dict[str, Any]) -> dict[str, Any]:
        """Lifecycle hook called on uninstall; returns preserved legacy project metadata."""


class _ManifestPlugin:
    """Pluggy plugin object backing a validated NARRALUME manifest."""

    def __init__(self, entry: dict[str, Any]) -> None:
        self.entry = dict(entry)

    @hookimpl
    def narralume_manifest(self) -> dict[str, Any]:
        return dict(self.entry)

    @hookimpl
    def narralume_on_register(self, manifest: dict[str, Any]) -> dict[str, Any]:
        return dict(self.entry)

    @hookimpl
    def narralume_on_unregister(self, manifest: dict[str, Any]) -> dict[str, Any]:
        return {
            "id": self.entry["id"],
            "name": self.entry["name"],
            "version": self.entry["version"],
            "legacy_project_metadata": self.entry.get("legacy_project_metadata")
            or {"schema_version": self.entry["version"], "fallback_label": self.entry["name"]},
            "uninstalled_at": datetime.now(UTC).isoformat(),
        }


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


def get_plugin_manager() -> pluggy.PluginManager:
    """Create a Pluggy PluginManager hydrated with all persisted active NARRALUME plugins."""
    pm = pluggy.PluginManager("narralume")
    pm.add_hookspecs(NarralumePluginSpec)
    reg = _load_registry()
    for pid, entry in (reg.get("active") or {}).items():
        if isinstance(entry, dict):
            pm.register(_ManifestPlugin(entry), name=str(pid))
    return pm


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
    pm = get_plugin_manager()
    active_list = list(reversed(pm.hook.narralume_manifest()))
    return {
        "plugins": active_list,
        "uninstalled_metadata": reg.get("uninstalled_metadata") or {},
    }


def register_plugin(manifest: dict[str, Any], *, controller_api_version: str | None = None) -> dict[str, Any]:
    check = validate_plugin_manifest(manifest, controller_api_version=controller_api_version)
    if not check["valid"]:
        raise ValueError("；".join(check["errors"]))
    reg = _load_registry()
    pm = get_plugin_manager()
    pid = str(manifest["id"])
    entry = {**manifest, "registered_at": datetime.now(UTC).isoformat(), "status": "active"}
    if pm.has_plugin(pid):
        pm.unregister(name=pid)
    pm.register(_ManifestPlugin(entry), name=pid)
    pm.hook.narralume_on_register(manifest=entry)
    reg["active"] = {str(m["id"]): m for m in reversed(pm.hook.narralume_manifest())}
    _save_registry(reg)
    return entry


def unregister_plugin(plugin_id: str) -> dict[str, Any]:
    """Uninstall plugin via Pluggy while preserving readable metadata for legacy projects (A27-13)."""
    reg = _load_registry()
    pm = get_plugin_manager()
    plugin = pm.get_plugin(plugin_id)
    if plugin is None:
        raise KeyError(f"插件 {plugin_id} 未安装")
    legacy_meta = plugin.narralume_on_unregister(plugin.entry)
    pm.unregister(name=plugin_id)
    reg["active"] = {str(m["id"]): m for m in reversed(pm.hook.narralume_manifest())}
    reg.setdefault("uninstalled_metadata", {})[plugin_id] = legacy_meta
    _save_registry(reg)
    return {"uninstalled": plugin_id, "preserved_metadata": legacy_meta}
