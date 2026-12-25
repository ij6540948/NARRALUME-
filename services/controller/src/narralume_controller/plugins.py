"""Strict Draft 2020-12 plugin manifest validation, API range gating & Pluggy lifecycle/hook execution (A27-13)."""
from __future__ import annotations

import json
import threading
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

_LAST_DISPATCH_LOCK = threading.Lock()
_LAST_DISPATCH_RECEIPTS: list[dict[str, Any]] = []


class NarralumePluginSpec:
    """Pluggy hook specification for NARRALUME plugin lifecycle, events, asset validation & param transforms."""

    @hookspec
    def narralume_manifest(self) -> dict[str, Any]:
        """Return the plugin's registered manifest dictionary."""

    @hookspec
    def narralume_on_register(self, manifest: dict[str, Any]) -> dict[str, Any]:
        """Lifecycle hook called when a plugin is registered."""

    @hookspec
    def narralume_on_unregister(self, manifest: dict[str, Any]) -> dict[str, Any]:
        """Lifecycle hook called on uninstall; returns preserved legacy project metadata."""

    @hookspec
    def on_event(self, event_type: str, payload: dict[str, Any], project_id: str | None) -> dict[str, Any]:
        """Receive platform audit/lifecycle events and return a structured execution receipt."""

    @hookspec
    def validate_asset(self, asset: dict[str, Any]) -> dict[str, Any]:
        """Inspect asset metadata and return validation verdict."""

    @hookspec
    def transform_params(self, capability: str, params: dict[str, Any]) -> dict[str, Any]:
        """Inspect or annotate task parameters when capability matches plugin permissions."""


class _ManifestPlugin:
    """Declarative sandboxed Pluggy adapter backing a validated NARRALUME manifest."""

    def __init__(self, entry: dict[str, Any]) -> None:
        self.entry = dict(entry)

    @property
    def _capabilities(self) -> list[str]:
        return list((self.entry.get("permissions") or {}).get("capabilities") or [])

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

    @hookimpl
    def on_event(self, event_type: str, payload: dict[str, Any], project_id: str | None) -> dict[str, Any]:
        return {
            "plugin_id": self.entry["id"],
            "version": self.entry["version"],
            "hook": "on_event",
            "handled": True,
            "event_type": event_type,
            "project_id": project_id,
            "payload_keys": sorted(payload.keys()) if isinstance(payload, dict) else [],
            "capabilities": self._capabilities,
            "executed_at": datetime.now(UTC).isoformat(),
        }

    @hookimpl
    def validate_asset(self, asset: dict[str, Any]) -> dict[str, Any]:
        ok = bool(asset.get("sha256") or asset.get("id"))
        return {
            "plugin_id": self.entry["id"],
            "hook": "validate_asset",
            "ok": ok,
            "asset_id": asset.get("id"),
            "mime": asset.get("mime"),
            "reason": "" if ok else "asset missing sha256 and id",
        }

    @hookimpl
    def transform_params(self, capability: str, params: dict[str, Any]) -> dict[str, Any]:
        caps = self._capabilities
        matched = "*" in caps or capability in caps
        out = dict(params)
        if matched:
            tags = list(out.get("_plugin_hooks") or [])
            if self.entry["id"] not in tags:
                tags.append(self.entry["id"])
            out["_plugin_hooks"] = tags
        return {
            "plugin_id": self.entry["id"],
            "hook": "transform_params",
            "matched": matched,
            "capability": capability,
            "params": out,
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
    fp = settings.resolved_data_dir() / "plugins" / "registry.json"
    if fp.is_file():
        return json.loads(fp.read_text(encoding="utf-8"))
    return {"active": {}, "uninstalled_metadata": {}}


def _save_registry(reg: dict[str, Any]) -> None:
    _registry_path().write_text(json.dumps(reg, ensure_ascii=False, indent=2), encoding="utf-8")


def get_plugin_manager(*, only_plugin_id: str | None = None) -> pluggy.PluginManager:
    """Create a Pluggy PluginManager hydrated with active NARRALUME plugin adapters."""
    pm = pluggy.PluginManager("narralume")
    pm.add_hookspecs(NarralumePluginSpec)
    reg = _load_registry()
    for pid, entry in (reg.get("active") or {}).items():
        if not isinstance(entry, dict) or entry.get("status", "active") != "active":
            continue
        if only_plugin_id is not None and str(pid) != only_plugin_id:
            continue
        pm.register(_ManifestPlugin(entry), name=str(pid))
    return pm


def dispatch_event(event_type: str, payload: dict[str, Any], project_id: str | None = None) -> list[dict[str, Any]]:
    """Invoke registered Pluggy `on_event` hooks and record execution receipts."""
    reg = _load_registry()
    if not (reg.get("active") or {}):
        return []
    pm = get_plugin_manager()
    receipts = [r for r in pm.hook.on_event(event_type=event_type, payload=payload, project_id=project_id) if isinstance(r, dict)]
    with _LAST_DISPATCH_LOCK:
        _LAST_DISPATCH_RECEIPTS.extend(receipts)
        if len(_LAST_DISPATCH_RECEIPTS) > 200:
            del _LAST_DISPATCH_RECEIPTS[:-200]
    return receipts


def recent_dispatch_receipts(limit: int = 50) -> list[dict[str, Any]]:
    with _LAST_DISPATCH_LOCK:
        return list(_LAST_DISPATCH_RECEIPTS[-limit:])


def test_plugin_hook(plugin_id: str, hook: str = "on_event", payload: dict[str, Any] | None = None) -> dict[str, Any]:
    """Execute a specific Pluggy hook (`on_event`, `validate_asset`, `transform_params`) for one active plugin."""
    pm = get_plugin_manager(only_plugin_id=plugin_id)
    if not pm.has_plugin(plugin_id):
        raise KeyError(f"插件 {plugin_id} 未安装或未启用")
    body = dict(payload or {})
    if hook == "on_event":
        receipts = pm.hook.on_event(
            event_type=str(body.get("event_type") or "plugin.hook.test"),
            payload=dict(body.get("payload") or body),
            project_id=body.get("project_id"),
        )
    elif hook == "validate_asset":
        receipts = pm.hook.validate_asset(asset=dict(body.get("asset") or body))
    elif hook == "transform_params":
        receipts = pm.hook.transform_params(
            capability=str(body.get("capability") or "color.grade"),
            params=dict(body.get("params") or {}),
        )
    else:
        raise ValueError(f"不支持的插件钩子：{hook}（支持 on_event / validate_asset / transform_params）")
    return {"plugin_id": plugin_id, "hook": hook, "executed": True, "receipts": list(receipts)}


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
