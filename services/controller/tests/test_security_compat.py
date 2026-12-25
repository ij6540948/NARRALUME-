"""Security, secret redaction (A26-08/17), compatibility matrix (A26-12), model trust (A26-14/A27-01/03/04) & release bundle rollback (A26-15)."""
from __future__ import annotations

import hashlib
import logging
import os
import pickle
from pathlib import Path
from types import SimpleNamespace

import pytest
from adapters.route_admission import (
    audit_custom_nodes,
    check_compatibility,
    load_model_manifest,
    verify_model_trust,
)
from narralume_controller import config, helpers, release_bundle
from narralume_controller import db as dbm
from narralume_controller.models import ProjectModel, WorkflowDefModel
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool


def _mem_session():
    eng = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    dbm.Base.metadata.create_all(eng)
    return sessionmaker(bind=eng, autoflush=False, autocommit=False, expire_on_commit=False)


class _ExploitPayload:
    def __reduce__(self):
        return (os.system, ("echo blocked",))


def test_a26_08_secrets_never_leak_to_logs_or_exports():
    filt = helpers.RedactSecretsFilter()
    rec = logging.LogRecord("test", logging.INFO, __file__, 1, "Authorization: Bearer nrlm_supersecret12345 password=hunter2", (), None)
    assert filt.filter(rec) is True
    assert "supersecret12345" not in rec.msg and "hunter2" not in rec.msg and "***REDACTED***" in rec.msg

    exported = helpers.strip_secrets({
        "name": "wf",
        "credentials": {"httpHeaderAuth": {"value": "nrlm_topsecret999"}},
        "nodes": [{"name": "step", "api_key": "sk-12345", "note": "Bearer abcdef123456"}],
    })
    dumped = str(exported)
    assert "topsecret999" not in dumped and "sk-12345" not in dumped and "abcdef123456" not in dumped


def test_a26_17_offline_mode_blocks_outbound_network_and_telemetry(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(config.settings, "data_dir", str(tmp_path / "data"))
    monkeypatch.setattr(config.settings, "offline_mode", True)
    overrides = config.settings.offline_env_overrides()
    assert overrides == {
        "HF_HUB_OFFLINE": "1",
        "TRANSFORMERS_OFFLINE": "1",
        "UV_OFFLINE": "1",
        "DO_NOT_TRACK": "1",
        "NARRALUME_OFFLINE_MODE": "1",
    }
    config.settings.assert_outbound_allowed("http://localhost:8011/rest/login")
    with pytest.raises(Exception) as exc:
        config.settings.assert_outbound_allowed("https://api.github.com/repos/foo/bar")
    assert getattr(exc.value, "status_code", None) == 503


def test_a26_12_incompatible_worker_schema_or_quant_never_gets_leased():
    good_worker = SimpleNamespace(
        version="1.4.0",
        vram_bytes=16 * 1024**3,
        capability_manifest={"schema_version": "1.0.0", "acceleration": {"arch": "sm_120_blackwell"}, "engine_versions": {"comfyui": "0.49.0"}},
    )
    nvfp4_job = SimpleNamespace(kind="video.generate", params={"quant": "NVFP4"})
    assert check_compatibility(good_worker, nvfp4_job)[0] is True

    old_worker = SimpleNamespace(version="1.1.0", vram_bytes=16 * 1024**3, capability_manifest={"schema_version": "1.0.0"})
    ok, reason = check_compatibility(old_worker, nvfp4_job)
    assert ok is False and "兼容区间" in reason

    bad_schema = SimpleNamespace(version="1.4.0", vram_bytes=16 * 1024**3, capability_manifest={"schema_version": "2.5.0"})
    assert check_compatibility(bad_schema, nvfp4_job)[0] is False

    ampere_worker = SimpleNamespace(
        version="1.4.0",
        vram_bytes=16 * 1024**3,
        capability_manifest={"schema_version": "1.0.0", "acceleration": {"arch": "cuda"}},
    )
    ok_q, reason_q = check_compatibility(ampere_worker, nvfp4_job)
    assert ok_q is False and "NVFP4" in reason_q

    low_vram = SimpleNamespace(version="1.4.0", vram_bytes=8 * 1024**3, capability_manifest={"schema_version": "1.0.0", "acceleration": {"arch": "cuda_aux"}})
    assert check_compatibility(low_vram, SimpleNamespace(kind="video.generate", params={}))[0] is False


def test_a26_14_unregistered_pickle_symlink_and_bad_sha_rejected(tmp_path: Path):
    allowed = tmp_path / "models"
    outside = tmp_path / "outside"
    allowed.mkdir()
    outside.mkdir()

    safe_file = allowed / "demo.safetensors"
    safe_file.write_bytes(b"clean-safetensors-weights")
    sha = hashlib.sha256(b"clean-safetensors-weights").hexdigest()
    res = verify_model_trust(safe_file, sha, [allowed])
    assert res["ok"] is True and res["sha256"] == sha

    with pytest.raises(ValueError, match="校验值不匹配"):
        verify_model_trust(safe_file, "0" * 64, [allowed])

    escaped = outside / "escape.safetensors"
    escaped.write_bytes(b"outside")
    with pytest.raises(ValueError, match="白名单目录"):
        verify_model_trust(escaped, None, [allowed])

    unreg_pkl = allowed / "evil.pkl"
    unreg_pkl.write_bytes(pickle.dumps(_ExploitPayload()))
    with pytest.raises(ValueError, match="未登记"):
        verify_model_trust(unreg_pkl, None, [allowed])

    # Even when registered in manifest, malicious pickle payload is blocked by real ModelScan
    manifest_with_pkl = {
        "trust_policy": {"allow_trust_remote_code": False, "allowed_extensions": [".safetensors"], "block_severities": ["CRITICAL", "HIGH"]},
        "models": [{"filename": "evil.pkl", "trust_remote_code": False}],
    }
    with pytest.raises(ValueError, match="ModelScan"):
        verify_model_trust(unreg_pkl, None, [allowed], manifest=manifest_with_pkl)


def test_a27_01_model_manifest_integrity_and_backend_binding():
    manifest = load_model_manifest()
    models = manifest["models"]
    assert len(models) >= 6
    roles = {m["role"] for m in models}
    assert {"checkpoint", "text_encoder", "vae"} <= roles
    for entry in models:
        assert entry["filename"] and entry["folder"] and entry["backend"] and entry["quant"]
        assert entry["trust_remote_code"] is False


def test_a27_03_unapproved_custom_node_blocked_and_quarantined(tmp_path: Path):
    cn_dir = tmp_path / "custom_nodes"
    (cn_dir / "ComfyUI-KJNodes").mkdir(parents=True)
    (cn_dir / "Rogue-Unapproved-Node").mkdir(parents=True)
    lock_cfg = {
        "quarantine_dir_name": "custom_nodes_quarantine",
        "enforce_commit_match": False,
        "nodes": {"ComfyUI-KJNodes": {"enabled": True, "commit": "01cec8f4519e35fdbd4f3e40c8e72bcf3fe692db"}},
    }
    res = audit_custom_nodes(cn_dir, lock_cfg=lock_cfg, quarantine=True)
    assert res["ok"] is False
    assert [n["name"] for n in res["approved"]] == ["ComfyUI-KJNodes"]
    assert [n["name"] for n in res["blocked"]] == ["Rogue-Unapproved-Node"]
    assert not (cn_dir / "Rogue-Unapproved-Node").exists()
    assert (tmp_path / "custom_nodes_quarantine" / "Rogue-Unapproved-Node").is_dir()


def test_a27_04_workflow_fixtures_schema_regression_detects_drift():
    object_info = {
        "LoadImage": {"input": {"required": {"image": ["STRING"]}, "optional": {}}},
        "KSampler": {"input": {"required": {"seed": ["INT"], "steps": ["INT"]}, "optional": {"denoise": ["FLOAT"]}}},
    }
    ok_wf = {"id": "wf-ok", "graph": {"1": {"class_type": "LoadImage", "inputs": {"image": "a.png"}}, "2": {"class_type": "KSampler", "inputs": {"seed": 1, "steps": 8}}}}
    bad_wf = {"id": "wf-drift", "graph": {"1": {"class_type": "RemovedNode", "inputs": {}}, "2": {"class_type": "KSampler", "inputs": {"seed": 1, "old_port": 99}}}}
    report = release_bundle.check_workflows_regression([ok_wf, bad_wf], object_info)
    assert report["ok"] is False and report["passed"] == 1 and report["drifted"] == 1
    kinds = {i["kind"] for i in report["reports"][1]["issues"]}
    assert {"missing_node", "missing_required_input", "unknown_input_port"} <= kinds


def test_a26_15_bundle_rollback_restores_workflow_and_opens_legacy_project(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(config.settings, "data_dir", str(tmp_path / "data"))
    Session = _mem_session()
    with Session() as db:
        proj = ProjectModel(title="旧工程", settings={"duration_seconds": 30}, timeline_data={"tracks": []})
        wf = WorkflowDefModel(id="wf-main", version="1.0.0", schema_data={"nodes": ["v1"]}, digest=helpers.canonical_sha256({"nodes": ["v1"]}))
        db.add_all([proj, wf])
        db.commit()

        snap = release_bundle.snapshot_bundle(db, label="v1-baseline", app_version="1.3.0")
        wf.version = "2.0.0"
        wf.schema_data = {"nodes": ["v2-broken"]}
        wf.digest = helpers.canonical_sha256(wf.schema_data)
        db.commit()

        rb = release_bundle.rollback_bundle(db, snap["bundle_id"])
        assert rb["restored_workflows"] == 1 and rb["legacy_projects_readable"] == 1
        db.refresh(wf)
        assert wf.version == "1.0.0" and wf.schema_data == {"nodes": ["v1"]}
