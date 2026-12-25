"""Release bundle snapshots, atomic rollback (A26-15) & ComfyUI workflow schema regression (A27-04)."""
from __future__ import annotations

import hashlib
import json
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from adapters.route_admission import (
    REPO_ROOT,
    load_custom_nodes_lock,
    load_model_manifest,
)
from deepdiff import DeepDiff
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from . import db as dbm
from .config import settings
from .helpers import canonical_sha256, save_preference
from .models import ProjectModel, WorkflowDefModel


def _bundles_dir() -> Path:
    d = settings.resolved_data_dir() / "bundles"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _file_sha_if_exists(path: Path) -> str:
    if not path.is_file():
        return ""
    with path.open("rb") as fh:
        return hashlib.file_digest(fh, "sha256").hexdigest()


def snapshot_bundle(db: Session, *, label: str = "", app_version: str = "1.3.0") -> dict[str, Any]:
    """Lock software + alembic + binaries + custom nodes + workflows + model manifest into one bundle (A26-15)."""
    bundle_id = f"bndl-{datetime.now(UTC).strftime('%Y%m%d%H%M%S')}-{uuid.uuid4().hex[:6]}"
    workflows = [
        {"id": w.id, "version": w.version, "digest": w.digest, "schema_data": w.schema_data}
        for w in db.scalars(select(WorkflowDefModel).order_by(WorkflowDefModel.created_at))
    ]
    nodes_lock = load_custom_nodes_lock()
    model_manifest = load_model_manifest()
    alembic_rev: str | None = None
    try:
        alembic_rev = dbm.current_revision()
    except (SQLAlchemyError, RuntimeError, OSError):
        alembic_rev = None
    record = {
        "bundle_id": bundle_id,
        "label": label or f"Release {app_version}",
        "created_at": datetime.now(UTC).isoformat(),
        "app_version": app_version,
        "alembic_revision": alembic_rev,
        "runtime_binaries_sha": _file_sha_if_exists(REPO_ROOT / "locks" / "runtime-binaries.json"),
        "custom_nodes_lock_sha": canonical_sha256(nodes_lock),
        "custom_nodes_lock": nodes_lock,
        "model_manifest_sha": canonical_sha256(model_manifest),
        "model_manifest": model_manifest,
        "workflow_count": len(workflows),
        "workflows": workflows,
    }
    (_bundles_dir() / f"{bundle_id}.json").write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
    return {k: v for k, v in record.items() if k not in {"custom_nodes_lock", "model_manifest", "workflows"}} | {"workflow_count": len(workflows)}


def list_bundles() -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for fp in sorted(_bundles_dir().glob("*.json"), reverse=True):
        data = json.loads(fp.read_text(encoding="utf-8"))
        items.append({k: v for k, v in data.items() if k not in {"custom_nodes_lock", "model_manifest", "workflows"}})
    return items


def diff_configs(before: dict[str, Any], after: dict[str, Any]) -> dict[str, Any]:
    """Compute structured config/bundle diff using DeepDiff (zero hand-written dict comparison)."""
    diff = DeepDiff(before, after, ignore_order=True)
    return json.loads(diff.to_json()) if diff else {}


def rollback_bundle(db: Session, bundle_id: str) -> dict[str, Any]:
    """Roll back workflows, custom node locks & model manifest to a snapshotted bundle and verify projects open."""
    fp = _bundles_dir() / f"{bundle_id}.json"
    if not fp.is_file():
        raise FileNotFoundError(f"版本集 {bundle_id} 不存在")
    snap = json.loads(fp.read_text(encoding="utf-8"))
    before_state = {
        "custom_nodes_lock": load_custom_nodes_lock(),
        "model_manifest": load_model_manifest(),
        "workflows": {w.id: {"version": w.version, "digest": w.digest} for w in db.scalars(select(WorkflowDefModel))},
    }
    restored_workflows = 0
    for wf in snap.get("workflows") or []:
        existing = db.get(WorkflowDefModel, wf["id"])
        if existing is not None:
            existing.version = wf["version"]
            existing.schema_data = wf["schema_data"]
            existing.digest = wf["digest"]
        else:
            db.add(WorkflowDefModel(id=wf["id"], version=wf["version"], schema_data=wf["schema_data"], digest=wf["digest"]))
        restored_workflows += 1
    db.commit()
    if snap.get("custom_nodes_lock"):
        save_preference("custom_nodes_lock.json", snap["custom_nodes_lock"])
    if snap.get("model_manifest"):
        save_preference("model_manifest.json", snap["model_manifest"])
    after_state = {
        "custom_nodes_lock": snap.get("custom_nodes_lock") or before_state["custom_nodes_lock"],
        "model_manifest": snap.get("model_manifest") or before_state["model_manifest"],
        "workflows": {w.id: {"version": w.version, "digest": w.digest} for w in db.scalars(select(WorkflowDefModel))},
    }
    projects = list(db.scalars(select(ProjectModel)))
    readable = sum(1 for p in projects if isinstance(p.settings, dict) and isinstance(p.timeline_data, dict))
    return {
        "rolled_back_to": bundle_id,
        "app_version": snap.get("app_version"),
        "alembic_revision": snap.get("alembic_revision"),
        "restored_workflows": restored_workflows,
        "legacy_projects_checked": len(projects),
        "legacy_projects_readable": readable,
        "config_diff": diff_configs(before_state, after_state),
    }


def _node_inputs_spec(node_info: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    inp = node_info.get("input") or {}
    return dict(inp.get("required") or {}), dict(inp.get("optional") or {})


def check_workflows_regression(workflows: list[dict[str, Any]], object_info: dict[str, Any]) -> dict[str, Any]:
    """Validate workflow fixtures/definitions against ComfyUI /object_info to catch schema drift (A27-04)."""
    reports: list[dict[str, Any]] = []
    drifted = 0
    for wf in workflows:
        wf_id = str(wf.get("id") or wf.get("name") or "workflow")
        graph = wf.get("graph") or wf.get("nodes") or wf
        nodes_iter = graph.items() if isinstance(graph, dict) else [(str(i), n) for i, n in enumerate(graph)]
        issues: list[dict[str, Any]] = []
        for node_id, node in nodes_iter:
            if not isinstance(node, dict) or "class_type" not in node:
                continue
            cls_name = str(node["class_type"])
            spec = object_info.get(cls_name)
            if spec is None:
                issues.append({"node_id": node_id, "class_type": cls_name, "kind": "missing_node", "migration": f"节点类 {cls_name} 在新版本中不存在，请迁移或锁定旧自定义节点版本"})
                continue
            req_ports, opt_ports = _node_inputs_spec(spec)
            known_ports = set(req_ports) | set(opt_ports)
            node_inputs = node.get("inputs") or {}
            for missing_req in sorted(set(req_ports) - set(node_inputs)):
                issues.append({"node_id": node_id, "class_type": cls_name, "kind": "missing_required_input", "port": missing_req, "migration": f"为 {cls_name}.{missing_req} 补充默认值或映射端口"})
            for unknown_port in sorted(set(node_inputs) - known_ports):
                issues.append({"node_id": node_id, "class_type": cls_name, "kind": "unknown_input_port", "port": unknown_port, "migration": f"{cls_name}.{unknown_port} 已移除或改名，请更新槽位映射"})
        if issues:
            drifted += 1
        reports.append({"workflow_id": wf_id, "ok": not issues, "issues": issues})
    return {"ok": drifted == 0, "total": len(reports), "passed": len(reports) - drifted, "drifted": drifted, "reports": reports}
