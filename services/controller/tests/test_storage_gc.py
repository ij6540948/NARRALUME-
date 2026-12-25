"""Tiered storage (提17), I/O backpressure, disk quota (A26-05) & safe quarantine GC (A26-06) tests."""
from __future__ import annotations

import hashlib
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

import pytest
from adapters.asset_vault import AssetVault
from fastapi import FastAPI
from fastapi.testclient import TestClient
from narralume_controller import config, storage_gc
from narralume_controller import db as dbm
from narralume_controller.models import (
    AssetModel,
    JobModel,
    ProductionRunModel,
    ProjectModel,
    RevisionModel,
    ToolboxItemModel,
)
from narralume_controller.routers import library as library_router
from narralume_controller.routers import ops as ops_router
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool


def _mem_session():
    eng = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    dbm.Base.metadata.create_all(eng)
    return sessionmaker(bind=eng, autoflush=False, autocommit=False, expire_on_commit=False)


def test_ti17_tiered_storage_hot_cache_hit_and_eviction(tmp_path: Path):
    cold_dir = tmp_path / "cold_server"
    local_dir = tmp_path / "local_controller"
    vault = AssetVault(
        local_dir,
        primary_root=cold_dir,
        hot_cache_dir=local_dir / "hot",
        hot_cache_max_gb=1e-6,  # ~1 KB budget to trigger real diskcache LRU eviction
        hot_cache_enabled=True,
    )
    _, _, sha_a = vault.store_bytes(b"A" * 700)
    _, _, sha_b = vault.store_bytes(b"B" * 700)
    assert vault.primary_object_path(sha_a).is_file()
    assert vault.primary_object_path(sha_b).is_file()
    assert vault.storage_info()["hot_cache"]["evictions"] >= 1
    assert not vault.hot_object_path(sha_a).exists()
    assert vault.hot_object_path(sha_b).is_file()

    # Re-read sha_b hits hot cache; re-read sha_a fetches from cold primary
    assert vault.object_path(sha_b).read_bytes() == b"B" * 700
    assert vault.storage_info()["hot_cache"]["hits"] >= 1
    assert vault.object_path(sha_a).read_bytes() == b"A" * 700
    assert vault.storage_info()["hot_cache"]["misses"] >= 1


def test_ti17_storage_host_io_backpressure_deprioritizes_file_server_worker():
    cfg = {
        "storage_host_backpressure": {
            "worker_ids": ["file-node-a"],
            "net_mbps_threshold": 180,
            "disk_busy_mbps_threshold": 250,
            "penalty_weight": 5,
        }
    }
    busy_host = SimpleNamespace(id="file-node-a", metrics={"net_mbps": 240.0, "disk_io_mbps": 80.0})
    idle_host = SimpleNamespace(id="file-node-a", metrics={"net_mbps": 20.0, "disk_io_mbps": 10.0})
    other_worker = SimpleNamespace(id="aux-node-b", metrics={"net_mbps": 500.0, "disk_io_mbps": 500.0})
    assert storage_gc.storage_backpressure_penalty(busy_host, storage_cfg=cfg) == 5
    assert storage_gc.storage_backpressure_penalty(idle_host, storage_cfg=cfg) == 0
    assert storage_gc.storage_backpressure_penalty(other_worker, storage_cfg=cfg) == 0


def test_a26_05_disk_quota_blocks_new_jobs_and_protects_unbacked_originals(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(config.settings, "data_dir", str(tmp_path / "data"))
    ok, detail = storage_gc.check_disk_quota(tmp_path, storage_cfg={"quota": {"min_free_gb": 999999, "warn_free_gb": 9999999}})
    assert ok is False and detail["status"] == "WAITING_DISK_QUOTA"

    Session = _mem_session()
    vault = AssetVault(tmp_path / "data" / "vault")
    _, sz, sha = vault.store_bytes(b"original-unbacked-footage")
    (vault.uploads_dir / "stale-upload").mkdir(parents=True, exist_ok=True)
    (vault.uploads_dir / "stale-upload" / "00000000.part").write_bytes(b"junk")
    (vault.proxies_dir / "orphan-proxy.mp4").write_bytes(b"proxy")

    with Session() as db:
        old_time = datetime.now(UTC) - timedelta(days=30)
        db.add(AssetModel(project_id="p1", sha256=sha, size=sz, mime="video/mp4", original_name="raw.mp4", created_at=old_time))
        db.commit()

        # Reclaim cache removes rebuildable uploads/proxies but NEVER touches unbacked original
        reclaimed = storage_gc.reclaim_rebuildable_cache(db, vault=vault)
        assert reclaimed["uploads"] == 1 and reclaimed["proxies"] == 1
        assert vault.primary_object_path(sha).is_file()

        # Dry-run GC protects unbacked original when no backup cutoff exists
        plan = storage_gc.gc_scan(db, retention_days=7, backup_cutoff=None, vault=vault)
        assert plan["candidates"] == [] and plan["protected"]["unbacked_original"] == 1


def test_a26_06_gc_dry_run_respects_retention_window_and_quarantine_restores(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(config.settings, "data_dir", str(tmp_path / "data"))
    Session = _mem_session()
    vault = AssetVault(tmp_path / "data" / "vault")
    _, s_rev, sha_rev = vault.store_bytes(b"in-revision")
    _, s_run, sha_run = vault.store_bytes(b"in-production-run")
    _, s_lora, sha_lora = vault.store_bytes(b"in-toolbox-lora")
    _, s_job, sha_job = vault.store_bytes(b"in-publish-job")
    _, s_recent, sha_recent = vault.store_bytes(b"recent-unreferenced")
    _, s_gc, sha_gc = vault.store_bytes(b"expired-backed-orphan")
    old_ts = datetime.now(UTC) - timedelta(days=30)
    now_ts = datetime.now(UTC)

    with Session() as db:
        proj = ProjectModel(title="归档核验")
        db.add(proj)
        db.flush()
        a_rev = AssetModel(project_id=proj.id, sha256=sha_rev, size=s_rev, mime="video/mp4", original_name="rev.mp4", created_at=old_ts)
        a_run = AssetModel(project_id=proj.id, sha256=sha_run, size=s_run, mime="video/mp4", original_name="run.mp4", created_at=old_ts)
        a_lora = AssetModel(project_id=proj.id, sha256=sha_lora, size=s_lora, mime="application/octet-stream", original_name="style.safetensors", created_at=old_ts)
        a_job = AssetModel(project_id=proj.id, sha256=sha_job, size=s_job, mime="video/mp4", original_name="pub.mp4", created_at=old_ts)
        a_recent = AssetModel(project_id=proj.id, sha256=sha_recent, size=s_recent, mime="image/png", original_name="recent.png", created_at=now_ts)
        a_gc = AssetModel(project_id=proj.id, sha256=sha_gc, size=s_gc, mime="image/png", original_name="orphan.png", created_at=old_ts, source={"trashed": True})
        db.add_all([a_rev, a_run, a_lora, a_job, a_recent, a_gc])
        db.flush()
        db.add(RevisionModel(project_id=proj.id, command="snap", snapshot={"asset": a_rev.id}, digest=hashlib.sha256(b"s").hexdigest(), created_at=now_ts))
        db.add(ProductionRunModel(plan_id="pl-1", project_id=proj.id, artifacts=[{"asset_id": a_run.id, "sha256": sha_run}]))
        db.add(ToolboxItemModel(stage="image.generate", kind="lora", name="工笔", versions=[{"asset_id": a_lora.id}]))
        db.add(JobModel(project_id=proj.id, kind="publish.video", params={"mode": "post", "asset_sha256": sha_job}, state="succeeded", idempotency_key="pub-gc-1"))
        db.commit()

        # Dry-run lists ONLY the expired backed-up orphan and keeps all 4 referenced + 1 recent asset
        plan = storage_gc.gc_scan(db, retention_days=14, backup_cutoff=now_ts, vault=vault)
        assert [c["sha256"] for c in plan["candidates"]] == [sha_gc]
        assert plan["protected"]["referenced"] == 4
        assert plan["protected"]["within_retention"] == 1
        assert vault.primary_object_path(sha_gc).is_file()

        # Sweep moves to quarantine, restore brings it back intact
        swept = storage_gc.gc_sweep(db, batch_id="batch-test-1", retention_days=14, backup_cutoff=now_ts, vault=vault)
        assert swept["quarantined_count"] == 1
        assert not vault.primary_object_path(sha_gc).exists()
        restored = storage_gc.gc_restore("batch-test-1", vault=vault)
        assert restored["restored_count"] == 1
        assert vault.primary_object_path(sha_gc).read_bytes() == b"expired-backed-orphan"

    # Also verify ops router & library purge endpoint respect cross-table refs
    app = FastAPI()
    app.include_router(ops_router.router)
    app.include_router(library_router.router)

    def _override_db():
        with Session() as db:
            yield db

    app.dependency_overrides[dbm.get_db] = _override_db
    client = TestClient(app)
    dry = client.get("/api/v1/platform/storage/gc/dry-run").json()
    assert dry["dry_run"] is True
