"""Worker-side R2-A tests: heartbeat model_dirs sync, LoRA checkpoint step parsing, aria2c/httpx download & strict SHA-256."""
from __future__ import annotations

import threading
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
import yaml
from adapters import local_engine, model_trust
from narralume_worker import worker_entry
from safetensors.numpy import save_file as save_safetensors


def test_r2a_heartbeat_syncs_extra_model_paths_to_local_engine_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("NARRALUME_ENGINES_DIR", str(tmp_path / "engines"))
    agent = worker_entry.NarralumeWorkerAgent("http://127.0.0.1:1", "w-sync", "code")
    relocated = tmp_path / "nas_models"
    relocated.mkdir()
    monkeypatch.setattr(agent, "_post", lambda path, payload: {"temporal_token": "tok-1", "model_dirs": [str(relocated)]})
    hb = agent.heartbeat()
    assert hb["model_dirs"] == [str(relocated)]

    expected_yaml = tmp_path / "engines" / "comfyui" / "extra_model_paths.yaml"
    assert expected_yaml.is_file()
    parsed = yaml.safe_load(expected_yaml.read_text(encoding="utf-8"))
    assert parsed["narralume_models"]["base_path"] == relocated.resolve().as_posix()
    # Second call with identical dirs is a no-op
    assert agent.sync_model_dirs([str(relocated)]) is None


def test_r2a_lora_checkpoint_step_parsing():
    assert worker_entry._parse_checkpoint_step("linshuang_000500.safetensors", 1) == 500
    assert worker_entry._parse_checkpoint_step("char_step_1200.safetensors", 2) == 1200
    assert worker_entry._parse_checkpoint_step("final_weights.safetensors", 3) == 3


def test_r2a_local_engine_download_uses_aria2c_or_httpx_fallback(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("NARRALUME_ENGINES_DIR", str(tmp_path / "engines"))
    monkeypatch.delenv("NARRALUME_OFFLINE_MODE", raising=False)
    monkeypatch.delenv("HF_HUB_OFFLINE", raising=False)
    eng = local_engine.LocalEngine("comfyui", {"name": "ComfyUI", "port": 8188, "source": {"revision": "1"}, "python": "python.exe", "serve": []})
    monkeypatch.setattr(local_engine.httpx, "head", lambda *a, **k: SimpleNamespace(headers={"content-length": "12", "accept-ranges": "bytes"}))

    # Branch 1: aria2c present
    calls: list[list[str]] = []

    class _FakeProc:
        returncode = 0
        pid = 99999
        stderr = None

        def poll(self):
            return 0

    def _fake_popen(cmd, **_kw):
        calls.append(list(cmd))
        dest = Path(cmd[cmd.index("-d") + 1]) / cmd[cmd.index("-o") + 1]
        dest.write_bytes(b"hello-aria2!")
        return _FakeProc()

    monkeypatch.setattr(local_engine.LocalEngine, "_locate_aria2c", staticmethod(lambda: "aria2c"))
    monkeypatch.setattr(local_engine.subprocess, "Popen", _fake_popen)
    dst1 = tmp_path / "dl1.bin"
    eng._download("https://example.invalid/a.bin", dst1, lambda *_: None, threading.Event())
    assert calls and calls[0][0] == "aria2c" and dst1.read_bytes() == b"hello-aria2!"

    # Branch 2: aria2c absent -> httpx streaming fallback
    monkeypatch.setattr(local_engine.LocalEngine, "_locate_aria2c", staticmethod(lambda: None))

    class _FakeStream:
        status_code = 200

        def __enter__(self):
            return self

        def __exit__(self, *_a):
            return None

        def raise_for_status(self):
            return None

        def iter_bytes(self, chunk_size=1024):
            yield b"hello-"
            yield b"httpx!"

    monkeypatch.setattr(local_engine.httpx, "stream", lambda *a, **k: _FakeStream())
    dst2 = tmp_path / "dl2.bin"
    eng._download("https://example.invalid/b.bin", dst2, lambda *_: None, threading.Event())
    assert dst2.read_bytes() == b"hello-httpx!"


def test_r2a_model_trust_strict_rejects_empty_sha256(tmp_path: Path):
    good = tmp_path / "weights.safetensors"
    save_safetensors({"w": np.array([1.0], dtype=np.float32)}, str(good))
    with pytest.raises(model_trust.ModelTrustError, match="strict"):
        model_trust.verify_model_trust(good, expected_sha256="", allowed_roots=[tmp_path], strict=True)
