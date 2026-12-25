"""Worker tests for F13 model hashes & trust, WangP preflight/fps, cache eviction, custom nodes, and offline mode."""
from __future__ import annotations

import asyncio
import hashlib
import json
import pickle
import threading
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
from adapters import comfy_cli_bridge as comfy
from adapters import local_engine, model_cache, model_trust
from adapters.gpu_discovery import classify_gpu_pool, config_path
from adapters.wangp.bridge import WanGP, settings_for
from narralume_worker import worker_entry
from safetensors.numpy import save_file as save_safetensors

NAMES = json.loads(config_path("tests.json").read_text(encoding="utf-8"))["names"]


def test_comfy_digests_removed_and_resolved_model_hashes_uses_assets_api(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    assert not hasattr(comfy, "digests"), "自研 digests() 必须彻底删除"
    cfg = json.loads(config_path("generation_workflows.json").read_text(encoding="utf-8"))
    assert "--enable-asset-hashing" in cfg["engines"]["comfyui"]["serve"]

    monkeypatch.setattr(
        comfy,
        "model_files",
        lambda url, wf: [
            {"folder": "checkpoints", "filename": "ok.safetensors", "installed_as": "ok.safetensors"},
            {"folder": "loras", "filename": "dup.safetensors", "installed_as": "dup.safetensors"},
            {"folder": "vae", "filename": "new.safetensors", "installed_as": "new.safetensors"},
        ],
    )

    def fake_get(url: str, params: dict | None = None, **_kw):
        name = (params or {}).get("name_contains", "")
        if name == "ok.safetensors":
            data = {"assets": [{"loader_path": "ok.safetensors", "name": "ok.safetensors", "hash": "blake3:" + "a" * 64}]}
        elif name == "dup.safetensors":
            data = {"assets": [{"loader_path": "dup.safetensors", "hash": "blake3:" + "1" * 64}, {"loader_path": "dup.safetensors", "hash": "blake3:" + "2" * 64}]}
        else:
            data = {"assets": [{"loader_path": "new.safetensors", "hash": ""}]}
        return SimpleNamespace(raise_for_status=lambda: None, json=lambda: data)

    monkeypatch.setattr(model_trust.httpx, "get", fake_get)
    hashes = comfy.resolved_model_hashes("http://127.0.0.1:8188", tmp_path / "workflow.json")
    assert hashes == {"ok.safetensors": "blake3:" + "a" * 64, "dup.safetensors": "ambiguous", "new.safetensors": "pending_scan"}


def test_model_trust_blocks_bad_sha_corrupted_safetensors_and_malicious_pickle(tmp_path: Path):
    good = tmp_path / "good.safetensors"
    save_safetensors({"w": np.array([1.0], dtype=np.float32)}, str(good), metadata={"format": "pt"})
    sha = hashlib.sha256(good.read_bytes()).hexdigest()
    assert model_trust.verify_model_trust(good, expected_sha256=sha, allowed_roots=[tmp_path])["trusted"] is True

    with pytest.raises(model_trust.ModelTrustError, match="SHA-256"):
        model_trust.verify_model_trust(good, expected_sha256="0" * 64, allowed_roots=[tmp_path])

    corrupt = tmp_path / "corrupt.safetensors"
    corrupt.write_bytes(b"not-a-valid-safetensors-header")
    with pytest.raises(model_trust.ModelTrustError, match="safetensors"):
        model_trust.verify_model_trust(corrupt, allowed_roots=[tmp_path])

    class _Exploit:
        def __reduce__(self):
            import os

            return (os.system, ("echo pwned",))

    evil = tmp_path / "evil.pkl"
    evil.write_bytes(pickle.dumps(_Exploit()))
    with pytest.raises(model_trust.ModelTrustError, match="安全扫描拦截"):
        model_trust.verify_model_trust(evil, allowed_roots=[tmp_path])

    outside = tmp_path.parent / "outside_test_model.safetensors"
    save_safetensors({"w": np.array([1.0], dtype=np.float32)}, str(outside))
    try:
        with pytest.raises(model_trust.ModelTrustError, match="白名单"):
            model_trust.verify_model_trust(outside, allowed_roots=[tmp_path])
    finally:
        outside.unlink(missing_ok=True)


def test_fps_slots_and_wangp_preflight_validation_and_sha256(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    catalog = comfy.load_catalog(config_path("generation_workflows.json"))
    ltx = comfy.choose(catalog, "video.generate", NAMES["ltx_between"], {"image": [Path("a.png"), Path("b.png")]})
    assert ltx["slots"]["fps"] == "251.value_1" and "251.frame_rate" in ltx["also"]["251.value_1"]

    wp_entry = comfy.choose(catalog, "video.generate", NAMES["h3_wangp"], {"image": [Path("a.png")]})
    built = settings_for(wp_entry, {"prompt": "海浪", "duration_s": 5, "width": 848, "height": 480, "fps": 30}, {"image": [Path("a.png")]})
    assert built["force_fps"] == 30

    # Mock MCP client returning valid=False from wangp_validate -> blocks before wangp_generate
    called: list[str] = []

    class FakeClient:
        def __init__(self, *_a, **_k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_a):
            return None

        async def call_tool(self, name: str, arguments: dict):
            called.append(name)
            if name == "wangp_validate":
                return SimpleNamespace(is_error=False, structured_content={"valid": False, "errors": ["resolution 4096x2160 exceeds limit"]})
            raise AssertionError("wangp_generate must not run after preflight failure")

    monkeypatch.setattr("adapters.wangp.bridge.Client", FakeClient)
    wp = WanGP("wangp", catalog["engines"]["wangp"])
    msg = asyncio.run(wp._make(built, tmp_path, "req-1", lambda *_: None, threading.Event()))
    assert called == ["wangp_validate"] and "预检拦截" in msg


def test_custom_nodes_quarantine_extra_model_paths_and_offline_mode(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    comfy_root = tmp_path / "ComfyUI"
    (comfy_root / "custom_nodes" / "ComfyUI-GGUF").mkdir(parents=True)
    (comfy_root / "custom_nodes" / "UnapprovedEvilNode").mkdir(parents=True)
    lock_file = tmp_path / "custom_nodes_lock.json"
    lock_file.write_text(json.dumps({"nodes": {"ComfyUI-GGUF": {"enabled": True}}}), encoding="utf-8")

    res = local_engine.verify_custom_nodes(comfy_root, lock_file)
    assert res["approved"] == ["ComfyUI-GGUF"]
    assert [q["name"] for q in res["quarantined"]] == ["UnapprovedEvilNode"]
    assert (comfy_root / "custom_nodes_quarantine" / "UnapprovedEvilNode").is_dir()

    relocated = tmp_path / "D_Models"
    relocated.mkdir()
    yaml_file = model_trust.sync_extra_model_paths([relocated], tmp_path / "extra_model_paths.yaml")
    text = yaml_file.read_text(encoding="utf-8")
    assert "base_path:" in text and "loras: loras" in text

    monkeypatch.setenv("NARRALUME_OFFLINE_MODE", "1")
    env = model_trust.offline_env({})
    assert env["HF_HUB_OFFLINE"] == "1" and env["UV_OFFLINE"] == "1"
    with pytest.raises(comfy.ComfyCliError, match="offline_mode_enabled"):
        comfy.download_models("http://127.0.0.1:8188", [{"url": "https://huggingface.co/a/b/resolve/main/x.safetensors", "folder": "loras", "filename": "x.safetensors"}], lambda *_: None, threading.Event())


def test_lora_pool_isolation_cache_eviction_input_cache_and_xml_scrub(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    # 16GB 50xx allows lora.train & model.cache_evict; 3050 refuses lora.train
    prof_5080 = classify_gpu_pool("NVIDIA GeForce RTX 5080", 16 << 30)
    prof_3050 = classify_gpu_pool("NVIDIA GeForce RTX 3050", 8 << 30)
    assert worker_entry.is_task_permitted_on_hardware(prof_5080, "lora.train") is True
    assert worker_entry.is_task_permitted_on_hardware(prof_5080, "model.cache_evict") is True
    assert worker_entry.is_task_permitted_on_hardware(prof_3050, "lora.train") is False
    assert worker_entry.is_task_permitted_on_hardware(prof_3050, "model.cache_evict") is True

    # Safe cache eviction respects protected_models
    monkeypatch.setattr(model_cache, "scan_hf_cache", lambda *_: {"total_bytes": 0, "repos": []})
    monkeypatch.setattr(
        model_cache,
        "scan_comfy_models",
        lambda *_: {
            "total_bytes": 3 << 30,
            "items": [
                {"id": "1", "name": "active.safetensors", "folder": "checkpoints", "size": 2 << 30, "last_accessed": "2026-01-01"},
                {"id": "2", "name": "old.safetensors", "folder": "checkpoints", "size": 1 << 30, "last_accessed": "2025-01-01"},
            ],
        },
    )
    removed: list[dict] = []
    monkeypatch.setattr(comfy, "remove_models", lambda url, files, cb: removed.extend(files))
    ev = model_cache.evict_to_quota(comfy_url="http://127.0.0.1:8188", quota_gb=2.0, protected_models={"active.safetensors"}, dry_run=False)
    assert [f["filename"] for f in removed] == ["old.safetensors"] and ev["freed_bytes"] == (1 << 30)

    # Local diskcache input cache avoids redownload on second job
    monkeypatch.setenv("NARRALUME_ENGINES_DIR", str(tmp_path / "engines"))
    agent = worker_entry.NarralumeWorkerAgent("http://127.0.0.1:1", "w-test", "code")
    fetches = 0

    def fake_get(ref: str):
        nonlocal fetches
        fetches += 1
        data = b"frame-bytes"
        return SimpleNamespace(raise_for_status=lambda: None, content=data, headers={"content-type": "image/png", "x-asset-sha256": hashlib.sha256(data).hexdigest()})

    monkeypatch.setattr(agent.http, "get", fake_get)
    w1, w2 = tmp_path / "j1", tmp_path / "j2"
    w1.mkdir()
    w2.mkdir()
    assert agent._download_inputs(["/api/v1/assets/a1/content"], w1)[0].read_bytes() == b"frame-bytes"
    assert agent._download_inputs(["/api/v1/assets/a1/content"], w2)[0].read_bytes() == b"frame-bytes"
    assert fetches == 1

    # Service XML plaintext pairing code scrub
    xml = tmp_path / "narralume-gpu.xml"
    xml.write_text('<service><env name="NARRALUME_PAIRING_CODE" value="ABC-123" /></service>', encoding="utf-8")
    assert worker_entry._scrub_service_xml_pairing_code(xml) is True
    assert "ABC-123" not in xml.read_text(encoding="utf-8") and "PAIRED_IN_KEYRING" in xml.read_text(encoding="utf-8")
