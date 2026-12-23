"""真线检查：真 Temporal 服务端 + 真主控进程 + 真执行机进程 + 真 FFmpeg，不用替身。

环境变量 TEMPORAL_SERVER_EXE 指向官方 temporal-server（安装包里装的就是它）。
"""
from __future__ import annotations

import hashlib
import os
import socket
import subprocess
import time
from pathlib import Path

import httpx
import pytest

ROOT = Path(__file__).resolve().parents[2]
BIN = "Scripts" if os.name == "nt" else "bin"
HOST = "http://127.0.0.1:18101"


def _wait(check, seconds: float, what: str):
    end = time.time() + seconds
    while time.time() < end:
        try:
            value = check()
            if value:
                return value
        except httpx.HTTPError:
            pass
        time.sleep(0.5)
    raise AssertionError(f"{seconds} 秒内没有等到：{what}")


class Line:
    def __init__(self, tmp: Path) -> None:
        self.tmp, self.procs = tmp, {}
        self.env = {**os.environ, "PYTHONUTF8": "1", "NARRALUME_DATA_DIR": str(tmp / "data"), "TEMPORAL_SQLITE_FILE": (tmp / "temporal.db").as_posix(), "NARRALUME_PAIRING_CODE": "NARRALUME-LOCAL-PAIR"}

    def start(self, name: str, *cmd: str, cwd: Path = ROOT) -> None:
        log = (self.tmp / f"{name}.log").open("ab")
        self.procs[name] = subprocess.Popen(cmd, cwd=cwd, env=self.env, stdout=log, stderr=subprocess.STDOUT)

    def stop(self, name: str) -> None:
        p = self.procs.pop(name)
        p.kill()
        p.wait()

    def temporal(self) -> None:
        self.start("temporal", os.environ["TEMPORAL_SERVER_EXE"], "--config-file", str(ROOT / "config/temporal-server.yaml"), "--allow-no-auth", "start")
        _wait(lambda: socket.socket().connect_ex(("127.0.0.1", 17233)) == 0, 40, "Temporal 端口")

    def controller(self) -> None:
        svc = ROOT / "services/controller"
        self.start("controller", str(svc / ".venv" / BIN / "python"), "-m", "uvicorn", "narralume_controller.main:app", "--port", "18101", cwd=svc)
        _wait(lambda: httpx.get(f"{HOST}/api/v1/health").is_success, 60, "主控启动")

    def connected(self) -> None:
        _wait(lambda: httpx.get(f"{HOST}/api/v1/health").json()["orchestrator"]["connected"], 40, "主控连上 Temporal")

    def worker(self) -> None:
        svc = ROOT / "services/worker"
        self.start("worker", str(svc / ".venv" / BIN / "python"), "-m", "narralume_worker.worker_entry", "--controller-url", HOST, cwd=svc)


@pytest.fixture(scope="module")
def line(tmp_path_factory):
    ln = Line(tmp_path_factory.mktemp("line"))
    ln.temporal()
    ln.controller()
    ln.connected()
    yield ln
    for name in list(ln.procs):
        ln.stop(name)


@pytest.fixture(scope="module")
def video(line) -> str:
    src = line.tmp / "in.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=d=2:s=1920x1080:r=24", "-f", "lavfi", "-i", "sine=d=2", "-shortest", str(src)], check=True)
    raw = src.read_bytes()
    sha = hashlib.sha256(raw).hexdigest()
    up = httpx.post(f"{HOST}/api/v1/assets/uploads", json={"sha256": sha, "size": len(raw), "media_type": "video/mp4", "filename": "in.mp4"}).json()
    httpx.put(f"{HOST}/api/v1/assets/uploads/{up['upload_id']}/chunks/0", content=raw).raise_for_status()
    return httpx.post(f"{HOST}/api/v1/assets/uploads/{up['upload_id']}/commit", json={"sha256": sha, "project_id": "line"}).json()["id"]


def _create(asset: str) -> dict:
    r = httpx.post(f"{HOST}/api/v1/jobs", json={"project_id": "line", "capability": "media.proxy", "asset_ids": [asset]}, timeout=30)
    assert r.status_code == 200, r.text
    return r.json()


def _job(job_id: str) -> dict:
    return httpx.get(f"{HOST}/api/v1/jobs/{job_id}").json()


def _until(job_id: str, state: str, seconds: float = 60) -> dict:
    return _wait(lambda: (j := _job(job_id))["state"] == state and j, seconds, f"任务变成 {state}，现在是 {_job(job_id)}")


def _act(job_id: str, verb: str) -> dict:
    r = httpx.post(f"{HOST}/api/v1/jobs/{job_id}/{verb}", json={}, timeout=30)
    assert r.status_code == 200, r.text
    return r.json()


def test_waits_honestly_then_cancels(line, video):
    job = _create(video)
    assert job["state"] == "WAITING_DEVICE"
    assert _act(job["id"], "cancel")["state"] == "cancelled"


def test_pause_holds_job_and_resume_runs_it(line, video):
    held, free = _create(video), _create(video)
    _act(held["id"], "pause")
    line.worker()
    done = _until(free["id"], "succeeded")
    assert _job(held["id"])["state"] == "paused"
    _act(held["id"], "resume")
    _until(held["id"], "succeeded")

    out = httpx.get(f"{HOST}/api/v1/assets/{done['outputs'][0]}/content").content
    proxy = line.tmp / "proxy.mp4"
    proxy.write_bytes(out)
    size = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries", "stream=height", "-of", "csv=p=0", str(proxy)], capture_output=True, text=True, check=True)
    assert size.stdout.strip() == "720"


def test_job_survives_controller_and_temporal_restart(line, video):
    line.stop("worker")
    job = _create(video)
    line.stop("controller")
    line.stop("temporal")
    line.temporal()
    line.controller()
    line.connected()
    line.worker()
    _until(job["id"], "succeeded", 90)


def test_no_scheduler_means_failure(line, video):
    """拔线：Temporal 停了就必须失败，不许有后备。"""
    line.stop("temporal")
    r = httpx.post(f"{HOST}/api/v1/jobs", json={"project_id": "line", "capability": "media.proxy", "asset_ids": [video]}, timeout=60)
    assert r.status_code == 503, r.text
