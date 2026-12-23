"""Comprehensive contract & real-adapter tests for NARRALUME Controller (86 REST/SSE contracts)."""
from __future__ import annotations

import hashlib
import json
import os
import subprocess
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

REPO_ROOT = Path(__file__).resolve().parents[3]


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    data_dir = tmp_path_factory.mktemp("narralume_test_data")
    os.environ["NARRALUME_DATA_DIR"] = str(data_dir)
    os.environ["NARRALUME_DB_URL"] = f"sqlite:///{(data_dir / 'test.db').as_posix()}"

    from narralume_controller import config, db, main

    config.settings = config.ControllerSettings()
    db.engine = db.build_engine(config.settings.resolved_db_url())
    db.SessionLocal.configure(bind=db.engine)
    db.init_db(db.engine)
    app = main.create_app()
    temporal = subprocess.Popen(
        [os.environ["TEMPORAL_SERVER_EXE"], "--config-file", str(REPO_ROOT / "config/temporal-server.yaml"), "--allow-no-auth", "start"],
        env={**os.environ, "TEMPORAL_SQLITE_FILE": (data_dir / "temporal.db").as_posix()},
        stdout=subprocess.DEVNULL,
    )
    try:
        with TestClient(app) as c:
            for _ in range(60):
                if c.get("/api/v1/health").json()["orchestrator"]["connected"]:
                    break
                time.sleep(1)
            yield c
    finally:
        temporal.kill()


def test_all_86_contracts_registered_in_openapi(client: TestClient):
    schema = client.get("/openapi.json").json()
    registered = set()
    for path, methods in schema["paths"].items():
        norm = path
        for m in methods:
            if m.lower() in {"get", "post", "put", "delete", "patch"}:
                # Normalize path parameter names to {*} for structural comparison
                parts = ["{*}" if seg.startswith("{") and seg.endswith("}") else seg for seg in norm.split("/")]
                registered.add((m.upper(), "/".join(parts)))

    def _norm(prefix: str, path: str) -> str:
        full = f"{prefix}{path}"
        return "/".join("{*}" if seg.startswith("{") and seg.endswith("}") else seg for seg in full.split("/"))

    baseline = json.loads((REPO_ROOT / "spec/验收基线/baseline_snapshot/contracts.json").read_text(encoding="utf-8"))
    overlay = json.loads((REPO_ROOT / "spec/验收基线/spec/overlay_contracts.json").read_text(encoding="utf-8"))
    lifecycle = json.loads((REPO_ROOT / "spec/验收基线/specialist/lifecycle_contracts.json").read_text(encoding="utf-8"))

    expected = set()
    for ep in baseline["endpoints"]:
        expected.add((ep["method"].upper(), _norm("/api/v1", ep["path"])))
    for ep in overlay["endpoints"]:
        expected.add((ep["method"].upper(), _norm("/api", ep["path"])))
    for ep in lifecycle["contracts"]:
        expected.add((ep["method"].upper(), _norm("/api", ep["path"])))

    assert len(expected) == 86
    missing = sorted(expected - registered)
    assert not missing, f"Missing contract endpoints: {missing}"


def test_health_and_honest_waiting_device(client: TestClient):
    r = client.get("/api/v1/health")
    assert r.status_code == 200
    body = r.json()
    assert body["brand"] == "NARRALUME · 叙光"
    assert body["hardware_honesty"]["gpu_generation_ready"] is False
    assert "WAITING_DEVICE" in body["hardware_honesty"]["notice"]
    assert body["vendor_engines"]["openreel_core_present"] is True


def test_project_lifecycle_idempotency_revision_and_otio(client: TestClient, tmp_path: Path):
    payload = {"title": "海岸尽头的光", "prompt": "一位女孩在海岸寻找失落的灯塔", "idempotency_key": "proj-k1"}
    r1 = client.post("/api/v1/projects", json=payload)
    assert r1.status_code == 200
    p1 = r1.json()
    # Replay same idempotency_key returns identical project
    r2 = client.post("/api/v1/projects", json=payload)
    assert r2.status_code == 200
    assert r2.json()["id"] == p1["id"]
    # Different payload with same idempotency_key -> 409
    r_bad = client.post("/api/v1/projects", json={**payload, "title": "冲突标题"})
    assert r_bad.status_code == 409

    # Revision conflict guard
    r_conf = client.post(
        f"/api/v1/projects/{p1['id']}/commands",
        json={"expected_revision": "stale-rev", "command": "update_meta", "payload": {"title": "改名"}},
    )
    assert r_conf.status_code == 409

    # Valid command + restore
    r_ok = client.post(
        f"/api/v1/projects/{p1['id']}/commands",
        json={"expected_revision": p1["current_revision"], "command": "add_shot", "payload": {"title": "新增镜5", "duration_frames": 96}},
    )
    assert r_ok.status_code == 200
    new_rev = r_ok.json()["revision"]["id"]
    assert [s["title"] for s in r_ok.json()["project"]["shots"]] == ["新增镜5"]

    # Real OpenTimelineIO export
    r_exp = client.post(f"/api/v1/projects/{p1['id']}/exports", json={"format": "otio", "preset": "1080p_rec709"})
    assert r_exp.status_code == 200
    assert r_exp.json()["state"] == "succeeded"
    otio_path = Path(r_exp.json()["params"]["otio"]["path"])
    assert otio_path.is_file() and otio_path.stat().st_size > 100

    # Restore to initial revision
    r_rest = client.post(
        f"/api/v1/projects/{p1['id']}/restore",
        json={"expected_revision": new_rev, "target_revision": p1["current_revision"]},
    )
    assert r_rest.status_code == 200


def test_real_chunked_upload_pyav_probe_and_range_stream(client: TestClient, tmp_path: Path):
    from adapters.media_engine import find_ffmpeg_binary

    mp4 = tmp_path / "sample.mp4"
    ffmpeg_bin = find_ffmpeg_binary("ffmpeg") or "ffmpeg"
    subprocess.run(
        [ffmpeg_bin, "-y", "-f", "lavfi", "-i", "testsrc=duration=1:size=320x180:rate=24", "-f", "lavfi", "-i", "sine=frequency=440:duration=1:sample_rate=48000", "-c:v", "libx264", "-c:a", "aac", str(mp4)],
        check=True,
        capture_output=True,
    )
    data = mp4.read_bytes()
    sha = hashlib.sha256(data).hexdigest()

    u = client.post("/api/v1/assets/uploads", json={"sha256": sha, "size": len(data), "media_type": "video/mp4", "filename": "sample.mp4"}).json()
    put = client.put(f"/api/v1/assets/uploads/{u['upload_id']}/chunks/0", content=data, headers={"x-chunk-sha256": sha})
    assert put.status_code == 200
    committed = client.post(f"/api/v1/assets/uploads/{u['upload_id']}/commit", json={"sha256": sha}).json()
    assert committed["sha256"] == sha
    assert committed["media_info"]["video"]["width"] == 320

    # HTTP Range request
    rng = client.get(f"/api/v1/assets/{committed['id']}/content", headers={"Range": "bytes=0-127"})
    assert rng.status_code == 206
    assert len(rng.content) == 128


def test_gpu_isolation_and_route_guard(client: TestClient):
    # Register 3050 aux worker & 5080 video worker
    client.post(
        "/api/v1/workers/register",
        json={"worker_id": "w-3050", "hardware": {"pool": "aux_cuda", "gpu_uuid": "GPU-3050-TEST", "gpu_name": "RTX 3050 8GB", "vram_bytes": 8 * 1024**3}},
    )
    client.post(
        "/api/v1/workers/register",
        json={"worker_id": "w-5080", "hardware": {"pool": "video", "gpu_uuid": "GPU-5080-TEST", "gpu_name": "RTX 5080 16GB", "vram_bytes": 16 * 1024**3}},
    )
    # Trying to qualify 3050 for video.generate MUST be blocked (422)
    bad_q = client.post(
        "/api/v3/cluster/qualifications",
        json={"device_uuid": "GPU-3050-TEST", "pool": "aux_cuda", "task_type": "video.generate", "model_lock": "wan-2.2-14b-nvfp4-lightx2v", "evidence_hash": "a" * 64},
    )
    assert bad_q.status_code == 422
    # Trying to qualify 5080 for asr.transcribe MUST be blocked (422)
    bad_q2 = client.post(
        "/api/v3/cluster/qualifications",
        json={"device_uuid": "GPU-5080-TEST", "pool": "video", "task_type": "asr.transcribe", "model_lock": "faster-whisper", "evidence_hash": "b" * 64},
    )
    assert bad_q2.status_code == 422

    # Valid qualification on 5080 -> lease admitted
    ok_q = client.post(
        "/api/v3/cluster/qualifications",
        json={"device_uuid": "GPU-5080-TEST", "pool": "video", "task_type": "video.generate", "model_lock": "default", "evidence_hash": "c" * 64},
    )
    assert ok_q.status_code == 200

    job = client.post("/api/v1/jobs", json={"project_id": "p-gpu", "capability": "video.generate"}).json()
    # 3050 CANNOT lease video.generate
    assert client.post("/api/v1/workers/w-3050/lease", json={"job_id": job["id"]}).status_code == 403
    # 5080 CAN lease video.generate
    lease = client.post("/api/v1/workers/w-5080/lease", json={"job_id": job["id"]}).json()
    assert lease is not None and lease["job_id"] == job["id"]


def test_director_cognition_and_viral_factory_e2e(client: TestClient):
    proj = client.post("/api/v1/projects", json={"title": "爆款短剧测试", "prompt": "悬疑反转短剧"}).json()
    sess = client.post("/api/v1/agent/sessions", json={"project_id": proj["id"], "mode": "assisted"}).json()
    # 没装 AI 客户端就如实报错，不给假方案
    path, os.environ["PATH"] = os.environ["PATH"], ""
    msg = client.post(f"/api/v1/agent/sessions/{sess['id']}/messages", json={"text": "下一镜头让她走向灯塔"})
    os.environ["PATH"] = path
    assert msg.status_code == 503 and msg.json()["detail"]["code"] == "director_unavailable"

    # Single-subscription cognition handoff_envelope.v1 schema enforcement
    task = client.post("/api/v3/cognition/tasks", json={"project_id": proj["id"], "role": "script.adapt", "schema_id": "Script"}).json()
    assert task["state"] == "WAITING_MANUAL"
    bad_h = client.post(f"/api/v3/cognition/tasks/{task['task_id']}/handoff", json={"action": "import", "payload": {"invalid": True}})
    assert bad_h.status_code == 422

    # Viral trend import -> commit -> scikit-learn cohort -> reference -> recipe -> adapt -> approve -> production -> feedback
    imp = client.post(
        "/api/v3/trends/imports",
        json={"source_id": "yt_authorized_csv", "market": "US", "rows": [{"platform": "YouTube/Shorts", "source_receipt": "rcpt-1", "title": "Mystery Hook", "metrics": {"views": 120000}}]},
    ).json()
    assert imp["counts"]["accepted"] == 1
    client.post(f"/api/v3/trends/imports/{imp['import_id']}/commit", json={"expected_revision": 1})
    cohorts = client.get("/api/v3/trends/cohorts?metric=views").json()
    assert cohorts["engine"] == "scikit-learn" and cohorts["denominator"] >= 1

    ref = client.post("/api/v3/references", json={"project_id": proj["id"], "permission": "public_reference_abstract_only", "source_asset_id_or_metadata": {"url": "https://example.com/v1"}}).json()
    anl = client.post(f"/api/v3/references/{ref['reference_id']}/analyze", json={}).json()
    assert "VIDEO.md" in anl["video_md"]
    rec = client.post("/api/v3/recipes", json={"project_id": proj["id"], "reference_analysis_ids": [ref["reference_id"]]}).json()
    adp = client.post(f"/api/v3/recipes/{rec['recipe_id']}/adapt", json={"target_market": "US", "language": "en-US"}).json()
    appv = client.post(f"/api/v3/adaptations/{adp['adaptation_id']}/approve", json={"revision": 1}).json()
    prev = client.post("/api/v3/production/preview", json={"workflow_draft_id": appv["workflow_draft_id"], "project_id": proj["id"], "variant_factors": {"hook": ["A", "B"]}, "quantity": 2}).json()
    assert len(prev["variants"]) == 2
    prun = client.post("/api/v3/production/runs", json={"plan_id": prev["plan_id"], "approval_id": "appr-1"}).json()
    fb = client.post(f"/api/v3/production/runs/{prun['run_id']}/feedback", json={"publication_id": "pub-1", "artifact_id": "art-1", "actual_metric_snapshot": {"views": 5400}, "source": "yt_studio_export"}).json()
    assert "feedback_id" in fb
    fb_get = client.get(f"/api/v3/production/runs/{prun['run_id']}/feedback").json()
    assert len(fb_get["observations"]) == 1


def test_alembic_migration(tmp_path: Path):
    from alembic import command
    from alembic.config import Config

    mig_db = tmp_path / "alembic_verify.db"
    os.environ["NARRALUME_DB_URL"] = f"sqlite:///{mig_db.as_posix()}"
    from narralume_controller import config as ctrl_cfg

    ctrl_cfg.settings = ctrl_cfg.ControllerSettings()
    alembic_cfg = Config(str(REPO_ROOT / "services/controller/alembic.ini"))
    alembic_cfg.set_main_option("script_location", str(REPO_ROOT / "services/controller/alembic"))
    command.upgrade(alembic_cfg, "head")
    assert mig_db.is_file() and mig_db.stat().st_size > 0


def test_project_format_is_not_fixed(client):
    """竖屏、30 帧、非短剧类型都按项目设置走，不套固定规格。"""
    settings = {"aspect": "9:16", "fps": {"num": 30, "den": 1}, "production_type": "documentary"}
    p = client.post("/api/v1/projects", json={"title": "竖屏纪录片", "settings": settings}).json()
    assert (p["settings"]["width"], p["settings"]["height"]) == (1080, 1920)
    assert p["timeline_data"]["fps"] == {"num": 30, "den": 1}
    assert client.post("/api/v1/projects", json={"title": "x", "settings": {"aspect": "5:1"}}).status_code == 422
    styles = client.get("/api/v1/director/styles").json()["items"]
    assert len(styles) == 50 and client.get("/api/v1/director/styles/brand-manifesto-film/preview").status_code == 200
