"""Wave 4 Worker ComfyUI Reinforce tests: 补15 Qwen-Image-Layered, 补21 InfiniteTalk, 补11 Animate2/SCAIL2."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pytest

from adapters import comfy_reinforce as cr


def _assert_no_dangling_links(wf: dict) -> None:
    for nid, node in wf.items():
        assert isinstance(node, dict) and node.get("class_type"), f"Invalid node {nid}"
        for k, v in (node.get("inputs") or {}).items():
            if isinstance(v, list) and len(v) == 2 and isinstance(v[0], str):
                assert v[0] in wf, f"Dangling link on {nid}.{k} -> {v[0]}"


def test_compile_official_unmodified_workflows_zero_dangling_links():
    # 1. 补15 Qwen-Image-Layered (base + control)
    wf_layer, tag_layer = cr.build_decompose_layers_workflow("hero.png", {"layer_count": 5, "prompt": "cinematic seaside", "seed": 101})
    _assert_no_dangling_links(wf_layer)
    assert "layers=5" in tag_layer
    assert any(n["class_type"] == "LoadImage" and n["inputs"]["image"] == "hero.png" for n in wf_layer.values())
    assert any(n["class_type"] == "EmptyQwenImageLayeredLatentImage" and n["inputs"]["layers"] == 5 for n in wf_layer.values())
    assert any(n["class_type"] == "KSampler" and n["inputs"]["seed"] == 101 for n in wf_layer.values())
    assert any(n["class_type"] == "PrimitiveStringMultiline" and n["inputs"]["value"] == "cinematic seaside" for n in wf_layer.values())
    assert any(n["class_type"] == "SaveImage" for n in wf_layer.values())

    wf_ctrl, _ = cr.build_decompose_layers_workflow("rocker.png", {"use_control": True, "layer_count": 3, "prompt": "electric guitar", "seed": 202})
    _assert_no_dangling_links(wf_ctrl)
    pos_clip = next(n for nid, n in wf_ctrl.items() if n["class_type"] == "CLIPTextEncode" and nid.endswith(":6"))
    neg_clip = next(n for nid, n in wf_ctrl.items() if n["class_type"] == "CLIPTextEncode" and nid.endswith(":7"))
    assert pos_clip["inputs"]["text"] == "electric guitar"
    assert neg_clip["inputs"]["text"] == ""
    assert any(n["class_type"] == "UNETLoader" and "control" in n["inputs"]["unet_name"] for n in wf_ctrl.values())

    # 2. 补21 Wan2.1 InfiniteTalk (single-speaker digital human)
    wf_dh, tag_dh = cr.build_digital_human_workflow("anchor.png", "voice.wav", {"width": 832, "height": 480, "frames": 81, "seed": 303, "prompt": "calm news anchor"})
    _assert_no_dangling_links(wf_dh)
    assert "infinitetalk" in tag_dh
    talk_node = next(n for n in wf_dh.values() if n["class_type"] == "WanInfiniteTalkToVideo")
    assert talk_node["inputs"]["mode"] == "single_speaker"
    assert talk_node["inputs"]["length"] == 81
    assert "mode.mask_1" not in talk_node["inputs"] and "mode.audio_encoder_output_2" not in talk_node["inputs"]
    assert not any(n["class_type"] == "Painter" for n in wf_dh.values())
    assert any(n["class_type"] == "LoadAudio" and n["inputs"]["audio"] == "voice.wav" for n in wf_dh.values())
    assert any(n["class_type"] == "LoadImage" and n["inputs"]["image"] == "anchor.png" for n in wf_dh.values())
    assert any(n["class_type"] == "RandomNoise" and n["inputs"]["noise_seed"] == 303 for n in wf_dh.values())
    assert any(n["class_type"] == "SaveVideo" for n in wf_dh.values())

    # 3. 补11 Wan Animate 2 Distilled + SCAIL-2 Character Replacement
    wf_an, tag_an = cr.build_element_swap_workflow("source.mp4", "brand_hero.png", {"width": 480, "height": 854, "frames": 81, "seed": 404, "prompt": "replace dancer", "pose_prompt": "street dance"})
    _assert_no_dangling_links(wf_an)
    assert "wan-animate2" in tag_an
    assert any(n["class_type"] == "LoadVideo" and n["inputs"]["file"] == "source.mp4" for n in wf_an.values())
    assert any(n["class_type"] == "LoadImage" and n["inputs"]["image"] == "brand_hero.png" for n in wf_an.values())
    assert any(n["class_type"] == "WanAnimate2ToVideo" and n["inputs"]["length"] == 81 for n in wf_an.values())
    assert any(n["class_type"] == "SamplerCustom" and n["inputs"]["noise_seed"] == 404 for n in wf_an.values())
    assert not any(n["class_type"] == "ImageStitch" for n in wf_an.values())

    wf_sc, tag_sc = cr.build_element_swap_workflow("source.mp4", "actor.png", {"backend": "scail2", "width": 512, "height": 896, "frames": 65, "seed": 505, "prompt": "studio lighting", "target_video_object": "girl", "target_image_object": "hero"})
    _assert_no_dangling_links(wf_sc)
    assert "wan21-scail2" in tag_sc
    assert any(n["class_type"] == "WanSCAILToVideo" and n["inputs"]["length"] == 65 for n in wf_sc.values())
    assert any(n["class_type"] == "SAM3_VideoTrack" for n in wf_sc.values())
    assert any(n["class_type"] == "SCAIL2ColoredMask" for n in wf_sc.values())


def test_consent_gates_strictly_block_unauthorized_digital_human_and_element_swap(tmp_path: Path):
    img = tmp_path / "face.png"
    aud = tmp_path / "voice.wav"
    vid = tmp_path / "src.mp4"
    img.write_bytes(b"\x89PNG\r\n\x1a\n")
    aud.write_bytes(b"RIFF\x00\x00\x00\x00WAVE")
    vid.write_bytes(b"\x00\x00\x00\x18ftypmp42")
    comfy = {"reachable": True, "url": "http://127.0.0.1:8188"}

    with pytest.raises(PermissionError, match="PORTRAIT_VOICE_CONSENT_REQUIRED"):
        cr.execute_digital_human_talking_head(comfy, [img, aud], {"portrait_voice_authorized": False}, tmp_path)
    with pytest.raises(PermissionError, match="PORTRAIT_VOICE_CONSENT_REQUIRED"):
        cr.execute_digital_human_talking_head(comfy, [img, aud], {}, tmp_path)

    with pytest.raises(PermissionError, match="PORTRAIT_BRAND_CONSENT_REQUIRED"):
        cr.execute_element_swap_remake(comfy, [vid, img], {"portrait_brand_authorized": False}, tmp_path)
    with pytest.raises(PermissionError, match="PORTRAIT_BRAND_CONSENT_REQUIRED"):
        cr.execute_element_swap_remake(comfy, [vid, img], {}, tmp_path)


def test_honest_missing_nodes_and_missing_weights_errors(tmp_path: Path, monkeypatch):
    src = tmp_path / "shot.png"
    src.write_bytes(b"\x89PNG\r\n\x1a\n")
    monkeypatch.setattr(cr, "upload_image_to_comfyui", lambda _u, n, _b: n)

    # 1. Missing ComfyUI node -> honest Chinese RuntimeError naming exact missing node
    monkeypatch.setattr(cr, "validate_workflow_against_object_info", lambda _u, _wf: ["EmptyQwenImageLayeredLatentImage"])
    with pytest.raises(RuntimeError, match="WAITING_NODE.*EmptyQwenImageLayeredLatentImage"):
        cr.execute_image_decompose_layers({"reachable": True, "url": "http://127.0.0.1:8188"}, [src], {"layer_count": 4}, tmp_path)

    # 2. Missing model weights -> honest Chinese RuntimeError naming exact missing weight
    monkeypatch.setattr(cr, "validate_workflow_against_object_info", lambda _u, _wf: [])
    comfy_no_weights = {
        "reachable": True,
        "url": "http://127.0.0.1:8188",
        "unets": ["unrelated_model.safetensors"],
        "clips": ["qwen_2.5_vl_7b_fp8_scaled.safetensors"],
        "vaes": ["qwen_image_layered_vae.safetensors"],
    }
    with pytest.raises(RuntimeError, match="WAITING_MODEL.*qwen_image_layered_bf16.safetensors"):
        cr.execute_image_decompose_layers(comfy_no_weights, [src], {"layer_count": 4}, tmp_path)

    # 3. Unreachable ComfyUI -> WAITING_ENGINE
    with pytest.raises(RuntimeError, match="WAITING_ENGINE"):
        cr.execute_image_decompose_layers({"reachable": False, "url": "http://127.0.0.1:8188"}, [src], {"layer_count": 4}, tmp_path)


def test_mocked_execution_returns_all_rgba_layers_and_talking_head_and_swap(tmp_path: Path, monkeypatch):
    img = tmp_path / "src.png"
    aud = tmp_path / "voice.wav"
    vid = tmp_path / "drive.mp4"
    img.write_bytes(b"\x89PNG\r\n\x1a\nIMG")
    aud.write_bytes(b"RIFF\x00\x00\x00\x00WAVEAUD")
    vid.write_bytes(b"\x00\x00\x00\x18ftypmp42VID")

    monkeypatch.setattr(cr, "upload_image_to_comfyui", lambda _u, n, _b: f"up_{n}")
    monkeypatch.setattr(cr, "upload_audio_to_comfyui", lambda _u, n, _b: f"up_{n}")
    monkeypatch.setattr(cr, "upload_video_to_comfyui", lambda _u, n, _b: f"up_{n}")
    monkeypatch.setattr(cr, "validate_workflow_against_object_info", lambda _u, _wf: [])

    captured_wfs: list[dict] = []

    def _fake_submit(_url, wf, **_kw):
        captured_wfs.append(wf)
        if any(n["class_type"] == "EmptyQwenImageLayeredLatentImage" for n in wf.values()):
            return [
                {"filename": f"layer_{i}.png", "mime": "image/png", "bytes": f"RGBA{i}".encode(), "sha256": hashlib.sha256(f"RGBA{i}".encode()).hexdigest(), "size": 5}
                for i in range(4)
            ]
        return [{"filename": "out.mp4", "mime": "video/mp4", "bytes": b"MP4BYTES", "sha256": hashlib.sha256(b"MP4BYTES").hexdigest(), "size": 8}]

    monkeypatch.setattr(cr, "submit_and_wait_comfyui", _fake_submit)
    full_comfy = {
        "reachable": True,
        "url": "http://127.0.0.1:8188",
        "unets": ["qwen_image_layered_bf16.safetensors", "Wan2_1-I2V-14B-480p_fp8_e4m3fn_scaled_KJ.safetensors", "wan_animate_2_distill_int8_convrot.safetensors"],
        "clips": ["qwen_2.5_vl_7b_fp8_scaled.safetensors", "umt5_xxl_fp8_e4m3fn_scaled.safetensors"],
        "vaes": ["qwen_image_layered_vae.safetensors", "Wan2_1_VAE_bf16.safetensors"],
        "loras": ["lightx2v_I2V_14B_480p_cfg_step_distill_rank64_bf16.safetensors"],
        "clip_visions": ["clip_vision_h.safetensors"],
        "model_patches": ["wan2.1_infiniteTalk_multi_fp16.safetensors"],
        "audio_encoders": ["wav2vec2-chinese-base_fp16.safetensors"],
    }

    layers_arts, layers_tag = cr.execute_image_decompose_layers(full_comfy, [img], {"layer_count": 4}, tmp_path)
    assert len(layers_arts) == 4 and "layers=4" in layers_tag

    dh_arts, dh_tag = cr.execute_digital_human_talking_head(full_comfy, [img, aud], {"portrait_voice_authorized": True, "frames": 81}, tmp_path)
    assert len(dh_arts) == 1 and dh_arts[0]["mime"] == "video/mp4" and "infinitetalk" in dh_tag

    swap_arts, swap_tag = cr.execute_element_swap_remake(full_comfy, [vid, img], {"portrait_brand_authorized": True, "frames": 81}, tmp_path)
    assert len(swap_arts) == 1 and swap_arts[0]["mime"] == "video/mp4" and "wan-animate2" in swap_tag
    assert len(captured_wfs) == 3


def test_worker_entry_dispatches_all_three_wave4_operations(monkeypatch):
    """Verify worker_entry.py routes decompose_layers, digital_human, and element_swap to comfy_reinforce hooks."""
    import json
    import httpx
    import narralume_worker.worker_entry as we
    from adapters.gpu_discovery import classify_gpu_pool

    hw = {
        "hostname": "gpu-5080",
        "gpu_uuid": "GPU-WAVE4-TEST",
        "gpu_name": "NVIDIA GeForce RTX 5080",
        "vram_bytes": 16 * 1024**3,
        "ram_bytes": 64 * 1024**3,
        **classify_gpu_pool("NVIDIA GeForce RTX 5080", 16 * 1024**3),
    }
    monkeypatch.setattr(we, "probe_local_hardware", lambda: hw)
    monkeypatch.setattr(we, "probe_live_gpu_telemetry", lambda: {"vram_used_bytes": 0})
    monkeypatch.setattr(we, "discover_comfyui", lambda _u=None: {"reachable": True, "url": "http://127.0.0.1:8188"})
    monkeypatch.setattr(we, "discover_wangp", lambda: {"installed": False})

    called_ops: list[str] = []

    def _mk_stub(op_name: str, count: int):
        def _fn(comfy, input_files, params, work_dir, *, on_progress=None, cancel_event=None):
            called_ops.append(op_name)
            return (
                [
                    {
                        "filename": f"{op_name}_{i}.png" if op_name == "decompose_layers" else f"{op_name}.mp4",
                        "mime": "image/png" if op_name == "decompose_layers" else "video/mp4",
                        "bytes": f"OUT-{op_name}-{i}".encode(),
                        "sha256": hashlib.sha256(f"OUT-{op_name}-{i}".encode()).hexdigest(),
                        "size": 12,
                    }
                    for i in range(count)
                ],
                f"stub:{op_name}",
            )

        return _fn

    monkeypatch.setattr(we, "execute_image_decompose_layers", _mk_stub("decompose_layers", 3))
    monkeypatch.setattr(we, "execute_digital_human_talking_head", _mk_stub("digital_human", 1))
    monkeypatch.setattr(we, "execute_element_swap_remake", _mk_stub("element_swap", 1))

    agent = we.NarralumeWorkerAgent("http://mock.ctrl", worker_id="w-5080-wave4")
    cases = [
        ("image.generate", {"operation": "decompose_layers", "layer_count": 3}, 3),
        ("video.generate", {"operation": "digital_human", "portrait_voice_authorized": True}, 1),
        ("video.retake", {"operation": "element_swap", "portrait_brand_authorized": True}, 1),
    ]
    for idx, (kind, params, expected_cnt) in enumerate(cases):
        up_seq = {"n": 0}

        def _handler(req: httpx.Request, k=kind, p=params, i=idx, seq=up_seq) -> httpx.Response:
            path = req.url.path
            if path.endswith("/heartbeat"):
                return httpx.Response(200, json={"commands": []})
            if path.endswith("/lease"):
                return httpx.Response(
                    200,
                    json={
                        "job_id": f"job-{i}",
                        "attempt_id": f"att-{i}",
                        "fence": 1,
                        "download_refs": [],
                        "job_snapshot": {"kind": k, "project_id": "proj-w4", "input_assets": [], "params": p, "seed": 42},
                    },
                )
            if path.endswith("/events"):
                return httpx.Response(200, json={"ok": True})
            if path == "/api/v1/assets/uploads":
                seq["n"] += 1
                return httpx.Response(200, json={"upload_id": f"up-{seq['n']}"})
            if "/chunks/" in path:
                return httpx.Response(200, json={"ok": True})
            if path.endswith("/commit"):
                if "/uploads/" in path:
                    return httpx.Response(200, json={"id": f"asset-{seq['n']}"})
                body = json.loads(req.content.decode("utf-8"))
                return httpx.Response(200, json={"committed_ids": body["output_asset_ids"]})
            return httpx.Response(404)

        with httpx.Client(transport=httpx.MockTransport(_handler)) as cli:
            res = agent.poll_once(cli)
        assert res is not None and "error" not in res, f"Unexpected error on {kind}: {res}"
        assert len(res["output_asset_ids"]) == expected_cnt

    assert called_ops == ["decompose_layers", "digital_human", "element_swap"]


def test_r7_empty_prompt_clears_sample_prompts_and_validates_before_upload(tmp_path: Path, monkeypatch):
    """Regression for R7-BLOCK-6 (zero template prompt leakage) & R7-P1-1 (validate before uploading media)."""
    # 1. R7-BLOCK-6: Every official template MUST wipe built-in sample prompts when user prompt is empty
    wf_dec, _ = cr.build_decompose_layers_workflow("u.png", {"prompt": ""})
    assert "beautiful young woman" not in json.dumps(wf_dec)
    assert wf_dec["116"]["inputs"]["value"] == ""

    wf_dec_ctrl, _ = cr.build_decompose_layers_workflow("u.png", {"use_control": True, "prompt": ""})
    assert "guitar" not in json.dumps(wf_dec_ctrl)
    assert wf_dec_ctrl["83:6"]["inputs"]["text"] == ""

    wf_dh, _ = cr.build_digital_human_workflow("p.png", "v.wav", {"prompt": ""})
    assert "Two characters are talking" not in json.dumps(wf_dh)
    assert "single person speaking" in wf_dh["188:14"]["inputs"]["text"].lower()

    wf_anim, _ = cr.build_element_swap_workflow("v.mp4", "r.png", {"prompt": ""})
    assert "collectible action figure" not in json.dumps(wf_anim)
    assert "street dance" not in json.dumps(wf_anim)
    assert wf_anim["605"]["inputs"]["value"] == ""
    assert wf_anim["604"]["inputs"]["value"] == ""

    wf_scail, _ = cr.build_element_swap_workflow("v.mp4", "r.png", {"backend": "scail2", "prompt": "", "swap_target": "product"})
    assert "apple orchard" not in json.dumps(wf_scail)
    assert "handkerchief" not in json.dumps(wf_scail)
    assert wf_scail["213:3"]["inputs"]["text"] == ""
    assert wf_scail["213:191"]["inputs"]["text"] == "product"
    assert wf_scail["213:212"]["inputs"]["text"] == "product"

    # 2. R7-P1-1: Offline ComfyUI MUST fail fast with WAITING_ENGINE BEFORE uploading any files!
    img = tmp_path / "src.png"
    aud = tmp_path / "voice.wav"
    vid = tmp_path / "drive.mp4"
    img.write_bytes(b"\x89PNG\r\n\x1a\nIMG")
    aud.write_bytes(b"RIFF\x00\x00\x00\x00WAVEAUD")
    vid.write_bytes(b"\x00\x00\x00\x18ftypmp42VID")

    def _forbid_upload(*_a, **_kw):
        raise AssertionError("upload_*_to_comfyui must NOT be called when ComfyUI is unreachable!")

    monkeypatch.setattr(cr, "upload_image_to_comfyui", _forbid_upload)
    monkeypatch.setattr(cr, "upload_audio_to_comfyui", _forbid_upload)
    monkeypatch.setattr(cr, "upload_video_to_comfyui", _forbid_upload)

    offline_comfy = {"reachable": False, "url": "http://127.0.0.1:8188"}
    with pytest.raises(RuntimeError, match="WAITING_ENGINE"):
        cr.execute_image_decompose_layers(offline_comfy, [img], {"layer_count": 4}, tmp_path)
    with pytest.raises(RuntimeError, match="WAITING_ENGINE"):
        cr.execute_digital_human_talking_head(offline_comfy, [img, aud], {"portrait_voice_authorized": True}, tmp_path)
    with pytest.raises(RuntimeError, match="WAITING_ENGINE"):
        cr.execute_element_swap_remake(offline_comfy, [vid, img], {"portrait_brand_authorized": True}, tmp_path)


