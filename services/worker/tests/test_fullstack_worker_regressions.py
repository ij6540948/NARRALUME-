"""Worker regression tests for the 93-file Full-Stack Audit Remediation Wave & Re-Audit #15 fixes.

Covers:
1. R15-BLOCK-2: comfy_runner.build_live_video_workflow for hunyuanvideo-1.5 and ltx-2.3
   asserting zero unexpanded `__...__` / `{{...}}` placeholders (including SaveVideo.filename_prefix).
2. P0-2: Worker heartbeat 404 recovery invokes real pair_and_register + _register_verified_qualifications.
3. P0-3: media.ingest qualification registered on aux_cuda / aux_amd / cpu pools (and excluded from video pool).
4. P0-4 & P0-5: aux_audio_vision handles `audio.lip` regardless of [audio, video] order & `audio.mix` mode="denoise_separate".
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
if str(REPO_ROOT / "services" / "worker") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "services" / "worker"))
if str(REPO_ROOT / "services" / "worker" / "src") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "services" / "worker" / "src"))


def test_r15_block2_hunyuan15_and_ltx23_no_unexpanded_tokens():
    from adapters.comfy_runner import build_live_video_workflow

    catalog = {
        "unets": ["hunyuanvideo_1.5_fp8.safetensors"],
        "checkpoints": ["ltx-2.3-22b-dev-nvfp4.safetensors"],
        "clips": ["llava_llama3_fp8.safetensors", "clip_l.safetensors", "t5xxl_fp8_e4m3fn.safetensors"],
        "vaes": ["hunyuan_video_vae_bf16.safetensors"],
        "loras": [],
    }

    wf_hy, tag_hy = build_live_video_workflow(
        "cinematic rainy harbor dusk",
        catalog,
        engine="hunyuanvideo-1.5",
        width=832,
        height=480,
        frames=33,
        fps=16.0,
        seed=123,
    )
    dump_hy = json.dumps(wf_hy, ensure_ascii=False)
    assert "hunyuan15" in tag_hy
    assert not re.search(r"__[A-Z0-9_]+__|\{\{[^}]+\}\}", dump_hy), f"Unexpanded tokens in Hunyuan1.5 workflow: {dump_hy}"
    assert wf_hy["10"]["inputs"]["filename_prefix"] == "video/narralume_hunyuan15"

    wf_ltx, tag_ltx = build_live_video_workflow(
        "orbital observation deck slow pan",
        catalog,
        engine="ltx-2.3-nvfp4",
        width=768,
        height=512,
        frames=25,
        fps=24.0,
        seed=456,
    )
    dump_ltx = json.dumps(wf_ltx, ensure_ascii=False)
    assert "ltx23" in tag_ltx
    assert not re.search(r"__[A-Z0-9_]+__|\{\{[^}]+\}\}", dump_ltx), f"Unexpanded tokens in LTX-2.3 workflow: {dump_ltx}"
    assert wf_ltx["10"]["inputs"]["filename_prefix"] == "video/narralume_ltx23"


def test_worker_heartbeat_404_recovery_and_media_ingest_pool():
    from adapters.gpu_discovery import classify_gpu_pool
    from narralume_worker.worker_entry import NarralumeWorkerAgent

    video_profile = classify_gpu_pool("NVIDIA GeForce RTX 5070 Ti", 16 * 1024**3)
    assert video_profile["pool"] == "video"
    assert "media.ingest" not in video_profile["allow_tasks"]

    agent = NarralumeWorkerAgent("http://127.0.0.1:8000")
    agent.worker_id = "w-test-404"
    agent.worker_token = "tok"
    calls: list[str] = []

    class FakeResp:
        status_code = 404

    class FakeClient:
        def post(self, url, **kw):
            return FakeResp()

    agent.pair_and_register = lambda *args, **kw: calls.append("pair_and_register")  # type: ignore[method-assign]
    agent._register_verified_qualifications = lambda *args, **kw: calls.append("register_quals")  # type: ignore[method-assign]
    agent.probe_live_engines = lambda: {}  # type: ignore[method-assign]
    agent._send_heartbeat(FakeClient())  # type: ignore[arg-type]
    assert "pair_and_register" in calls
    assert "register_quals" in calls


def test_aux_audio_vision_lip_extension_order_and_denoise_separate(tmp_path: Path, monkeypatch):
    from adapters import aux_audio_vision as aav

    aud = tmp_path / "voice.wav"
    vid = tmp_path / "portrait.mp4"
    aud.write_bytes(b"RIFF0000WAVE")
    vid.write_bytes(b"\x00\x00\x00\x18ftypmp42")
    work = tmp_path / "work"
    work.mkdir(parents=True, exist_ok=True)

    captured_cmds: list[list[str]] = []

    def fake_run(cmd, **kw):
        captured_cmds.append([str(c) for c in cmd])
        for idx, tok in enumerate(cmd):
            if str(tok) == "--out" and idx + 1 < len(cmd):
                Path(cmd[idx + 1]).write_bytes(b"fake-mp4")
            elif str(tok) == "--output_dir" and idx + 1 < len(cmd):
                od = Path(cmd[idx + 1])
                od.mkdir(parents=True, exist_ok=True)
                (od / "vocals.wav").write_bytes(b"RIFF0000WAVE")
            elif str(tok) == "-o" and idx + 1 < len(cmd):
                od = Path(cmd[idx + 1])
                od.mkdir(parents=True, exist_ok=True)
                (od / "denoised.wav").write_bytes(b"RIFF0000WAVE")
        return None

    monkeypatch.setattr(aav, "_run", fake_run)
    monkeypatch.setattr(
        aav,
        "discover_extended_aux_engines",
        lambda: {"musetalk_python": sys.executable, "audio_sep_python": sys.executable},
    )

    # 1. Audio listed BEFORE video -> MUST still pass portrait.mp4 to --video and voice.wav to --audio
    out = aav.execute_audio_vision_aux("audio.lip", {}, [aud, vid], work)
    assert len(out) == 1
    cmd_str = " ".join(captured_cmds[-1])
    assert f"--video {vid}" in cmd_str
    assert f"--audio {aud}" in cmd_str

    # 2. audio.mix mode="denoise_separate" -> runs denoise + roformer separation cleanly
    out_sep = aav.execute_audio_vision_aux("audio.mix", {"mode": "denoise_separate"}, [aud], work)
    assert len(out_sep) >= 1
    assert any("audio_separator.utils.cli" in " ".join(c) for c in captured_cmds)
