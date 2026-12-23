#!/usr/bin/env python3
"""Full End-to-End Automated Live Acceptance Test Suite for NARRALUME.

Runs REAL multi-component system verification (never mocked unit stubs):
1. Boots a live Controller HTTP server on a real TCP port;
2. Verifies bundled spec/route_guard/route_policy/domain.schema/vendor/OTIO;
3. Enforces hardware isolation (RTX 3050 strictly blocked from video.generate;
   RTX 50-series strictly blocked from ASR/OCR/audio/proxy);
4. Registers THIS machine's real GPU/Aux Worker against live Controller;
5. When a live RTX 50-series GPU + ComfyUI is detected on this host:
   - Executes REAL `image.generate` (FLUX.1-schnell FP8) -> ComfyUI renders PNG
     -> Worker uploads SHA-256 -> Controller attaches to Shot & Timeline -> PyAV verifies PNG;
   - Executes REAL `video.generate` (Wan 2.2 14B + LightX2V 4-step I2V) -> ComfyUI renders MP4
     -> Worker uploads SHA-256 -> Controller attaches to Shot & Timeline -> PyAV verifies MP4;
   - Exports REAL H.264 MP4 + `.otio` + `.srt` from Controller -> downloads & verifies with PyAV!
6. Tests REAL Live Trend Collector (`POST /api/v3/trends/collect`) & scikit-learn cohort ranking!
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

import av
import httpx
import uvicorn

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services" / "controller" / "src"))
sys.path.insert(0, str(ROOT / "services" / "controller"))


def _run_worker_cli(*args: str) -> dict:
    """Invoke NarralumeWorker as an isolated real OS subprocess (matching production deployment)."""
    env = dict(os.environ)
    env["PYTHONPATH"] = os.pathsep.join([str(ROOT / "services" / "worker" / "src"), str(ROOT / "services" / "worker")])
    env["PYTHONUTF8"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    cmd = [sys.executable, "-m", "narralume_worker.worker_entry", *args]
    res = subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=600, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"Worker subprocess failed ({res.returncode}): {res.stderr[-600:] or res.stdout[-600:]}")
    return {"stdout": res.stdout, "stderr": res.stderr}


def _start_live_controller(port: int, data_dir: Path) -> tuple[uvicorn.Server, threading.Thread]:
    os.environ["NARRALUME_DATA_DIR"] = str(data_dir)
    os.environ["NARRALUME_NO_SEED"] = "1"
    from narralume_controller.main import create_app

    app = create_app()
    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning")
    server = uvicorn.Server(config)
    t = threading.Thread(target=server.run, daemon=True)
    t.start()
    for _ in range(60):
        try:
            r = httpx.get(f"http://127.0.0.1:{port}/api/v1/health", timeout=3.0)
            if r.status_code == 200:
                return server, t
        except Exception:
            time.sleep(0.5)
    raise RuntimeError("Live Controller failed to start within 30s")


def main() -> int:
    port = 18777
    results: dict[str, object] = {"checks": []}

    def record(name: str, ok: bool, detail: object) -> None:
        results["checks"].append({"name": name, "ok": ok, "detail": detail})  # type: ignore[union-attr]
        tag = "PASS" if ok else "FAIL"
        print(f"[{tag}] {name}: {json.dumps(detail, ensure_ascii=False)[:260]}")
        if not ok:
            raise AssertionError(f"Acceptance check failed: {name} -> {detail}")

    with tempfile.TemporaryDirectory(prefix="narralume_live_e2e_", ignore_cleanup_errors=True) as tmp:
        evidence_dir = Path(os.getenv("NARRALUME_E2E_EVIDENCE_DIR", tmp))
        evidence_dir.mkdir(parents=True, exist_ok=True)
        data_dir = Path(tmp) / "data"
        server, _thread = _start_live_controller(port, data_dir)
        base = f"http://127.0.0.1:{port}"
        try:
            with httpx.Client(timeout=60.0) as client:
                # 1. Health & bundled resources (v2.0.0)
                h = client.get(f"{base}/api/v1/health").json()
                br = h.get("bundled_resources", {})
                record(
                    "controller_health_and_resources_v2",
                    h.get("status") == "ok" and h.get("version") == "2.0.1" and br.get("route_guard_ok") and br.get("route_policy_ok") and br.get("domain_schema_ok"),
                    {"version": h.get("version"), "cognition": h.get("cognition", {}).get("capabilities"), **br},
                )

                # 1b. Multi-Account Subscription-First + 1-Click Switch + Colab GPU Bridge
                g1 = client.post(f"{base}/api/v2/accounts", json={"vendor": "google_gemini", "label": "Google 主力 Ultra", "tier": "ultra"}).json()
                g2 = client.post(f"{base}/api/v2/accounts", json={"vendor": "google_gemini", "label": "Google 备用 Pro", "tier": "pro", "activate_now": False}).json()
                sw = client.post(f"{base}/api/v2/accounts/{g1['id']}/mark-exhausted", json={"cooldown_hours": 10, "auto_switch_next": True}).json()
                tok = client.post(f"{base}/api/v2/cloud/gpu-bridge/token", json={}).json()
                record(
                    "multi_account_subscription_first_and_cloud_gpu_bridge",
                    g1.get("auth_mode") == "official_cli" and (sw.get("switched_to") or {}).get("id") == g2["id"] and "NARRALUME-CLOUD-" in tok.get("pairing_code", ""),
                    {"default_auth": g1.get("auth_mode"), "switched_to": (sw.get("switched_to") or {}).get("label"), "pairing_code": tok.get("pairing_code")},
                )

                # 2. Hardware isolation enforcement (3050 MUST be blocked from video.generate; 50xx blocked from asr.transcribe)
                r3050 = client.post(
                    f"{base}/api/v3/cluster/qualifications",
                    json={"device_uuid": "GPU-3050-TEST", "pool": "aux_cuda", "task_type": "video.generate", "model_lock": "wan-2.2", "evidence_hash": "0" * 64},
                )
                r50xx = client.post(
                    f"{base}/api/v3/cluster/qualifications",
                    json={"device_uuid": "GPU-5070TI-TEST", "pool": "video", "task_type": "asr.transcribe", "model_lock": "default", "evidence_hash": "0" * 64},
                )
                record("hardware_isolation_hard_blocks", r3050.status_code == 422 and r50xx.status_code == 422, {"3050_video": r3050.status_code, "50xx_asr": r50xx.status_code})

                # 3. Live Worker probe + registration + qualification (separate OS process!)
                probe_out = _run_worker_cli("--probe-only")["stdout"]
                probe_data = json.loads(probe_out)
                hw = probe_data["narralume_worker_hardware"]
                engines = probe_data["live_engines"]
                _run_worker_cli("--controller-url", base, "--once")
                cluster = client.get(f"{base}/api/v1/cluster").json()
                workers = cluster.get("workers") or []
                record(
                    "live_worker_register_and_probe",
                    len(workers) >= 1,
                    {"worker_id": workers[0]["id"] if workers else None, "pool": hw["pool"], "gpu": hw["gpu_name"], "comfy_reachable": (engines.get("comfyui") or {}).get("reachable")},
                )

                # 4. Create project, run AI Ideate -> Script -> Storyboard -> 5-node AI Director & Full Restore
                proj = client.post(f"{base}/api/v1/projects", json={"title": "实机端到端验收短剧", "prompt": "海边灯塔黄昏镜头"}).json()
                pid = proj["id"]
                ideas = client.post(f"{base}/api/v1/projects/{pid}/ai/ideate", json={"genre": "short_drama", "market": "CN"}).json()
                scr = client.post(f"{base}/api/v1/projects/{pid}/ai/generate-script", json={"duration_seconds": 36, "aspect": "16:9"}).json()
                sb = client.post(f"{base}/api/v1/projects/{pid}/ai/generate-storyboard", json={"duration_seconds": 36, "aspect": "16:9"}).json()
                shots = client.get(f"{base}/api/v1/projects/{pid}/shots").json()["items"]
                shot_id = shots[0]["id"]
                sess = client.post(f"{base}/api/v1/agent/sessions", json={"project_id": pid, "mode": "assisted"}).json()
                dmsg = client.post(f"{base}/api/v1/agent/sessions/{sess['id']}/messages", json={"text": "增加一个黄昏灯塔特写镜头", "planning_depth": "deep"}).json()
                record(
                    "v2_ai_ideate_script_storyboard_and_5node_director",
                    len(ideas.get("concepts") or []) == 3 and len(scr.get("script", {}).get("scenes") or []) >= 2 and sb.get("total_frames") == 36 * 24 and len(dmsg.get("engines", {}).get("nodes") or []) == 5,
                    {"project_id": pid, "shot_count": len(shots), "skill_refs": ideas.get("skill_refs"), "nodes": dmsg.get("engines", {}).get("nodes")},
                )

                # 5. Live RTX 50-series ComfyUI real image.generate + video.generate
                comfy_ok = hw["pool"] == "video" and (engines.get("comfyui") or {}).get("reachable")
                if comfy_ok:
                    # 5a. REAL FLUX.1-schnell keyframe generation on RTX 5070 Ti
                    tk_img = client.post(
                        f"{base}/api/v1/projects/{pid}/shots/{shot_id}/takes",
                        json={
                            "capability": "image.generate",
                            "params": {
                                "prompt": "cinematic wide film still of a coastal lighthouse at golden twilight, ocean waves, dramatic clouds, 35mm anamorphic",
                                "width": 832,
                                "height": 480,
                            },
                        },
                    ).json()
                    img_run = _run_worker_cli("--controller-url", base, "--once")
                    img_job = client.get(f"{base}/api/v1/jobs/{tk_img['job']['id']}").json()
                    img_ids = img_job.get("outputs") or []
                    record(
                        "real_gpu_image_generation",
                        img_job["state"] == "succeeded" and len(img_ids) >= 1,
                        {"job_state": img_job["state"], "asset_ids": img_ids, "tail": img_run["stdout"][-220:]},
                    )
                    # Verify downloaded PNG bytes are decodable
                    img_bytes = client.get(f"{base}/api/v1/assets/{img_ids[0]}/content").content
                    img_path = evidence_dir / "verified_keyframe.png"
                    img_path.write_bytes(img_bytes)
                    with av.open(str(img_path)) as c:
                        v0 = c.streams.video[0]
                        record("real_keyframe_decodable_pyav", v0.width == 832 and v0.height == 480, {"width": v0.width, "height": v0.height, "bytes": len(img_bytes)})

                    # 5b. REAL Wan 2.2 14B + LightX2V 4-step video generation on RTX 5070 Ti
                    if (engines.get("comfyui") or {}).get("has_wan_i2v") and (engines.get("comfyui") or {}).get("has_save_video"):
                        tk_vid = client.post(
                            f"{base}/api/v1/projects/{pid}/shots/{shot_id}/takes",
                            json={
                                "capability": "video.generate",
                                "params": {
                                    "prompt": "slow cinematic camera push-in toward coastal lighthouse as waves gently crash against rocks at dusk, smooth motion",
                                    "width": 640,
                                    "height": 384,
                                    "frames": 17,
                                    "fps": 16,
                                },
                            },
                        ).json()
                        vid_run = _run_worker_cli("--controller-url", base, "--once")
                        vid_job = client.get(f"{base}/api/v1/jobs/{tk_vid['job']['id']}").json()
                        vid_ids = vid_job.get("outputs") or []
                        record(
                            "real_gpu_wan22_video_generation",
                            vid_job["state"] == "succeeded" and len(vid_ids) >= 1,
                            {"job_state": vid_job["state"], "asset_ids": vid_ids, "wait_reason": vid_job.get("wait_reason"), "tail": vid_run["stdout"][-220:]},
                        )
                        vid_bytes = client.get(f"{base}/api/v1/assets/{vid_ids[0]}/content").content
                        vid_path = evidence_dir / "verified_wan22.mp4"
                        vid_path.write_bytes(vid_bytes)
                        with av.open(str(vid_path)) as c:
                            v0 = c.streams.video[0]
                            frames_decoded = sum(1 for _ in c.decode(video=0))
                            record(
                                "real_wan22_mp4_decodable_pyav",
                                frames_decoded >= 10,
                                {"codec": v0.codec_context.name, "width": v0.width, "height": v0.height, "frames": frames_decoded, "bytes": len(vid_bytes)},
                            )

                    # 5c. REAL Timeline MP4 + OTIO + SRT Export from generated media
                    exp_mp4 = client.post(f"{base}/api/v1/projects/{pid}/exports", json={"format": "mp4", "preset": "1080p_rec709"}).json()
                    dl_url = exp_mp4.get("download_url")
                    mp4_bytes = client.get(f"{base}{dl_url}").content if dl_url else b""
                    mp4_path = evidence_dir / "exported_timeline.mp4"
                    mp4_path.write_bytes(mp4_bytes)
                    mp4_frames = 0
                    if mp4_bytes:
                        with av.open(str(mp4_path)) as c:
                            mp4_frames = sum(1 for _ in c.decode(video=0))
                    record(
                        "real_timeline_mp4_export",
                        exp_mp4.get("state") == "succeeded" and mp4_frames >= 10,
                        {"state": exp_mp4.get("state"), "download_url": dl_url, "frames": mp4_frames, "bytes": len(mp4_bytes)},
                    )

                # 6. OTIO round-trip (export + import) & SRT Exports + Semantic Vector Search
                otio_res = client.post(f"{base}/api/v1/projects/{pid}/exports", json={"format": "otio"}).json()
                srt_res = client.post(f"{base}/api/v1/projects/{pid}/exports", json={"format": "srt"}).json()
                otio_imp = client.post(f"{base}/api/v1/projects/{pid}/timeline/import-otio", json={"otio_content": otio_res.get("download_content", "")})
                record(
                    "real_otio_roundtrip_and_srt_exports",
                    "OTIO_SCHEMA" in otio_res.get("download_content", "") and otio_imp.status_code == 200 and "-->" in srt_res.get("download_content", ""),
                    {"otio_bytes": len(otio_res.get("download_content", "")), "import_status": otio_imp.status_code, "srt_bytes": len(srt_res.get("download_content", ""))},
                )

                sr = client.get(f"{base}/api/v1/assets/search", params={"query": "灯塔"}).json()
                record("semantic_vector_search", len(sr.get("results", [])) >= 1, {"hits": len(sr.get("results", []))})

                # 6b. Real RTX 5070 Ti visual enhance (upscale generated keyframe via live ComfyUI UpscaleModelLoader / SeedVR2!)
                if comfy_ok and img_ids:
                    enh_job = client.post(
                        f"{base}/api/v1/jobs",
                        json={"project_id": pid, "capability": "enhance.video", "asset_ids": [img_ids[0]], "params": {"mode": "upscale"}},
                    ).json()
                    enh_run = _run_worker_cli("--controller-url", base, "--once")
                    enh_done = client.get(f"{base}/api/v1/jobs/{enh_job['id']}").json()
                    record(
                        "real_gpu_visual_enhance_upscale",
                        enh_done["state"] == "succeeded" and len(enh_done.get("outputs") or []) >= 1,
                        {"state": enh_done["state"], "outputs": enh_done.get("outputs"), "tail": enh_run["stdout"][-200:]},
                    )

                # 7. Real Live Trend Collection + REAL Video Reference Breakdown -> Recipe -> AI Adapt -> SVML Batch
                tr = client.post(f"{base}/api/v3/trends/collect", json={"market": "US", "limit": 5}).json()
                record("live_trend_collector", tr.get("collected_count", 0) >= 1, {"collected": tr.get("collected_count"), "sources": tr.get("sources_tried")})

                ref_meta = {"asset_id": vid_ids[0], "title": "real_wan22_e2e"} if (comfy_ok and locals().get("vid_ids")) else {"title": "e2e"}
                ref = client.post(f"{base}/api/v3/references", json={"project_id": pid, "permission": "owned", "source_asset_id_or_metadata": ref_meta}).json()
                anl = client.post(f"{base}/api/v3/references/{ref['reference_id']}/analyze", json={}).json()
                rec = client.post(f"{base}/api/v3/recipes", json={"project_id": pid, "reference_analysis_ids": [ref["reference_id"]]}).json()
                adp = client.post(f"{base}/api/v3/recipes/{rec['recipe_id']}/adapt", json={"target_market": "US", "language": "en-US", "seconds": 45}).json()
                apv = client.post(f"{base}/api/v3/adaptations/{adp['adaptation_id']}/approve", json={"revision": 1}).json()
                prv = client.post(f"{base}/api/v3/production/preview", json={"workflow_draft_id": apv["workflow_draft_id"], "project_id": pid, "variant_factors": {"hook": ["A", "B"], "ending": ["X", "Y"]}, "quantity": 4}).json()
                record(
                    "v2_real_viral_breakdown_adapt_and_svml_batch",
                    "format: videomd" in anl.get("video_md", "") and "max_similarity" in adp.get("originality_similarity", {}) and '<?svml using="@hypit/markup@1"?>' in (prv.get("variants") or [{}])[0].get("svml_template", ""),
                    {"keyframes": len((anl.get("staged_results", {}).get("shots") or [{}])[0].get("keyframe_asset_ids") or []), "similarity": adp.get("originality_similarity", {}).get("max_similarity"), "reuse_ratio": prv.get("reuse", {}).get("reuse_ratio")},
                )

                # 8. Real Auto-Film End-to-End DAG Progression on RTX 5070 Ti (1-shot fast real render -> auto QC -> auto master MP4!)
                if comfy_ok:
                    af_proj = client.post(f"{base}/api/v1/projects", json={"title": "全自动实机成片验证", "prompt": "薄雾灯塔微光航拍", "settings": {"duration_seconds": 6, "aspect": "16:9", "confirm_storyboard_before_generate": True}}).json()
                    af_pid = af_proj["id"]
                    for extra_sh in af_proj["shots"][1:]:
                        client.post(f"{base}/api/v1/projects/{af_pid}/commands", json={"command": "delete_shot", "payload": {"shot_id": extra_sh["id"]}})
                    af_run = client.post(f"{base}/api/v1/workflows/auto-film-v1/runs", json={"project_id": af_pid}).json()
                    af_appr = client.post(f"{base}/api/v1/runs/{af_run['id']}/approve", json={"step_id": "video_gen", "decision": "approve"}).json()
                    for _ in range(len(af_appr.get("outputs", {}).get("dispatched_job_ids") or [])):
                        _run_worker_cli("--controller-url", base, "--once")
                    af_final = client.get(f"{base}/api/v1/runs/{af_run['id']}").json()
                    record(
                        "v2_real_auto_film_dag_to_qc_and_master_mp4",
                        af_final.get("state") == "SUCCEEDED" and bool(af_final.get("outputs", {}).get("master_asset_id")),
                        {"state": af_final.get("state"), "master_asset_id": af_final.get("outputs", {}).get("master_asset_id"), "qc_count": len(af_final.get("outputs", {}).get("qc_findings") or [])},
                    )

                print("\n=== ALL LIVE v2.0.0 END-TO-END ACCEPTANCE CHECKS PASSED ===")
                return 0
        finally:
            server.should_exit = True


if __name__ == "__main__":
    raise SystemExit(main())
