"""Batch C3 closure & real fault-injection verification suite (A28-04, A24-01..03/07/08/13, A17-05..10, A22-19/20, A26-05, 提14)."""
from __future__ import annotations

import hashlib
import importlib.util
import json
import re
import subprocess
import sys
import threading
import types
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from adapters.local_database import LocalDatabase
from adapters.mlt_project import MltProject
from adapters.route_admission import (
    allowed_pools_for_task,
    load_custom_nodes_lock,
    load_device_pools,
)
from alembic import command as alembic_command
from alembic.config import Config as AlembicConfig
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from narralume_controller import config, production, quality, quant_policy, storage_gc
from narralume_controller import db as dbm
from narralume_controller.helpers import load_config
from narralume_controller.models import (
    AssetModel,
    Base,
    JobModel,
    ProjectModel,
    QualificationModel,
    ShotModel,
    TakeModel,
    WorkerModel,
)
from narralume_controller.paths import find_alembic_dir
from narralume_controller.routers import (
    blind,
    core_v1,
    desk,
    ops,
    v3_cluster_cognition,
    wave3_ops,
)
from PIL import Image
from sqlalchemy import create_engine, inspect, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

REPO_ROOT = Path(__file__).resolve().parents[3]
WORKER_ADAPTERS_DIR = REPO_ROOT / "services" / "worker" / "adapters"


def _load_worker_adapter(mod_name: str):
    pkg_name = "_c3_worker_adapters"
    if pkg_name not in sys.modules:
        pkg = types.ModuleType(pkg_name)
        pkg.__path__ = [str(WORKER_ADAPTERS_DIR)]
        sys.modules[pkg_name] = pkg
    full = f"{pkg_name}.{mod_name}"
    if full in sys.modules:
        return sys.modules[full]
    spec = importlib.util.spec_from_file_location(full, WORKER_ADAPTERS_DIR / f"{mod_name}.py")
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[full] = mod
    spec.loader.exec_module(mod)
    return mod


gpu_discovery = _load_worker_adapter("gpu_discovery")
model_trust = _load_worker_adapter("model_trust")
mlt_render = _load_worker_adapter("mlt_render")

NAMES = load_config("tests.json")["names"]


@pytest.fixture()
def ctx(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    eng = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(eng)
    Session = sessionmaker(bind=eng, autoflush=False, autocommit=False, expire_on_commit=False)
    monkeypatch.setattr(dbm, "SessionLocal", Session)
    monkeypatch.setattr(config.settings, "data_dir", str(tmp_path / "data"))
    monkeypatch.setattr(config.settings, "offline_mode", False)
    launched: list[str] = []

    async def _fake_launch(_db, job, *_same):
        if job.state != "WAITING_DISK_QUOTA":
            launched.append(job.id)

    monkeypatch.setattr(production, "launch_job", _fake_launch)

    app = FastAPI()
    for r in (core_v1.router, desk.router, blind.router, ops.router, v3_cluster_cognition.router, wave3_ops.router):
        app.include_router(r)

    def _override_db():
        with Session() as db:
            yield db

    active_worker_holder = {"id": "worker-a"}
    app.dependency_overrides[dbm.get_db] = _override_db
    app.dependency_overrides[core_v1.paired_worker] = lambda: active_worker_holder["id"]
    return TestClient(app), Session, tmp_path, launched, active_worker_holder


def _upload_file(client: TestClient, file_path: Path, mime: str, project_id: str | None = None, *, rights_basis: str = "owned") -> dict:
    raw = file_path.read_bytes()
    sha = hashlib.sha256(raw).hexdigest()
    up = client.post("/api/v1/assets/uploads", json={"sha256": sha, "size": len(raw), "media_type": mime, "filename": file_path.name}).json()
    put = client.put(f"/api/v1/assets/uploads/{up['upload_id']}/chunks/0", content=raw, headers={"x-chunk-sha256": sha})
    assert put.status_code == 200
    commit = client.post(f"/api/v1/assets/uploads/{up['upload_id']}/commit", json={"sha256": sha, "project_id": project_id, "rights_basis": rights_basis})
    assert commit.status_code == 200, commit.text
    return commit.json()


def test_c3_m1_mask_preserve_composite_and_immutable_source(ctx):
    client, Session, _tmp_path, launched, _ = ctx
    lock = load_custom_nodes_lock()["nodes"]
    assert "ComfyUI-Inpaint-CropAndStitch" in lock
    assert re.fullmatch(r"[0-9a-f]{40}", lock["ComfyUI-Inpaint-CropAndStitch"]["commit"])

    wf = load_config("generation_workflows.json")["capabilities"]["video.inpaint"]
    assert "ComfyUI-Inpaint-CropAndStitch" in wf[0]["custom_nodes"]
    assert wf[0]["mask_composite"]["stitch_node"] == "InpaintStitchImproved"

    pack_dir = REPO_ROOT / "tests" / "fixtures" / "benchmark_pack"
    vid = _upload_file(client, pack_dir / "motion_pan_720p_24fps.mp4", "video/mp4", project_id="desk")
    mask = _upload_file(client, pack_dir / "inpaint_mask_binary.png", "image/png", project_id="desk")
    orig_sha = vid["sha256"]

    bad_feather = client.post(
        "/api/v1/make",
        json={"kind": "inpaint", "text": "抹除背景路人", "asset_ids": [vid["id"], mask["id"]], "edge_feather_px": 200, "size": "480p", "ratio": NAMES["wide"]},
    )
    assert bad_feather.status_code == 422 and bad_feather.json()["detail"]["code"] == "invalid_edge_feather"

    ok_res = client.post(
        "/api/v1/make",
        json={
            "kind": "inpaint",
            "text": "抹除遮罩内路人并保留原背景",
            "asset_ids": [vid["id"], mask["id"]],
            "preserve_unmasked_pixels": True,
            "edge_feather_px": 24,
            "size": "480p",
            "ratio": NAMES["wide"],
        },
    )
    assert ok_res.status_code == 200, ok_res.text
    job = ok_res.json()["items"][0]
    assert job["kind"] == "video.inpaint" and job["id"] in launched
    assert job["params"]["preserve_unmasked_pixels"] is True
    assert job["params"]["edge_feather_px"] == 24
    assert job["params"]["source_asset_immutable"] is True
    assert job["params"]["mask_composite"]["node_pack"] == "ComfyUI-Inpaint-CropAndStitch"
    assert "ComfyUI-Inpaint-CropAndStitch" in job["params"]["custom_nodes"]

    how = client.get(f"/api/v1/make/{job['id']}/how").json()
    row_names = {r["name"]: r["value"] for r in how["rows"]}
    assert "保留区原像素合成" in row_names and row_names["边缘羽化"] == "24 px"

    with Session() as db:
        src_asset = db.get(AssetModel, vid["id"])
        assert src_asset is not None and src_asset.immutable is True and src_asset.sha256 == orig_sha


def test_c3_m2_fault_lease_fence_409_and_reassignment(ctx):
    client, Session, tmp_path, _, active_worker = ctx
    now = datetime.now(UTC)
    with Session() as db:
        proj = production.create_project(db, "租约容错测试", "测试")
        for wid, uid in (("worker-a", "GPU-A-5080"), ("worker-b", "GPU-B-5080")):
            db.add(WorkerModel(id=wid, pool="video", gpu_uuid=uid, gpu_name="NVIDIA GeForce RTX 5080", vram_bytes=16 << 30, version="1.4.0", health="online", last_seen=now, capability_manifest={"schema_version": "1.0.0"}))
            db.add(QualificationModel(device_uuid=uid, pool="video", task_type="video.generate", model_lock="default", workflow_sha="default", evidence_hash="a" * 64, enabled=True, expiry=now + timedelta(days=1)))
        job = production.add_job(db, proj.id, "video.generate", {"prompt": "海面"}, model_ids=["default"], as_is=True)
        db.commit()
        jid, pid = job.id, proj.id

    active_worker["id"] = "worker-a"
    lease_a = client.post("/api/v1/workers/worker-a/lease", json={"job_id": jid})
    assert lease_a.status_code == 200
    fence_a, attempt_a = lease_a.json()["fence"], lease_a.json()["attempt_id"]

    # Simulate lease expiry / reassignment to worker-b (bumps fence)
    active_worker["id"] = "worker-b"
    lease_b = client.post("/api/v1/workers/worker-b/lease", json={"job_id": jid})
    assert lease_b.status_code == 200
    fence_b, attempt_b = lease_b.json()["fence"], lease_b.json()["attempt_id"]
    assert fence_b > fence_a

    # Stale worker-a events and commit MUST be rejected with 409 fence_mismatch
    active_worker["id"] = "worker-a"
    stale_ev = client.post(f"/api/v1/workers/worker-a/jobs/{jid}/events", json={"attempt_id": attempt_a, "fence": fence_a, "seq": 1, "state": "running", "progress": 0.5})
    assert stale_ev.status_code == 409 and stale_ev.json()["detail"]["code"] == "fence_mismatch"
    stale_commit = client.post(f"/api/v1/workers/worker-a/jobs/{jid}/commit", json={"attempt_id": attempt_a, "fence": fence_a, "output_asset_ids": [], "output_hashes": []})
    assert stale_commit.status_code == 409 and stale_commit.json()["detail"]["code"] == "fence_mismatch"

    # Fresh worker-b commits real output cleanly
    active_worker["id"] = "worker-b"
    out_file = tmp_path / "out_clip.mp4"
    out_file.write_bytes((REPO_ROOT / "tests" / "fixtures" / "benchmark_pack" / "motion_action_480p_24fps.mp4").read_bytes())
    saved = _upload_file(client, out_file, "video/mp4", project_id=pid)
    ok_commit = client.post(f"/api/v1/workers/worker-b/jobs/{jid}/commit", json={"attempt_id": attempt_b, "fence": fence_b, "output_asset_ids": [saved["id"]], "output_hashes": [saved["sha256"]], "metrics": {"worker_id": "worker-b"}})
    assert ok_commit.status_code == 200 and ok_commit.json()["state"] == "succeeded"


def test_c3_m2_fault_disk_quota_recovery_lips_routing_and_linked_assets_gc(ctx, monkeypatch: pytest.MonkeyPatch):
    client, Session, tmp_path, _, active_worker = ctx
    now = datetime.now(UTC)

    # 1. Verify quality.lips routing deadlock is resolved while preserving video isolation
    assert allowed_pools_for_task("quality.lips") == ["aux_cuda"]
    aux_prof = gpu_discovery.classify_gpu_pool("NVIDIA GeForce RTX 3050", 8 * (1024**3))
    assert aux_prof["pool"] == "aux_cuda" and "wangp" in aux_prof["engines"] and "quality.lips" in aux_prof["allow_tasks"]
    assert "video.generate" in aux_prof["deny_tasks"]

    # 2. Simulate disk full -> WAITING_DISK_QUOTA -> lease returns 409 without consuming retry -> free space -> auto-recover to queued
    disk_full = {"flag": True}

    def _fake_quota(path=None, *, storage_cfg=None):
        if disk_full["flag"]:
            return False, {"path": str(tmp_path), "free_gb": 2.0, "total_gb": 500.0, "min_free_gb": 20.0, "warn_free_gb": 50.0, "status": "WAITING_DISK_QUOTA", "message": "磁盘剩余 2 GB 低于 20 GB"}
        return True, {"path": str(tmp_path), "free_gb": 120.0, "total_gb": 500.0, "min_free_gb": 20.0, "warn_free_gb": 50.0, "status": "ok", "message": ""}

    monkeypatch.setattr(storage_gc, "check_disk_quota", _fake_quota)
    with Session() as db:
        proj = production.create_project(db, "配额恢复测试", "测试")
        db.add(WorkerModel(id="worker-cpu-q", pool="cpu", gpu_uuid="CPU-Q", gpu_name="CPU", vram_bytes=0, version="1.4.0", health="online", last_seen=now, capability_manifest={"schema_version": "1.0.0"}))
        db.add(QualificationModel(device_uuid="CPU-Q", pool="cpu", task_type="media.proxy", model_lock="default", workflow_sha="default", evidence_hash="b" * 64, enabled=True, expiry=now + timedelta(days=1)))
        job = production.add_job(db, proj.id, "media.proxy", {"mode": "proxy"}, model_ids=["default"], as_is=True)
        db.commit()
        jid, pid = job.id, proj.id
        assert job.state == "WAITING_DISK_QUOTA"

    # While disk is full, lease returns 409 with consume_retry=False and job remains WAITING_DISK_QUOTA without burning attempt/retry
    active_worker["id"] = "worker-cpu-q"
    blocked = client.post("/api/v1/workers/worker-cpu-q/lease", json={"job_id": jid})
    assert blocked.status_code == 409 and blocked.json()["detail"]["code"] == "waiting_disk_quota" and blocked.json()["detail"]["consume_retry"] is False
    with Session() as db:
        stayed = db.get(JobModel, jid)
        assert stayed is not None and stayed.state == "WAITING_DISK_QUOTA" and stayed.fence == 0

    # Free disk space -> run_periodic_disk_check automatically moves job back to queued and allows lease
    disk_full["flag"] = False
    with Session() as db:
        chk = storage_gc.run_periodic_disk_check(db, path=tmp_path)
        assert jid in chk["released_job_ids"]
        assert db.get(JobModel, jid).state == "queued"

    ok_lease = client.post("/api/v1/workers/worker-cpu-q/lease", json={"job_id": jid})
    assert ok_lease.status_code == 200 and ok_lease.json()["job_id"] == jid

    # 3. Verify linked_assets on active project are protected by storage_gc (no accidental GC sweep)
    vault = storage_gc.configured_vault()
    _, sz, sha = vault.store_bytes(b"active-project-linked-asset")
    old_ts = datetime.now(UTC) - timedelta(days=30)
    with Session() as db:
        asset = AssetModel(project_id=None, sha256=sha, size=sz, mime="image/png", original_name="linked.png", created_at=old_ts)
        db.add(asset)
        db.flush()
        proj = db.get(ProjectModel, pid)
        proj.settings = {**(proj.settings or {}), "linked_assets": [asset.id]}
        db.commit()
        plan = storage_gc.gc_scan(db, retention_days=7, backup_cutoff=datetime.now(UTC), vault=vault)
        assert all(c["sha256"] != sha for c in plan["candidates"])
        assert plan["protected"]["referenced"] >= 1


def test_c3_m2_fault_oom_classification_no_silent_degrade(ctx):
    client, Session, _tmp_path, _, active_worker = ctx
    assert model_trust.is_oom_error("torch.OutOfMemoryError: CUDA out of memory. Tried to allocate 2.00 GiB") is True
    assert model_trust.is_oom_error("normal timeout error") is False

    pol = quant_policy.load_quant_policy()["oom_recovery_policy"]
    assert pol["allow_unbounded_quality_downgrade"] is False
    assert {"silent_resolution_drop", "silent_model_swap", "silent_quant_downgrade"} <= set(pol["forbidden_actions"])

    now = datetime.now(UTC)
    with Session() as db:
        proj = production.create_project(db, "OOM归类测试", "测试")
        db.add(WorkerModel(id="worker-oom", pool="video", gpu_uuid="GPU-OOM-5080", gpu_name="NVIDIA GeForce RTX 5080", vram_bytes=16 << 30, version="1.4.0", health="online", last_seen=now, capability_manifest={"schema_version": "1.0.0"}))
        db.add(QualificationModel(device_uuid="GPU-OOM-5080", pool="video", task_type="video.generate", model_lock="default", workflow_sha="default", evidence_hash="d" * 64, enabled=True, expiry=now + timedelta(days=1)))
        job = production.add_job(db, proj.id, "video.generate", {"prompt": "高分辨率海浪", "width": 1280, "height": 720}, model_ids=["default"], as_is=True)
        db.commit()
        jid = job.id

    active_worker["id"] = "worker-oom"
    lease = client.post("/api/v1/workers/worker-oom/lease", json={"job_id": jid})
    assert lease.status_code == 200
    ev = client.post(
        f"/api/v1/workers/worker-oom/jobs/{jid}/events",
        json={
            "attempt_id": lease.json()["attempt_id"],
            "fence": lease.json()["fence"],
            "seq": 1,
            "state": "failed",
            "log_delta": "[hardware_vram_exceeded] 显存不足，已自动释放引擎显存且拒绝静默降画质，请更换低显存档位或分片重试: CUDA out of memory",
        },
    )
    assert ev.status_code == 200
    with Session() as db:
        failed_job = db.get(JobModel, jid)
        assert failed_job is not None and failed_job.state == "failed"
        assert any("[hardware_vram_exceeded]" in str(e.get("log_delta", "")) for e in (failed_job.events or []))
        assert failed_job.params["width"] == 1280 and failed_job.params["height"] == 720


def test_c3_m2_fault_offline_mode_zero_egress_and_local_mlt_export(ctx, monkeypatch: pytest.MonkeyPatch):
    client, Session, tmp_path, _, _ = ctx
    monkeypatch.setattr(config.settings, "offline_mode", True)
    monkeypatch.setenv("NARRALUME_OFFLINE_MODE", "1")

    # 1. Zero external egress enforced across controller & worker
    with pytest.raises(HTTPException) as out_exc:
        config.settings.assert_outbound_allowed("https://huggingface.co/model.safetensors")
    assert out_exc.value.status_code == 503 and out_exc.value.detail["code"] == "offline_mode_enabled"

    probe = client.post("/api/v3/providers/claude/probe", json={}).json()
    assert probe["available"] is False and probe["status"] == "offline"

    with pytest.raises(model_trust.ModelTrustError, match="offline_mode_enabled"):
        model_trust.download_hf_file("https://huggingface.co/org/repo/resolve/main/nonexistent.safetensors", tmp_path / "m.safetensors")

    # 2. Full local asset -> project -> shot -> OTIO/SRT -> MLT render export loop works offline
    proj = client.post("/api/v1/projects", json={"title": "全离线成片测试", "prompt": "离线测试"}).json()
    pid = proj["id"]
    clip_src = REPO_ROOT / "tests" / "fixtures" / "benchmark_pack" / "motion_action_480p_24fps.mp4"
    asset = _upload_file(client, clip_src, "video/mp4", project_id=pid)
    shot = client.post(f"/api/v1/projects/{pid}/commands", json={"command": "add_shot", "payload": {"title": "离线镜1", "prompt": "镜1", "duration_frames": 48}}).json()["project"]["shots"][0]
    assert client.post(f"/api/v1/projects/{pid}/shots/{shot['id']}/media", json={"asset_id": asset["id"]}).status_code == 200
    with Session() as db:
        p_row = db.get(ProjectModel, pid)
        ok_eg, _ = production.egress_allowed(p_row, "claude")
        assert ok_eg is False
        # Add subtitle clip so SRT export also works offline
        tl = json.loads(json.dumps(p_row.timeline_data))
        tl["tracks"].append({"id": "T1", "name": "字幕", "kind": "subtitle", "order": 9, "locked": False, "muted": False, "clips": [{"id": "sub1", "text": "离线成片字幕", "timeline_start_frame": 0, "timeline_duration_frames": 48}]})
        p_row.timeline_data = tl
        db.commit()

    otio = client.post(f"/api/v1/projects/{pid}/exports", json={"format": "otio"})
    assert otio.status_code == 200 and "OTIO_SCHEMA" in client.get(otio.json()["download_url"]).text
    srt = client.post(f"/api/v1/projects/{pid}/exports", json={"format": "srt"})
    assert srt.status_code == 200 and "离线成片字幕" in client.get(srt.json()["download_url"]).text

    # Real local MLT plan build + real render via bundled Shotcut melt (or locked FFmpeg fallback verification)
    with Session() as db:
        p_row = db.get(ProjectModel, pid)
        rcfg = load_config("render.json")
        rcfg["presets"]["h264_standard"] = {"width": 480, "height": 270, **rcfg["presets"]["h264_standard"]}
        plan = MltProject(p_row.timeline_data, rcfg, "h264_standard", {asset["id"]: "video/mp4"}).build()
        assert plan["total_frames"] > 0 and asset["id"] in plan["asset_ids"]
        vault_path = storage_gc.configured_vault().object_path(asset["sha256"])

    shotcut_dir = REPO_ROOT / "runtime" / "shotcut" / "Shotcut"
    if shotcut_dir.is_dir():
        monkeypatch.setenv("NARRALUME_SHOTCUT_DIR", str(shotcut_dir))

    if mlt_render.find_melt():
        inp_copy = tmp_path / f"{asset['id']}.mp4"
        inp_copy.write_bytes(vault_path.read_bytes())
        mlt_out = tmp_path / "mlt_out"
        mlt_out.mkdir(parents=True, exist_ok=True)
        rendered = mlt_render.render(plan, [inp_copy], mlt_out, lambda _p: None, threading.Event())
        assert rendered and rendered[0].is_file() and rendered[0].stat().st_size > 1000
        qc = quality.check_film(rendered[0])
        assert qc["decode_ok"] is True and qc["duration_s"] > 0.5
    else:
        ffmpeg = quality._locate_media_tool("ffmpeg")
        assert ffmpeg
        out_mp4 = tmp_path / "offline_export.mp4"
        proc = subprocess.run([ffmpeg, "-y", "-v", "error", "-i", str(vault_path), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", str(out_mp4)], check=False, timeout=60)
        assert proc.returncode == 0 and quality.check_film(out_mp4)["decode_ok"] is True


def test_c3_m3_benchmark_pack_quant_candidates_and_blind_review(ctx):
    client, Session, _, _, _ = ctx
    pack_dir = REPO_ROOT / "tests" / "fixtures" / "benchmark_pack"
    manifest = json.loads((pack_dir / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["dataset_version"] == "narralume-bench-v1.0.0" and manifest["copyright_risk"] == "none"
    assert {"motion_video", "portrait", "product", "dialogue_audio", "binary_mask"} <= set(manifest["coverage"])
    assert len(manifest["assets"]) >= 6
    for item in manifest["assets"]:
        fp = pack_dir / item["relpath"]
        assert fp.is_file(), f"missing fixture {fp}"
        with fp.open("rb") as fh:
            assert hashlib.file_digest(fh, "sha256").hexdigest() == item["sha256"]
        if item["category"] == "binary_mask":
            vals = set(Image.open(fp).convert("L").tobytes())
            assert vals <= {0, 255} and len(vals) == 2

    q_pol = quant_policy.load_quant_policy()
    cats = {c["category"] for c in q_pol["quant_candidates"]}
    assert {"gguf", "fp8", "int4_int8", "distillation", "accel_lora"} <= cats
    wf_cands = load_config("generation_workflows.json")["quant_workflow_templates"]["candidates"]
    assert {"A17-05", "A17-06", "A17-07", "A17-09", "A17-10"} <= {c["requirement_id"] for c in wf_cands}

    # Record paired candidate + reference benchmarks under same seed
    for payload in (
        {"media_kind": "video", "preset_tier": "balanced", "model_ref": "cand-fp8", "dataset_version": manifest["dataset_version"], "seed": 2026, "gpu_name": "RTX 5080", "quant_format": "FP8", "peak_vram_mb": 13400, "ram_mb": 9200, "total_s": 14.0, "output_duration_s": 5.0, "steps": 8, "quality_score": 89.5, "failed_attempts": 0, "reviewer_kind": "human", "candidate_category": "fp8", "reference_model_ref": "ref-bf16", "blind_pair_id": "pair-2026-fp8"},
        {"media_kind": "video", "preset_tier": "max_quality", "model_ref": "ref-bf16", "dataset_version": manifest["dataset_version"], "seed": 2026, "gpu_name": "RTX 5080", "quant_format": "BF16", "peak_vram_mb": 15600, "ram_mb": 11200, "total_s": 24.0, "output_duration_s": 5.0, "steps": 24, "quality_score": 92.0, "failed_attempts": 0, "reviewer_kind": "human", "candidate_category": "reference", "blind_pair_id": "pair-2026-fp8"},
    ):
        r = client.post("/api/v1/platform/benchmarks", json=payload)
        assert r.status_code == 200 and r.json()["sec_per_output_s"] == round(payload["total_s"] / payload["output_duration_s"], 4)

    ledger = client.get("/api/v1/platform/benchmarks").json()
    assert ledger["benchmark_pack"]["all_files_exist"] is True and ledger["benchmark_pack"]["asset_count"] >= 6
    assert len(ledger["quant_candidates"]) >= 5
    assert len(ledger["blind_pairs"]) == 1 and ledger["blind_pairs"][0]["same_seed"] is True

    # Verify blind router preserves identical seed across both sides & reveals comparison_meta on vote
    with Session() as db:
        proj = production.create_project(db, "盲评测试片", "测试")
        shot = ShotModel(project_id=proj.id, scene_id="s1", order_index=1, title="开场", duration_frames=72, prompt="雨夜街灯", camera={})
        db.add(shot)
        db.commit()
        pid, sid = proj.id, shot.id

    cur = client.get(f"/api/v1/projects/{pid}/shots/{sid}/blind").json()
    models = [m["id"] for m in cur["models"][:2]]
    assert len(models) == 2
    started = client.post(f"/api/v1/projects/{pid}/shots/{sid}/blind", json={"models": models, "seed": 7777, "quant_formats": {models[0]: "FP8", models[1]: "BF16"}})
    assert started.status_code == 200 and len(started.json()["sides"]) == 2
    with Session() as db:
        jobs = list(db.scalars(select(JobModel).where(JobModel.project_id == pid)))
        assert len(jobs) == 2 and {j.params["seed"] for j in jobs} == {7777}
        takes = list(db.scalars(select(TakeModel).where(TakeModel.shot_id == sid)))
        assert len(takes) == 2
        for idx, t in enumerate(takes):
            a = AssetModel(project_id=pid, sha256=f"{idx:064x}", size=1024, mime="video/mp4", original_name=f"blind_{idx}.mp4")
            db.add(a)
            db.flush()
            t.output_asset_ids = [a.id]
        db.commit()
    voted = client.post(f"/api/v1/projects/{pid}/shots/{sid}/blind/vote", json={"vote": "left"})
    assert voted.status_code == 200, voted.text
    vbody = voted.json()
    assert vbody["comparison_meta"]["seed"] == 7777
    assert set(vbody["comparison_meta"]["quant_formats"].values()) == {"FP8", "BF16"}
    assert set(vbody["names"].keys()) == {"left", "right"}


def test_c3_m4_amd_rx6700_rx6600_default_off_and_explicit_opt_in(ctx):
    client, Session, _, _, active_worker = ctx
    pools_cfg = load_device_pools()
    rx6700 = gpu_discovery.classify_gpu_pool("AMD Radeon RX 6700", 10 * (1024**3))
    rx6600 = gpu_discovery.classify_gpu_pool("AMD Radeon RX 6600", 8 * (1024**3))
    assert (rx6700["pool"], rx6700["amd_tier"], rx6700["opt_in_enabled"], rx6700["light_tasks_only"]) == ("aux_amd", "rx6700_10gb", False, False)
    assert (rx6600["pool"], rx6600["amd_tier"], rx6600["opt_in_enabled"], rx6600["light_tasks_only"]) == ("aux_amd", "rx6600_8gb", False, True)
    assert "image.generate" in rx6600["deny_tasks"] and "media.proxy" in rx6600["allow_tasks"]
    assert any(r["profile"].get("amd_tier") == "rx6700_10gb" for r in pools_cfg["rules"])
    assert any(r["profile"].get("amd_tier") == "rx6600_8gb" for r in pools_cfg["rules"])

    now = datetime.now(UTC)
    with Session() as db:
        proj = production.create_project(db, "AMD门禁测试", "测试")
        w = WorkerModel(
            id="worker-rx6600",
            pool="aux_amd",
            gpu_uuid="AMD-RX6600-UUID",
            gpu_name="AMD Radeon RX 6600",
            vram_bytes=8 << 30,
            version="1.4.0",
            health="online",
            last_seen=now,
            capability_manifest={"schema_version": "1.0.0", "amd_tier": "rx6600_8gb", "light_tasks_only": True, "amd_opt_in_enabled": False, "amd_probe": {"vulkan_detected": True, "backend_verified": False}},
        )
        db.add(w)
        for cap in ("media.proxy", "image.generate"):
            db.add(QualificationModel(device_uuid="AMD-RX6600-UUID", pool="aux_amd", task_type=cap, model_lock="default", workflow_sha="default", evidence_hash="c" * 64, enabled=True, expiry=now + timedelta(days=1)))
        j_light = production.add_job(db, proj.id, "media.proxy", {"mode": "proxy"}, model_ids=["default"], as_is=True)
        j_heavy = production.add_job(db, proj.id, "image.generate", {"prompt": "test"}, model_ids=["default"], as_is=True)
        db.commit()
        jid_light, jid_heavy = j_light.id, j_heavy.id

    # Default off -> blocked with 403 amd_node_not_enabled and exposed honestly in /api/v1/cluster
    active_worker["id"] = "worker-rx6600"
    r_def = client.post("/api/v1/workers/worker-rx6600/lease", json={"job_id": jid_light})
    assert r_def.status_code == 403 and r_def.json()["detail"]["code"] == "amd_node_not_enabled"
    cluster = client.get("/api/v1/cluster").json()
    amd_row = next(x for x in cluster["workers"] if x["id"] == "worker-rx6600")
    assert amd_row["amd_status"]["status"] == "disabled_by_default" and amd_row["amd_status"]["admitted"] is False

    # Opt-in approved via cluster policy, but probe still not passed -> still blocked
    prev = client.post("/api/v3/cluster/policies/preview", json={"change": {"aux_amd_opt_in": {"enable_rx6600": True}}}).json()
    assert client.post("/api/v3/cluster/policies/apply", json={"preview_id": prev["preview_id"], "operator_approval": True}).status_code == 200
    r_unprobed = client.post("/api/v1/workers/worker-rx6600/lease", json={"job_id": jid_light})
    assert r_unprobed.status_code == 403 and r_unprobed.json()["detail"]["code"] == "amd_node_not_enabled"

    # Once Windows backend probe passes: light task succeeds, heavy image.generate still rejected for RX 6600
    with Session() as db:
        w = db.get(WorkerModel, "worker-rx6600")
        w.capability_manifest = {**w.capability_manifest, "amd_probe": {"vulkan_detected": True, "backend_verified": True}}
        db.commit()
    assert client.post("/api/v1/workers/worker-rx6600/lease", json={"job_id": jid_light}).status_code == 200
    r_heavy = client.post("/api/v1/workers/worker-rx6600/lease", json={"job_id": jid_heavy})
    assert r_heavy.status_code == 403 and r_heavy.json()["detail"]["code"] == "amd_light_tasks_only"


def test_c3_m5_alembic_bidirectional_migration_and_nondestructive_uninstall(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    # 1. Bidirectional Alembic migration (upgrade head -> downgrade base -> upgrade head) on isolated temp DB
    db_file = tmp_path / "alembic_roundtrip.sqlite"
    url = f"sqlite:///{db_file.as_posix()}"
    cfg = AlembicConfig()
    cfg.set_main_option("script_location", str(find_alembic_dir()))
    cfg.set_main_option("sqlalchemy.url", url)

    alembic_command.upgrade(cfg, "head")
    eng = create_engine(url)
    try:
        tables_up1 = set(inspect(eng).get_table_names())
        assert {"projects", "assets", "jobs", "revisions", "asset_dependencies", "flow_batches", "flow_schedules"} <= tables_up1
    finally:
        eng.dispose()

    alembic_command.downgrade(cfg, "base")
    eng = create_engine(url)
    try:
        tables_down = set(inspect(eng).get_table_names()) - {"alembic_version"}
        assert tables_down == set()
    finally:
        eng.dispose()

    alembic_command.upgrade(cfg, "head")
    eng = create_engine(url)
    try:
        tables_up2 = set(inspect(eng).get_table_names())
        assert tables_up2 == tables_up1
    finally:
        eng.dispose()

    # 2. Non-destructive Windows installer/uninstaller verification (A24-13)
    ctrl_iss = (REPO_ROOT / "packaging" / "controller_installer.iss").read_text(encoding="utf-8")
    worker_iss = (REPO_ROOT / "packaging" / "worker_installer.iss").read_text(encoding="utf-8")
    for script_name, text in (("controller_installer.iss", ctrl_iss), ("worker_installer.iss", worker_iss)):
        udel_raw = text.split("[UninstallDelete]", 1)[1].split("[", 1)[0]
        udel = "\n".join(ln for ln in udel_raw.splitlines() if not ln.lstrip().startswith(";"))
        for forbidden in ("\\data", "\\vault", "\\postgres", "\\engines", "\\models", "{commonappdata}"):
            assert forbidden not in udel.lower(), f"{script_name} [UninstallDelete] must never delete {forbidden}"
        code_raw = text.split("[Code]", 1)[1] if "[Code]" in text else ""
        code_body = "\n".join(ln for ln in code_raw.splitlines() if not ln.lstrip().startswith("//"))
        deltree_calls = [ln.strip().lower() for ln in code_body.splitlines() if "deltree(" in ln.lower()]
        assert "CurUninstallStepChanged" in code_body and any("narralume\\logs" in ln for ln in deltree_calls)
        for ln in deltree_calls:
            for forbidden_dir in ("\\data", "\\vault", "\\postgres", "\\engines", "\\models"):
                assert forbidden_dir not in ln, f"{script_name} must never DelTree user data {forbidden_dir}: {ln}"

    # Verify LocalDatabase.uninstall ONLY stops/unregisters service and preserves postgres/data + vault + models
    user_root = tmp_path / "ProgramData" / "Narralume"
    pg_data = user_root / "postgres" / "data"
    vault_obj = user_root / "data" / "vault" / "objects" / "ab"
    model_file = user_root / "engines" / "comfyui" / "models" / "demo.safetensors"
    for d in (pg_data, vault_obj, model_file.parent):
        d.mkdir(parents=True, exist_ok=True)
    (pg_data / "PG_VERSION").write_text("18", encoding="utf-8")
    (vault_obj / "sample_footage.mp4").write_bytes(b"precious-user-project-data")
    model_file.write_bytes(b"precious-model-weights")

    calls: list[tuple[str, tuple[str, ...]]] = []
    ldb = LocalDatabase(user_root / "postgres", tmp_path / "bin", tmp_path / "temporal-sql-tool.exe", 5432)
    monkeypatch.setattr(ldb, "_run", lambda exe, *args, env=None: calls.append((Path(exe).name.lower(), args)))
    ldb.uninstall()
    assert len(calls) == 2 and any("unregister" in a for _, a in calls)
    assert (pg_data / "PG_VERSION").read_text(encoding="utf-8") == "18"
    assert (vault_obj / "sample_footage.mp4").read_bytes() == b"precious-user-project-data"
    assert model_file.read_bytes() == b"precious-model-weights"
