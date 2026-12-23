"""替身显卡机：登记、领活、交活都走真执行机的代码，只有“出片”换成 FFmpeg 画的测试画面。第一次故意交黑屏。"""
import shutil
import subprocess
import sys
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "services/worker"), str(ROOT / "services/worker/src")]

from adapters import tool_runner  # noqa: E402
from adapters.gpu_discovery import config_path  # noqa: E402
from narralume_worker import worker_entry as entry  # noqa: E402

made = 0


def film(tools, config_dir, task, params, inputs, work_dir, path, on_event, stop: threading.Event):
    global made
    made += 1
    out = Path(work_dir) / "take.mp4"
    picture = "color=black:s=640x360:r=24:d=3" if made == 1 else "testsrc2=s=640x360:r=24:d=3"
    subprocess.run([shutil.which("ffmpeg"), "-v", "error", "-f", "lavfi", "-i", picture, str(out)], check=True)
    return "stand-in", [out]


tool_runner.run = film
agent = entry.NarralumeWorkerAgent(sys.argv[1], worker_id="stand-in-gpu")
profile = next(r["profile"] for r in entry.json.loads(config_path("device_pools.json").read_text(encoding="utf-8"))["rules"] if r["profile"]["pool"] == "video")
agent.hardware |= {**profile, "gpu_uuid": "STAND-IN", "gpu_name": "NVIDIA GeForce RTX 5080", "vram_bytes": 16 * 2**30}
agent.catalog = {**agent.catalog, "capabilities": {}}
agent.engines, agent.second = {}, None
agent.tools = {"video.generate": []}
agent.probe_live_engines = lambda: {"tools": ["video.generate"], "melt": None}
entry.asyncio.run(agent.serve(agent.register()))
