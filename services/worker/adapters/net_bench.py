"""10GbE LAN bidirectional throughput & latency benchmark adapter wrapping official iperf3 -J (A22-02)."""
from __future__ import annotations

import json
import os
import shutil
import socket
import subprocess
import sys
from pathlib import Path
from typing import Any

UNIT_NOTE = "10 Gbps 理论上限约 1250 MB/s，非 10 GB/s（1 byte = 8 bits）"


class NetBenchError(RuntimeError):
    pass


def find_iperf3_binary() -> str | None:
    """Locate bundled or PATH-installed official iperf3 executable."""
    exe_name = "iperf3.exe" if os.name == "nt" else "iperf3"
    if found := shutil.which("iperf3"):
        return found
    roots = [Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[3])), Path(__file__).resolve().parents[3]]
    for root in roots:
        for cand in (root / "iperf3" / exe_name, root / "runtime" / "iperf3" / exe_name):
            if cand.is_file():
                return str(cand)
        runtime_dir = root / "runtime" / "iperf3"
        if runtime_dir.is_dir():
            hit = next(runtime_dir.rglob(exe_name), None)
            if hit:
                return str(hit)
    return None


def parse_iperf3_json(raw: dict[str, Any], *, link_nominal_gbps: float = 10.0) -> dict[str, Any]:
    """Parse native `iperf3 -J` JSON output and report explicit Mbps vs MB/s dual units."""
    if raw.get("error"):
        raise NetBenchError(f"iperf3 测速失败：{raw['error']}")
    end = raw.get("end") or {}
    sent = end.get("sum_sent") or end.get("sum_sent_bidir_reverse") or {}
    recv = end.get("sum_received") or end.get("sum_received_bidir_reverse") or {}
    send_bps = float(sent.get("bits_per_second") or 0.0)
    recv_bps = float(recv.get("bits_per_second") or 0.0)

    rtts_us: list[float] = []
    for stream in end.get("streams") or []:
        sender = stream.get("sender") or {}
        if sender.get("mean_rtt") is not None:
            rtts_us.append(float(sender["mean_rtt"]))
    rtt_ms = round((sum(rtts_us) / len(rtts_us)) / 1000.0, 3) if rtts_us else None

    return {
        "tool": "iperf3",
        "send_mbps": round(send_bps / 1_000_000.0, 2),
        "send_MBps": round(send_bps / 8_000_000.0, 2),
        "recv_mbps": round(recv_bps / 1_000_000.0, 2),
        "recv_MBps": round(recv_bps / 8_000_000.0, 2),
        "rtt_ms": rtt_ms,
        "retransmits": int(sent.get("retransmits") or 0),
        "link_nominal_gbps": float(link_nominal_gbps),
        "theoretical_max_MBps": round(float(link_nominal_gbps) * 125.0, 2),
        "unit_note": UNIT_NOTE,
    }


def run_iperf3_bench(
    host: str,
    *,
    port: int = 5201,
    seconds: int = 5,
    bidir: bool = True,
    link_nominal_gbps: float = 10.0,
    iperf3_bin: str | None = None,
) -> dict[str, Any]:
    """Execute official `iperf3 -c <host> --bidir -J` and return normalized dual-unit telemetry."""
    exe = iperf3_bin or find_iperf3_binary()
    if not exe:
        raise NetBenchError("未找到 iperf3 可执行文件，请先运行 scripts/fetch_runtime.py --only iperf3")
    cmd = [exe, "-c", host, "-p", str(port), "-t", str(max(1, int(seconds))), "-J"]
    if bidir:
        cmd.append("--bidir")
    done = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=max(20, int(seconds) + 20),
        check=False,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if not done.stdout.strip():
        raise NetBenchError((done.stderr or "iperf3 无输出").strip()[:400])
    try:
        payload = json.loads(done.stdout)
    except json.JSONDecodeError as exc:
        raise NetBenchError(f"iperf3 JSON 输出解析失败：{exc}") from exc
    return parse_iperf3_json(payload, link_nominal_gbps=link_nominal_gbps)


def run_loopback_bench(*, seconds: int = 2, link_nominal_gbps: float = 10.0, iperf3_bin: str | None = None) -> dict[str, Any]:
    """Run a self-contained localhost iperf3 bidirectional benchmark."""
    exe = iperf3_bin or find_iperf3_binary()
    if not exe:
        raise NetBenchError("未找到 iperf3 可执行文件")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    srv = subprocess.Popen(
        [exe, "-s", "-1", "-B", "127.0.0.1", "-p", str(port)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    try:
        return run_iperf3_bench("127.0.0.1", port=port, seconds=seconds, bidir=True, link_nominal_gbps=link_nominal_gbps, iperf3_bin=exe)
    finally:
        srv.terminate()
        try:
            srv.wait(timeout=5)
        except subprocess.TimeoutExpired:
            srv.kill()
