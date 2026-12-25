"""Real call-chain regression tests for Third-Party Audit T01–T09 (Worker entry, VACE, H3 keyframes, model strictness, pluggable media verification)."""
from __future__ import annotations

import io
import json
from pathlib import Path
from typing import Any

import av
import httpx
import numpy as np
import pytest
from PIL import Image


def _make_valid_png_bytes(color: tuple[int, int, int] = (200, 80, 40)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), color).save(buf, format="PNG")
    return buf.getvalue()


def _make_valid_mp4_bytes(tmp_path: Path, name: str = "sample.mp4", color: tuple[int, int, int] = (40, 120, 200)) -> bytes:
    out = tmp_path / name
    with av.open(str(out), mode="w") as c:
        s = c.add_stream("libx264", rate=12)
        s.width, s.height, s.pix_fmt = 64, 64, "yuv420p"
        for _ in range(18):
            arr = np.full((64, 64, 3), color, dtype=np.uint8)
            for pkt in s.encode(av.VideoFrame.from_ndarray(arr, format="rgb24")):
                c.mux(pkt)
        for pkt in s.encode():
            c.mux(pkt)
    return out.read_bytes()


def test_t01_worker_poll_once_end_to_end_real_download_execute_upload_commit(tmp_path: Path, monkeypatch):
    """T01 P0: Real NarralumeWorkerAgent.poll_once executes lease -> download -> execute -> upload -> commit with ZERO NameError."""
    import narralume_worker.worker_entry as we

    png_bytes = _make_valid_png_bytes()
    mp4_bytes = _make_valid_mp4_bytes(tmp_path, "in_clip.mp4")
    events_log: list[dict[str, Any]] = []
    committed_payload: dict[str, Any] = {}
    uploaded_chunks: dict[str, bytes] = {}

    def _make_transport(lease_payload: dict[str, Any], download_map: dict[str, tuple[int, str, bytes]]) -> httpx.MockTransport:
        def _handler(req: httpx.Request) -> httpx.Response:
            path = req.url.path
            if path.endswith("/heartbeat"):
                return httpx.Response(200, json={"commands": []})
            if path.endswith("/lease"):
                return httpx.Response(200, json=lease_payload)
            if path in download_map:
                st, ctype, body = download_map[path]
                return httpx.Response(st, headers={"content-type": ctype}, content=body)
            if path.endswith("/events"):
                events_log.append(json.loads(req.content.decode("utf-8")))
                return httpx.Response(200, json={"ok": True})
            if path.endswith("/assets/uploads"):
                return httpx.Response(200, json={"upload_id": "up-1"})
            if "/chunks/" in path:
                uploaded_chunks[path] = bytes(req.content)
                return httpx.Response(200, json={"ok": True})
            if path.endswith("/uploads/up-1/commit"):
                return httpx.Response(200, json={"id": "asset-out-1"})
            if path.endswith("/commit"):
                committed_payload.update(json.loads(req.content.decode("utf-8")))
                return httpx.Response(200, json={"state": "succeeded"})
            return httpx.Response(404, json={"detail": f"unhandled {path}"})

        return httpx.MockTransport(_handler)

    # 1. Positive real CPU media job via pluggable cli_template through REAL Worker.poll_once
    monkeypatch.setattr(we, "probe_local_hardware", lambda: {
        "pool": "aux_cuda", "hostname": "test-aux", "gpu_uuid": "gpu-aux-1",
        "gpu_name": "RTX 3050", "vram_bytes": 8 * 1024**3, "ram_bytes": 16 * 1024**3,
        "allow_tasks": ["audio.*", "asr.*", "media.*", "quality.*"], "deny_tasks": ["video.*"], "acceleration": {},
    })
    monkeypatch.setattr(we, "probe_live_gpu_telemetry", lambda: {"vram_used_bytes": 0, "vram_free_bytes": 8 * 1024**3})
    agent = we.NarralumeWorkerAgent("http://mock.ctrl", worker_id="w-aux-t01")
    lease_ok = {
        "job_id": "job-t01-ok",
        "attempt_id": "att-1",
        "fence": 1,
        "download_refs": ["/api/v1/assets/a1/content"],
        "job_snapshot": {
            "kind": "media.proxy",
            "project_id": "proj-1",
            "input_assets": ["a1"],
            "params": {
                "engine_spec": {
                    "id": "real-mp4-copy-cli",
                    "runner_kind": "cli_template",
                    "output_mime": "video/mp4",
                    "command_template": ["{python}", "-c", "import shutil, sys; shutil.copyfile(sys.argv[1], sys.argv[2])", "{video}", "{out}"],
                }
            },
        },
    }
    tr_ok = _make_transport(lease_ok, {"/api/v1/assets/a1/content": (200, "video/mp4", mp4_bytes)})
    with httpx.Client(transport=tr_ok) as cli:
        res = agent.poll_once(cli)
    assert res is not None and "error" not in res
    assert res["output_asset_ids"] == ["asset-out-1"]
    assert committed_payload["output_asset_ids"] == ["asset-out-1"]
    assert len(committed_payload["output_hashes"][0]) == 64
    assert any(e["state"] == "running" for e in events_log)
    assert not any(e["state"] == "failed" for e in events_log)

    # 2. Negative test: HTTP 404 input download MUST fail explicitly (never silently drop input & shift indices!)
    events_log.clear()
    lease_404 = {
        **lease_ok,
        "job_id": "job-t01-404",
        "download_refs": ["/api/v1/assets/missing/content", "/api/v1/assets/a2/content"],
        "job_snapshot": {**lease_ok["job_snapshot"], "input_assets": ["missing", "a2"]},
    }
    tr_404 = _make_transport(lease_404, {
        "/api/v1/assets/missing/content": (404, "application/json", b"{}"),
        "/api/v1/assets/a2/content": (200, "image/png", png_bytes),
    })
    with httpx.Client(transport=tr_404) as cli:
        res_bad = agent.poll_once(cli)
    assert res_bad is not None and "error" in res_bad and "下载失败" in res_bad["error"]
    assert any(e["state"] == "failed" for e in events_log)


def test_t02_t03_t07_video_retake_vace_signature_control_video_and_id_based_mask(tmp_path: Path, monkeypatch):
    """T02/T03/T07: Real execute_localized_video_retake -> build_wan_vace_video_edit_workflow with control_video, drive_video & ID-mapped mask."""
    import adapters.video_retake as vr

    orig_mp4 = tmp_path / "input_0.mp4"
    orig_mp4.write_bytes(_make_valid_mp4_bytes(tmp_path, "src_v.mp4", (30, 80, 180)))
    mask_png = tmp_path / "input_1.png"  # Note: NO "mask" substring in filename!
    mask_png.write_bytes(_make_valid_png_bytes((255, 255, 255)))
    ref_png = tmp_path / "input_2.png"
    ref_png.write_bytes(_make_valid_png_bytes((20, 200, 90)))
    drive_mp4 = tmp_path / "input_3.mp4"
    drive_mp4.write_bytes(_make_valid_mp4_bytes(tmp_path, "drv_v.mp4", (200, 40, 60)))
    out_gen_bytes = _make_valid_mp4_bytes(tmp_path, "gen_v.mp4", (180, 180, 40))

    submitted_workflows: list[dict[str, Any]] = []
    uploaded_files: list[str] = []

    def _fake_upload(url: str, name: str, raw: bytes) -> str:
        uploaded_files.append(name)
        return f"up_{len(uploaded_files)}_{name}"

    def _fake_submit(url: str, wf: dict[str, Any], on_progress=None, **kw) -> list[dict[str, Any]]:
        submitted_workflows.append(wf)
        return [{"filename": "out.mp4", "mime": "video/mp4", "bytes": out_gen_bytes, "sha256": "a" * 64, "size": len(out_gen_bytes)}]

    monkeypatch.setattr(vr, "upload_image_to_comfyui", _fake_upload)
    monkeypatch.setattr(vr, "upload_video_to_comfyui", _fake_upload)
    monkeypatch.setattr(vr, "validate_workflow_against_object_info", lambda url, wf: [])
    monkeypatch.setattr(vr, "submit_and_wait_comfyui", _fake_submit)

    comfy_cat = {
        "reachable": True,
        "url": "http://127.0.0.1:8189",
        "has_wan_vace": True,
        "has_wan_animate": True,
        "has_wan_fl2v": True,
        "has_minimax_remover": True,
        "unets": ["Wan2_1-MiniMaxRemover_1_3B_fp16.safetensors", "wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors"],
        "clips": ["umt5_xxl_fp8.safetensors"],
        "vaes": ["wan_2.1_vae.safetensors"],
    }
    id_map = {"vid-src": orig_mp4, "img-mask": mask_png, "img-ref": ref_png, "vid-drive": drive_mp4}

    # 1. `add_object` MUST enter VACE with real LoadVideo -> GetVideoComponents -> WanVaceToVideo.control_video & ID-resolved mask!
    arts_add, tag_add = vr.execute_localized_video_retake(
        comfy_cat,
        [orig_mp4, mask_png, ref_png],
        "add red lantern on table",
        {"edit_mode": "add_object", "source_video_asset_id": "vid-src", "mask_asset_id": "img-mask", "ref_image_asset_id": "img-ref", "edit_start_s": 0.0, "edit_end_s": 1.0, "width": 320, "height": 240, "fps": 12.0},
        tmp_path / "work_add",
        asset_files_by_id=id_map,
    )
    assert arts_add and "wan_vace_add_object" in tag_add
    wf_add = submitted_workflows[-1]
    assert wf_add["6"]["class_type"] == "WanVaceToVideo"
    assert wf_add["13"]["class_type"] == "LoadVideo"
    assert wf_add["14"]["class_type"] == "GetVideoComponents"
    assert wf_add["6"]["inputs"]["control_video"] == ["14", 0]
    assert wf_add["6"]["inputs"]["control_masks"] == ["11", 0]
    assert wf_add["11"]["inputs"]["image"].endswith("input_1.png")

    # 2. `motion_transfer` with separate driving video wires pose_video & face_video on WanAnimateToVideo to drive_video!
    arts_mt, tag_mt = vr.execute_localized_video_retake(
        comfy_cat,
        [orig_mp4, mask_png, ref_png, drive_mp4],
        "transfer dance motion",
        {"edit_mode": "motion_transfer", "source_video_asset_id": "vid-src", "drive_video_asset_id": "vid-drive", "mask_asset_id": "img-mask", "ref_image_asset_id": "img-ref", "edit_start_s": 0.0, "edit_end_s": 1.0, "width": 320, "height": 240, "fps": 12.0},
        tmp_path / "work_mt",
        asset_files_by_id=id_map,
    )
    assert arts_mt and "wan_animate_motion_transfer" in tag_mt
    wf_mt = submitted_workflows[-1]
    assert wf_mt["6"]["class_type"] == "WanAnimateToVideo"
    assert wf_mt["6"]["inputs"]["pose_video"] == ["14", 0]
    assert "retake_drive_win.mp4" in wf_mt["13"]["inputs"]["file"]

    # 3. Piecewise-linear multi-keyframe mask expression uses middle keyframes (not just first & last)
    expr = vr._piecewise_kf_expr([{"t": 0.0, "x": 10}, {"t": 0.5, "x": 200}, {"t": 1.0, "x": 50}], "x", 10, 1.0)
    assert "between(t,0.000,0.500)" in expr and "200.0" in expr


def test_t04_worker_poll_once_wires_minimax_h3_guide_keyframes(tmp_path: Path, monkeypatch):
    """T04 P1: Real Worker.poll_once converts `keyframe_asset_ids` into MiniMaxH3AddGuide nodes with monotonic frame_idx."""
    import narralume_worker.worker_entry as we

    png_bytes = _make_valid_png_bytes()
    mp4_bytes = _make_valid_mp4_bytes(tmp_path, "h3_out.mp4")
    captured_wf: dict[str, Any] = {}

    monkeypatch.setattr(we, "probe_local_hardware", lambda: {
        "pool": "video", "hostname": "test-5070", "gpu_uuid": "gpu-5070-1",
        "gpu_name": "RTX 5070 Ti", "vram_bytes": 16 * 1024**3, "ram_bytes": 64 * 1024**3,
        "allow_tasks": ["video.*", "image.*"], "deny_tasks": ["audio.*"], "acceleration": {},
    })
    monkeypatch.setattr(we, "probe_live_gpu_telemetry", lambda: {"vram_used_bytes": 1024, "vram_free_bytes": 15 * 1024**3})
    monkeypatch.setattr(we, "discover_wangp", lambda: {"installed": False})
    monkeypatch.setattr(we, "discover_comfyui", lambda url=None: {
        "reachable": True, "url": "http://127.0.0.1:8189",
        "has_minimax_h3": True, "has_minimax_h3_ref": True, "has_minimax_add_guide": True, "has_separate_av": True,
        "unets": ["minimax_h3_fl2va_nvfp4.safetensors"], "clips": ["qwen3vl_32b_minimax_h3.safetensors"],
        "vaes": ["minimax_h3_video_vae_fp16.safetensors", "minimax_h3_audio_vae.safetensors"],
        "loras": ["minimax_h3_fl2v_turbo_8step.safetensors"], "checkpoints": [],
    })
    monkeypatch.setattr(we, "upload_image_to_comfyui", lambda url, name, raw: f"comfy_{name}")
    monkeypatch.setattr(we, "validate_workflow_against_object_info", lambda url, wf: [])

    def _capture_submit(url, wf, on_progress=None, **kw):
        captured_wf.update(wf)
        return [{"filename": "h3.mp4", "mime": "video/mp4", "bytes": mp4_bytes, "sha256": "b" * 64, "size": len(mp4_bytes)}]

    monkeypatch.setattr(we, "submit_and_wait_comfyui", _capture_submit)

    lease = {
        "job_id": "job-h3-kf", "attempt_id": "att-kf", "fence": 1,
        "download_refs": ["/dl/kf1", "/dl/kf2", "/dl/kf3"],
        "job_snapshot": {
            "kind": "video.generate", "project_id": "proj-1",
            "input_assets": ["kf1", "kf2", "kf3"],
            "params": {"engine": "minimax_h3", "prompt": "lighthouse sunrise", "keyframe_asset_ids": ["kf1", "kf2", "kf3"], "target_duration_seconds": 3.0},
        },
    }

    def _handler(req: httpx.Request) -> httpx.Response:
        p = req.url.path
        if p.endswith("/heartbeat"):
            return httpx.Response(200, json={"commands": []})
        if p.endswith("/lease"):
            return httpx.Response(200, json=lease)
        if p.startswith("/dl/"):
            return httpx.Response(200, headers={"content-type": "image/png"}, content=png_bytes)
        if p.endswith("/assets/uploads"):
            return httpx.Response(200, json={"upload_id": "up-kf"})
        if "/chunks/" in p:
            return httpx.Response(200, json={"ok": True})
        if p.endswith("/uploads/up-kf/commit"):
            return httpx.Response(200, json={"id": "vid-h3-1"})
        return httpx.Response(200, json={"ok": True})

    agent = we.NarralumeWorkerAgent("http://mock.ctrl", worker_id="w-5070-t04")
    with httpx.Client(transport=httpx.MockTransport(_handler)) as cli:
        res = agent.poll_once(cli)
    assert res is not None and "error" not in res
    guides = [n for n in captured_wf.values() if isinstance(n, dict) and n.get("class_type") == "MiniMaxH3AddGuide"]
    assert len(guides) == 3
    indices = [int(g["inputs"]["frame_idx"]) for g in guides]
    assert indices[0] == 0 and indices[0] < indices[1] < indices[2]


def test_t08_strict_model_override_never_silently_swaps_and_qwen_negative_prompt():
    """T08 P0/P1: Explicit missing model_override MUST raise WAITING_MODEL; Qwen edit binds negative_prompt."""
    from adapters.comfy_advanced import build_image_edit_workflow
    from adapters.comfy_runner import build_live_image_workflow, build_live_video_workflow

    cat = {
        "checkpoints": ["flux1-schnell-fp8.safetensors"],
        "unets": ["qwen_image_edit_2511_fp8.safetensors", "wan2.2_i2v_low_noise_14B_fp8.safetensors"],
        "clips": ["qwen_2.5_vl_7b.safetensors", "umt5_xxl_fp8.safetensors"],
        "vaes": ["qwen_image_vae.safetensors", "wan_2.1_vae.safetensors"],
        "loras": [],
        "has_qwen_edit": True,
        "has_wan_i2v": True,
        "has_create_video": True,
        "has_save_video": True,
    }
    with pytest.raises(RuntimeError, match="WAITING_MODEL"):
        build_live_image_workflow("lighthouse", cat, model_override="missing_selected.safetensors")
    with pytest.raises(RuntimeError, match="WAITING_MODEL"):
        build_live_video_workflow("ocean waves", cat, model_override="missing_video.safetensors")
    with pytest.raises(RuntimeError, match="WAITING_MODEL"):
        build_image_edit_workflow("change sky", cat, "src.png", model_override="missing_edit.safetensors")

    wf_q, _ = build_image_edit_workflow("change sky to sunset", cat, "src.png", negative_prompt="ugly neon artifacts")
    assert wf_q["9"]["inputs"]["prompt"] == "ugly neon artifacts"


def test_t09_pluggable_executor_rejects_corrupt_media_and_isolates_runs(tmp_path: Path):
    """T09 P0: Pluggable executor rejects non-media bytes claiming video/audio/image while allowing JSON/weights and isolating stale files."""
    from adapters.pluggable_executor import execute_pluggable_engine

    # 1. Corrupt bytes claiming video/mp4 -> REJECTED!
    bad_video_spec = {
        "id": "audit-invalid-video",
        "runner_kind": "cli_template",
        "output_mime": "video/mp4",
        "command_template": ["{python}", "-c", "import pathlib, sys; pathlib.Path(sys.argv[1]).write_bytes(b'NOT_A_VIDEO')", "{out}"],
    }
    with pytest.raises(RuntimeError, match="INVALID_MEDIA_OUTPUT"):
        execute_pluggable_engine(bad_video_spec, "audio.lip", {}, [], tmp_path / "w_bad_vid")

    # 2. Corrupt bytes claiming audio/wav & image/png -> REJECTED!
    bad_audio_spec = {**bad_video_spec, "id": "audit-invalid-audio", "output_mime": "audio/wav"}
    with pytest.raises(RuntimeError, match="INVALID_MEDIA_OUTPUT"):
        execute_pluggable_engine(bad_audio_spec, "audio.tts", {}, [], tmp_path / "w_bad_aud")

    bad_img_spec = {**bad_video_spec, "id": "audit-invalid-img", "output_mime": "image/png"}
    with pytest.raises(RuntimeError, match="INVALID_MEDIA_OUTPUT"):
        execute_pluggable_engine(bad_img_spec, "image.generate", {}, [], tmp_path / "w_bad_img")

    # 3. Valid JSON receipt & binary weights remain allowed
    json_spec = {
        "id": "valid-receipt",
        "runner_kind": "cli_template",
        "output_mime": "application/json",
        "command_template": ["{python}", "-c", "import pathlib, sys; pathlib.Path(sys.argv[1]).write_text('{\"ok\":true}')", "{out}"],
    }
    res_j = execute_pluggable_engine(json_spec, "asr.transcribe", {}, [], tmp_path / "w_json")
    assert res_j is not None and res_j[0][0]["mime"] == "application/json"

    # 4. Stale valid MP4 sitting in work_dir MUST NOT be picked up by a silent no-output CLI run!
    shared_dir = tmp_path / "shared_work"
    shared_dir.mkdir(parents=True, exist_ok=True)
    (shared_dir / "stale_previous.mp4").write_bytes(_make_valid_mp4_bytes(tmp_path, "stale.mp4"))
    noop_spec = {
        "id": "silent-noop",
        "runner_kind": "cli_template",
        "output_mime": "video/mp4",
        "command_template": ["{python}", "-c", "pass"],
    }
    with pytest.raises(RuntimeError, match="未产出目标文件"):
        execute_pluggable_engine(noop_spec, "video.generate", {}, [], shared_dir)


def test_t10_comfyui_ws_preview_listener_parses_progress_and_binary_frames():
    """T10: Official ComfyUI /ws?clientId= listener decodes JSON progress + binary event=1 PNG/JPEG frames & throttles bursts."""
    import json
    import struct
    import threading
    import time
    from websockets.sync.server import serve as ws_serve
    from adapters.comfy_http import _start_comfyui_ws_preview_listener

    png_bytes = _make_valid_png_bytes()
    progress_events: list[tuple[float, str]] = []
    preview_events: list[tuple[bytes, int, int, str]] = []
    done_ev = threading.Event()
    prompt_ref = ["prompt-t10-001"]

    def _ws_handler(ws):
        ws.send(json.dumps({"type": "progress", "data": {"prompt_id": "prompt-t10-001", "value": 4, "max": 20}}))
        # Binary preview frame: event=1 (PREVIEW_IMAGE), fmt=2 (PNG)
        ws.send(struct.pack(">II", 1, 2) + png_bytes)
        # Immediate burst frame (<1.2s) MUST be throttled
        ws.send(struct.pack(">II", 1, 1) + b"\xff\xd8\xff\xe0burst")
        time.sleep(0.15)
        ws.send(json.dumps({"type": "executing", "data": {"prompt_id": "prompt-t10-001", "node": None}}))
        done_ev.wait(timeout=3.0)

    stop_ev = threading.Event()
    with ws_serve(_ws_handler, "127.0.0.1", 0) as server:
        port = server.socket.getsockname()[1]
        srv_th = threading.Thread(target=server.serve_forever, daemon=True)
        srv_th.start()
        try:
            th = _start_comfyui_ws_preview_listener(
                f"http://127.0.0.1:{port}",
                "cid-t10",
                prompt_ref,
                lambda pct, msg: progress_events.append((pct, msg)),
                lambda raw, step, total, mime: preview_events.append((raw, step, total, mime)),
                stop_ev,
            )
            assert th is not None
            th.join(timeout=4.0)
        finally:
            done_ev.set()
            stop_ev.set()
            server.shutdown()

    assert any("4/20" in msg for _, msg in progress_events), f"missing progress 4/20: {progress_events}"
    assert len(preview_events) == 1, f"expected 1 throttled preview frame, got {len(preview_events)}"
    raw, step, total, mime = preview_events[0]
    assert raw == png_bytes and step == 4 and total == 20 and mime == "image/png"
