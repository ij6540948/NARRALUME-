"""Unit tests for NARRALUME Worker hardware auto-detection & RTX 50xx vs RTX 3050 isolation."""
from __future__ import annotations

import json
import os
import shutil
import socket
import sys
import threading
from pathlib import Path

import pytest

from adapters import tool_runner
from adapters.gpu_discovery import classify_gpu_pool, config_path, probe_local_hardware
from narralume_worker.worker_entry import is_task_permitted_on_hardware


def test_rtx_5080_5070ti_5060ti_classified_as_video_pool_only():
    for name in ["NVIDIA GeForce RTX 5080", "NVIDIA GeForce RTX 5070 Ti", "NVIDIA GeForce RTX 5060 Ti"]:
        prof = classify_gpu_pool(name, 16 * 1024**3)
        assert prof["pool"] == "video"
        assert prof["task_queue"] == "narralume-video"
        assert prof["acceleration"]["sage_attention_mode"] == "kjnodes_patch_sageattn_qk_int8_pv_fp16_cuda"
        assert is_task_permitted_on_hardware(prof, "video.generate") is True
        assert is_task_permitted_on_hardware(prof, "image.keyframe") is True
        assert is_task_permitted_on_hardware(prof, "enhance.video") is True
        # Strictly refuses non-visual chores
        assert is_task_permitted_on_hardware(prof, "asr.transcribe") is False
        assert is_task_permitted_on_hardware(prof, "ocr.extract") is False
        assert is_task_permitted_on_hardware(prof, "audio.tts") is False
        assert is_task_permitted_on_hardware(prof, "media.proxy") is False


def test_any_large_nvidia_card_can_make_video():
    for name, gb in [("NVIDIA GeForce RTX 4090", 24), ("NVIDIA RTX A6000", 48), ("NVIDIA GeForce RTX 6090", 32)]:
        assert classify_gpu_pool(name, gb * 1024**3)["pool"] == "video"


def test_rtx_3050_8gb_classified_as_aux_and_refuses_all_video_gen():
    prof = classify_gpu_pool("NVIDIA GeForce RTX 3050", 8 * 1024**3)
    assert prof["pool"] == "aux_cuda"
    assert prof["task_queue"] == "narralume-aux"
    assert is_task_permitted_on_hardware(prof, "asr.transcribe") is True
    assert is_task_permitted_on_hardware(prof, "audio.tts") is True
    assert is_task_permitted_on_hardware(prof, "audio.music") is True
    assert is_task_permitted_on_hardware(prof, "media.proxy") is True
    # Strictly refuses ALL video generation
    assert is_task_permitted_on_hardware(prof, "video.generate") is False
    assert is_task_permitted_on_hardware(prof, "video.extend") is False
    assert is_task_permitted_on_hardware(prof, "video.retake") is False


def test_probe_local_hardware_returns_valid_profile():
    hw = probe_local_hardware()
    assert hw["pool"] in {"video", "aux_cuda", "cpu"}
    assert hw["ram_bytes"] > 0


def _run_tool(task, params, tmp_path, inputs=(), stop=None):
    events = []
    catalog = tool_runner.load(config_path("tools.json"))
    name, files = tool_runner.run(catalog, config_path("tools.json").parent, task, params, list(inputs), tmp_path, os.environ["PATH"], lambda p, line: events.append(line), stop or threading.Event())
    return name, files, events


def test_tool_command_only_passes_given_params(tmp_path):
    tool = {"command": ["voxcpm", "--text", "{text}", ["--control", "{control}"]]}
    assert tool_runner._command(tool, {"text": "你好"}) == ["voxcpm", "--text", "你好"]
    assert tool_runner._command(tool, {"text": "你好", "control": "温柔"})[-1] == "温柔"
    with pytest.raises(tool_runner.ToolError):
        tool_runner._command(tool, {})


def test_side_service_is_up_during_the_work_and_gone_after(tmp_path):
    """看图模型这类要先开服务的：开好才做，做完连服务一起关；地址和令牌从任务里来。"""
    import socket

    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    ask = "import os,urllib.request,pathlib;pathlib.Path('got.txt').write_text(str(urllib.request.urlopen(os.environ['EYES']).status)+os.environ['KEY'])"
    tool = {"name": "看图", "command": [sys.executable, "-c", ask], "beside": {"command": [sys.executable, "-m", "http.server", str(port), "--bind", "127.0.0.1"], "ready": f"http://127.0.0.1:{port}/"}, "env": {"EYES": f"http://127.0.0.1:{port}/", "KEY": "{token}"}, "outputs": ["got.txt"]}
    run = lambda t: tool_runner.run({"vision.breakdown": [t]}, tmp_path, "vision.breakdown", {"token": "abc"}, [], tmp_path, os.environ["PATH"], lambda p, line: None, threading.Event())  # noqa: E731
    assert run(tool)[1][0].read_text() == "200abc"
    with socket.socket() as s:
        assert s.connect_ex(("127.0.0.1", port)) != 0
    with pytest.raises(tool_runner.ToolError, match="没有开起来"):
        run({**tool, "beside": {**tool["beside"], "command": [sys.executable, "-c", "raise SystemExit('显存不够')"]}})


def test_no_tool_can_take_over_video_generation(tmp_path):
    with pytest.raises(tool_runner.ToolError):
        _run_tool("video.generate", {}, tmp_path)


def test_upstream_failure_is_reported_not_replaced(tmp_path):
    bad = tmp_path / "bad.wav"
    bad.write_bytes(b"not audio")
    with pytest.raises(tool_runner.ToolError, match="ffmpeg-normalize"):
        _run_tool("audio.mix", {"mode": "loudnorm", "lufs": -14}, tmp_path, [bad])


def test_catalog_picks_official_template_by_media_and_model():
    from adapters import comfy_cli_bridge as comfy

    catalog = comfy.load_catalog(config_path("generation_workflows.json"))
    image = {"image": [Path("a.png")]}
    assert comfy.choose(catalog, "video.generate", "default", image)["template"] == "video_minimax_h3_i2v"
    assert comfy.choose(catalog, "video.generate", "default", {})["template"] == "video_minimax_h3_t2v"
    assert comfy.choose(catalog, "video.generate", "wan-2.2", image)["template"] == "video_wan2_2_14B_i2v"
    with pytest.raises(comfy.ComfyCliError):
        comfy.choose(catalog, "enhance.video", "default", {})


def test_second_engine_takes_over_only_when_it_should():
    """两个引擎都能做时先给主引擎；指明了、或主引擎没开着，才给第二引擎。平台的参数按配置填进它的官方配方。"""
    from adapters import comfy_cli_bridge as comfy
    from adapters.wangp.bridge import settings_for

    catalog = comfy.load_catalog(config_path("generation_workflows.json"))
    image = {"image": [Path("a.png")]}
    second = {e["template"] for entries in catalog["capabilities"].values() for e in entries if e.get("engine") == "wangp"}
    assert "engine" not in comfy.choose(catalog, "video.generate", "minimax-h3", image)
    entry = comfy.choose(catalog, "video.generate", "minimax-h3@wangp", image)
    assert entry == comfy.choose(catalog, "video.generate", "minimax-h3", image, ready=second)
    made = settings_for(entry, {"prompt": "河边", "duration_s": 20.0, "width": 848, "height": 480, "seed": 7}, image)
    assert made == {"template": entry["template"], "image_prompt_type": "S", "prompt": "河边", "seed": 7, "video_length": "20.0s", "resolution": "848x480", "image_start": "a.png"}
    previz = comfy.choose(catalog, "video.generate", "previz", {"video": [Path("v.mp4")], "image": [Path("a.png"), Path("b.png")]})
    made = settings_for(previz, {"prompt": "清晨的码头"}, {"video": [Path("v.mp4")], "image": [Path("a.png"), Path("b.png")]})
    assert made["video_guide"] == "v.mp4" and made["image_refs"] == ["a.png", "b.png"] and made["prompt"].endswith("清晨的码头")


def test_engine_install_is_verified_and_resumable(tmp_path, monkeypatch):
    """装引擎：核对官方校验值，对不上就删掉重来；装完才算装好，换了版本要重装；能开能关，关了不留进程。"""
    import hashlib
    import http.server
    import threading

    from adapters.local_engine import EngineError, LocalEngine

    site = tmp_path / "site"
    site.mkdir()
    (site / "engine-1.bin").write_bytes(b"official build")
    handler = type("Quiet", (http.server.SimpleHTTPRequestHandler,), {"log_message": lambda *a: None, "__init__": lambda self, *a: http.server.SimpleHTTPRequestHandler.__init__(self, *a, directory=str(site))})
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setenv("NARRALUME_ENGINES_DIR", str(tmp_path / "engines"))
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    source = {"url": f"http://127.0.0.1:{server.server_port}/engine-{{revision}}.bin", "revision": "1", "sha256": "0" * 64}
    make = [sys.executable, "-c", "import subprocess,sys;subprocess.run([sys.executable,'-m','venv','--without-pip','env'],check=True)"]
    spec = {"name": "试验引擎", "port": port, "source": source, "setup": [make], "python": "env/Scripts/python.exe" if os.name == "nt" else "env/bin/python", "serve": ["-m", "http.server", str(port), "--bind", "127.0.0.1"]}
    engine, stop, said = LocalEngine("trial", spec), threading.Event(), []
    with pytest.raises(EngineError, match="校验值"):
        engine.install(os.environ["PATH"], lambda p, line: said.append(line), stop)
    assert engine.python() is None and not list(engine.dir.glob("download-*"))
    source["sha256"] = hashlib.sha256(b"official build").hexdigest()
    engine.install(os.environ["PATH"], lambda p, line: said.append(line), stop)
    assert engine.python().is_file() and "正在解开" in said
    engine.start(stop)
    assert engine.alive()
    engine.close()
    assert not engine.alive()
    source["revision"] = "2"
    assert engine.python() is None
    server.shutdown()


def test_previz_words_go_into_the_right_place():
    """照小样拍：普通描述套进官方分段格式；导演已经分好段的，只往对应段里添话，不套两层。"""
    import json

    from adapters.wangp.bridge import settings_for

    entry = next(e for e in json.loads(config_path("generation_workflows.json").read_text(encoding="utf-8"))["capabilities"]["video.generate"] if e["model"] == "previz")
    media = {"video": [Path("a.mp4")], "image": [Path("b.png")]}
    plain = settings_for(entry, {"prompt": "她跑上船"}, media)["prompt"]
    staged = settings_for(entry, {"prompt": "subject_definitions:\n<Subject 1> is her.\n\nsummary:\n[reference generation] She runs.\n\ndetailed_description:\n[Shot 1] ..."}, media)["prompt"]
    for said in (plain, staged):
        assert said.count("subject_definitions:") == said.count("summary:") == said.count("<Video 1> is an untextured") == 1
    assert plain.endswith("她跑上船") and "<Subject 1> is her." in staged


def test_cut_by_ranges_keeps_the_rest(tmp_path):
    """按文字剪：真的只剪掉给的那几段，剩下的长度对得上。"""
    import subprocess

    raw = tmp_path / "in.mp4"
    subprocess.run([shutil.which("ffmpeg"), "-v", "error", "-f", "lavfi", "-i", "testsrc=duration=6:size=320x180:rate=24", "-f", "lavfi", "-i", "sine=duration=6", str(raw)], check=True)
    catalog = tool_runner.load(config_path("tools.json"))
    _, files = tool_runner.run(catalog, config_path("tools.json").parent, "media.proxy", {"mode": "cut", "cuts": ["0sec,1sec", "3sec,5sec"]}, [raw], tmp_path, os.environ["PATH"], lambda p, line: None, threading.Event())
    length = subprocess.run([shutil.which("ffprobe"), "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(files[0])], capture_output=True, text=True, check=True).stdout
    assert abs(float(length) - 3) < 0.15


def test_dub_command_uses_its_own_python_and_lines(tmp_path):
    """译制工具装在自己的文件夹里，用它自带的 Python，参数从任务来。"""
    tool = tool_runner._choose(tool_runner.load(config_path("tools.json")), "asr.transcribe", {"mode": "dub"})
    args = tool_runner._command(tool, {"home": tmp_path, "input": "a.mp4", "out": "o", "from": "zh-cn", "to": "en", "voice": "en-US-GuyNeural", "subtitles": 1})
    assert args[0] == str(tmp_path / tool["python"]) and args[args.index("--target_language_code") + 1] == "en" and args[args.index("--subtitle_type") + 1] == "1"


def test_every_extra_route_has_a_machine_that_takes_it():
    """派活表说哪类机器做，那类机器自己的能做清单里就得有，不然任务永远等不到人。"""
    pools = json.loads(config_path("device_pools.json").read_text(encoding="utf-8"))
    missing = [(rule["profile"]["pool"], task) for task, where in pools["extra_routes"].items() if isinstance(where, list) for rule in pools["rules"] if rule["profile"]["pool"] in where and task not in rule["profile"]["allow_tasks"]]
    assert not missing


def test_models_stay_until_someone_else_needs_the_card(monkeypatch):
    """连着做的活不重装模型；第二引擎或带模型的工具要用显卡时才还回去；FFmpeg 不算。"""
    from narralume_worker import worker_entry

    freed = []
    monkeypatch.setattr(worker_entry.comfy, "release_memory", freed.append)
    agent = worker_entry.NarralumeWorkerAgent("http://127.0.0.1:1", "w", "0")
    agent._unload()
    agent._keep()
    assert not freed
    agent._unload()
    agent._unload()
    assert len(freed) == 1 and agent.resting is None
    assert tool_runner.uses_gpu(agent.tools, "audio.tts") and not tool_runner.uses_gpu(agent.tools, "quality.technical")
