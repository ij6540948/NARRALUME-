"""Wave 3 backend closure & release audit verification tests (A14-24, A16-03, A18-10/15/16, A23-05/08, A24-04/10/11, A27-06..09/15, A30-08..14, X02-02/08/09)."""
from __future__ import annotations

import json
import subprocess
import sys
import uuid
from datetime import datetime
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from narralume_controller import config, quality
from narralume_controller import db as dbm
from narralume_controller.models import EventLogModel, JobModel, ProjectModel, WorkerModel
from narralume_controller.routers import wave3_ops
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

REPO_ROOT = Path(__file__).resolve().parents[3]


def _make_client():
    eng = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    dbm.Base.metadata.create_all(eng)
    Session = sessionmaker(bind=eng, autoflush=False, autocommit=False, expire_on_commit=False)
    app = FastAPI()
    app.include_router(wave3_ops.router)

    def _override():
        with Session() as db:
            yield db

    app.dependency_overrides[dbm.get_db] = _override
    return TestClient(app), Session


def test_a14_24_a24_10_agent_logs_redact_secrets():
    client, Session = _make_client()
    with Session() as db:
        db.add_all([
            EventLogModel(
                event_type="agent.request",
                project_id="proj-sec",
                payload={
                    "headers": {"Authorization": "Bearer secretTokenAlpha999", "Cookie": "sid=cookieValXYZ"},
                    "api_key": "sk-topsecretkey123456",
                    "password": "myPlainPassword42",
                    "note": "failed call with token=nrlm_workerTok888999 and Bearer inlineTok777666",
                },
            ),
            EventLogModel(
                event_type="director.error",
                project_id="proj-other",
                payload={"detail": "auth rejected api_key=sk-secondSecret987654"},
            ),
        ])
        db.commit()

    resp = client.get("/api/v1/agent/logs", params={"project_id": "proj-sec"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["redacted"] is True and body["count"] == 1
    dumped = json.dumps(body, ensure_ascii=False)
    for leaked in ("secretTokenAlpha999", "cookieValXYZ", "sk-topsecretkey123456", "myPlainPassword42", "nrlm_workerTok888999", "inlineTok777666"):
        assert leaked not in dumped
    assert "***REDACTED***" in dumped

    audit = client.post("/api/v1/agent/logs/audit", json={"sample_payloads": [{"token": "nrlm_sampleTok123456"}]}).json()
    assert audit["ok"] is True and audit["raw_sensitive_detected"] >= 2 and audit["redacted_leaks"] == 0


def test_a18_15_a18_16_a27_15_timings_and_benchmark_ledger():
    client, Session = _make_client()
    with Session() as db:
        db.add_all([
            JobModel(
                project_id="proj-perf", kind="video.generate", state="succeeded", idempotency_key=uuid.uuid4().hex,
                events=[{"state": "succeeded", "metrics": {"timings": {"queue_ms": 120, "model_load_ms": 1500, "inference_ms": 8200, "encode_ms": 400}}}],
            ),
            JobModel(
                project_id="proj-perf", kind="video.generate", state="succeeded", idempotency_key=uuid.uuid4().hex,
                events=[{"state": "succeeded", "metrics": {"timings": {"queue_ms": 200, "model_load_ms": 900, "inference_ms": 9600, "encode_ms": 600}}}],
            ),
            JobModel(
                project_id="proj-perf", kind="image.generate", state="succeeded", idempotency_key=uuid.uuid4().hex,
                events=[{"state": "succeeded", "metrics": {"queue_ms": 50, "model_load_ms": 300, "inference_ms": 1200, "encode_ms": 80}}],
            ),
        ])
        db.commit()

    timings = client.get("/api/v1/platform/metrics/timings", params={"project_id": "proj-perf"}).json()
    assert timings["jobs_with_timings"] == 3
    assert timings["overall"]["inference_ms"]["count"] == 3
    assert timings["overall"]["inference_ms"]["p95_ms"] == 9600.0
    assert set(timings["by_capability"].keys()) == {"image.generate", "video.generate"}

    # Missing required benchmark fields or invalid reviewer_kind rejected with 422
    assert client.post("/api/v1/platform/benchmarks", json={"model_ref": "cand-a"}).status_code == 422
    bad_rev = {
        "media_kind": "video", "preset_tier": "balanced", "model_ref": "cand-a", "dataset_version": "bench-v1",
        "seed": 42, "gpu_name": "RTX-Blackwell-Lab", "quant_format": "NVFP4", "peak_vram_mb": 13200,
        "total_s": 18.5, "quality_score": 88.0, "failed_attempts": 0, "reviewer_kind": "auto_bot",
    }
    assert client.post("/api/v1/platform/benchmarks", json=bad_rev).status_code == 422

    vlm_rec = {**bad_rev, "reviewer_kind": "vlm", "model_ref": "cand-alpha", "quality_score": 84.5}
    human_rec = {**bad_rev, "reviewer_kind": "human", "model_ref": "cand-beta", "quality_score": 91.2, "total_s": 21.0}
    assert client.post("/api/v1/platform/benchmarks", json=vlm_rec).status_code == 200
    assert client.post("/api/v1/platform/benchmarks", json=human_rec).status_code == 200

    ledger = client.get("/api/v1/platform/benchmarks", params={"dataset_version": "bench-v1"}).json()
    assert ledger["count"] == 2
    assert len(ledger["by_reviewer_kind"]["vlm"]) == 1 and len(ledger["by_reviewer_kind"]["human"]) == 1
    assert ledger["winner_selection_rule"] == "measured_metrics_only_never_model_name"


def test_a27_06_a27_09_quant_loader_validation_no_silent_downgrade():
    client, _ = _make_client()

    ok = client.post("/api/v1/models/validate-quant", json={
        "quant_format": "NVFP4", "backend": "comfyui", "loader": "comfy_nvfp4_loader", "gpu_arch": "sm_120_blackwell", "vram_gb": 16,
    })
    assert ok.status_code == 200 and ok.json()["valid"] is True and ok.json()["silent_downgrade"] is False

    bad_loader = client.post("/api/v1/models/validate-quant", json={
        "quant_format": "NVFP4", "backend": "comfyui", "loader": "unet_loader_gguf", "gpu_arch": "sm_120_blackwell", "vram_gb": 16,
    })
    assert bad_loader.status_code == 422
    assert bad_loader.json()["detail"]["code"] == "loader_quant_mismatch"
    assert bad_loader.json()["detail"]["silent_downgrade"] is False

    non_blackwell = client.post("/api/v1/models/validate-quant", json={
        "quant_format": "NVFP4", "backend": "comfyui", "loader": "comfy_nvfp4_loader", "gpu_arch": "sm_86", "vram_gb": 16,
    })
    assert non_blackwell.status_code == 422
    detail = non_blackwell.json()["detail"]
    assert detail["code"] == "gpu_arch_incompatible" and detail["silent_downgrade"] is False
    assert detail["safe_fallback_suggestions"] and all(s["requires_explicit_approval"] for s in detail["safe_fallback_suggestions"])

    low_vram = client.post("/api/v1/models/validate-quant", json={
        "quant_format": "NVFP4", "backend": "comfyui", "loader": "comfy_nvfp4_loader", "gpu_arch": "sm_120", "vram_gb": 8,
    })
    assert low_vram.status_code == 422 and low_vram.json()["detail"]["code"] == "insufficient_vram"


def test_x02_08_a23_05_project_egress_consent_defaults_local():
    client, Session = _make_client()
    with Session() as db:
        proj = ProjectModel(title="本地隐私片")
        db.add(proj)
        db.commit()
        pid = proj.id

    default = client.get(f"/api/v1/projects/{pid}/egress-consent").json()
    assert default["allow_external"] is False and default["mode"] == "local_only"
    assert default["approved_providers"] == [] and default["approved_asset_ids"] == []

    # Enabling external egress requires provider & non-local mode; full_media requires explicit asset IDs
    assert client.put(f"/api/v1/projects/{pid}/egress-consent", json={"allow_external": True, "mode": "text_and_keyframes"}).status_code == 422
    assert client.put(f"/api/v1/projects/{pid}/egress-consent", json={"allow_external": True, "mode": "full_media", "approved_providers": ["claude"]}).status_code == 422

    granted = client.put(
        f"/api/v1/projects/{pid}/egress-consent",
        json={"allow_external": True, "mode": "text_and_keyframes", "approved_providers": ["claude"], "reason": "导演审稿"},
    )
    assert granted.status_code == 200 and granted.json()["allow_external"] is True and granted.json()["approved_providers"] == ["claude"]

    revoked = client.put(f"/api/v1/projects/{pid}/egress-consent", json={"allow_external": False, "mode": "local_only", "reason": "切回本地"})
    assert revoked.status_code == 200 and revoked.json()["allow_external"] is False and revoked.json()["approved_providers"] == []


def test_x02_02_x02_09_provider_probe_honest_offline_and_offline_model_bundle(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(config.settings, "data_dir", str(tmp_path / "data"))
    monkeypatch.setattr(config.settings, "offline_mode", True)
    client, Session = _make_client()
    with Session() as db:
        db.add(WorkerModel(id="node-lab-a", pool="video", metrics={"cache": {"files": {"sample.safetensors": {"sha256": "a" * 64, "size_bytes": 1024}}}}))
        db.commit()

    probe = client.post("/api/v3/providers/claude/probe", json={"ttl_minutes": 30})
    assert probe.status_code == 200
    pdata = probe.json()
    assert pdata["available"] is False and pdata["status"] == "offline"
    assert pdata["weak_local_impersonation"] is False
    assert datetime.fromisoformat(pdata["expires_at"]) > datetime.fromisoformat(pdata["probed_at"])
    assert len(pdata["missing_capabilities"]) >= 5 and len(pdata["local_or_manual_alternatives"]) >= 2

    bundle = client.post("/api/v1/models/offline-bundle/plan", json={}).json()
    assert len(bundle["bundle_sha256"]) == 64 and bundle["total_models"] >= 6
    assert all(len(it["sha256"]) == 64 and it["target_relpath"] and it["trust_remote_code"] is False for it in bundle["items"])
    assert len(bundle["verification_steps"]) >= 3


def test_a16_03_a24_04_4k_source_classification_and_media_check(tmp_path: Path):
    native = quality.classify_resolution_source(3840, 2160, [3840, 4096], [2160, 2160])
    assert native["is_4k"] is True and native["resolution_source"] == "native"
    upscaled = quality.classify_resolution_source(3840, 2160, [1920], [1080])
    assert upscaled["is_4k"] is True and upscaled["resolution_source"] == "upscaled"
    mixed = quality.classify_resolution_source(2160, 3840, [2160, 1080], [3840, 1920])
    assert mixed["is_4k"] is True and mixed["resolution_source"] == "upscaled"

    ffmpeg = quality._locate_media_tool("ffmpeg")
    assert ffmpeg, "locked ffmpeg runtime must be available"
    clip = tmp_path / "qc_sample.mp4"
    proc = subprocess.run(
        [ffmpeg, "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=24:duration=2", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", str(clip)],
        capture_output=True, text=True, check=False, timeout=60,
    )
    assert proc.returncode == 0 and clip.is_file()

    qc = quality.check_film(clip, source_widths=[160], source_heights=[90])
    assert qc["decode_ok"] is True and qc["ok"] is True
    assert abs(qc["fps"] - 24.0) < 0.5 and qc["duration_s"] >= 1.8
    assert qc["has_audio"] is True and qc["black_frames"] == 0 and qc["freeze_frames"] == 0

    corrupt = tmp_path / "broken.mp4"
    corrupt.write_bytes(b"not-a-valid-video-stream")
    assert quality.check_film(corrupt)["decode_ok"] is False


def test_a30_09_to_a30_14_verify_release_script_runs_clean(tmp_path: Path):
    out_json = tmp_path / "release_manifest.json"
    proc = subprocess.run(
        [sys.executable, str(REPO_ROOT / "scripts" / "verify_release.py"), "--json-out", str(out_json)],
        capture_output=True, text=True, encoding="utf-8", errors="replace", check=False, timeout=60,
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr
    manifest = json.loads(out_json.read_text(encoding="utf-8"))
    assert manifest["ok"] is True and len(manifest["manifest_sha256"]) == 64
    assert manifest["locks"]["ok"] is True and manifest["adapters"]["ok"] is True
    assert manifest["web_fake_button_scan"]["ok"] is True
    assert manifest["route_wiring"]["ok"] is True and manifest["route_wiring"]["orphan_user_routes"] == []
    assert manifest["runtime_wiring"]["ok"] is True
    assert manifest["routes"]["count"] >= 90 and manifest["checklist"]["total_rows"] > 0

    client, _ = _make_client()
    api_res = client.get("/api/v1/platform/release-verify")
    assert api_res.status_code == 200
    body = api_res.json()
    assert body["ok"] is True and body["fake_buttons_disabled_ok"] is True and body["sensitive_log_audit"]["ok"] is True
