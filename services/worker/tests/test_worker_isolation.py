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

NAMES = json.loads(config_path("tests.json").read_text(encoding="utf-8"))["names"]


def test_rtx_5080_5070ti_5060ti_classified_as_video_pool_only():
    for name in ["NVIDIA GeForce RTX 5080", "NVIDIA GeForce RTX 5070 Ti", "NVIDIA GeForce RTX 5060 Ti"]:
        prof = classify_gpu_pool(name, 16 * 1024**3)
        assert prof["pool"] == "video"
        assert prof["pool"] == "video"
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
    assert prof["pool"] == "aux_cuda"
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
    tool = {"command": ["speak", "--text", "{text}", ["--control", "{control}"]]}
    assert tool_runner._command(tool, {"text": "你好"}) == ["speak", "--text", "你好"]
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
    assert comfy.choose(catalog, "video.generate", NAMES["wan"], image)["template"] == "video_wan2_2_14B_i2v"
    with pytest.raises(comfy.ComfyCliError):
        comfy.choose(catalog, "enhance.video", "default", {})
    first = comfy.choose(catalog, "video.generate", "default", image)["model"]
    assert comfy.choose(catalog, "video.generate", "default", image, off=[first])["model"] != first  # 停用的不再自动挑到


def test_pictures_in_a_row_need_two_and_files_are_fingerprinted_once(tmp_path, monkeypatch):
    """多图连片至少两张才接；模型文件指纹由 ComfyUI 原生 /api/assets 与 comfy workflow models 提供（无自研 digests 缓存）。"""
    from adapters import comfy_cli_bridge as comfy

    catalog = comfy.load_catalog(config_path("generation_workflows.json"))
    pictures = [Path(f"{i}.png") for i in range(4)]
    assert comfy.choose(catalog, "video.generate", NAMES["wan_keyframes"], {"image": pictures})["template"] == "templates-6-key-frames"
    with pytest.raises(comfy.ComfyCliError):
        comfy.choose(catalog, "video.generate", NAMES["wan_keyframes"], {"image": pictures[:1]})

    assert not hasattr(comfy, "digests")
    wf_file = tmp_path / "workflow.json"
    wf_file.write_text("{}", encoding="utf-8")
    monkeypatch.setattr(comfy, "model_files", lambda _url, _wf: [{"folder": "vae", "filename": "a.safetensors", "installed_as": "a.safetensors"}])
    monkeypatch.setattr(
        comfy.model_trust,
        "resolve_comfy_asset_hashes",
        lambda _url, _items: {"a.safetensors": "blake3:" + "a" * 64},
    )
    assert comfy.resolved_model_hashes("http://127.0.0.1:8188", wf_file)["a.safetensors"] == "blake3:" + "a" * 64


def test_official_command_really_deletes_a_model(tmp_path, monkeypatch):
    """用官方命令行真删一个假文件：只删点名的，旁边的不动。"""
    from adapters import comfy_cli_bridge as comfy

    comfy.load_catalog(config_path("generation_workflows.json"))
    home = tmp_path / "models/vae"
    home.mkdir(parents=True)
    for name in ("a.safetensors", "b.safetensors"):
        (home / name).write_bytes(b"x")
    monkeypatch.setattr(comfy, "_folders", lambda url: {"vae": [home]})
    comfy.remove_models("", [{"folder": "vae", "filename": "a.safetensors"}], lambda *_: None)
    assert [f.name for f in home.iterdir()] == ["b.safetensors"]


def test_second_engine_takes_over_only_when_it_should():
    """两个引擎都能做时先给主引擎；指明了、或主引擎没开着，才给第二引擎。平台的参数按配置填进它的官方配方。"""
    from adapters import comfy_cli_bridge as comfy
    from adapters.wangp.bridge import settings_for

    catalog = comfy.load_catalog(config_path("generation_workflows.json"))
    image = {"image": [Path("a.png")]}
    second = {e["template"] for entries in catalog["capabilities"].values() for e in entries if e.get("engine") == "wangp"}
    assert "engine" not in comfy.choose(catalog, "video.generate", NAMES["h3"], image)
    entry = comfy.choose(catalog, "video.generate", NAMES["h3_wangp"], image)
    assert entry == comfy.choose(catalog, "video.generate", NAMES["h3"], image, ready=second)
    made = settings_for(entry, {"prompt": "河边", "duration_s": 20.0, "width": 848, "height": 480, "seed": 7}, image)
    assert made == {"template": entry["template"], "image_prompt_type": "S", "prompt": "河边", "seed": 7, "video_length": "20.0s", "resolution": "848x480", "image_start": "a.png"}
    previz = comfy.choose(catalog, "video.generate", NAMES["previz"], {"video": [Path("v.mp4")], "image": [Path("a.png"), Path("b.png")]})
    made = settings_for(previz, {"prompt": "清晨的码头"}, {"video": [Path("v.mp4")], "image": [Path("a.png"), Path("b.png")]})
    assert made["video_guide"] == "v.mp4" and made["image_refs"] == ["a.png", "b.png"] and made["prompt"].endswith("清晨的码头")


def test_extra_steps_are_wired_by_official_cli(tmp_path, monkeypatch):
    """照着片段拍：几段视频各接各的位置，全由官方命令行加上连好，文字按文字交。"""
    from adapters import comfy_cli_bridge as comfy

    catalog = comfy.load_catalog(config_path("generation_workflows.json"))
    monkeypatch.setattr(comfy, "fetch_template", lambda url, name, dest: dest)
    monkeypatch.setattr(comfy, "_catalog_args", lambda url, work_dir: [])
    monkeypatch.setattr(comfy, "_server_args", lambda url: [])

    class Filled(Exception):
        pass

    def fill(capability, model, params, media):
        done, nodes = [], {}

        def call(*args):
            done.append(args)
            if args[1] == "add-node":
                nodes[str(900 + len(nodes))] = args[3]
                return {"op": {"node_id": list(nodes)[-1]}}
            if args[1] == "connect":  # 两头都得是已经有的节点
                assert all(a.partition(".")[0] in nodes or int(a.partition(".")[0]) < 900 for a in args[3:5]), args
            if args[1] == "set-slot":
                raise Filled
            return {}

        monkeypatch.setattr(comfy, "call", call)
        with pytest.raises(Filled):
            comfy.run_template("", catalog, comfy.choose(catalog, capability, model, media), params, media, tmp_path, print, threading.Event())
        wires = [a[3:5] for a in done if a[1] == "connect"]
        return nodes, wires, dict(v.split("=", 1) for v in done[-1][3:])

    clip = {"image": [Path("a.png")], "video": [Path("v1.mp4"), Path("v2.mp4")]}
    nodes, wires, _ = fill("video.generate", NAMES["h3_ref_clip"], {"prompt": "跑"}, clip)
    ends = [to for _, to in wires if ".ref_videos." in to]
    assert list(nodes.values()).count("GetVideoComponents") == len(ends) == len(set(ends)) == 2

    _, _, values = fill("video.generate", NAMES["h3_ref_clip"], {"prompt": "2026"}, clip)
    assert '"2026"' in values.values()  # 只写数字的话也还是话


def test_engine_install_is_verified_and_resumable(tmp_path, monkeypatch):
    """装引擎：核对官方校验值，对不上就删掉重来；装完才算装好，换了版本要重装；能开能关，关了不留进程。"""
    import hashlib

    import uvicorn
    from starlette.staticfiles import StaticFiles

    from adapters.local_engine import EngineError, LocalEngine

    site = tmp_path / "site"
    site.mkdir()
    (site / "engine-1.bin").write_bytes(b"official build")
    door = socket.create_server(("127.0.0.1", 0))
    server = uvicorn.Server(uvicorn.Config(StaticFiles(directory=site), log_level="error", lifespan="off"))
    threading.Thread(target=server.run, kwargs={"sockets": [door]}, daemon=True).start()
    monkeypatch.setenv("NARRALUME_ENGINES_DIR", str(tmp_path / "engines"))
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    source = {"url": f"http://127.0.0.1:{door.getsockname()[1]}/engine-{{revision}}.bin", "revision": "1", "sha256": "0" * 64}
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
    server.should_exit = True


def test_previz_words_go_into_the_right_place():
    """照小样拍：普通描述套进官方分段格式；导演已经分好段的，只往对应段里添话，不套两层。"""
    import json

    from adapters.wangp.bridge import settings_for

    entry = next(e for e in json.loads(config_path("generation_workflows.json").read_text(encoding="utf-8"))["capabilities"]["video.generate"] if e["model"] == NAMES["previz"])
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


def test_amd_cards_do_after_work_only(monkeypatch):
    """没有英伟达卡的电脑：认得出 AMD 卡、不把主板核显当显卡，只接后期杂活，编号跟着传给要用显卡的工具。"""
    from adapters import gpu_discovery as g

    monkeypatch.setitem(sys.modules, "pynvml", None)
    monkeypatch.setattr(g, "_vulkan_cards", lambda: [{"index": 0, "name": "AMD Radeon(TM) Graphics", "vram_bytes": 32 * 2**30}, {"index": 1, "name": "AMD Radeon RX 6600", "vram_bytes": 8176 * 2**20}])
    hw = g.probe_local_hardware()
    assert (hw["pool"], hw["gpu_name"], hw["vulkan_index"]) == ("aux_amd", "AMD Radeon RX 6600", 1)
    assert not any(is_task_permitted_on_hardware(hw, k) for k in ("video.generate", "video.retake", "video.extend"))
    assert all(is_task_permitted_on_hardware(hw, k) for k in ("enhance.video", "vision.breakdown", "quality.match", "render.final"))
    tools = tool_runner.load(config_path("tools.json"))
    assert tool_runner.models(tools, "enhance.video") == [NAMES["upscale"], NAMES["smooth"]]
    chosen = tool_runner._choose(tools, "enhance.video", {"model": NAMES["smooth"], "input": True})
    line = tool_runner._command(chosen, {"gpu": 1, "input": "a.mp4", "out": "o", "times": 2})
    assert line[line.index("-d") + 1] == "1" and line[-1] == "2"
    draw = tool_runner._choose(tools, "image.edit", {"model": NAMES["draw"]})
    line = tool_runner._command(draw, {"gpu": 1, "drawer": "d", "words": "w", "vae": "v", "prompt": "p", "input": "a.png", "input2": "b.png", "out": "o", "width": 1280, "height": 720})
    assert line.count("-r") == 2 and "vulkan1" in line and "-s" not in line
    monkeypatch.setattr(g, "_vulkan_cards", lambda: [{"index": 0, "name": "Intel(R) UHD Graphics 730", "vram_bytes": 32 * 2**30}])
    assert g.probe_local_hardware()["pool"] == "cpu"


def test_own_style_model_is_checked_and_wired(tmp_path, monkeypatch):
    """用户自己的画风模型：校验值对不上就删掉不用；接在底子模型后面，分两半的只接对应那半。"""
    import hashlib
    import json
    import threading

    import pytest
    from adapters import comfy_cli_bridge as c

    class Folders:
        raise_for_status = staticmethod(lambda: None)
        json = staticmethod(lambda: [{"name": "loras", "folders": [str(tmp_path)]}])

    monkeypatch.setattr(c.httpx, "get", lambda *a, **k: Folders)
    valid_st = b"\x02\x00\x00\x00\x00\x00\x00\x00{}"
    bring = lambda _, dest: dest.write_bytes(valid_st)  # noqa: E731
    lora = {"filename": "x_high.safetensors", "asset_id": "a", "sha256": hashlib.sha256(valid_st).hexdigest(), "strength": 0.8}
    c.fetch_loras("", [lora], bring, lambda p, n: None, threading.Event())
    assert (tmp_path / "x_high.safetensors").exists()
    with pytest.raises(c.ComfyCliError):
        c.fetch_loras("", [{**lora, "sha256": "0" * 64}], bring, lambda p, n: None, threading.Event())
    assert not (tmp_path / "x_high.safetensors").exists()

    node = lambda i, kind, value=None, inputs=(): {"id": i, "type": kind, "widgets_values": [value], "inputs": [{"name": n} for n in inputs]}  # noqa: E731
    inner = {"id": "s", "nodes": [node(1, "UNETLoader", "wan_high.safetensors"), node(2, "UNETLoader", "wan_low.safetensors"), node(3, "KSampler", inputs=["model"]), node(4, "KSampler", inputs=["model"])], "links": [{"origin_id": 1, "target_id": 3, "target_slot": 0, "type": "MODEL"}, {"origin_id": 2, "target_id": 4, "target_slot": 0, "type": "MODEL"}]}
    flow = tmp_path / "flow.json"
    flow.write_text(json.dumps({"nodes": [node(9, "s")], "links": [], "definitions": {"subgraphs": [inner]}}), encoding="utf-8")
    said = []

    def official(*args):
        said.append(args)
        if args[1] == "add-node":
            doc = json.loads(flow.read_text(encoding="utf-8"))
            doc["nodes"].append(node(50, args[3], inputs=["model"]))
            flow.write_text(json.dumps(doc), encoding="utf-8")
        return {"op": {"node_id": 50}}

    monkeypatch.setattr(c, "call", official)
    c.wear_loras(flow, {"loaders": ["UNETLoader"], "halves": ["high", "low"]}, [lora], [])
    assert [a[3:] for a in said if a[1] == "connect"] == [("9/50.MODEL", "9/3.model"), ("9/1.MODEL", "9/50.model")]
    assert said[-1][3:] == ("9/50.lora_name=x_high.safetensors", "9/50.strength_model=0.8")


def test_joining_a_redone_part_keeps_every_frame(tmp_path):
    """接回原片：开头、中间、结尾哪一段都行，总长一帧不差。"""
    import subprocess

    from adapters.gpu_discovery import config_path

    ffmpeg, tools = shutil.which("ffmpeg"), tool_runner.load(config_path("tools.json"))
    old, new = tmp_path / "old.mp4", tmp_path / "new.mp4"
    for file, look, long in ((old, "testsrc2=s=320x180:r=24", 5), (new, "color=red:s=352x200:r=25", 2.2)):
        subprocess.run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", f"{look}:d={long}", "-f", "lavfi", "-i", f"sine=d={long}", "-pix_fmt", "yuv420p", str(file)], check=True)
    for mode, start, end in (("splice", 0.0, 2.0), ("splice_sound", 1.5, 3.25), ("splice", 3.0, 5.0)):
        tool, long = tool_runner._choose(tools, "media.proxy", {"mode": mode}), end - start
        line = tool_runner._command(tool, {"input": old, "input2": new, "out": tmp_path, "from": start, "to": end, "seconds": long, "slower": long / 2.2, "faster": 2.2 / long, "width": 320, "height": 180, "fps": "24/1"})
        subprocess.run([*line[:1], "-v", "error", *line[1:]], check=True)
        seen = subprocess.run([shutil.which("ffprobe"), "-v", "error", "-count_frames", "-select_streams", "v", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", str(tmp_path / "joined.mp4")], capture_output=True, text=True, check=True)
        assert int(seen.stdout.strip(", \n")) == 120


def test_mix_runs_official_cli(tmp_path):
    """混剪：登记里的那条命令，MoneyPrinterTurbo 自己真收、真处理两件素材；到素材处理为止，不出片。"""
    import subprocess

    ffmpeg, film, picture, out = shutil.which("ffmpeg"), tmp_path / "a.mp4", tmp_path / "b.png", tmp_path / "out"
    out.mkdir()
    for file, more in ((film, []), (picture, ["-frames:v", "1"])):
        subprocess.run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", NAMES["mix_film"], *more, str(file)], check=True)
    item = next(i for g in json.loads(config_path("touchup.json").read_text(encoding="utf-8"))["groups"] for i in g["items"] if i["id"] == "mix")
    params = item["params"] | {k: v for c in item["choices"] for k, v in c["items"][0]["params"].items()} | {"script": "渡口的雾散了。船夫撑开了船。", "voice": NAMES["mix_voice"], "stop_at": NAMES["mix_stop"]}
    tool = tool_runner._choose(tool_runner.load(config_path("tools.json")), "media.proxy", params)
    home = tool_runner.LocalEngine(tool["dir"], tool)
    if not home.python():
        home.install(os.environ["PATH"], lambda *a: None, threading.Event())
    line = tool_runner._command(tool, {**params, "inputs": f"{film.as_posix()},{picture.as_posix()}", "home": home.dir}, os.environ["PATH"])
    env = {**os.environ, "PYTHONUTF8": "1", **{k: v.format(out=out.as_posix()) for k, v in tool["env"].items()}}
    done = subprocess.run(line, cwd=out, env=env, capture_output=True, text=True, encoding="utf-8")
    assert done.returncode == 0, done.stderr[-1500:]
    assert len(json.loads(done.stdout)["result"]["materials"]) == 2
    assert not list(out.glob(tool["outputs"][0])), "只到素材处理，不该出片"


@pytest.mark.skipif(not shutil.which("melt"), reason="要有 MLT")
def test_shaky_film_becomes_steady(tmp_path):
    """防抖：帧数和大小不变，晃动明显变小。"""
    import re
    import subprocess

    from adapters.gpu_discovery import config_path

    ffmpeg, shaky, out = shutil.which("ffmpeg"), tmp_path / "shaky.mp4", tmp_path / "out"
    out.mkdir()
    subprocess.run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=1000x600:r=24:d=3", "-vf", "crop=640:360:'180+12*sin(n*1.7)+9*sin(n*3.1)':'120+10*cos(n*2.3)'", "-pix_fmt", "yuv420p", str(shaky)], check=True)
    _, made = tool_runner.run(tool_runner.load(config_path("tools.json")), config_path("tools.json").parent, "media.proxy", {"mode": "steady", "shakiness": 5, "smoothing": 15}, [shaky], out, os.environ["PATH"], lambda *a: None, threading.Event())

    def look(film: Path) -> tuple[float, str]:
        said = subprocess.run([ffmpeg, "-hide_banner", "-i", str(film), "-vf", "vmafmotion", "-f", "null", "-"], capture_output=True, text=True, encoding="utf-8").stderr
        return float(re.search(r"Motion avg: ([\d.]+)", said)[1]), re.findall(r"frame=\s*(\d+)", said)[-1]

    before, after = look(shaky), look(made[0])
    assert after[1] == before[1] == "72" and after[0] < before[0] * 0.7
