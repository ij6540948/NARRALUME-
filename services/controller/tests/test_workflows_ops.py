"""Inbox watchfiles debounce/event dedup (A27-12), plugin schema (A27-13), portable workflows (A27-14) & model-dirs (A19-12)."""
from __future__ import annotations

import asyncio
from pathlib import Path

import pytest
import yaml
from adapters.orchestrator_bridge import Orchestrator
from adapters.production_workflows import BackupWorkflow
from adapters.temporal_tokens import TemporalTokens
from fastapi import FastAPI
from fastapi.testclient import TestClient
from narralume_controller import config, inbox_watch
from narralume_controller import db as dbm
from narralume_controller.models import WorkerModel, WorkflowDefModel
from narralume_controller.routers import flows as flows_router
from narralume_controller.routers import ops as ops_router
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from temporalio.client import ScheduleOverlapPolicy


def _make_client():
    eng = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    dbm.Base.metadata.create_all(eng)
    Session = sessionmaker(bind=eng, autoflush=False, autocommit=False, expire_on_commit=False)
    app = FastAPI()
    app.include_router(flows_router.router)
    app.include_router(ops_router.router)

    def _override_db():
        with Session() as db:
            yield db

    app.dependency_overrides[dbm.get_db] = _override_db
    return TestClient(app), Session


def test_a27_12_inbox_debounce_timezone_and_event_id_dedup(tmp_path: Path):
    orch = Orchestrator("127.0.0.1:17233", "narralume", TemporalTokens(tmp_path / "key.pem"))
    sched = orch.build_daily_schedule("daily-backup", BackupWorkflow.run, 4, overlap="SKIP", timezone_name="Asia/Shanghai")
    assert sched.policy.overlap == ScheduleOverlapPolicy.SKIP

    sample = tmp_path / "incoming.mp4"
    sample.write_bytes(b"complete-video-stream")
    assert asyncio.run(inbox_watch.wait_file_stable(sample, checks=2, interval_s=0.05, timeout_s=2.0)) is True
    ev_id_1 = inbox_watch.deterministic_event_id(sample)
    ev_id_2 = inbox_watch.deterministic_event_id(sample)
    assert ev_id_1 == ev_id_2 and ev_id_1.startswith("inbox-")

    client, _ = _make_client()
    assert client.post("/api/v1/flows/trigger-event", json={"event_id": ev_id_1, "timezone": "Not/A_Zone"}).status_code == 422
    r1 = client.post("/api/v1/flows/trigger-event", json={"event_id": ev_id_1, "timezone": "Asia/Shanghai", "source": "inbox", "payload": {"file": "incoming.mp4"}})
    assert r1.status_code == 200 and r1.json()["deduplicated"] is False
    r2 = client.post("/api/v1/flows/trigger-event", json={"event_id": ev_id_1, "timezone": "Asia/Shanghai", "source": "inbox", "payload": {"file": "incoming.mp4"}})
    assert r2.status_code == 200 and r2.json()["deduplicated"] is True and r2.json()["event_log_id"] == r1.json()["event_log_id"]
    r_conflict = client.post("/api/v1/flows/trigger-event", json={"event_id": ev_id_1, "timezone": "Asia/Shanghai", "source": "inbox", "payload": {"file": "other.mp4"}})
    assert r_conflict.status_code == 409


def test_a27_13_plugin_manifest_rejects_unknown_fields_and_bad_api_range(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(config.settings, "data_dir", str(tmp_path / "data"))
    client, _ = _make_client()
    valid = {
        "id": "demo-lut-plugin",
        "name": "Demo LUT",
        "version": "1.0.0",
        "api_version_range": ">=1.0.0,<2.0.0",
        "entrypoint": "plugin:run",
        "sha256": "a" * 64,
        "permissions": {"network": "none", "filesystem": "sandbox_only", "capabilities": ["color.grade"]},
        "resources": {"max_memory_mb": 512, "max_cpu_cores": 2, "requires_gpu": False, "timeout_seconds": 60},
    }
    assert client.post("/api/v1/plugins/validate", json={"manifest": valid}).json()["valid"] is True
    assert client.post("/api/v1/plugins/validate", json={"manifest": {**valid, "unexpected_key": 123}}).json()["valid"] is False
    assert client.post("/api/v1/plugins/validate", json={"manifest": {**valid, "api_version_range": ">=9.0.0"}}).json()["valid"] is False

    reg = client.post("/api/v1/plugins/register", json={"manifest": valid})
    assert reg.status_code == 200 and reg.json()["status"] == "active"
    unreg = client.delete("/api/v1/plugins/demo-lut-plugin")
    assert unreg.status_code == 200 and unreg.json()["preserved_metadata"]["id"] == "demo-lut-plugin"
    listed = client.get("/api/v1/plugins").json()
    assert listed["plugins"] == [] and "demo-lut-plugin" in listed["uninstalled_metadata"]


def test_a27_14_portable_workflow_strips_secrets_and_supports_dry_run_import():
    client, Session = _make_client()
    raw_wf = {
        "name": "便携流程",
        "nodes": [
            {"name": "hook", "type": "n8n-nodes-base.webhook", "credentials": {"httpHeaderAuth": {"value": "nrlm_secretvalue999"}}, "parameters": {"token": "nrlm_secretvalue999", "path": "in"}}
        ],
        "connections": {},
    }
    exported = client.post(
        "/api/v1/workflows/portable/export",
        json={"workflow": raw_wf, "referenced_models": ["missing_demo.safetensors"], "referenced_custom_nodes": ["ComfyUI-KJNodes"]},
    )
    assert exported.status_code == 200
    bundle = exported.json()
    assert "secretvalue999" not in str(bundle)
    assert bundle["checksum_sha256"]

    # Tampered checksum rejected
    assert client.post("/api/v1/workflows/portable/import?dry_run=true", json={**bundle, "version": "9.9.9"}).status_code == 422

    # Dry-run reports missing model without writing DB
    dry = client.post("/api/v1/workflows/portable/import?dry_run=true", json=bundle)
    assert dry.status_code == 200 and dry.json()["dry_run"] is True and dry.json()["missing_models"] == ["missing_demo.safetensors"]
    with Session() as db:
        assert db.query(WorkflowDefModel).count() == 0

    # Real import writes WorkflowDefModel
    imp = client.post("/api/v1/workflows/portable/import?dry_run=false", json=bundle)
    assert imp.status_code == 200 and imp.json()["imported_workflow_id"]
    with Session() as db:
        assert db.query(WorkflowDefModel).count() == 1


def test_a19_12_worker_model_dirs_endpoint_writes_extra_model_paths(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(config.settings, "data_dir", str(tmp_path / "data"))
    client, Session = _make_client()
    with Session() as db:
        db.add(WorkerModel(id="node-a", pool="video", gpu_uuid="U-A", gpu_name="GPU", vram_bytes=16 << 30))
        db.commit()
    relocated = tmp_path / "relocated_models"
    relocated.mkdir()
    resp = client.put("/api/v1/workers/node-a/model-dirs", json={"model_dirs": [str(relocated)]})
    assert resp.status_code == 200 and resp.json()["redownload_required"] is False
    yaml_path = Path(resp.json()["extra_model_paths_yaml"])
    assert yaml_path.is_file()
    parsed = yaml.safe_load(yaml_path.read_text(encoding="utf-8"))
    assert parsed["narralume_models_1"]["base_path"] == str(relocated)
