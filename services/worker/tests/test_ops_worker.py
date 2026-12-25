"""Worker ops tests: multi-partition vitals/IO, AMD LHM telemetry & iperf3 10GbE dual-unit parser."""
from __future__ import annotations

import hashlib
import json
from concurrent.futures import wait as wait_futures
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from adapters import gpu_discovery, net_bench
from narralume_worker import worker_entry


def test_gpu_discovery_vitals_reports_engines_disk_and_io_rates(tmp_path: Path):
    first = gpu_discovery.vitals(engines_dir=tmp_path)
    second = gpu_discovery.vitals(engines_dir=tmp_path)
    for sample in (first, second):
        assert "disk_free" in sample and sample["disk_free"] > 0
        assert "engines_disk_free" in sample and sample["engines_disk_free"] > 0
        assert "net_mbps" in sample and sample["net_mbps"] >= 0.0
        assert "disk_io_mbps" in sample and sample["disk_io_mbps"] >= 0.0


def test_amd_lhm_telemetry_extracts_temp_watts_and_honest_unavailable(monkeypatch: pytest.MonkeyPatch):
    lhm_tree = {
        "Text": "Computer",
        "Children": [
            {
                "Text": "AMD Radeon RX 6700 XT",
                "Children": [
                    {"Text": "Temperatures", "Children": [{"Text": "GPU Core", "Value": "67.5 °C"}]},
                    {"Text": "Powers", "Children": [{"Text": "GPU Package", "Value": "142.3 W"}]},
                ],
            }
        ],
    }

    def _ok_get(url, timeout=1.0, trust_env=False):
        return SimpleNamespace(raise_for_status=lambda: None, json=lambda: lhm_tree)

    monkeypatch.setattr(gpu_discovery.httpx, "get", _ok_get)
    got = gpu_discovery.query_amd_lhm_telemetry("http://127.0.0.1:8085/data.json")
    assert got == {"heat": 67.5, "watts": 142.3, "amd_telemetry": "librehardwaremonitor"}

    def _fail_get(url, timeout=1.0, trust_env=False):
        raise gpu_discovery.httpx.ConnectError("connection refused")

    monkeypatch.setattr(gpu_discovery.httpx, "get", _fail_get)
    down = gpu_discovery.query_amd_lhm_telemetry("http://127.0.0.1:8085/data.json")
    assert down == {"amd_telemetry": "unavailable"} and "heat" not in down

    # Multi-source AMD fallback: rocm-smi -> LHM -> Windows WMI -> honest None (never fake numbers)
    monkeypatch.setattr(gpu_discovery, "_query_amd_rocm_smi", lambda: {"heat": 64.2, "watts": 118.5, "gpu": 45.0, "amd_telemetry": "rocm-smi"})
    got_rocm = gpu_discovery.query_amd_telemetry("http://127.0.0.1:8085/data.json")
    assert got_rocm["heat"] == 64.2 and got_rocm["watts"] == 118.5 and got_rocm["amd_telemetry"] == "rocm-smi"

    monkeypatch.setattr(gpu_discovery, "_query_amd_rocm_smi", lambda: {})
    monkeypatch.setattr(gpu_discovery, "_query_amd_windows_wmi", lambda: {})
    honest_none = gpu_discovery.query_amd_telemetry("http://127.0.0.1:8085/data.json")
    assert honest_none == {"heat": None, "watts": None, "amd_telemetry": "unavailable"}


def test_p1_3_amd_windows_wmi_filters_engtype_3d_clamps_gpu_and_labels_acpi_honestly(monkeypatch: pytest.MonkeyPatch):
    captured_cmds: list[str] = []

    def _fake_run(args, **_kwargs):
        captured_cmds.append(str(args[-1]))
        return SimpleNamespace(returncode=0, stdout=json.dumps({"gpu": 148.4, "temp_k": 3181.5}))

    monkeypatch.setattr(gpu_discovery.platform, "system", lambda: "Windows")
    monkeypatch.setattr(gpu_discovery.shutil, "which", lambda exe: "powershell.exe" if exe == "powershell" else None)
    monkeypatch.setattr(gpu_discovery.subprocess, "run", _fake_run)
    monkeypatch.setattr(gpu_discovery, "_query_amd_rocm_smi", lambda: {})
    monkeypatch.setattr(gpu_discovery, "query_amd_lhm_telemetry", lambda _url=None: {"amd_telemetry": "unavailable"})

    wmi = gpu_discovery._query_amd_windows_wmi()
    assert captured_cmds and "engtype_3D" in captured_cmds[0]
    assert wmi["gpu"] == 100.0 and wmi["acpi_temp_c"] == 45.0 and "heat" not in wmi
    tel = gpu_discovery.query_amd_telemetry()
    assert tel["amd_telemetry"] == "windows_wmi" and tel["gpu"] == 100.0 and tel["acpi_temp_c"] == 45.0
    assert tel["heat"] is None and tel["watts"] is None


def test_p1_1_worker_background_prefetch_warms_diskcache_without_blocking(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("NARRALUME_ENGINES_DIR", str(tmp_path / "engines"))
    payloads = {"pf-1": b"PREFETCH-VIDEO-BYTES-1", "pf-2": b"PREFETCH-VIDEO-BYTES-2"}
    calls: list[str] = []

    def _handler(req: httpx.Request) -> httpx.Response:
        calls.append(req.url.path)
        aid = req.url.path.split("/assets/", 1)[1].split("/", 1)[0]
        body = payloads[aid]
        return httpx.Response(200, content=body, headers={"content-type": "video/mp4", "x-asset-sha256": hashlib.sha256(body).hexdigest()})

    agent = worker_entry.NarralumeWorkerAgent("http://127.0.0.1:1", "w-pf", "code")
    agent.http = httpx.Client(base_url="http://127.0.0.1:1", transport=httpx.MockTransport(_handler))
    try:
        futs = agent.schedule_prefetch(["pf-1", "pf-2"], concurrency=2)
        assert len(futs) == 2
        wait_futures(futs, timeout=5)
        assert all(f.result() is True for f in futs)
        assert len(calls) == 2 and set(agent._cached_asset_ids()) == {"pf-1", "pf-2"}

        # Already cached -> skipped cleanly with zero extra HTTP fetches
        assert agent.schedule_prefetch(["pf-1", "pf-2"], concurrency=2) == []
        work_dir = tmp_path / "job"
        work_dir.mkdir()
        files = agent._download_inputs(["/api/v1/assets/pf-1/content"], work_dir)
        assert files[0].read_bytes() == payloads["pf-1"] and len(calls) == 2

        # Heartbeat response prefetch_asset_ids triggers background consumer automatically
        payloads["pf-3"] = b"PREFETCH-VIDEO-BYTES-3"
        monkeypatch.setattr(agent, "_post", lambda _p, _pl: {"prefetch_asset_ids": ["pf-3"], "prefetch": {"concurrency": 2}})
        agent.heartbeat()
        agent._prefetch_pool.shutdown(wait=True)
        assert "pf-3" in agent._cached_asset_ids() and len(calls) == 3
    finally:
        agent._prefetch_pool.shutdown(wait=False, cancel_futures=True)
        agent.http.close()


def test_net_bench_parses_iperf3_bidir_json_and_distinguishes_gbps_vs_gbs():
    sample = {
        "end": {
            "sum_sent": {"bits_per_second": 10_000_000_000.0, "retransmits": 0},
            "sum_received": {"bits_per_second": 9_600_000_000.0},
            "streams": [{"sender": {"mean_rtt": 250}}],
        }
    }
    parsed = net_bench.parse_iperf3_json(sample, link_nominal_gbps=10.0)
    assert parsed["send_mbps"] == 10000.0
    assert parsed["send_MBps"] == 1250.0
    assert parsed["recv_mbps"] == 9600.0
    assert parsed["recv_MBps"] == 1200.0
    assert parsed["rtt_ms"] == 0.25
    assert parsed["theoretical_max_MBps"] == 1250.0
    assert "1250 MB/s" in parsed["unit_note"]

    with pytest.raises(net_bench.NetBenchError):
        net_bench.parse_iperf3_json({"error": "unable to connect"})
