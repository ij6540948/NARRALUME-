"""Standalone Windows/Linux Entrypoint for NarralumeWorker.exe.

Automatically detects 6x16GB RTX 50-series vs RTX 3050 8GB via NVML, enforces hard task
isolation (50xx refuses ASR/OCR/audio/proxy; 3050 strictly refuses ALL video generation),
registers with Master Controller, sends heartbeats, and claims leases honestly.
"""
from __future__ import annotations

import argparse
import fnmatch
import json
import os
import time
from typing import Any

import httpx

from adapters.engine_bridge import build_blackwell_comfyui_workflow, probe_loopback_comfyui
from adapters.gpu_discovery import probe_local_hardware


def is_task_permitted_on_hardware(hardware: dict[str, Any], task_kind: str) -> bool:
    for pat in hardware.get("deny_tasks", []):
        if fnmatch.fnmatchcase(task_kind, pat):
            return False
    return any(fnmatch.fnmatchcase(task_kind, pat) for pat in hardware.get("allow_tasks", []))


class NarralumeWorkerAgent:
    def __init__(self, controller_url: str, worker_id: str | None = None, pairing_code: str | None = None) -> None:
        self.controller_url = controller_url.rstrip("/")
        self.hardware = probe_local_hardware()
        self.worker_id = worker_id or f"worker-{self.hardware['pool']}-{self.hardware['hostname']}"
        self.pairing_code = pairing_code or os.getenv("NARRALUME_PAIRING_CODE", "NARRALUME-LOCAL-PAIR")
        self.worker_token: str | None = None

    def pair_and_register(self, client: httpx.Client) -> dict[str, Any]:
        pr = client.post(
            f"{self.controller_url}/api/v1/pairing/redeem",
            json={"pairing_code": self.pairing_code, "worker_public_id": self.worker_id, "nonce": str(int(time.time()))},
        )
        if pr.status_code == 200:
            self.worker_token = pr.json().get("worker_token")
        reg = client.post(
            f"{self.controller_url}/api/v1/workers/register",
            json={
                "worker_id": self.worker_id,
                "version": "1.0.0",
                "capability_manifest": {
                    "pool": self.hardware["pool"],
                    "allow_tasks": self.hardware["allow_tasks"],
                    "deny_tasks": self.hardware["deny_tasks"],
                    "acceleration": self.hardware["acceleration"],
                },
                "hardware": self.hardware,
            },
        )
        reg.raise_for_status()
        return reg.json()

    def poll_once(self, client: httpx.Client) -> dict[str, Any] | None:
        client.post(
            f"{self.controller_url}/api/v1/workers/{self.worker_id}/heartbeat",
            json={"version": "1.0.0", "metrics": {"ram_free_bytes": self.hardware["ram_free_bytes"]}, "available_models": []},
        )
        r = client.post(f"{self.controller_url}/api/v1/workers/{self.worker_id}/lease", json={})
        if r.status_code != 200 or r.json() is None:
            return None
        lease = r.json()
        job = lease.get("job_snapshot", {})
        kind = job.get("kind", "")
        if not is_task_permitted_on_hardware(self.hardware, kind):
            raise PermissionError(f"Hardware pool `{self.hardware['pool']}` strictly refuses task `{kind}`")
        if self.hardware["pool"] == "video":
            comfy = probe_loopback_comfyui()
            if not comfy["reachable"]:
                client.post(
                    f"{self.controller_url}/api/v1/workers/{self.worker_id}/jobs/{lease['job_id']}/events",
                    json={
                        "attempt_id": lease["attempt_id"],
                        "fence": lease["fence"],
                        "seq": 1,
                        "state": "retry_wait",
                        "progress": None,
                        "log_delta": f"ComfyUI loopback ({comfy['url']}) 未启动，等待本地推理引擎上线",
                    },
                )
                return {"lease": lease, "engine_status": comfy}
            wf = build_blackwell_comfyui_workflow(prompt=str(job.get("params", {}).get("prompt", "")))
            return {"lease": lease, "workflow": wf, "engine_status": comfy}
        return {"lease": lease, "pool": self.hardware["pool"]}


def main() -> None:
    try:
        import velopack  # type: ignore

        velopack.App().run()
    except Exception:
        pass

    ap = argparse.ArgumentParser(description="NARRALUME Lightweight GPU/Aux Worker")
    ap.add_argument("--controller-url", default=os.getenv("NARRALUME_CONTROLLER_URL", "http://127.0.0.1:8000"))
    ap.add_argument("--worker-id", default=None)
    ap.add_argument("--temporal-address", default=os.getenv("TEMPORAL_ADDRESS", ""))
    ap.add_argument("--probe-only", action="store_true", help="Print detected GPU/pool profile and exit")
    ap.add_argument("--interval", type=float, default=5.0)
    args = ap.parse_args()

    hw = probe_local_hardware()
    print(json.dumps({"narralume_worker_hardware": hw}, ensure_ascii=False, indent=2))
    if args.probe_only:
        return

    if args.temporal_address:
        import asyncio
        from adapters.temporal_worker import run_temporal_worker

        print(f"[WORKER] Connecting to Temporal @ {args.temporal_address} on queue {hw['task_queue']}")
        asyncio.run(run_temporal_worker(args.temporal_address))
        return

    agent = NarralumeWorkerAgent(args.controller_url, worker_id=args.worker_id)
    with httpx.Client(timeout=15.0) as client:
        reg = agent.pair_and_register(client)
        print(f"[WORKER] Registered {agent.worker_id} -> {reg}")
        while True:
            try:
                agent.poll_once(client)
            except KeyboardInterrupt:
                break
            except Exception as exc:
                print(f"[WORKER] Poll warning: {exc}")
            time.sleep(args.interval)


if __name__ == "__main__":
    main()
