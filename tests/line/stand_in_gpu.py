"""替身显卡机：登记、领活、交活都走真执行机的代码，只有生成换成 FFmpeg 做的测试画面和声音。出片第一次故意交黑屏。
第二个参数写 aux_cuda，就当那台只做声音的杂活机；第三个参数是这台的名字。"""
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "services/worker"), str(ROOT / "services/worker/src")]

from adapters import tool_runner  # noqa: E402
from adapters.gpu_discovery import config_path  # noqa: E402
from narralume_worker import worker_entry as entry  # noqa: E402

made = 0
POOL = sys.argv[2] if len(sys.argv) > 2 else "video"
KINDS = {"video": ["video.generate"], "aux_cuda": ["image.generate", "audio.tts", "audio.sfx", "audio.lip"]}[POOL]


def film(tools, config_dir, task, params, inputs, work_dir, path, on_event, stop: threading.Event):
    global made
    time.sleep(params.get("takes_s", 0))  # 真出片一条要好几分钟，要看几台怎么分活时不能瞬间做完
    if task in ("audio.tts", "audio.sfx"):
        out = Path(work_dir) / f"{task}.wav"
        subprocess.run([shutil.which("ffmpeg"), "-v", "error", "-f", "lavfi", "-i", f"sine=duration={params.get('duration_s', 1)}", str(out)], check=True)
        return "stand-in", [out]
    if task == "audio.lip":  # 画面照旧，声音换成送来的对白
        out = Path(work_dir) / "said.mp4"
        subprocess.run([shutil.which("ffmpeg"), "-v", "error", "-i", str(inputs[0]), "-i", str(inputs[1]), "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-shortest", str(out)], check=True)
        return "stand-in", [out]
    if task == "image.generate":
        out = Path(work_dir) / "still.png"
        subprocess.run([shutil.which("ffmpeg"), "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=720x1280", "-frames:v", "1", str(out)], check=True)
        return "stand-in", [out]
    if "shot_id" not in params:  # 变体稿子里的镜头：时长照要求，自带声音
        out, long = Path(work_dir) / "clip.mp4", params["duration_s"]
        subprocess.run([shutil.which("ffmpeg"), "-v", "error", "-f", "lavfi", "-i", f"testsrc2=s=360x640:r=24:d={long}", "-f", "lavfi", "-i", f"sine=duration={long}", "-pix_fmt", "yuv420p", str(out)], check=True)
        return "stand-in", [out]
    made += 1
    out = Path(work_dir) / "take.mp4"
    picture = "color=black:s=640x360:r=24:d=3" if made == 1 else "testsrc2=s=640x360:r=24:d=3"
    subprocess.run([shutil.which("ffmpeg"), "-v", "error", "-f", "lavfi", "-i", picture, str(out)], check=True)
    return "stand-in", [out]


tool_runner.run = film
agent = entry.NarralumeWorkerAgent(sys.argv[1], worker_id=f"stand-in-{sys.argv[3] if len(sys.argv) > 3 else POOL}")
profile = next(r["profile"] for r in entry.json.loads(config_path("device_pools.json").read_text(encoding="utf-8"))["rules"] if r["profile"]["pool"] == POOL)
agent.hardware |= {"together": 1, **profile, "gpu_uuid": agent.worker_id, "gpu_name": "NVIDIA GeForce RTX 5080", "vram_bytes": 16 * 2**30}
models = {(kind, e["model"]) for kind in KINDS for e in agent.catalog["capabilities"].get(kind, [])}
agent.catalog = {**agent.catalog, "capabilities": {}}
agent.qualified_pairs = lambda engines: sorted({*models, *((kind, "default") for kind in KINDS)})
agent.engines, agent.second = {}, None
agent.tools = {k: [] for k in KINDS}
agent.probe_live_engines = lambda: {"tools": KINDS, "melt": None}
entry.asyncio.run(agent.serve(agent.register()))
