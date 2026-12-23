"""Live RTX 5070 Ti GPU Verification for Waves 2–4 Capabilities (v3.2).

Verifies on REAL local ComfyUI 0.48 (http://127.0.0.1:8189) + PyAV + FFmpeg:
  1. MiniMax H3 FL2VA Native Audio+Video Generation (with LTXVSeparateAVLatent -> MP4 video+audio)
  2. Qwen-Image-Edit-2511 4-step Multi-Ref + Mask Protected-Region Enforcement (ImageCompositeMasked)
  3. Brand Kit Deterministic RGBA Overlays (title_card + dynamic_chart) + Smart Reframe 16:9->9:16

Saves all generated artifacts and machine-readable proof to test-results/live-waves-v32/.
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path
from typing import Any

import av
import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "services/controller"))
sys.path.insert(0, str(ROOT / "services/worker"))
import adapters  # noqa: E402

adapters.__path__.extend([str(ROOT / "services/controller/adapters"), str(ROOT / "services/worker/adapters")])

from adapters.brand_motion import render_brand_graphic_png
from adapters.comfy_advanced import build_image_edit_workflow, validate_workflow_against_object_info
from adapters.comfy_runner import (
    build_live_image_workflow,
    build_minimax_h3_video_workflow,
    discover_comfyui,
    submit_and_wait_comfyui,
    upload_image_to_comfyui,
)
from adapters.smart_reframe import extract_audio_only, smart_reframe_video

COMFY_URL = "http://127.0.0.1:8189"
OUT_DIR = ROOT / "test-results" / "live-waves-v32"
OUT_DIR.mkdir(parents=True, exist_ok=True)


def _probe_av_streams(media_path: Path) -> dict[str, Any]:
    out: dict[str, Any] = {"file": str(media_path), "bytes": media_path.stat().st_size, "video": None, "audio": None}
    with av.open(str(media_path)) as container:
        vs = next((s for s in container.streams if s.type == "video"), None)
        as_ = next((s for s in container.streams if s.type == "audio"), None)
        if vs is not None:
            v_frames = 0
            for _ in container.decode(vs):
                v_frames += 1
            out["video"] = {"width": vs.width, "height": vs.height, "frames_decoded": v_frames, "codec": vs.codec_context.name}
    with av.open(str(media_path)) as container:
        as_ = next((s for s in container.streams if s.type == "audio"), None)
        if as_ is not None:
            samples = []
            for af in container.decode(as_):
                arr = af.to_ndarray().astype(np.float32)
                samples.append(arr.reshape(-1))
            if samples:
                cat = np.concatenate(samples)
                rms = float(np.sqrt(np.mean(cat * cat)))
            else:
                rms = 0.0
            out["audio"] = {"sample_rate": as_.sample_rate, "channels": as_.channels, "rms": round(rms, 6), "codec": as_.codec_context.name}
    return out


def main() -> int:
    report: dict[str, Any] = {"comfy_url": COMFY_URL, "started_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "tests": {}}
    cat = discover_comfyui(COMFY_URL)
    report["catalog_summary"] = {
        "has_minimax_h3": cat.get("has_minimax_h3"),
        "has_minimax_h3_ref": cat.get("has_minimax_h3_ref"),
        "has_separate_av": cat.get("has_separate_av"),
        "has_qwen_edit": cat.get("has_qwen_edit"),
        "has_composite_masked": cat.get("has_composite_masked"),
        "has_outpaint": cat.get("has_outpaint"),
        "has_wan_move_track": cat.get("has_wan_move_track"),
        "camera_poses_count": len(cat.get("camera_poses") or []),
    }
    print("[CATALOG]", json.dumps(report["catalog_summary"], ensure_ascii=False))

    # --- STEP 0: Generate crisp 1024x576 portrait keyframe via FLUX.1-schnell (fast seed image for Tests 1 & 2) ---
    t0 = time.perf_counter()
    wf_img, img_model = build_live_image_workflow(
        "cinematic medium close-up portrait of a young woman wearing a dark rust coat standing by a calm misty harbor at twilight, soft natural key light, sharp focus, 35mm film grain",
        cat,
        width=1024,
        height=576,
        seed=202604,
    )
    img_arts = submit_and_wait_comfyui(COMFY_URL, wf_img, timeout_s=180.0)
    img_bytes = img_arts[0]["bytes"]
    src_img_path = OUT_DIR / "01_source_keyframe.png"
    src_img_path.write_bytes(img_bytes)
    print(f"[STEP 0] FLUX keyframe generated in {time.perf_counter()-t0:.1f}s ({len(img_bytes)} bytes, model={img_model})")
    report["tests"]["source_keyframe"] = {"ok": True, "model": img_model, "bytes": len(img_bytes), "elapsed_s": round(time.perf_counter() - t0, 2)}

    # --- TEST 1: Qwen-Image-Edit-2511 4-step Multi-Ref + Mask Protected-Region Enforcement (A04-03, A05-04/05, A28-04) ---
    t1 = time.perf_counter()
    # Create a clean binary mask: center rectangle edited (white=255), outer frame strictly protected (black=0)
    src_pil = Image.open(src_img_path).convert("RGB")
    w_img, h_img = src_pil.size
    mask_img = Image.new("L", (w_img, h_img), 0)
    mdraw = ImageDraw.Draw(mask_img)
    mx0, my0, mx1, my1 = int(w_img * 0.30), int(h_img * 0.25), int(w_img * 0.70), int(h_img * 0.75)
    mdraw.rectangle([mx0, my0, mx1, my1], fill=255)
    mask_path = OUT_DIR / "02_edit_mask.png"
    mask_img.save(mask_path)

    # Create a distinct style/accessory secondary reference image (golden lantern glow swatch)
    ref2 = Image.new("RGB", (512, 512), (24, 30, 48))
    rdraw = ImageDraw.Draw(ref2)
    rdraw.ellipse([128, 128, 384, 384], fill=(240, 175, 70))
    ref2_path = OUT_DIR / "02_ref_lantern.png"
    ref2.save(ref2_path)

    up_src = upload_image_to_comfyui(COMFY_URL, "nrlm_v32_src.png", src_img_path.read_bytes())
    up_mask = upload_image_to_comfyui(COMFY_URL, "nrlm_v32_mask.png", mask_path.read_bytes())
    up_ref2 = upload_image_to_comfyui(COMFY_URL, "nrlm_v32_ref2.png", ref2_path.read_bytes())

    wf_edit, edit_model = build_image_edit_workflow(
        "add a warm glowing amber handheld lantern and bright golden scarf in the center region while preserving the background harbor",
        cat,
        up_src,
        mask_image_name=up_mask,
        extra_ref_image_names=[up_ref2],
        protect_unmasked=True,
        seed=202605,
    )
    missing_edit = validate_workflow_against_object_info(COMFY_URL, wf_edit)
    assert not missing_edit, f"Missing nodes in Qwen edit workflow: {missing_edit}"
    edit_arts = submit_and_wait_comfyui(COMFY_URL, wf_edit, timeout_s=300.0)
    edit_bytes = edit_arts[0]["bytes"]
    edit_path = OUT_DIR / "02_qwen_masked_multiref_edit.png"
    edit_path.write_bytes(edit_bytes)

    # Verify pixel-level preservation outside mask vs change inside mask!
    edited_pil = Image.open(edit_path).convert("RGB")
    src_resized = src_pil.resize(edited_pil.size, Image.Resampling.LANCZOS)
    mask_resized = mask_img.resize(edited_pil.size, Image.Resampling.NEAREST)
    a_src = np.asarray(src_resized, dtype=np.float32)
    a_edt = np.asarray(edited_pil, dtype=np.float32)
    a_msk = np.asarray(mask_resized) > 127
    outside_mae = float(np.mean(np.abs(a_src[~a_msk] - a_edt[~a_msk])))
    inside_mae = float(np.mean(np.abs(a_src[a_msk] - a_edt[a_msk])))
    print(f"[TEST 1] Qwen Multi-Ref Masked Edit in {time.perf_counter()-t1:.1f}s (model={edit_model}, outside_MAE={outside_mae:.2f}, inside_MAE={inside_mae:.2f})")
    report["tests"]["qwen_multiref_masked_edit"] = {
        "ok": inside_mae > 3.0 and outside_mae < 8.0,
        "model": edit_model,
        "output_size": list(edited_pil.size),
        "outside_unmasked_mae": round(outside_mae, 3),
        "inside_masked_mae": round(inside_mae, 3),
        "elapsed_s": round(time.perf_counter() - t1, 2),
        "artifact": str(edit_path),
    }

    # --- TEST 2: MiniMax H3 FL2VA Native Audio+Video Sync (LTXVSeparateAVLatent) ---
    t2 = time.perf_counter()
    wf_h3, h3_model = build_minimax_h3_video_workflow(
        "The young woman slowly turns toward the camera by the harbor as gentle ocean waves lap against the pier and soft twilight wind blows across her coat, natural atmospheric harbor sound.",
        cat,
        start_image_name=up_src,
        width=640,
        height=384,
        duration_seconds=2.5,
        seed=202606,
    )
    missing_h3 = validate_workflow_against_object_info(COMFY_URL, wf_h3)
    assert not missing_h3, f"Missing nodes in MiniMax H3 workflow: {missing_h3}"
    h3_arts = submit_and_wait_comfyui(COMFY_URL, wf_h3, timeout_s=600.0)
    h3_bytes, h3_mime = h3_arts[0]["bytes"], h3_arts[0]["mime"]
    h3_path = OUT_DIR / "03_minimax_h3_native_av.mp4"
    h3_path.write_bytes(h3_bytes)
    h3_probe = _probe_av_streams(h3_path)
    print(f"[TEST 2] MiniMax H3 Native AV in {time.perf_counter()-t2:.1f}s ({json.dumps(h3_probe, ensure_ascii=False)})")
    report["tests"]["minimax_h3_native_av"] = {
        "ok": bool(h3_probe["video"] and h3_probe["video"]["frames_decoded"] >= 16 and h3_probe["audio"] and h3_probe["audio"]["rms"] > 1e-5),
        "model": h3_model,
        "mime": h3_mime,
        "probe": h3_probe,
        "elapsed_s": round(time.perf_counter() - t2, 2),
        "artifact": str(h3_path),
    }

    # --- TEST 3: Deterministic Brand RGBA Overlays + Smart YuNet Face-Centered 16:9->9:16 Reframe + Standalone Audio ---
    t3 = time.perf_counter()
    title_png = render_brand_graphic_png("title_card", {"title": "叙光 NARRALUME · 海岸微光", "subtitle": "MiniMax H3 原生音画同步实测成片"})
    chart_png = render_brand_graphic_png("dynamic_chart", {"title": "RTX 5070 Ti 实测指标", "data": [{"label": "FLUX", "value": 92}, {"label": "Qwen", "value": 96}, {"label": "H3 AV", "value": 99}]})
    (OUT_DIR / "04_brand_title_card.png").write_bytes(title_png)
    (OUT_DIR / "04_brand_dynamic_chart.png").write_bytes(chart_png)

    reframe_path = OUT_DIR / "05_smart_reframe_9x16.mp4"
    rf_res = smart_reframe_video(h3_path, reframe_path, target_aspect="9:16", smart_track=True)
    rf_probe = _probe_av_streams(reframe_path)

    wav_path = OUT_DIR / "06_extracted_master_audio.wav"
    audio_res = extract_audio_only(h3_path, wav_path, fmt="wav")
    print(f"[TEST 3] Brand Overlays + Smart Reframe ({rf_res['framing_method']}, cx={rf_res['subject_center_x']}) + WAV ({audio_res['bytes']} bytes) in {time.perf_counter()-t3:.1f}s")
    report["tests"]["brand_reframe_audio"] = {
        "ok": bool(rf_res["output_dims"] == [1080, 1920] and rf_probe["video"] and rf_probe["video"]["width"] == 1080 and audio_res["bytes"] > 10000 and not audio_res.get("synthesized_silence")),
        "reframe": {k: v for k, v in rf_res.items() if k != "probe"},
        "reframe_probe": rf_probe,
        "audio_export": audio_res,
        "brand_png_bytes": {"title_card": len(title_png), "dynamic_chart": len(chart_png)},
        "elapsed_s": round(time.perf_counter() - t3, 2),
    }

    all_ok = all(t.get("ok") for t in report["tests"].values())
    report["all_passed"] = all_ok
    (OUT_DIR / "evidence_v32.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print("[SUMMARY]", "ALL LIVE GPU TESTS PASSED!" if all_ok else "SOME TESTS FAILED!", str(OUT_DIR / "evidence_v32.json"))
    return 0 if all_ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
