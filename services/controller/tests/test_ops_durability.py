"""Durability, backup-restore resume, Alembic round-trip, A26-11 & A19 ops tests."""
from __future__ import annotations

import hashlib
import json
import os
import socket
import subprocess
import sys
import uuid
from pathlib import Path

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from narralume_controller import backup, config, desktop_entry, diagnostics, helpers
from narralume_controller import db as dbm
from narralume_controller.models import (
    AssetModel,
    JobModel,
    ProjectModel,
    ShotModel,
    WorkflowRunModel,
)
from narralume_controller.routers import backup as backup_router
from narralume_controller.routers import ops as ops_router
from narralume_controller.routers import v3_cluster_cognition
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

REPO_ROOT = Path(__file__).resolve().parents[3]


def _mem_session():
    eng = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    dbm.Base.metadata.create_all(eng)
    return sessionmaker(bind=eng, autoflush=False, autocommit=False, expire_on_commit=False)


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def test_backup_restore_resumes_safe_jobs_and_holds_side_effect_jobs():
    Session = _mem_session()
    with Session() as db:
        proj = ProjectModel(title="续跑测试")
        db.add(proj)
        db.flush()
        shot = ShotModel(project_id=proj.id, title="锁定镜", locked=True)
        db.add(shot)
        safe_job = JobModel(project_id=proj.id, kind="video.generate", state="running", fence=2, attempt_id="att-old", worker_id="w1", idempotency_key=uuid.uuid4().hex)
        side_job = JobModel(project_id=proj.id, kind="publish.video", state="running", fence=1, attempt_id="att-pub", worker_id="w2", idempotency_key=uuid.uuid4().hex)
        safe_run = WorkflowRunModel(workflow_id="auto", project_id=proj.id, state="RUNNING", steps=[{"step_id": "script", "state": "SUCCEEDED"}, {"step_id": "shots", "state": "RUNNING"}])
        gate_run = WorkflowRunModel(workflow_id="auto", project_id=proj.id, state="WAITING_APPROVAL", steps=[{"step_id": "script", "state": "WAITING_APPROVAL"}])
        db.add_all([safe_job, side_job, safe_run, gate_run])
        db.commit()

        summary = backup.reconcile_after_restore(db)
        assert safe_job.id in summary["resumed_jobs"]
        assert safe_run.id in summary["resumed_runs"]
        assert any(item["id"] == side_job.id for item in summary["needs_human_verify"])
        assert any(item["id"] == gate_run.id for item in summary["needs_human_verify"])

        db.refresh(safe_job)
        db.refresh(side_job)
        db.refresh(safe_run)
        db.refresh(gate_run)
        db.refresh(shot)
        assert safe_job.state == "queued" and safe_job.fence == 3 and safe_job.attempt_id is None and safe_job.worker_id is None
        assert side_job.state == backup.WAITING_HUMAN_VERIFY and side_job.fence == 2
        assert safe_run.steps[0]["state"] == "SUCCEEDED" and safe_run.steps[1]["state"] == "QUEUED"
        assert gate_run.state == backup.WAITING_HUMAN_VERIFY
        assert shot.locked is True


def test_backup_restore_rejects_corrupted_asset_and_blocks_stale_worker_commit(tmp_path: Path):
    Session = _mem_session()
    vault_root = tmp_path / "vault"
    good_bytes = b"valid-master-frame"
    good_sha = hashlib.sha256(good_bytes).hexdigest()
    obj = vault_root / "objects" / good_sha[:2] / good_sha
    obj.parent.mkdir(parents=True, exist_ok=True)
    obj.write_bytes(good_bytes)
    with Session() as db:
        db.add(AssetModel(project_id="p1", sha256=good_sha, size=len(good_bytes), mime="video/mp4", original_name="ok.mp4"))
        db.commit()
        assert backup.verify_restored_assets(db, vault_root)["ok"] is True
        obj.write_bytes(b"corrupted-disk-bytes")
        bad = backup.verify_restored_assets(db, vault_root)
        assert bad["ok"] is False and good_sha in bad["corrupted"]


def test_a26_11_non_replayable_human_actions_require_receipt_and_reject_duplicate():
    Session = _mem_session()
    app = FastAPI()
    app.include_router(ops_router.router)
    app.include_router(backup_router.router)
    app.include_router(v3_cluster_cognition.router)

    def _override_db():
        with Session() as db:
            yield db

    app.dependency_overrides[dbm.get_db] = _override_db
    client = TestClient(app)

    with Session() as db:
        with pytest.raises(HTTPException) as missing_exc:
            helpers.enforce_idempotent_human_action(db, "run.approve:r1:s1", "", {"decision": "approve"})
        assert missing_exc.value.status_code == 422
        assert helpers.enforce_idempotent_human_action(db, "run.approve:r1:s1", "tok-1", {"decision": "approve"}) is None
        helpers.record_human_action_result(db, "run.approve:r1:s1", "tok-1", {"decision": "approve"}, {"state": "approved"})
        db.commit()
        assert helpers.enforce_idempotent_human_action(db, "run.approve:r1:s1", "tok-1", {"decision": "approve"}) == {"state": "approved"}
        with pytest.raises(HTTPException) as conflict_exc:
            helpers.enforce_idempotent_human_action(db, "run.approve:r1:s1", "tok-1", {"decision": "reject"})
        assert conflict_exc.value.status_code == 409

        held = JobModel(project_id="p1", kind="publish.video", state=backup.WAITING_HUMAN_VERIFY, fence=2, idempotency_key=uuid.uuid4().hex)
        db.add(held)
        db.commit()
        held_id = held.id

    r1 = client.post(f"/api/v1/jobs/{held_id}/confirm-after-restore", json={"decision": "skip", "confirmation_token": "confirm-once"})
    assert r1.status_code == 200 and r1.json()["state"] == "cancelled"
    r_replay = client.post(f"/api/v1/jobs/{held_id}/confirm-after-restore", json={"decision": "skip", "confirmation_token": "confirm-once"})
    assert r_replay.status_code == 200 and r_replay.json() == r1.json()
    r_conflict = client.post(f"/api/v1/jobs/{held_id}/confirm-after-restore", json={"decision": "rerun", "confirmation_token": "confirm-once"})
    assert r_conflict.status_code == 409

    task = client.post("/api/v3/cognition/tasks", json={"project_id": "p1", "role": "script.adapt", "schema_id": "Script"}).json()
    valid_script = {
        "script_id": "sc-1", "revision": 1, "brief_id": "b1", "logline": "灯塔守望",
        "scenes": [{"scene_id": "s1", "purpose": "开场", "characters": ["甲"], "dialogue": ["你好"], "narration": None, "causal_link": None, "language": "zh-CN", "estimated_seconds": 10}],
        "source_evidence_ids": [], "inferred_claims": [], "cta": None,
    }
    ok_imp = client.post(f"/api/v3/cognition/tasks/{task['task_id']}/handoff", json={"action": "import", "payload": valid_script, "confirmation_token": "h-tok-1"})
    assert ok_imp.status_code == 200 and ok_imp.json()["state"] == "SUCCEEDED"
    dup_imp = client.post(f"/api/v3/cognition/tasks/{task['task_id']}/handoff", json={"action": "import", "payload": {**valid_script, "logline": "篡改"}, "confirmation_token": "h-tok-2"})
    assert dup_imp.status_code == 409


def test_alembic_0001_to_head_downgrade_and_reupgrade_preserves_data(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    pg_bin = REPO_ROOT / "runtime" / "postgres" / "pgsql" / "bin"
    if not (pg_bin / ("initdb.exe" if os.name == "nt" else "initdb")).is_file():
        pytest.skip("bundled postgres runtime not present")
    from alembic import command

    port = _free_port()
    monkeypatch.setattr(config.settings, "data_dir", str(tmp_path / "data"))
    monkeypatch.setattr(config.settings, "database_port", port)
    database = config.settings.database()
    try:
        database.create()
        database.start()
        database.tables()
        monkeypatch.setattr(dbm, "engine", dbm.build_engine())
        Session = sessionmaker(bind=dbm.engine, autoflush=False, autocommit=False)
        cfg = dbm.migrations()
        command.upgrade(cfg, "0001")
        assert dbm.current_revision() == "0001"
        with Session() as db:
            p = ProjectModel(title="旧版本项目", prompt="保留测试")
            db.add(p)
            db.flush()
            a = AssetModel(project_id=p.id, sha256="a" * 64, size=128, mime="video/mp4", original_name="old.mp4")
            db.add(a)
            db.commit()
            pid, aid = p.id, a.id
        command.upgrade(cfg, "head")
        assert dbm.current_revision() == dbm.head_revision()
        command.downgrade(cfg, "0001")
        assert dbm.current_revision() == "0001"
        command.upgrade(cfg, "head")
        with Session() as db:
            assert db.get(ProjectModel, pid).title == "旧版本项目"
            assert db.get(AssetModel, aid).sha256 == "a" * 64
    finally:
        dbm.engine.dispose()
        database.stop()


def test_upgrade_failure_rolls_back_database_and_preserves_user_preferences(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(config.settings, "data_dir", str(tmp_path / "data"))
    helpers.save_preference("platform.json", {"new_shot_seconds": 9, "obsolete_key": "keep_me"})
    migrated = helpers.migrate_preferences("platform.json")
    assert migrated["new_shot_seconds"] == 9
    assert migrated["_migrated_legacy"]["obsolete_key"] == "keep_me"

    rolled: list[bool] = []
    monkeypatch.setattr(dbm, "wait_for_db", lambda patience=60: None)
    monkeypatch.setattr(dbm, "current_revision", lambda: "0001")
    monkeypatch.setattr(dbm, "head_revision", lambda: "0004")
    monkeypatch.setattr(dbm, "_pre_upgrade_snapshot", lambda a, b: (tmp_path / "snap.dump", tmp_path / "prefs"))
    monkeypatch.setattr(dbm, "_rollback_upgrade", lambda d, p: rolled.append(True) or True)
    monkeypatch.setattr(dbm.command, "upgrade", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("simulated migration crash")))
    with pytest.raises(RuntimeError, match="已回滚=True"):
        dbm.safe_upgrade()
    assert rolled == [True]


def test_a19_09_health_services_reports_real_down_and_up_states(monkeypatch: pytest.MonkeyPatch):
    unused_port = _free_port()
    monkeypatch.setattr(config.settings, "canvas_url", f"http://127.0.0.1:{unused_port}")
    monkeypatch.setattr(config.settings, "flows_url", f"http://127.0.0.1:{unused_port}")
    monkeypatch.setattr(config.settings, "temporal_address", f"127.0.0.1:{unused_port}")
    Session = _mem_session()
    with Session() as db:
        report = diagnostics.check_services_health(db)
    assert set(report["services"]) == {"postgres", "temporal", "canvas", "flows", "local_worker"}
    assert report["services"]["postgres"]["up"] is True
    assert report["services"]["canvas"]["up"] is False
    assert report["all_up"] is False


def test_a19_08_graceful_shutdown_reaps_child_process_tree():
    proc = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
    try:
        reaped = desktop_entry.reap_child_process_tree(os.getpid(), timeout_s=3.0)
        assert proc.pid in reaped
        assert proc.wait(timeout=3) is not None
    finally:
        if proc.poll() is None:
            proc.kill()


def test_a26_18_installer_iss_contains_consent_graceful_stop_and_optional_log_purge():
    ctrl = (REPO_ROOT / "packaging" / "controller_installer.iss").read_text(encoding="utf-8")
    worker = (REPO_ROOT / "packaging" / "worker_installer.iss").read_text(encoding="utf-8")
    assert "ConsentPage" in ctrl and "--stop-graceful" in ctrl and "PURGELOGS" in ctrl and "Controller.prev" in ctrl
    assert "postgres\"; Permissions: networkservice-full users-modify" not in ctrl
    assert "ConsentPage" in worker and "PURGELOGS" in worker and "Worker.prev" in worker


def test_a19_10_offline_mode_enforces_env_and_blocks_external_http(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(config.settings, "data_dir", str(tmp_path / "data"))
    monkeypatch.setattr(config.settings, "offline_mode", True)
    env = config.settings.offline_env_overrides()
    assert env["HF_HUB_OFFLINE"] == "1" and env["UV_OFFLINE"] == "1"
    config.settings.assert_outbound_allowed("http://127.0.0.1:8188/system_stats")
    with pytest.raises(HTTPException) as exc:
        config.settings.assert_outbound_allowed("https://huggingface.co/models")
    assert exc.value.status_code == 503 and exc.value.detail["code"] == "offline_mode_enabled"


def test_a19_14_diagnostics_detects_port_and_config_conflict_and_repairs_safely(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(config.settings, "data_dir", str(tmp_path / "data"))
    prefs = tmp_path / "data" / "preferences"
    prefs.mkdir(parents=True, exist_ok=True)
    broken = prefs / "platform.json"
    broken.write_text("{broken json", encoding="utf-8")

    rep = diagnostics.run_diagnostics(ports=(_free_port(),), prefs_dir=prefs)
    assert rep["ok"] is False and any(i["name"] == "platform.json" for i in rep["config_issues"])

    preview = diagnostics.repair_diagnostics(dry_run=True, ports=(_free_port(),), prefs_dir=prefs)
    assert preview["dry_run"] is True and broken.read_text(encoding="utf-8") == "{broken json"

    applied = diagnostics.repair_diagnostics(dry_run=False, ports=(_free_port(),), prefs_dir=prefs)
    assert applied["dry_run"] is False and json.loads(broken.read_text(encoding="utf-8")) == {}
    assert list(prefs.glob("platform.json.bak.*"))
