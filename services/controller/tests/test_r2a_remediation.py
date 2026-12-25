"""R2-A comprehensive verification tests: lifecycle startup, parameter alignment, Wave 3 enforcement & deep OSS replacements."""
from __future__ import annotations

import asyncio
import hashlib
import subprocess
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from adapters import quality as quality_adapter
from adapters.route_admission import verify_model_trust as ctrl_verify_model_trust
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from narralume_controller import backup, config, helpers, inbox_watch, main, plugins, production, quality, release_bundle, storage_gc, toolbox
from narralume_controller import db as dbm
from narralume_controller.models import AssetModel, ClusterPolicyModel, EventLogModel, JobModel, ProjectModel, ProviderConnectionModel, QualificationModel, WorkerModel
from narralume_controller.routers import assist, core_v1, flows, ops, v3_cluster_cognition, wave3_ops
from narralume_controller.routers import backup as backup_router
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

NAMES = helpers.load_config("tests.json")["names"]


@pytest.fixture()
def ctx(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    eng = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    dbm.Base.metadata.create_all(eng)
    Session = sessionmaker(bind=eng, autoflush=False, autocommit=False, expire_on_commit=False)
    monkeypatch.setattr(dbm, "SessionLocal", Session)
    monkeypatch.setattr(config.settings, "data_dir", str(tmp_path / "data"))
    monkeypatch.setattr(config.settings, "offline_mode", False)

    async def _fake_launch(_db, _job, *_same):
        return None

    monkeypatch.setattr(production, "launch_job", _fake_launch)

    app = FastAPI()
    for r in (core_v1.router, ops.router, flows.router, backup_router.router, v3_cluster_cognition.router, assist.router, wave3_ops.router):
        app.include_router(r)

    def _override_db():
        with Session() as db:
            yield db

    app.dependency_overrides[dbm.get_db] = _override_db
    app.dependency_overrides[core_v1.paired_worker] = lambda: "node-vid-alpha"
    return TestClient(app), Session, tmp_path


def test_r2a_inbox_watch_and_periodic_storage_gc(ctx):
    _, Session, tmp_path = ctx
    inbox_dir = tmp_path / "data" / "inbox"
    inbox_dir.mkdir(parents=True, exist_ok=True)
    stop = asyncio.Event()
    triggered: list[dict] = []

    async def _run_watch():
        async def _on_ev(ev_id: str, fp: Path):
            res = await main._on_inbox_file(ev_id, fp)
            triggered.append(res)
            stop.set()
            return res

        task = asyncio.create_task(inbox_watch.collect_stable_inbox_events(inbox_dir, debounce_ms=100, step_ms=50, stop_event=stop, on_event=_on_ev, force_polling=True))
        await asyncio.sleep(0.15)
        (inbox_dir / "incoming_clip.mp4").write_bytes(b"real-video-bytes-0123456789")
        await asyncio.wait_for(task, timeout=10.0)

    asyncio.run(_run_watch())
    assert len(triggered) == 1 and triggered[0]["deduplicated"] is False and triggered[0]["event_id"].startswith("inbox-")
    with Session() as db:
        evs = db.scalars(select(EventLogModel).where(EventLogModel.event_type == "flow.trigger.accepted")).all()
        assert len(evs) == 1

        vault = storage_gc.configured_vault()
        (vault.proxies_dir / "stale-proxy.mp4").write_bytes(b"proxy-bytes")
        res = storage_gc.run_periodic_disk_check(db, path=tmp_path, storage_cfg={"quota": {"min_free_gb": 0.001, "warn_free_gb": 9999999}}, vault=vault)
        assert res["reclaimed"] is not None and res["reclaimed"]["proxies"] == 1
        gc_evs = db.scalars(select(EventLogModel).where(EventLogModel.event_type == "storage.gc.auto_reclaim")).all()
        assert len(gc_evs) == 1


def test_r2a_heartbeat_model_dirs_capabilities_and_pending_confirm(ctx):
    client, Session, tmp_path = ctx
    now = datetime.now(UTC)
    with Session() as db:
        db.add(WorkerModel(id="node-vid-alpha", pool="video", gpu_uuid=NAMES["gpu_big"], gpu_name="RTX-Lab", vram_bytes=16 << 30, version="1.4.0", health="online", last_seen=now, capability_manifest={"schema_version": "1.0.0"}))
        db.add(QualificationModel(device_uuid=NAMES["gpu_big"], pool="video", task_type="video.generate", model_lock="default", evidence_hash="e" * 64, enabled=True, expiry=now + timedelta(days=1)))
        db.add(JobModel(project_id="p-hold", kind="publish.video", state=backup.WAITING_HUMAN_VERIFY, fence=2, wait_reason="需人工核实", idempotency_key=uuid.uuid4().hex))
        db.commit()

    relocated = tmp_path / "shared_models"
    relocated.mkdir()
    assert client.put("/api/v1/workers/node-vid-alpha/model-dirs", json={"model_dirs": [str(relocated)]}).status_code == 200
    hb = client.post("/api/v1/workers/node-vid-alpha/heartbeat", json={"version": "1.4.0", "metrics": {}})
    assert hb.status_code == 200 and hb.json()["model_dirs"] == [str(relocated)]

    caps = {c["id"]: c for c in client.get("/api/v1/capabilities").json()["items"]}
    assert caps["video.generate"]["ready"] is True and caps["video.generate"]["qualified_workers"] == 1 and caps["video.generate"]["online_workers"] == 1
    assert caps["asr.transcribe"]["ready"] is False and caps["asr.transcribe"]["ready_reason"]

    pending = client.get("/api/v1/platform/backup/pending-confirm").json()
    assert pending["count"] == 1 and pending["items"][0]["state"] == backup.WAITING_HUMAN_VERIFY


def test_r2a_export_naming_template_no_overwrite(ctx):
    client, Session, _ = ctx
    with Session() as db:
        proj = production.create_project(db, "夜海 追光/测试", "剧本", settings={"aspect": NAMES["wide"]})
        proj.timeline_data = {
            "fps": {"num": 24, "den": 1},
            "tracks": [{"id": "T1", "kind": "subtitle", "muted": False, "clips": [{"id": "c1", "text": "第一句台词", "timeline_start_frame": 0, "timeline_duration_frames": 48}]}],
        }
        db.commit()
        pid = proj.id

    tpl = "../../{project}_{version}_{aspect}_{preset}_{date}"
    r1 = client.post(f"/api/v1/projects/{pid}/exports", json={"format": "srt", "preset": "draft", "naming_template": tpl})
    assert r1.status_code == 200, r1.text
    f1 = r1.json()["delivery_filename"]
    assert ".." not in f1 and "/" not in f1 and "\\" not in f1 and f1.endswith(".srt")
    assert (storage_gc.configured_vault().exports_dir / f1).is_file()

    r2 = client.post(f"/api/v1/projects/{pid}/exports", json={"format": "srt", "preset": "draft", "naming_template": tpl})
    assert r2.status_code == 200
    f2 = r2.json()["delivery_filename"]
    assert f2 != f1 and f2.endswith("_v002.srt")
    assert (storage_gc.configured_vault().exports_dir / f1).is_file() and (storage_gc.configured_vault().exports_dir / f2).is_file()

    # Also verify production._delivery_filename template & _v002 increment for mp4 renders
    with Session() as db:
        proj = db.get(ProjectModel, pid)
        mp1 = production._delivery_filename(db, proj, NAMES["wide"], "draft", "mp4", naming_template=tpl)
        assert ".." not in mp1 and mp1.endswith(".mp4")
        db.add(JobModel(project_id=pid, kind="render.final", params={"delivery_filename": mp1}, idempotency_key=uuid.uuid4().hex))
        db.flush()
        mp2 = production._delivery_filename(db, proj, NAMES["wide"], "draft", "mp4", naming_template=tpl)
        assert mp2 != mp1 and mp2.endswith("_v002.mp4")


def test_r2a_switch_provider_cognition_roles_and_egress_enforcement(ctx, monkeypatch: pytest.MonkeyPatch):
    client, Session, _ = ctx
    monkeypatch.setattr(v3_cluster_cognition, "_use_client", lambda _pid: None)
    with Session() as db:
        proj = production.create_project(db, "出境与认知测试", "测试")
        db.add(ProviderConnectionModel(provider_id="claude", consent_scope=["director.plan", "vision.deep", "market.interpret", "quality.semantic"], state="ready", active=True))
        db.commit()
        pid = proj.id

    # Switch without consent_scope inherits previous scope; explicit scope overrides
    sw1 = client.post("/api/v3/providers/switch", json={"target_provider_or_null": "gemini"}).json()
    assert sw1["active_provider"] == "gemini" and set(sw1["consent_scope"]) == {"director.plan", "vision.deep", "market.interpret", "quality.semantic"}
    sw2 = client.post("/api/v3/providers/switch", json={"target_provider_or_null": "claude", "consent_scope": ["director.plan", "quality.semantic"]}).json()
    assert sw2["consent_scope"] == ["director.plan", "quality.semantic"]

    # Default unconfigured project forces V3 cognition task to WAITING_MANUAL; explicit local_only blocks assist outbound too
    t_local = client.post("/api/v3/cognition/tasks", json={"project_id": pid, "role": "director.plan"}).json()
    assert t_local["route"] == "manual_handoff" and t_local["state"] == "WAITING_MANUAL" and t_local["schema_id"] == "ShotList"

    assert client.put(f"/api/v1/projects/{pid}/egress-consent", json={"allow_external": False, "mode": "local_only", "reason": "仅本机制作"}).status_code == 200
    sess = client.post("/api/v1/agent/sessions", json={"project_id": pid}).json()
    blocked_assist = client.post(f"/api/v1/agent/sessions/{sess['id']}/messages", json={"text": "帮我改镜"})
    assert blocked_assist.status_code == 403 and blocked_assist.json()["detail"]["code"] == "egress_blocked"

    # Multi-role structured handoff imports succeed without 422 false rejection
    assert client.post(f"/api/v3/cognition/tasks/{t_local['task_id']}/handoff", json={"action": "import", "payload": {"shots": [{"shot_id": "s1", "title": "开场", "prompt": "海面"}]}}).status_code == 200
    for role, schema_name, good_payload in (
        ("vision.deep", "SceneAnalysis", {"scenes": [{"scene_id": "sc1", "mood": "tense"}]}),
        ("market.interpret", "MarketBrief", {"target_market": "CN", "summary": "反转节奏抓人"}),
        ("quality.semantic", "QualityReport", {"findings": [{"status": "PASS", "detail": "构图稳定"}]}),
    ):
        tk = client.post("/api/v3/cognition/tasks", json={"project_id": pid, "role": role}).json()
        assert tk["schema_id"] == schema_name
        assert client.post(f"/api/v3/cognition/tasks/{tk['task_id']}/handoff", json={"action": "import", "payload": good_payload}).status_code == 200

    # Grant project egress consent for claude -> role in scope becomes official_cli / READY_FOR_CLI
    assert client.put(f"/api/v1/projects/{pid}/egress-consent", json={"allow_external": True, "mode": "text_and_keyframes", "approved_providers": ["claude"]}).status_code == 200
    t_cli = client.post("/api/v3/cognition/tasks", json={"project_id": pid, "role": "director.plan"}).json()
    assert t_cli["route"] == "official_cli" and t_cli["state"] == "READY_FOR_CLI"


def test_r2a_cluster_policy_providers_import_plugins_redaction_and_quant(ctx):
    client, Session, tmp_path = ctx
    with Session() as db:
        proj = production.create_project(db, "集群与插件测试", "测试")
        db.add(ClusterPolicyModel(revision=3, policy_data={"max_parallel_per_gpu": 2, "video": {"max_parallel_per_gpu": 3}}, applied=True))
        db.commit()
        pid = proj.id

    pools = {p["pool_id"]: p for p in client.get("/api/v3/cluster/pools").json()["pools"]}
    assert pools["video"]["resource_budget"]["max_parallel_per_gpu"] == 3
    assert pools["aux_cuda"]["resource_budget"]["max_parallel_per_gpu"] == 2

    # External provider import creates real AssetModel (local file -> real SHA-256 + remote ref -> external_reference)
    local_media = tmp_path / "ext_clip.png"
    local_media.write_bytes(b"\x89PNG\r\n\x1a\nfake-png-body")
    imp_local = client.post("/api/v1/providers/import", json={"provider_name": "external_studio", "source_url": str(local_media), "project_id": pid, "kind": "image", "title": "外采定妆照", "consent": True})
    assert imp_local.status_code == 200 and imp_local.json()["stored_locally"] is True
    assert imp_local.json()["asset"]["sha256"] == hashlib.sha256(local_media.read_bytes()).hexdigest()
    with Session() as db:
        assert db.get(AssetModel, imp_local.json()["asset_id"]) is not None

    # Pluggy hooks execute on test-hook and emit_event; emit_event redacts secrets BEFORE DB persistence
    manifest = {
        "id": "r2a-hook-plugin", "name": "R2A Hook", "version": "1.0.0", "api_version_range": ">=1.0.0,<2.0.0",
        "entrypoint": "plugin:run", "sha256": "b" * 64,
        "permissions": {"network": "none", "filesystem": "sandbox_only", "capabilities": ["color.grade"]},
        "resources": {"max_memory_mb": 256, "max_cpu_cores": 1, "requires_gpu": False, "timeout_seconds": 30},
    }
    assert client.post("/api/v1/plugins/register", json={"manifest": manifest}).status_code == 200
    h_res = client.post("/api/v1/plugins/r2a-hook-plugin/test-hook", json={"hook": "transform_params", "payload": {"capability": "color.grade", "params": {"lut": "warm"}}})
    assert h_res.status_code == 200 and h_res.json()["executed"] is True and h_res.json()["receipts"][0]["matched"] is True

    with Session() as db:
        ev = helpers.emit_event(db, "agent.secret.test", {"api_key": "sk-rawLeak999888", "note": "Bearer nrlm_rawTok777666"})
        db.commit()
        raw_db_row = db.get(EventLogModel, ev.id)
        dumped = str(raw_db_row.payload)
        assert "sk-rawLeak999888" not in dumped and "nrlm_rawTok777666" not in dumped and "***REDACTED***" in dumped
    assert any(r["plugin_id"] == "r2a-hook-plugin" and r["event_type"] == "agent.secret.test" for r in plugins.recent_dispatch_receipts())

    # Dispatch-time quant/loader mismatch is blocked with 422 (no silent downgrade)
    with Session() as db:
        with pytest.raises(HTTPException) as q_exc:
            production.add_job(db, pid, "video.generate", {"quant_format": "NVFP4", "loader": "unet_loader_gguf", "backend": "comfyui"})
        assert q_exc.value.status_code == 422 and q_exc.value.detail["code"] == "loader_quant_mismatch"


def test_r2a_libvmaf_jinja2_deepdiff_keyring_and_strict_sha256(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    # Real FFmpeg libvmaf comparison between reference & re-encoded distorted clip
    ffmpeg = quality_adapter.locate_ffmpeg_with_vmaf()
    assert ffmpeg, "bundled Shotcut ffmpeg with libvmaf must exist"
    ref, dist = tmp_path / "ref.mp4", tmp_path / "dist.mp4"
    assert subprocess.run([ffmpeg, "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=24:duration=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(ref)], check=False, timeout=60).returncode == 0
    assert subprocess.run([ffmpeg, "-y", "-v", "error", "-i", str(ref), "-c:v", "libx264", "-crf", "26", "-pix_fmt", "yuv420p", str(dist)], check=False, timeout=60).returncode == 0
    vmaf = quality_adapter.compute_vmaf(dist, ref)
    assert vmaf["ok"] is True and 0.0 < vmaf["score"] <= 100.0 and vmaf["frames"] >= 20
    qc = quality.check_film(dist, reference_path=ref)
    assert qc["vmaf"]["ok"] is True and qc["vmaf"]["score"] > 50.0

    # Jinja2 sandbox template + DeepDiff + keyring restic env + strict SHA-256 block
    assert toolbox.render_prompt_template("风格：{prompt}，镜头", {"prompt": "雨夜灯塔"}) == "风格：雨夜灯塔，镜头"
    assert "values_changed" in release_bundle.diff_configs({"a": 1}, {"a": 2})

    store: dict[tuple[str, str], str] = {}
    monkeypatch.setattr(backup.keyring, "get_password", lambda s, a: store.get((s, a)))
    monkeypatch.setattr(backup.keyring, "set_password", lambda s, a, p: store.__setitem__((s, a), p))
    captured: list[tuple[tuple[str, ...], dict | None]] = []
    monkeypatch.setattr(backup, "_run", lambda exe, *args, ok=(0,), extra_env=None: (captured.append((args, extra_env)), "[]")[1])
    backup._restic(str(tmp_path / "repo"), "init", create_password=True)
    assert "--insecure-no-password" not in captured[0][0] and captured[0][1] and captured[0][1]["RESTIC_PASSWORD"]

    model_f = tmp_path / "demo.safetensors"
    model_f.write_bytes(b"weights")
    with pytest.raises(ValueError, match="strict"):
        ctrl_verify_model_trust(model_f, "", [tmp_path], strict=True)
