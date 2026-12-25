"""Worker unit & real-tool tests for editing post-production (MLT range, OpenMontage AutoReframe, MoneyPrinterTurbo)."""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import threading
from pathlib import Path
from typing import Any

import pytest
from adapters import mlt_render, tool_runner
from adapters.gpu_discovery import config_path

REPO_ROOT = Path(__file__).resolve().parents[3]
NAMES = json.loads(config_path("tests.json").read_text(encoding="utf-8"))["names"]


def test_mlt_render_passes_chapter_in_out_to_melt(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    captured: list[list[str]] = []

    class FakeProc:
        def __init__(self, args: list[str], **_kw: Any) -> None:
            captured.append(args)
            self.stderr = ["percentage: 100\n"]
            for a in args:
                if a.startswith("avformat:"):
                    Path(a.removeprefix("avformat:")).write_bytes(b"mp4")

        def wait(self) -> int:
            return 0

        def kill(self) -> None:
            return None

    monkeypatch.setattr(mlt_render, "find_melt", lambda: "melt")
    monkeypatch.setattr(mlt_render.subprocess, "Popen", FakeProc)
    plan = {"mlt": "<mlt/>", "srt": "", "consumer": {"vcodec": "libx264"}, "ext": "mp4", "range_frames": {"in": 48, "out": 143}}
    outs = mlt_render.render(plan, [], tmp_path, lambda _p: None, threading.Event())
    assert outs[0].name == "final.mp4"
    assert "in=48" in captured[0] and "out=143" in captured[0]


def test_tool_runner_uv_python_and_mix_audio_input_separation(tmp_path: Path):
    catalog = tool_runner.load(config_path("tools.json"))

    reframe_tool = tool_runner._choose(catalog, "media.proxy", {"mode": "reframe"})
    reframe_cmd = tool_runner._command(
        reframe_tool,
        {"input": "in.mp4", "out": "o", "width": 1080, "height": 1920, "vendor": "v"},
        os.environ["PATH"],
    )
    assert reframe_cmd[1:5] == ["run", "--no-project", "--python", "3.12"]
    assert "mediapipe==0.10.21" in reframe_cmd and "opencv-python-headless==4.11.0.86" in reframe_cmd

    sub_reframe = tool_runner._choose(catalog, "variant.subtitle", {"reframe": True})
    first_cmd = tool_runner._command(
        sub_reframe,
        {"input": "in.mp4", "out": "o", "width": 1080, "height": 1920},
        os.environ["PATH"],
        sub_reframe["first"][0],
    )
    assert first_cmd[1] == "run" and "mediapipe==0.10.21" in first_cmd

    mix_tool = tool_runner._choose(catalog, "media.proxy", {"mode": "mix"})
    mix_cmd = tool_runner._command(
        mix_tool,
        {
            "home": tmp_path,
            "script": "文案",
            "inputs": "a.mp4,b.mp4",
            "shape": NAMES["tall"],
            "order": "sequential",
            "transition": "none",
            "clip_seconds": 3,
            "count": 1,
            "voice": "no-voice",
            "music": "none",
            "stop_at": "video",
            "audio_input": "voice.wav",
            "font": "MicrosoftYaHeiBold.ttc",
            "subtitle_flag": "--no-subtitle-enabled",
            "threads": 2,
        },
        os.environ["PATH"],
    )
    assert "--custom-audio-file" in mix_cmd and "voice.wav" in mix_cmd
    assert "--font-name" in mix_cmd and "MicrosoftYaHeiBold.ttc" in mix_cmd
    assert "--no-subtitle-enabled" in mix_cmd
    assert "--n-threads" in mix_cmd


@pytest.mark.skipif(not shutil.which("ffmpeg") or not shutil.which("ffprobe"), reason="Requires ffmpeg and ffprobe")
def test_openmontage_auto_reframe_tracks_subject_on_cpu(tmp_path: Path):
    """Run vendor/openmontage AutoReframe on CPU with an off-left subject and verify 9:16 output tracks left side."""
    ffmpeg = shutil.which("ffmpeg")
    ffprobe = shutil.which("ffprobe")
    src = tmp_path / "wide.mp4"
    out = tmp_path / "reframed.mp4"
    faces_json = tmp_path / "faces.json"

    # Left side red panel (x in [0, 320]) vs right side blue panel (x in [320, 1280])
    subprocess.run(
        [
            ffmpeg, "-v", "error", "-y",
            "-f", "lavfi", "-i", "color=blue:s=1280x720:r=24:d=2,drawbox=x=60:y=160:w=220:h=320:color=red@1.0:t=fill",
            "-pix_fmt", "yuv420p", str(src),
        ],
        check=True,
    )
    faces_json.write_text(
        json.dumps(
            {
                "faces": [
                    {"frame_index": i * 5, "timestamp_seconds": i * 0.2, "bbox": {"x": 0.08, "y": 0.25, "width": 0.12, "height": 0.22}}
                    for i in range(10)
                ]
            }
        ),
        encoding="utf-8",
    )

    openmontage_root = str(REPO_ROOT / "vendor/openmontage")
    run_code = (
        "import json, sys; from tools.video.auto_reframe import AutoReframe; "
        "r = AutoReframe().execute({'input_path': sys.argv[1], 'output_path': sys.argv[2], "
        "'target_width': 1080, 'target_height': 1920, 'face_tracking_json': sys.argv[3]}); "
        "print(json.dumps({'success': r.success, 'error': r.error, 'method': (r.data or {}).get('method')}))"
    )
    proc = subprocess.run(
        [sys.executable, "-c", run_code, str(src), str(out), str(faces_json)],
        env={**os.environ, "PYTHONPATH": openmontage_root},
        capture_output=True,
        text=True,
        check=True,
    )
    res_data = json.loads(proc.stdout.strip().splitlines()[-1])
    assert res_data["success"], res_data["error"]
    assert res_data["method"] == "face_tracked"
    assert out.is_file()

    probe = json.loads(
        subprocess.run(
            [ffprobe, "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "json", str(out)],
            capture_output=True, text=True, check=True,
        ).stdout
    )
    assert (probe["streams"][0]["width"], probe["streams"][0]["height"]) == (1080, 1920)
    # Sample center pixel: since crop tracked the left red subject, center should be red (not right-side blue)
    rgb = subprocess.run(
        [ffmpeg, "-v", "error", "-ss", "0.5", "-i", str(out), "-frames:v", "1", "-vf", "crop=4:4:540:960,scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
        capture_output=True, check=True,
    ).stdout
    assert rgb[0] > 180 and rgb[2] < 60, tuple(rgb[:3])


@pytest.mark.skipif(not shutil.which("ffmpeg") or not shutil.which("ffprobe"), reason="Requires ffmpeg and ffprobe")
def test_mix_renders_real_mp4_on_cpu_offline(tmp_path: Path):
    """Run MoneyPrinterTurbo official CLI with --stop-at video and --custom-audio-file offline on CPU."""
    catalog = tool_runner.load(config_path("tools.json"))
    mix_tool = tool_runner._choose(catalog, "media.proxy", {"mode": "mix"})
    home = tool_runner.LocalEngine(mix_tool["dir"], mix_tool)
    if not home.python():
        pytest.skip("MoneyPrinterTurbo engine is not pre-installed locally")

    ffmpeg, ffprobe = shutil.which("ffmpeg"), shutil.which("ffprobe")
    clip1, clip2, voice = tmp_path / "c1.mp4", tmp_path / "c2.mp4", tmp_path / "voice.wav"
    subprocess.run([ffmpeg, "-v", "error", "-y", "-f", "lavfi", "-i", "color=red:s=640x1136:r=24:d=3", "-pix_fmt", "yuv420p", str(clip1)], check=True)
    subprocess.run([ffmpeg, "-v", "error", "-y", "-f", "lavfi", "-i", "color=blue:s=640x1136:r=24:d=3", "-pix_fmt", "yuv420p", str(clip2)], check=True)
    subprocess.run([ffmpeg, "-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:d=4", str(voice)], check=True)

    params = {
        "mode": "mix",
        "script": "清晨渡口的白雾缓缓散开。",
        "shape": NAMES["tall"],
        "order": "sequential",
        "transition": "none",
        "clip_seconds": 3,
        "count": 1,
        "voice": "no-voice",
        "music": "none",
        "stop_at": "video",
        "font": "MicrosoftYaHeiBold.ttc",
        "subtitle_flag": "--no-subtitle-enabled",
        "threads": 2,
    }
    _, outputs = tool_runner.run(
        catalog,
        config_path("tools.json").parent,
        "media.proxy",
        params,
        [clip1, clip2, voice],
        tmp_path,
        os.environ["PATH"],
        lambda *_a: None,
        threading.Event(),
    )
    assert outputs and outputs[0].is_file()
    info = json.loads(
        subprocess.run(
            [ffprobe, "-v", "error", "-show_streams", "-show_format", "-of", "json", str(outputs[0])],
            capture_output=True, text=True, check=True,
        ).stdout
    )
    kinds = {s["codec_type"] for s in info["streams"]}
    assert kinds == {"video", "audio"}
    assert float(info["format"]["duration"]) > 0
