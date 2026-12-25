"""Worker ops tests: multi-partition vitals/IO, AMD LHM telemetry & iperf3 10GbE dual-unit parser."""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest
from adapters import gpu_discovery, net_bench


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
