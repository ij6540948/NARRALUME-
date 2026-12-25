"""Cluster topology/mDNS (A22-01), heterogeneous routing (A22-10), iperf3 10GbE bench (A22-02) & thermal hysteresis (A22-14)."""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest
from adapters.route_admission import allowed_pools_for_task
from fastapi import FastAPI
from fastapi.testclient import TestClient
from narralume_controller import config, helpers, storage_gc
from narralume_controller.routers import v3_cluster_cognition


def test_a22_01_topology_unique_ids_health_and_mdns_advertisement(monkeypatch: pytest.MonkeyPatch):
    registered = []

    class _StubZeroconf:
        def register_service(self, info):
            registered.append(info)

        def unregister_service(self, info):
            registered.append(("unreg", info))

        def close(self):
            registered.append("closed")

    monkeypatch.setattr(helpers, "Zeroconf", _StubZeroconf)
    try:
        meta = helpers.start_mdns_advertiser(8000, "1.3.0", host_ip="127.0.0.1")
        assert meta["service_type"] == "_narralume._tcp.local."
        assert meta["port"] == 8000
        assert "pairing_code" not in meta["properties"]
        assert "token" not in meta["properties"]
        assert len(registered) == 1
    finally:
        helpers.stop_mdns_advertiser()
    assert "closed" in registered


def test_a22_10_heterogeneous_routing_across_five_capability_families():
    assert allowed_pools_for_task("video.generate") == ["video"]
    assert "aux_cuda" in allowed_pools_for_task("image.generate")
    assert "aux_cuda" in allowed_pools_for_task("audio.tts")
    assert "video" not in allowed_pools_for_task("audio.tts")
    assert "cpu" in allowed_pools_for_task("quality.technical")
    assert "cpu" in allowed_pools_for_task("render.final")
    assert "video" not in allowed_pools_for_task("render.final")


def test_a22_02_iperf3_loopback_bidir_json_and_gbps_vs_gbs_conversion(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(config.settings, "data_dir", str(tmp_path / "data"))
    app = FastAPI()
    app.include_router(v3_cluster_cognition.router)
    client = TestClient(app)

    sample_iperf3 = {
        "end": {
            "sum_sent": {"bits_per_second": 9_400_000_000.0, "retransmits": 2},
            "sum_received": {"bits_per_second": 9_200_000_000.0},
            "streams": [{"sender": {"mean_rtt": 380}}],
        }
    }
    resp = client.post("/api/v3/cluster/network-bench", json={"target_host": "127.0.0.1", "link_nominal_gbps": 10.0, "iperf3_json": sample_iperf3})
    assert resp.status_code == 200
    body = resp.json()
    assert body["send_mbps"] == 9400.0
    assert body["send_MBps"] == 1175.0
    assert body["recv_MBps"] == 1150.0
    assert body["theoretical_max_MBps"] == 1250.0
    assert body["rtt_ms"] == 0.38
    assert "1250 MB/s" in body["unit_note"]
    assert len(client.get("/api/v3/cluster/network-bench").json()["items"]) == 1


def test_a22_14_thermal_power_ram_disk_thresholds_throttle_and_recover():
    cfg = {
        "thermal_and_budget": {
            "max_gpu_temp_c": 83,
            "resume_gpu_temp_c": 75,
            "max_gpu_watts": 320,
            "max_ram_percent": 92,
            "min_disk_free_gb": 20,
        }
    }
    wid = "node-thermal-check"
    from narralume_controller import scheduling as _sched

    _sched._thermal_latched.discard(wid)

    hot = SimpleNamespace(id=wid, metrics={"heat": 85, "watts": 250, "ram": 50, "engines_disk_free": 100 << 30})
    cooling = SimpleNamespace(id=wid, metrics={"heat": 78, "watts": 200, "ram": 50, "engines_disk_free": 100 << 30})
    cool = SimpleNamespace(id=wid, metrics={"heat": 74, "watts": 200, "ram": 50, "engines_disk_free": 100 << 30})
    assert "85" in (storage_gc.thermal_throttle_reason(hot, pool_cfg=cfg) or "")
    assert "75" in (storage_gc.thermal_throttle_reason(cooling, pool_cfg=cfg) or "")
    assert storage_gc.thermal_throttle_reason(cool, pool_cfg=cfg) is None

    over_watts = SimpleNamespace(id="node-w", metrics={"heat": 60, "watts": 350, "ram": 40, "engines_disk_free": 100 << 30})
    over_ram = SimpleNamespace(id="node-r", metrics={"heat": 60, "watts": 100, "ram": 95, "engines_disk_free": 100 << 30})
    low_disk = SimpleNamespace(id="node-d", metrics={"heat": 60, "watts": 100, "ram": 40, "engines_disk_free": 5 << 30})
    assert "功耗" in (storage_gc.thermal_throttle_reason(over_watts, pool_cfg=cfg) or "")
    assert "内存" in (storage_gc.thermal_throttle_reason(over_ram, pool_cfg=cfg) or "")
    assert "磁盘" in (storage_gc.thermal_throttle_reason(low_disk, pool_cfg=cfg) or "")
