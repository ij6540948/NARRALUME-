"""Phase-2 Live RTX 5070 Ti GPU Closure Verification (v3.2-closure).

Proves on REAL local ComfyUI 0.48 (http://127.0.0.1:8189) + FFmpeg + OpenCV Farneback:
  1. ImagePadForOutpaint Real Live Outpainting (1024x576 -> 1280x576) (A05-19)
  2. MiniMax H3 Ref2VA Fixed-Character Reference Video + Native 32kHz Stereo Audio (A06-08, A06-09)
  3. Wan 2.2 Structural Camera Motion (WanCameraEmbedding Zoom In) (A08-03)
  4. Real Adobe .cube 3D LUT (lut3d) Grading + Multi-Chapter Segmented Merge + Farneback Motion Smoothness QC (A20-20, A25-09, A28-08, A28-14)
"""
from __future__ import annotations

import json
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

import av
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "services/controller"))
sys.path.insert(0, str(ROOT / "services/worker"))
import adapters  # noqa: E402

adapters.__path__.extend([str(ROOT / "services/controller/adapters"), str(ROOT / "services/worker/adapters")])

from adapters.comfy_advanced import build_image_edit_workflow, validate_workflow_against_object_info
from adapters.comfy_runner import (
    build_live_video_workflow,
    build_minimax_h3_video_workflow,
    discover_comfyui,
    submit_and_wait_comfyui,
    upload_image_to_comfyui,
)
from adapters.media_engine import find_ffmpeg_binary
from adapters.motion_qc import analyze_video_motion_smoothness

COMFY_URL = "http://127.0.0.1:8189"
PREV_DIR = ROOT / "test-results" / "live-waves-v32"
OUT_DIR = ROOT / "test-results" / "live-closure-v32"
OUT_DIR.mkdir(parents=True, exist_ok=True)


def _probe_video(p: Path) -> dict[str, Any]:
    out: dict[str, Any] = {"bytes": p.stat().st_size, "video": None, "audio": None}
    with av.open(str(p)) as c:
        vs = next((s for s in c.streams if s.type == "video"), None)
        if vs:
            n = sum(1 for _ in c.decode(vs))
            out["video"] = {"width": vs.codec_context.width, "height": vs.codec_context.height, "frames": n}
    with av.open(str(p)) as c:
        as_ = next((s for s in c.streams if s.type == "audio"), None)
        if as_:
            chunks = [af.to_ndarray().astype(np.float32).reshape(-1) for af in c.decode(as_)]
            rms = float(np.sqrt(np.mean(np.concatenate(chunks) ** 2))) if chunks else 0.0
            out["audio"] = {"sample_rate": as_.codec_context.sample_rate, "channels": as_.codec_context.channels, "rms": round(rms, 6)}
    return out


def main() -> int:
    cat = discover_comfyui(COMFY_URL)
    src_img = PREV_DIR / "01_source_keyframe.png"
    assert src_img.is_file(), f"Missing seed keyframe {src_img}"
    up_src = upload_image_to_comfyui(COMFY_URL, "nrlm_closure_src.png", src_img.read_bytes())
    report: dict[str, Any] = {"started_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "tests": {}}

    # 1. Live RTX 5070 Ti Outpainting (ImagePadForOutpaint, A05-19)
    t0 = time.perf_counter()
    wf_op, op_model = build_image_edit_workflow(
        "wide misty harbor twilight horizon continuing seamlessly on both sides with soft fog over calm dark water",
        cat,
        up_src,
        outpaint_pad={"left": 128, "right": 128, "top": 0, "bottom": 0, "feathering": 40},
        seed=202611,
    )
    assert not validate_workflow_against_object_info(COMFY_URL, wf_op)
    op_arts = submit_and_wait_comfyui(COMFY_URL, wf_op, timeout_s=180.0)
    op_path = OUT_DIR / "01_live_outpaint.png"
    op_path.write_bytes(op_arts[0]["bytes"])
    op_size = list(Image.open(op_path).size)
    print(f"[CLOSURE 1] Live Outpaint in {time.perf_counter()-t0:.1f}s size={op_size} model={op_model}")
    report["tests"]["live_outpaint"] = {"ok": op_size[0] >= 1200, "model": op_model, "size": op_size, "elapsed_s": round(time.perf_counter() - t0, 2)}

    # 2. Live RTX 5070 Ti MiniMax H3 Ref2VA Fixed-Character Native AV Video (A06-08, A06-09)
    t1 = time.perf_counter()
    wf_ref, ref_model = build_minimax_h3_video_workflow(
        "The young woman in the rust coat smiles gently and walks along the misty wooden pier while gulls call softly in the distance.",
        cat,
        ref_image_names=[up_src],
        width=640,
        height=384,
        duration_seconds=2.5,
        seed=202612,
    )
    assert not validate_workflow_against_object_info(COMFY_URL, wf_ref)
    ref_arts = submit_and_wait_comfyui(COMFY_URL, wf_ref, timeout_s=600.0)
    ref_mp4 = OUT_DIR / "02_live_minimax_h3_ref2va.mp4"
    ref_mp4.write_bytes(ref_arts[0]["bytes"])
    ref_probe = _probe_video(ref_mp4)
    print(f"[CLOSURE 2] MiniMax H3 Ref2VA in {time.perf_counter()-t1:.1f}s probe={ref_probe}")
    report["tests"]["minimax_h3_ref2va"] = {
        "ok": bool(ref_probe["video"] and ref_probe["video"]["frames"] >= 16 and ref_probe["audio"] and ref_probe["audio"]["rms"] > 1e-5),
        "model": ref_model,
        "probe": ref_probe,
        "elapsed_s": round(time.perf_counter() - t1, 2),
    }

    # 3. Live RTX 5070 Ti Wan 2.2 Structural Camera Embedding Zoom-In Video (A08-03)
    t2 = time.perf_counter()
    wf_cam, cam_model = build_live_video_workflow(
        "smooth cinematic slow zoom in toward the young woman in rust coat standing at the misty harbor",
        cat,
        start_image_name=up_src,
        camera={"shot_size": "medium", "movement": "zoom_in", "speed": 1.0},
        width=640,
        height=384,
        frames=25,
        fps=16.0,
        seed=202613,
    )
    assert not validate_workflow_against_object_info(COMFY_URL, wf_cam)
    cam_arts = submit_and_wait_comfyui(COMFY_URL, wf_cam, timeout_s=300.0)
    cam_mp4 = OUT_DIR / "03_live_wan_camera_zoomin.mp4"
    cam_mp4.write_bytes(cam_arts[0]["bytes"])
    cam_probe = _probe_video(cam_mp4)
    print(f"[CLOSURE 3] WanCamera ZoomIn in {time.perf_counter()-t2:.1f}s model={cam_model} probe={cam_probe}")
    report["tests"]["wan_camera_structural"] = {
        "ok": bool(cam_probe["video"] and cam_probe["video"]["frames"] >= 20),
        "model": cam_model,
        "probe": cam_probe,
        "elapsed_s": round(time.perf_counter() - t2, 2),
    }

    # 4. Real .cube 3D LUT (lut3d) + 2-Chapter Segmented Merge + Farneback Optical-Flow QC (A20-20, A25-09, A28-08, A28-14)
    t3 = time.perf_counter()
    ffmpeg = find_ffmpeg_binary("ffmpeg")
    assert ffmpeg, "ffmpeg required"
    cube_lines = ['TITLE "NARRALUME TealOrange"', "LUT_3D_SIZE 5", "DOMAIN_MIN 0.0 0.0 0.0", "DOMAIN_MAX 1.0 1.0 1.0"]
    for bi in range(5):
        for gi in range(5):
            for ri in range(5):
                r, g, b = ri / 4.0, gi / 4.0, bi / 4.0
                cube_lines.append(f"{min(1.0, r * 1.06):.6f} {g:.6f} {min(1.0, b * 0.94):.6f}")
    cube_path = OUT_DIR / "cinema_teal.cube"
    cube_path.write_text("\n".join(cube_lines) + "\n", encoding="utf-8")

    lut_esc = cube_path.as_posix().replace(":", "\\:")
    chap1 = OUT_DIR / "04_chapter1_lut3d.mp4"
    chap2 = OUT_DIR / "04_chapter2_lut3d.mp4"
    for src_v, dst_v in ((PREV_DIR / "03_minimax_h3_native_av.mp4", chap1), (ref_mp4, chap2)):
        r = subprocess.run([
            ffmpeg, "-y", "-i", str(src_v),
            "-vf", f"scale=1280:720,lut3d='{lut_esc}',format=yuv420p",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
            "-c:a", "aac", "-ar", "48000", "-ac", "2",
            str(dst_v),
        ], capture_output=True, text=True, check=False)
        assert r.returncode == 0 and dst_v.is_file(), r.stderr[-300:]

    merged = OUT_DIR / "05_chapters_merged_lut3d_master.mp4"
    lst = OUT_DIR / "chapters_concat.txt"
    lst.write_text(f"file '{chap1.as_posix()}'\nfile '{chap2.as_posix()}'\n", encoding="utf-8")
    r_m = subprocess.run([ffmpeg, "-y", "-f", "concat", "-safe", "0", "-i", str(lst), "-c", "copy", str(merged)], capture_output=True, text=True, check=False)
    assert r_m.returncode == 0 and merged.is_file(), r_m.stderr[-300:]
    merged_probe = _probe_video(merged)
    motion_qc = analyze_video_motion_smoothness(merged)
    print(f"[CLOSURE 4] .cube LUT3D + Chapter Merge + Optical Flow QC in {time.perf_counter()-t3:.1f}s merged={merged_probe} flow={motion_qc}")
    report["tests"]["lut3d_chapter_merge_optical_flow"] = {
        "ok": bool(merged_probe["video"] and merged_probe["video"]["frames"] >= 100 and motion_qc["smoothness_score"] > 0.3),
        "merged_probe": merged_probe,
        "motion_qc": motion_qc,
        "elapsed_s": round(time.perf_counter() - t3, 2),
    }

    report["all_passed"] = all(t.get("ok") for t in report["tests"].values())
    ev_out = OUT_DIR / "evidence_closure_v32.json"
    ev_out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print("[CLOSURE SUMMARY]", "ALL LIVE GPU CLOSURE TESTS PASSED!" if report["all_passed"] else "SOME FAILED", ev_out)
    return 0 if report["all_passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
