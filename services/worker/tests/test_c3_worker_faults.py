"""Batch C3 worker-side fault-injection & AMD RX6700/RX6600 admission tests."""
from __future__ import annotations

import json
import sys
import threading
from types import SimpleNamespace

import pytest
from adapters import comfy_cli_bridge as comfy
from adapters import gpu_discovery
from narralume_worker.worker_entry import NarralumeWorkerAgent


def test_c3_worker_disk_quota_wait_does_not_consume_retry():
    """Controller 409 waiting_disk_quota must defer cleanly without emitting failed/retry_wait."""
    agent = NarralumeWorkerAgent.__new__(NarralumeWorkerAgent)
    agent.worker_id = "worker-cpu-q"
    agent.http = SimpleNamespace(
        post=lambda _path, json=None: SimpleNamespace(
            is_error=True,
            status_code=409,
            text="waiting_disk_quota",
            json=lambda: {
                "detail": {
                    "code": "waiting_disk_quota",
                    "message": "磁盘剩余空间不足",
                    "consume_retry": False,
                },
            },
        ),
    )
    out = agent.run_job("job-quota-1", threading.Event())
    assert out["deferred"] is True
    assert out["state"] == "WAITING_DISK_QUOTA"
    assert out["consume_retry"] is False


def test_c3_worker_oom_explicit_classification_and_vram_release(monkeypatch: pytest.MonkeyPatch):
    """Worker OOM must classify as hardware_vram_exceeded, call release_memory, and never silently degrade."""
    released: list[str] = []
    emitted: list[dict] = []
    names = json.loads(gpu_discovery.config_path("tests.json").read_text(encoding="utf-8"))["names"]
    monkeypatch.setattr(comfy, "release_memory", released.append)
    monkeypatch.setattr(comfy, "choose", lambda *_a, **_k: {"model": names["h3"], "template": "video_minimax_h3_i2v"})
    monkeypatch.setattr(
        comfy,
        "run_template",
        lambda *_a, **_k: (_ for _ in ()).throw(RuntimeError("CUDA out of memory while sampling")),
    )

    agent = NarralumeWorkerAgent.__new__(NarralumeWorkerAgent)
    agent.worker_id = "worker-video-oom"
    agent.controller_url = "http://127.0.0.1:8000"
    agent.hardware = gpu_discovery.classify_gpu_pool("NVIDIA GeForce RTX 5080", 16 * (1024**3))
    agent.catalog = json.loads(gpu_discovery.config_path("generation_workflows.json").read_text(encoding="utf-8"))
    agent.tools = {}
    agent.flows = {("video.generate", "default")}
    agent.second = None
    agent.resting = None
    agent._resident_key = ("comfyui", "video_minimax_h3_i2v")
    agent._ready_now = lambda: {"video_minimax_h3_i2v"}
    agent._download_inputs = lambda _refs, _wd: []

    def _fake_post(path: str, payload: dict):
        if path.endswith("/lease"):
            return {
                "attempt_id": "att-1",
                "fence": 1,
                "job_snapshot": {
                    "kind": "video.generate",
                    "project_id": "p1",
                    "params": {"prompt": "test", "width": 1280, "height": 720},
                    "model_ids": ["default"],
                },
                "download_refs": [],
            }
        emitted.append(payload)
        return {"ack": True}

    agent._post = _fake_post
    with pytest.raises(RuntimeError, match="hardware_vram_exceeded"):
        agent.run_job("job-oom-1", threading.Event())
    assert len(released) == 1
    assert agent._resident_key is None
    assert any(
        e.get("state") == "failed" and "[hardware_vram_exceeded]" in str(e.get("log_delta", ""))
        for e in emitted
    )


def test_c3_worker_amd_rx6700_and_rx6600_default_off_gate(monkeypatch: pytest.MonkeyPatch):
    """RX 6700 (10GB) and RX 6600 (8GB) must stay opt-in disabled by default unless env + probe pass."""
    monkeypatch.delenv("NARRALUME_ENABLE_AMD_NODE", raising=False)
    monkeypatch.delenv("NARRALUME_ENABLE_AMD_RX6600", raising=False)

    def _no_nvml():
        raise RuntimeError("no nvidia gpu on amd test host")

    monkeypatch.setitem(sys.modules, "pynvml", SimpleNamespace(nvmlInit=_no_nvml))
    monkeypatch.setattr(
        gpu_discovery,
        "_vulkan_cards",
        lambda: [{"index": 0, "name": "AMD Radeon RX 6600", "vram_bytes": 8 * (1024**3)}],
    )
    monkeypatch.setattr(
        gpu_discovery,
        "probe_amd_backend",
        lambda _cards=None: {
            "vulkan_detected": True,
            "backend_verified": False,
            "vulkan_devices": ["AMD Radeon RX 6600"],
            "probe_source": "llama_vulkan",
        },
    )

    prof_6600 = gpu_discovery.probe_local_hardware()
    assert prof_6600["pool"] == "aux_amd"
    assert prof_6600["amd_tier"] == "rx6600_8gb"
    assert prof_6600["light_tasks_only"] is True
    assert prof_6600["amd_opt_in_enabled"] is False
    assert prof_6600["amd_admitted"] is False
    assert prof_6600["amd_probe"]["backend_verified"] is False

    monkeypatch.setattr(
        gpu_discovery,
        "_vulkan_cards",
        lambda: [{"index": 0, "name": "AMD Radeon RX 6700", "vram_bytes": 10 * (1024**3)}],
    )
    prof_6700 = gpu_discovery.probe_local_hardware()
    assert prof_6700["pool"] == "aux_amd"
    assert prof_6700["amd_tier"] == "rx6700_10gb"
    assert prof_6700["light_tasks_only"] is False
    assert prof_6700["amd_opt_in_enabled"] is False
    assert prof_6700["amd_admitted"] is False
