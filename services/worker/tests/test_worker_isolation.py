"""Unit tests for NARRALUME Worker hardware auto-detection & RTX 50xx vs RTX 3050 isolation."""
from __future__ import annotations

from adapters.engine_bridge import build_blackwell_comfyui_workflow
from adapters.gpu_discovery import classify_gpu_pool, probe_local_hardware
from narralume_worker.worker_entry import is_task_permitted_on_hardware


def test_rtx_5080_5070ti_5060ti_classified_as_video_pool_only():
    for name in ["NVIDIA GeForce RTX 5080", "NVIDIA GeForce RTX 5070 Ti", "NVIDIA GeForce RTX 5060 Ti"]:
        prof = classify_gpu_pool(name, 16 * 1024**3)
        assert prof["pool"] == "video"
        assert prof["task_queue"] == "narralume-video-50xx"
        assert prof["acceleration"]["sage_attention_mode"] == "kjnodes_patch_sageattn_qk_int8_pv_fp16_cuda"
        assert is_task_permitted_on_hardware(prof, "video.generate") is True
        assert is_task_permitted_on_hardware(prof, "image.keyframe") is True
        assert is_task_permitted_on_hardware(prof, "enhance.video") is True
        # Strictly refuses non-visual chores
        assert is_task_permitted_on_hardware(prof, "asr.transcribe") is False
        assert is_task_permitted_on_hardware(prof, "ocr.extract") is False
        assert is_task_permitted_on_hardware(prof, "audio.tts") is False
        assert is_task_permitted_on_hardware(prof, "media.proxy") is False


def test_rtx_3050_8gb_classified_as_aux_and_refuses_all_video_gen():
    prof = classify_gpu_pool("NVIDIA GeForce RTX 3050", 8 * 1024**3)
    assert prof["pool"] == "aux_cuda"
    assert prof["task_queue"] == "narralume-aux-3050"
    assert is_task_permitted_on_hardware(prof, "asr.transcribe") is True
    assert is_task_permitted_on_hardware(prof, "audio.tts") is True
    assert is_task_permitted_on_hardware(prof, "audio.music") is True
    assert is_task_permitted_on_hardware(prof, "media.proxy") is True
    # Strictly refuses ALL video generation
    assert is_task_permitted_on_hardware(prof, "video.generate") is False
    assert is_task_permitted_on_hardware(prof, "video.extend") is False
    assert is_task_permitted_on_hardware(prof, "video.retake") is False


def test_blackwell_workflow_uses_kjnodes_sage_attention():
    wf = build_blackwell_comfyui_workflow("A girl walking toward a lighthouse at dusk")
    assert wf["2"]["class_type"] == "PathchSageAttentionKJ"
    assert wf["2"]["inputs"]["sage_attention"] == "sageattn_qk_int8_pv_fp16_cuda"


def test_probe_local_hardware_returns_valid_profile():
    hw = probe_local_hardware()
    assert hw["pool"] in {"video", "aux_cuda", "cpu"}
    assert hw["ram_bytes"] > 0


def test_temporal_worker_adapter_exports():
    from adapters.temporal_worker import NarralumeProductionWorkflow, execute_isolated_job

    assert NarralumeProductionWorkflow is not None
    assert callable(execute_isolated_job)


def test_comfy_runner_builds_executable_flux_and_wan22_workflows():
    from adapters.comfy_runner import build_live_image_workflow, build_live_video_workflow

    catalog = {
        "reachable": True,
        "url": "http://127.0.0.1:8189",
        "has_sage_kj": True,
        "has_wan_i2v": True,
        "has_create_video": True,
        "has_save_video": True,
        "checkpoints": ["flux1-schnell-fp8.safetensors"],
        "unets": ["wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors"],
        "clips": ["umt5_xxl_fp8_e4m3fn_scaled.safetensors"],
        "vaes": ["Wan2_1_VAE_bf16.safetensors"],
        "loras": ["wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors"],
    }
    img_wf, img_model = build_live_image_workflow("lighthouse at dusk", catalog)
    assert img_model == "flux1-schnell-fp8.safetensors"
    assert img_wf["7"]["class_type"] == "SaveImage"
    assert img_wf["10"]["class_type"] == "PathchSageAttentionKJ"

    vid_wf, vid_model = build_live_video_workflow("slow camera push in", catalog, start_image_name="kf.png", frames=17)
    assert vid_model.startswith("wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors")
    assert vid_wf["6"]["class_type"] == "WanImageToVideo"
    assert vid_wf["10"]["class_type"] == "SaveVideo"
    assert vid_wf["7"]["inputs"]["steps"] == 4


def test_aux_engines_strictly_refuses_video_generation(tmp_path):
    import pytest
    from adapters.aux_engines import execute_aux_task

    with pytest.raises(PermissionError):
        execute_aux_task("video.generate", {}, [], tmp_path)


def test_cpu_only_host_never_misclassified_as_aux_cuda():
    prof = classify_gpu_pool("CPU (No NVIDIA GPU detected)", 0)
    assert prof["pool"] == "cpu"
    assert is_task_permitted_on_hardware(prof, "video.generate") is False


def test_wangp_queue_builder_and_visual_enhance_imports():
    from adapters.wangp_runner import build_wangp_queue_task, discover_wangp
    from adapters.visual_enhance import execute_visual_enhance
    from adapters.aux_audio_vision import discover_extended_aux_engines

    q = build_wangp_queue_task("coastal lighthouse twilight", frames=17)
    assert q[0]["params"]["video_length"] == 17
    assert "installed" in discover_wangp()
    assert callable(execute_visual_enhance)
    ext = discover_extended_aux_engines()
    assert "mmaudio_python" in ext and "musetalk_python" in ext and "moss_tts_python" in ext


def test_comfy_advanced_image_edit_camera_and_last_frame(tmp_path):
    import subprocess
    from adapters.comfy_advanced import build_image_edit_workflow, enrich_prompt_with_camera, extract_last_frame

    enriched = enrich_prompt_with_camera("cyberpunk alley", {"motion": "dolly_in", "lens_mm": 50})
    assert "smooth dolly push-in" in enriched and "50mm" in enriched

    wf, model = build_image_edit_workflow(
        "change coat to crimson trench",
        {"checkpoints": ["flux1-schnell-fp8.safetensors"], "has_sage_kj": True},
        source_image_name="src.png",
        mask_image_name="mask.png",
        denoise=0.65,
    )
    assert model == "flux1-schnell-fp8.safetensors:img2img"
    assert wf["4"]["class_type"] == "LoadImage"
    assert wf["13"]["class_type"] == "LoadImageMask"
    assert wf["14"]["class_type"] == "SetLatentNoiseMask"
    assert wf["6"]["inputs"]["denoise"] == 0.65

    # Verify real last-frame PNG extraction via bundled/discovered ffmpeg
    try:
        import imageio_ffmpeg

        ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
        mp4 = tmp_path / "clip.mp4"
        subprocess.run([ffmpeg, "-y", "-f", "lavfi", "-i", "testsrc=duration=1:size=320x240:rate=12", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(mp4)], check=True, capture_output=True)
        out_png = tmp_path / "last.png"
        extracted = extract_last_frame(mp4, out_png)
        assert extracted.is_file() and extracted.stat().st_size > 100
    except ImportError:
        pass


def test_visual_enhance_never_mislabels_traditional_ffmpeg_as_seedvr2_or_rife(tmp_path):
    import subprocess
    import pytest
    from adapters.gpu_discovery import probe_live_gpu_telemetry
    from adapters.visual_enhance import (
        build_rife_vfi_workflow,
        build_seedvr2_video_workflow,
        execute_sam3_segmentation,
        execute_visual_enhance,
    )
    from adapters.video_retake import execute_localized_video_retake

    assert callable(execute_localized_video_retake)
    telem = probe_live_gpu_telemetry()
    assert "vram_free_bytes" in telem and "temp_celsius" in telem and "power_watts" in telem

    # Missing SeedVR2 / RIFE / SAM3 nodes MUST fail honestly with WAITING_ENGINE (never fake seedvr2-* / rife-*)
    dummy = tmp_path / "clip.mp4"
    import imageio_ffmpeg

    subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-f", "lavfi", "-i", "testsrc=duration=1:size=320x240:rate=12", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(dummy)], check=True, capture_output=True)
    no_ai = {"reachable": False, "has_seedvr2": False, "has_rife": False, "has_sam3": False}
    with pytest.raises(RuntimeError, match="WAITING_ENGINE"):
        execute_visual_enhance(no_ai, [dummy], {"mode": "upscale"}, tmp_path)
    with pytest.raises(RuntimeError, match="WAITING_ENGINE"):
        execute_visual_enhance(no_ai, [dummy], {"mode": "interpolate"}, tmp_path)
    with pytest.raises(RuntimeError, match="WAITING_ENGINE"):
        execute_sam3_segmentation(no_ai, dummy, "person")

    # Explicit opt-in traditional fallback must carry honest `ffmpeg_traditional_*` label (NEVER seedvr2/rife)
    arts, label = execute_visual_enhance(no_ai, [dummy], {"mode": "upscale", "target_height": 360, "allow_traditional_fallback": True}, tmp_path)
    assert arts and "ffmpeg_traditional_lanczos_fallback" in label and "seedvr2" not in label

    # Real ComfyUI 0.48 official blueprint SeedVR2 & RIFE FrameInterpolate workflow builders
    ai_cat = {
        "reachable": True,
        "has_seedvr2": True,
        "seedvr2_unet": "seedvr2_3b_int8_convrot.safetensors",
        "seedvr2_vae": "seedvr2_ema_vae_fp16.safetensors",
        "has_frame_interpolate": True,
        "frame_interpolation_models": ["rife_v4.26.safetensors"],
        "video_load_node": "LoadVideo",
        "has_get_video_components": True,
        "has_save_video": True,
    }
    swf, sm = build_seedvr2_video_workflow("in.mp4", ai_cat, scale_factor=2.0)
    assert sm == "comfy-seedvr2:seedvr2_3b_int8_convrot.safetensors" and swf["4"]["class_type"] == "SeedVR2Preprocess" and swf["13"]["class_type"] == "SeedVR2PostProcessing"
    rwf, rm = build_rife_vfi_workflow("in.mp4", ai_cat, multiplier=2, target_fps=48)
    assert "rife_v4.26.safetensors" in rm and rwf["3"]["class_type"] == "FrameInterpolationModelLoader" and rwf["4"]["class_type"] == "FrameInterpolate"


def test_wave2_minimax_h3_av_split_qwen_multiref_mask_outpaint_and_motion_track():
    from adapters.comfy_advanced import build_image_edit_workflow, build_wan_motion_track_workflow
    from adapters.comfy_runner import build_minimax_h3_video_workflow

    cat = {
        "checkpoints": ["flux1-schnell-fp8.safetensors"],
        "unets": ["qwen_image_edit_2511_fp8mixed.safetensors", "minimax_h3_fl2va_nvfp4.safetensors", "minimax_h3_ref2va_pruned_nvfp4.safetensors", "wan2.2_i2v_low_noise_fp8.safetensors"],
        "clips": ["qwen_2.5_vl_7b.safetensors", "qwen3vl_32b_minimax_h3.safetensors", "umt5_xxl_fp8.safetensors"],
        "vaes": ["qwen_image_vae.safetensors", "minimax_h3_video_vae_fp16.safetensors", "minimax_h3_audio_vae.safetensors", "wan_2.1_vae.safetensors"],
        "loras": ["qwen-image-edit-2511-lightning-4steps.safetensors", "minimax_h3_fl2v_turbo_4step.safetensors"],
        "has_qwen_edit": True,
        "has_composite_masked": True,
        "has_outpaint": True,
        "has_minimax_h3": True,
        "has_minimax_h3_ref": True,
        "has_separate_av": True,
        "has_wan_move_track": True,
    }
    # 1. Multi-ref + masked protected-region Qwen edit (A04-03..07, A05-04/05, A28-04)
    wf_m, tag_m = build_image_edit_workflow("change jacket to blue", cat, "src.png", mask_image_name="mask.png", extra_ref_image_names=["ref2.png"], protect_unmasked=True)
    assert "image2" in wf_m["8"]["inputs"] and wf_m["19"]["class_type"] == "ImageCompositeMasked" and "masked" in tag_m

    # 2. Native ImagePadForOutpaint (A05-19)
    wf_o, tag_o = build_image_edit_workflow("expand coastal sky", cat, "src.png", outpaint_pad={"left": 128, "right": 128, "top": 0, "bottom": 0, "feathering": 40})
    assert wf_o["15"]["class_type"] == "ImagePadForOutpaint" and "outpaint" in tag_o

    # 3. MiniMax H3 FL2VA & Ref2VA with LTXVSeparateAVLatent sync audio+video (A06-08/09/18)
    wf_h3, tag_h3 = build_minimax_h3_video_workflow("ocean breeze dialogue", cat, ref_image_names=["hero.png"], duration_seconds=3.0)
    assert wf_h3["6"]["class_type"] == "MiniMaxH3ReferenceToVideo" and wf_h3["18"]["class_type"] == "LTXVSeparateAVLatent" and "ref2va" in tag_h3

    # 4. WanMoveTrackToVideo motion trajectory (A06-12)
    wf_tr, tag_tr = build_wan_motion_track_workflow("character walks right", cat, "start.png", [{"x": 100, "y": 120}, {"x": 380, "y": 130}])
    assert wf_tr["7"]["class_type"] == "WanMoveTracksFromCoords" and wf_tr["8"]["class_type"] == "WanMoveTrackToVideo" and "wan_move_track" in tag_tr


def test_wave9_multikeyframe_minimax_guide_and_vace_remover_animate_workflows():
    from adapters.comfy_advanced import build_wan_vace_video_edit_workflow
    from adapters.comfy_runner import build_minimax_h3_video_workflow

    cat = {
        "unets": ["minimax_h3_fl2va.safetensors", "Wan2_1-MiniMaxRemover_1_3B_fp16.safetensors", "wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors"],
        "clips": ["qwen3vl_32b_minimax_h3.safetensors", "umt5_xxl_fp8_e4m3fn_scaled.safetensors"],
        "vaes": ["minimax_h3_video_vae_fp16.safetensors", "minimax_h3_audio_vae.safetensors", "wan_2.1_vae.safetensors"],
        "loras": ["minimax_h3_fl2v_turbo_8step.safetensors"],
        "has_separate_av": True,
        "has_minimax_add_guide": True,
        "has_minimax_remover": True,
        "has_wan_animate": True,
    }
    wf_mk, _ = build_minimax_h3_video_workflow("multi keyframe harbor", cat, guide_keyframes=[(0, "kf1.png"), (36, "kf2.png"), (72, "kf3.png")])
    guide_nodes = [n for n in wf_mk.values() if n["class_type"] == "MiniMaxH3AddGuide"]
    assert len(guide_nodes) == 3

    wf_rm, tag_rm = build_wan_vace_video_edit_workflow("clean background", cat, edit_mode="remove_object", mask_image_name="m.png")
    assert wf_rm["6"]["class_type"] == "WanVaceToVideo" and "minimax_remover" in tag_rm

    wf_an, tag_an = build_wan_vace_video_edit_workflow("dance motion", cat, edit_mode="motion_transfer", ref_image_name="hero.png")
    assert wf_an["6"]["class_type"] == "WanAnimateToVideo" and "wan_animate_motion_transfer" in tag_an


def test_pluggable_cli_template_and_http_api_engine_execution(tmp_path: Path, monkeypatch):
    """Proves Worker executes user-configured `cli_template` (real subprocess) and `http_api` engines with REAL decodable media."""
    import base64
    import io
    import struct
    import wave
    import av
    import numpy as np
    from adapters.pluggable_executor import execute_pluggable_engine

    # 1. Real decodable tiny MP4 + real PCM WAV for `cli_template` subprocess test
    src_v = tmp_path / "clip.mp4"
    with av.open(str(src_v), mode="w") as c:
        s = c.add_stream("libx264", rate=12)
        s.width, s.height, s.pix_fmt = 64, 64, "yuv420p"
        for i in range(6):
            arr = np.full((64, 64, 3), 80 + i * 20, dtype=np.uint8)
            for pkt in s.encode(av.VideoFrame.from_ndarray(arr, format="rgb24")):
                c.mux(pkt)
        for pkt in s.encode():
            c.mux(pkt)
    wav_buf = io.BytesIO()
    with wave.open(wav_buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(struct.pack("<" + "h" * 1600, *([1200] * 1600)))
    real_wav_bytes = wav_buf.getvalue()
    src_a = tmp_path / "voice.wav"
    src_a.write_bytes(real_wav_bytes)

    cli_spec = {
        "id": "custom-latentsync-cli",
        "runner_kind": "cli_template",
        "output_mime": "video/mp4",
        "command_template": [
            "{python}",
            "-c",
            "import pathlib, shutil, sys; assert pathlib.Path(sys.argv[2]).stat().st_size > 100; shutil.copyfile(sys.argv[1], sys.argv[3])",
            "{video}",
            "{audio}",
            "{out}",
        ],
    }
    res_cli = execute_pluggable_engine(cli_spec, "audio.lip", {"prompt": "sync"}, [src_v, src_a], tmp_path / "w_cli")
    assert res_cli is not None
    arts_cli, tag_cli = res_cli
    assert tag_cli == "cli:custom-latentsync-cli" and len(arts_cli) == 1
    assert arts_cli[0]["media_verified"] is True and arts_cli[0]["media_meta"]["width"] == 64
    assert len(arts_cli[0]["sha256"]) == 64

    # 2. Pluggable `http_api` (json_base64) returning REAL PCM WAV
    import adapters.pluggable_executor as pe

    class _FakeResp:
        content = real_wav_bytes

        def raise_for_status(self):
            return None

        def json(self):
            return {"audio_base64": base64.b64encode(real_wav_bytes).decode("ascii")}

    class _FakeClient:
        def __init__(self, **kw):
            self.captured = {}

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def request(self, method, url, headers=None, json=None):
            assert method == "POST" and url == "http://127.0.0.1:8080/v1/tts"
            assert json["text"] == "你好世界" and json["speaker"] == "hero_v1"
            return _FakeResp()

    monkeypatch.setattr(pe.httpx, "Client", _FakeClient)
    http_spec = {
        "id": "fish-speech-http",
        "runner_kind": "http_api",
        "endpoint_url": "http://127.0.0.1:8080/v1/tts",
        "http_method": "POST",
        "payload_template": {"text": "{text}", "speaker": "{speaker}"},
        "response_mode": "json_base64",
        "output_mime": "audio/wav",
    }
    res_http = execute_pluggable_engine(http_spec, "audio.tts", {"text": "你好世界", "speaker": "hero_v1"}, [], tmp_path / "w_http")
    assert res_http is not None
    arts_http, tag_http = res_http
    assert tag_http == "http:fish-speech-http" and arts_http[0]["bytes"] == real_wav_bytes and arts_http[0]["media_verified"] is True

    # 3. `builtin_runner` returns None cleanly to delegate to native worker adapters
    assert execute_pluggable_engine({"id": "musetalk-v1.5", "runner_kind": "builtin_runner"}, "audio.lip", {}, [], tmp_path) is None


def test_worker_10gbe_lan_retry_and_persistent_config(tmp_path, monkeypatch):
    """Prove Worker loads persistent worker_config.json (for 6-GPU LAN deployment) and retries transient LAN drops during chunked upload without discarding GPU renders."""
    import hashlib
    import json
    import httpx
    from narralume_worker.worker_entry import NarralumeWorkerAgent, load_worker_config

    cfg_file = tmp_path / "worker_config.json"
    cfg_file.write_text(json.dumps({"controller_url": "http://192.168.10.2:8000", "pairing_code": "STUDIO-10G", "chunk_size_mb": 16}), encoding="utf-8")
    loaded = load_worker_config(cfg_file)
    assert loaded["controller_url"] == "http://192.168.10.2:8000"
    assert loaded["chunk_size_mb"] == 16

    agent = NarralumeWorkerAgent("http://192.168.10.2:8000", worker_id="w-test", pairing_code="STUDIO-10G", chunk_size_mb=16)
    assert agent.chunk_size_bytes == 16 * 1024 * 1024

    calls = {"put_attempts": 0}

    def _handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/v1/assets/uploads":
            return httpx.Response(200, json={"upload_id": "up-1"})
        if "/chunks/" in request.url.path:
            calls["put_attempts"] += 1
            if calls["put_attempts"] <= 2:
                raise httpx.ConnectError("transient 10GbE blip")
            return httpx.Response(200, json={"ok": True})
        if request.url.path.endswith("/commit"):
            return httpx.Response(200, json={"id": "asset-lan-ok"})
        return httpx.Response(404)

    monkeypatch.setattr("narralume_worker.worker_entry.time.sleep", lambda _s: None)
    raw = b"NARRALUME_TEST_FRAME" * 100
    art = {"filename": "shot.mp4", "mime": "video/mp4", "bytes": raw, "sha256": hashlib.sha256(raw).hexdigest()}
    with httpx.Client(transport=httpx.MockTransport(_handler)) as cli:
        saved = agent._upload_output_asset(cli, "proj-1", art)
    assert saved["id"] == "asset-lan-ok"
    assert calls["put_attempts"] == 3


def test_amd_rx6700_and_rx6600_pool_classification_and_isolation():
    """Confirm AMD RX 6700 10GB & RX 6600 8GB classify into aux_amd (AMF + Vulkan) and NEVER accept video generation."""
    from adapters.gpu_discovery import classify_gpu_pool

    for name, vram in (("AMD Radeon RX 6700", 10 * 1024**3), ("AMD Radeon RX 6600", 8 * 1024**3)):
        prof = classify_gpu_pool(name, vram)
        assert prof["pool"] == "aux_amd"
        assert "render.final" in prof["allow_tasks"] and "enhance.video" in prof["allow_tasks"] and "media.proxy" in prof["allow_tasks"]
        assert "video.generate" in prof["deny_tasks"]
        assert not is_task_permitted_on_hardware(prof, "video.generate")
        assert is_task_permitted_on_hardware(prof, "render.final")
        assert is_task_permitted_on_hardware(prof, "enhance.video")







