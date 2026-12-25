"""Comprehensive verification tests for v3.0.0 P0/P1 remediation phases."""
from __future__ import annotations

import hashlib
import os
import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient


@pytest.fixture(scope="module")
def v3_client(tmp_path_factory):
    data_dir = tmp_path_factory.mktemp("narralume_v3_test")
    os.environ["NARRALUME_DATA_DIR"] = str(data_dir)
    os.environ["NARRALUME_DB_URL"] = f"sqlite:///{(data_dir / 'v3.db').as_posix()}"
    os.environ["NARRALUME_NO_SEED"] = "1"

    from narralume_controller import config, db, main

    config.settings = config.ControllerSettings()
    db.engine = db.build_engine(config.settings.resolved_db_url())
    db.SessionLocal.configure(bind=db.engine)
    db.init_db(db.engine)
    app = main.create_app()
    with TestClient(app) as c:
        yield c


def _make_wav(path: Path, dur_s: float = 2.5) -> bytes:
    from adapters.media_engine import find_ffmpeg_binary

    ffmpeg = find_ffmpeg_binary("ffmpeg") or "ffmpeg"
    subprocess.run(
        [ffmpeg, "-y", "-f", "lavfi", "-i", f"sine=frequency=520:duration={dur_s}:sample_rate=48000", "-ac", "2", str(path)],
        check=True,
        capture_output=True,
    )
    return path.read_bytes()


def _make_mp4(path: Path, dur_s: float = 2.0, width: int = 480, height: int = 270, color: str | None = None, audio_src: str | None = None) -> bytes:
    from adapters.media_engine import find_ffmpeg_binary

    ffmpeg = find_ffmpeg_binary("ffmpeg") or "ffmpeg"
    src = f"color=c={color}:s={width}x{height}:d={dur_s}:r=24" if color else f"testsrc=duration={dur_s}:size={width}x{height}:rate=24"
    aud = audio_src or f"sine=frequency=440:duration={dur_s}:sample_rate=48000"
    subprocess.run(
        [ffmpeg, "-y", "-f", "lavfi", "-i", src, "-f", "lavfi", "-i", aud, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ar", "48000", str(path)],
        check=True,
        capture_output=True,
    )
    return path.read_bytes()


def _upload_bytes(client: TestClient, project_id: str, raw: bytes, mime: str, filename: str) -> str:
    sha = hashlib.sha256(raw).hexdigest()
    u = client.post("/api/v1/assets/uploads", json={"sha256": sha, "size": len(raw), "media_type": mime, "filename": filename}).json()
    client.put(f"/api/v1/assets/uploads/{u['upload_id']}/chunks/0", content=raw, headers={"x-chunk-sha256": sha})
    committed = client.post(f"/api/v1/assets/uploads/{u['upload_id']}/commit", json={"sha256": sha, "project_id": project_id}).json()
    return committed["id"]


def test_phase1_real_duration_planning_and_no_17_frame_bug():
    from adapters.auto_pipeline import plan_video_generation_frames

    # 6s shot @ 24fps (144 timeline frames) at 16fps gen -> 97 frames split across 2 passes ([81, 17])
    plan_6s = plan_video_generation_frames(144, project_fps=24.0, gen_fps=16.0, max_single_pass_frames=81)
    assert plan_6s["target_duration_seconds"] == 6.0
    assert plan_6s["target_frames"] == 97
    assert plan_6s["frames"] == 81
    assert plan_6s["extend_segments"] == [17]
    assert plan_6s["segment_count"] == 2

    # 4s shot @ 24fps (96 timeline frames) -> 65 frames single pass
    plan_4s = plan_video_generation_frames(96, project_fps=24.0, gen_fps=16.0, max_single_pass_frames=81)
    assert plan_4s["target_duration_seconds"] == 4.0
    assert plan_4s["target_frames"] == 65
    assert plan_4s["frames"] == 65
    assert plan_4s["extend_segments"] == []


def test_phase1_autofilm_audio_alignment_and_qc_retry_closure(v3_client: TestClient, tmp_path: Path):
    # Register both 5070Ti video worker and 3050 aux worker
    v3_client.post("/api/v1/workers/register", json={"worker_id": "w5070-p1", "hardware": {"pool": "video", "gpu_uuid": "GPU-5070-P1", "gpu_name": "RTX 5070 Ti 16GB", "vram_bytes": 16 * 1024**3}})
    v3_client.post("/api/v1/workers/register", json={"worker_id": "w3050-p1", "hardware": {"pool": "aux_cuda", "gpu_uuid": "GPU-3050-P1", "gpu_name": "RTX 3050 8GB", "vram_bytes": 8 * 1024**3}})
    for cap in ("video.generate",):
        v3_client.post("/api/v3/cluster/qualifications", json={"device_uuid": "GPU-5070-P1", "pool": "video", "task_type": cap, "model_lock": "minimax-h3-nvfp4", "evidence_hash": "1" * 64})
        v3_client.post("/api/v3/cluster/qualifications", json={"device_uuid": "GPU-5070-P1", "pool": "video", "task_type": cap, "model_lock": "wan-2.2-14b-nvfp4-lightx2v", "evidence_hash": "1" * 64})
    for cap, ml in (("audio.tts", "qwen3-tts-0.6b"), ("audio.tts", "default"), ("audio.music", "ace-step-1.5"), ("audio.sfx", "default")):
        v3_client.post("/api/v3/cluster/qualifications", json={"device_uuid": "GPU-3050-P1", "pool": "aux_cuda", "task_type": cap, "model_lock": ml, "evidence_hash": "2" * 64})

    proj = v3_client.post("/api/v1/projects", json={"title": "P1实测闭环短剧", "prompt": "悬疑海岸短片", "settings": {"confirm_storyboard_before_generate": False, "duration_seconds": 12}}).json()
    pid = proj["id"]
    # Keep only 2 shots with known duration (72 frames = 3s each) and dialogue on shot 2 ONLY to verify non-sequential alignment!
    shots = proj["shots"]
    for sh in shots[2:]:
        v3_client.post(f"/api/v1/projects/{pid}/commands", json={"command": "delete_shot", "payload": {"shot_id": sh["id"]}})
    proj2 = v3_client.get(f"/api/v1/projects/{pid}").json()
    sh1, sh2 = proj2["shots"][0], proj2["shots"][1]
    v3_client.post(f"/api/v1/projects/{pid}/commands", json={"command": "update_shot", "payload": {"shot_id": sh1["id"], "duration_frames": 72}})
    v3_client.post(f"/api/v1/projects/{pid}/commands", json={"command": "update_shot", "payload": {"shot_id": sh2["id"], "duration_frames": 72}})

    # Attach dialogue cue strictly to shot 2 via DB helper through direct update isn't exposed; test audio.tts commit alignment directly
    run = v3_client.post("/api/v1/workflows/auto-film-v1/runs", json={"project_id": pid, "inputs": {"auto_approve": True, "include_bgm": True}, "budget": {"retries": 1}}).json()
    assert run["state"] == "RUNNING"
    v_jobs = [v3_client.get(f"/api/v1/jobs/{jid}").json() for jid in run["outputs"]["dispatched_job_ids"]]
    vid_jobs = [j for j in v_jobs if j["kind"] == "video.generate"]
    assert len(vid_jobs) == 2
    # Each 72-frame (3s) shot must request 49 gen frames (3*16=48 -> 49), NEVER hardcoded 17!
    assert all(j["params"]["target_frames"] == 49 and j["params"]["target_duration_seconds"] == 3.0 for j in vid_jobs)

    # Lease shot 1 video job and intentionally commit a too-short 0.5s clip -> MUST trigger automatic QC retry!
    bad_mp4 = _make_mp4(tmp_path / "too_short.mp4", dur_s=0.5, width=480, height=270)
    bad_aid = _upload_bytes(v3_client, pid, bad_mp4, "video/mp4", "too_short.mp4")
    l1 = v3_client.post("/api/v1/workers/w5070-p1/lease", json={}).json()
    assert l1 is not None
    v3_client.post(f"/api/v1/workers/w5070-p1/jobs/{l1['job_id']}/commit", json={"attempt_id": l1["attempt_id"], "fence": l1["fence"], "output_asset_ids": [bad_aid]})

    run_after_bad = v3_client.get(f"/api/v1/runs/{run['id']}").json()
    assert run_after_bad["state"] == "RUNNING"
    assert sum(run_after_bad["outputs"]["shot_retries"].values()) == 1
    assert any(st["step_id"] == "qc" and st["state"] == "RETRYING" for st in run_after_bad["steps"])

    # Now commit valid 3.0s video clips for the remaining queued video jobs and a 2.5s TTS clip aligned to shot 2 (frame 72!)
    good_mp4 = _make_mp4(tmp_path / "good_3s.mp4", dur_s=3.0, width=480, height=270)
    good_aid = _upload_bytes(v3_client, pid, good_mp4, "video/mp4", "good_3s.mp4")
    while True:
        lv = v3_client.post("/api/v1/workers/w5070-p1/lease", json={}).json()
        if not lv:
            break
        v3_client.post(f"/api/v1/workers/w5070-p1/jobs/{lv['job_id']}/commit", json={"attempt_id": lv["attempt_id"], "fence": lv["fence"], "output_asset_ids": [good_aid]})

    # Also test real probed audio duration & exact shot_start_frame alignment (2.5s = 60 frames @ 24fps, NOT 144!)
    wav_raw = _make_wav(tmp_path / "dlg_2500ms.wav", dur_s=2.5)
    wav_aid = _upload_bytes(v3_client, pid, wav_raw, "audio/wav", "dlg_2500ms.wav")
    tts_job = v3_client.post("/api/v1/jobs", json={"project_id": pid, "capability": "audio.tts", "params": {"shot_id": sh2["id"], "text": "测试对白", "track_id": "A1"}}).json()
    while True:
        la = v3_client.post("/api/v1/workers/w3050-p1/lease", json={}).json()
        if not la:
            break
        v3_client.post(f"/api/v1/workers/w3050-p1/jobs/{la['job_id']}/commit", json={"attempt_id": la["attempt_id"], "fence": la["fence"], "output_asset_ids": [wav_aid]})

    tl = v3_client.get(f"/api/v1/projects/{pid}/timeline").json()
    a1 = next(t for t in tl["tracks"] if t["id"] == "A1")
    a1_clip = next(c for c in a1["clips"] if c.get("shot_id") == sh2["id"])
    assert a1_clip["timeline_start_frame"] == 72, f"Expected shot2 audio at frame 72, got {a1_clip['timeline_start_frame']}"
    assert 55 <= a1_clip["timeline_duration_frames"] <= 65, f"Expected real ~60 frames (2.5s), got {a1_clip['timeline_duration_frames']}"

    final_run = v3_client.get(f"/api/v1/runs/{run['id']}").json()
    assert final_run["state"] == "SUCCEEDED"
    assert final_run["outputs"]["qc_passed"] is True
    assert final_run["outputs"]["master_asset_id"] is not None
    assert len(final_run["outputs"]["master_qc_findings"]) >= 2


def test_phase2_pro_multitrack_compositor_and_aux_offload(v3_client: TestClient, tmp_path: Path):
    proj = v3_client.post("/api/v1/projects", json={"title": "P2专业多轨合成验证", "prompt": "多轨压测"}).json()
    pid = proj["id"]

    # Create 2 real V1 clips, 1 V2 PiP overlay clip, A1 dialogue WAV, A2 music WAV, A3 SFX WAV
    v1a_id = _upload_bytes(v3_client, pid, _make_mp4(tmp_path / "v1a.mp4", dur_s=3.0, width=480, height=270), "video/mp4", "v1a.mp4")
    v1b_id = _upload_bytes(v3_client, pid, _make_mp4(tmp_path / "v1b.mp4", dur_s=3.0, width=480, height=270), "video/mp4", "v1b.mp4")
    v2_id = _upload_bytes(v3_client, pid, _make_mp4(tmp_path / "v2_pip.mp4", dur_s=2.0, width=320, height=240), "video/mp4", "v2_pip.mp4")
    a1_id = _upload_bytes(v3_client, pid, _make_wav(tmp_path / "a1_dlg.wav", dur_s=2.0), "audio/wav", "a1_dlg.wav")
    a2_id = _upload_bytes(v3_client, pid, _make_wav(tmp_path / "a2_bgm.wav", dur_s=3.0), "audio/wav", "a2_bgm.wav")
    a3_id = _upload_bytes(v3_client, pid, _make_wav(tmp_path / "a3_sfx.wav", dur_s=1.0), "audio/wav", "a3_sfx.wav")

    # Build a rich multi-track timeline exercising ALL P0 compositor features
    tracks = [
        {
            "id": "V2",
            "name": "叠加轨",
            "kind": "graphic",
            "order": 0,
            "locked": False,
            "muted": False,
            "clips": [
                {
                    "id": "ov-pip-1",
                    "asset_id": v2_id,
                    "label": "画中画叠加",
                    "timeline_start_frame": 12,
                    "timeline_duration_frames": 36,
                    "source_pts": 0,
                    "pip": "pip_tr",
                    "transform": {"scale": 0.3, "opacity": 0.85},
                    "effects": ["vignette"],
                    "keyframes": [{"frame": 0, "x": 40, "y": 40}, {"frame": 36, "x": 160, "y": 80}],
                }
            ],
        },
        {
            "id": "V1",
            "name": "视频轨",
            "kind": "video",
            "order": 1,
            "locked": False,
            "muted": False,
            "clips": [
                {
                    "id": "v1-c1",
                    "asset_id": v1a_id,
                    "label": "镜1变速裁切+转场",
                    "timeline_start_frame": 0,
                    "timeline_duration_frames": 36,
                    "source_pts": 12,
                    "speed": {"num": 3, "den": 2, "reverse": False},
                    "effects": ["cinematic_warm", "sharpen"],
                    "transitions": [{"type": "dissolve", "duration_frames": 8}],
                    "keyframes": [{"frame": 0, "scale": 1.0}, {"frame": 36, "scale": 1.15}],
                },
                {
                    "id": "v1-c2",
                    "asset_id": v1b_id,
                    "label": "镜2倒放黑白",
                    "timeline_start_frame": 36,
                    "timeline_duration_frames": 36,
                    "source_pts": 0,
                    "speed": {"num": 1, "den": 1, "reverse": True},
                    "effects": ["noir"],
                    "transitions": [],
                    "keyframes": [],
                },
            ],
        },
        {"id": "T1", "name": "字幕轨", "kind": "subtitle", "order": 2, "locked": False, "muted": False, "clips": [{"id": "sub-1", "text": "多轨商业合成测试", "timeline_start_frame": 0, "timeline_duration_frames": 48}]},
        {"id": "A1", "name": "对话轨", "kind": "audio", "order": 3, "locked": False, "muted": False, "clips": [{"id": "dlg-1", "kind": "audio.tts", "asset_id": a1_id, "timeline_start_frame": 6, "timeline_duration_frames": 48, "source_pts": 0, "fade_in_s": 0.1, "fade_out_s": 0.1}]},
        {"id": "A2", "name": "音乐轨", "kind": "audio", "order": 4, "locked": False, "muted": False, "clips": [{"id": "bgm-1", "kind": "audio.music", "asset_id": a2_id, "timeline_start_frame": 0, "timeline_duration_frames": 72, "source_pts": 0, "gain": 0.5, "loop": True, "fade_in_s": 0.2, "fade_out_s": 0.3}]},
        {"id": "A3", "name": "音效轨", "kind": "audio", "order": 5, "locked": False, "muted": False, "clips": [{"id": "sfx-1", "kind": "audio.sfx", "asset_id": a3_id, "timeline_start_frame": 24, "timeline_duration_frames": 24, "source_pts": 0, "gain": 0.9}]},
    ]
    v3_client.post(f"/api/v1/projects/{pid}/timeline/commands", json={"command": "replace_tracks", "payload": {"tracks": tracks}}).raise_for_status()

    # 1. Execute real local multi-track composite render and verify ALL pro features applied + MLT XML generated
    r_local = v3_client.post(f"/api/v1/projects/{pid}/renders", json={"preset": "720p_h264", "container": "mp4", "loudness_lufs": -14.0, "execution_mode": "local"}).json()
    assert r_local["state"] == "succeeded", f"Local render failed: {r_local}"
    eng_res = r_local["params"]["engine_result"]
    feats = eng_res["features_applied"]
    assert feats["v1_segments"] == 2
    assert feats["v2_overlays"] == 1
    assert feats["xfade_transitions"] == 1
    assert feats["speed_or_reverse_clips"] == 2
    assert feats["keyframed_clips"] == 2
    assert feats["sidechain_ducking"] is True
    assert feats["dialogue_eq"] is True
    assert feats["sfx_clips"] == 1
    assert eng_res.get("mlt_path") and Path(eng_res["mlt_path"]).is_file()
    assert eng_res["probe"]["video"]["width"] == 1280 and eng_res["probe"]["audio"]["sample_rate"] == 48000

    # Regression guard: short dialogue + looping BGM with sidechaincompress MUST NEVER truncate long video!
    long_v = _upload_bytes(v3_client, pid, _make_mp4(tmp_path / "long_6s.mp4", dur_s=6.0, width=480, height=270), "video/mp4", "long_6s.mp4")
    short_dlg = _upload_bytes(v3_client, pid, _make_wav(tmp_path / "short_1s_dlg.wav", dur_s=1.0), "audio/wav", "short_1s_dlg.wav")
    v3_client.post(
        f"/api/v1/projects/{pid}/timeline/commands",
        json={
            "command": "replace_tracks",
            "payload": {
                "tracks": [
                    {"id": "V1", "name": "视频轨", "kind": "video", "order": 1, "locked": False, "muted": False, "clips": [{"id": "lv1", "asset_id": long_v, "timeline_start_frame": 0, "timeline_duration_frames": 144, "source_pts": 0}]},
                    {"id": "A1", "name": "对话轨", "kind": "audio", "order": 3, "locked": False, "muted": False, "clips": [{"id": "la1", "kind": "audio.tts", "asset_id": short_dlg, "timeline_start_frame": 12, "timeline_duration_frames": 24, "source_pts": 0}]},
                    {"id": "A2", "name": "音乐轨", "kind": "audio", "order": 4, "locked": False, "muted": False, "clips": [{"id": "la2", "kind": "audio.music", "asset_id": a2_id, "timeline_start_frame": 0, "timeline_duration_frames": 144, "source_pts": 0, "loop": True}]},
                ]
            },
        },
    ).raise_for_status()
    r_long = v3_client.post(f"/api/v1/projects/{pid}/renders", json={"preset": "720p_h264", "container": "mp4", "execution_mode": "local"}).json()
    assert r_long["state"] == "succeeded"
    assert float(r_long["params"]["engine_result"]["probe"]["duration_s"]) >= 5.7, f"Sidechain ducking truncated video: {r_long['params']['engine_result']['probe']}"
    # Restore 6-asset tracks before offload check
    v3_client.post(f"/api/v1/projects/{pid}/timeline/commands", json={"command": "replace_tracks", "payload": {"tracks": tracks}}).raise_for_status()

    # 2. Verify worker-queue offload of heavy render.final to aux_cuda queue
    v3_client.post("/api/v3/cluster/qualifications", json={"device_uuid": "GPU-3050-P1", "pool": "aux_cuda", "task_type": "render.final", "model_lock": "default", "evidence_hash": "3" * 64}).raise_for_status()
    r_offload = v3_client.post(f"/api/v1/projects/{pid}/renders", json={"preset": "720p_h264", "container": "mp4", "execution_mode": "worker"}).json()
    assert r_offload["state"] == "queued"
    assert r_offload["params"]["offloaded_to_aux_queue"] is True
    assert len(r_offload["input_assets"]) == 6
    lease = v3_client.post("/api/v1/workers/w3050-p1/lease", json={}).json()
    assert lease is not None and lease["job_id"] == r_offload["id"]
    # Commit the offloaded render job so w3050-p1 is free for subsequent tests
    v3_client.post(f"/api/v1/workers/w3050-p1/jobs/{lease['job_id']}/commit", json={"attempt_id": lease["attempt_id"], "fence": lease["fence"], "output_asset_ids": [v1a_id]}).raise_for_status()


def test_phase3_zero_fake_viral_breakdown_asr_flow_and_true_reuse_factory(v3_client: TestClient, tmp_path: Path):
    proj = v3_client.post("/api/v1/projects", json={"title": "P3爆款零造假复创工厂", "prompt": "悬疑反转短剧"}).json()
    pid = proj["id"]

    # 1. Missing video reference MUST NEVER fabricate 0-3s/3-9s/9-15s or 0.96 confidence!
    ref_empty = v3_client.post("/api/v3/references", json={"project_id": pid, "permission": "public_reference_abstract_only", "source_asset_id_or_metadata": {"url": "https://example.com/no-file"}}).json()
    anl_empty = v3_client.post(f"/api/v3/references/{ref_empty['reference_id']}/analyze", json={}).json()["staged_results"]
    assert anl_empty["media_observed"] is False
    assert anl_empty["track_status"]["shots"] == "NOT_RUN"
    assert anl_empty["evidence"][0]["kind"] == "unknown"
    assert anl_empty["evidence"][0]["confidence"] is None
    assert "0–3" not in anl_empty["evidence"][0]["text"] and len(anl_empty["shots"]) == 1 and anl_empty["shots"][0]["end_tick"] == 0

    # 2. Real video reference -> observed shots + real keyframe dHashes + real ASR commit 回流
    ref_vid_id = _upload_bytes(v3_client, pid, _make_mp4(tmp_path / "viral_ref.mp4", dur_s=2.0, width=480, height=270, audio_src="aevalsrc=0.4*sin(2*PI*330*t)*(0.5+0.5*sin(2*PI*1.333*t)):s=48000:d=2.0"), "video/mp4", "viral_ref.mp4")
    ref_real = v3_client.post("/api/v3/references", json={"project_id": pid, "permission": "owned", "source_asset_id_or_metadata": {"asset_id": ref_vid_id}}).json()
    anl_resp = v3_client.post(f"/api/v3/references/{ref_real['reference_id']}/analyze", json={"requested_tracks": ["shots", "audio", "asr", "ocr"]}).json()
    anl_real = anl_resp["staged_results"]
    assert anl_real["media_observed"] is True
    assert anl_real["track_status"]["shots"] == "COMPLETE"
    assert len(anl_real["keyframe_dhashes"]) >= 1
    assert "asr" in anl_resp["aux_jobs"]

    # Simulate 3050 aux worker committing real ASR JSON -> must flow back into ReferenceModel.analysis_data!
    v3_client.post("/api/v3/cluster/qualifications", json={"device_uuid": "GPU-3050-P1", "pool": "aux_cuda", "task_type": "asr.transcribe", "model_lock": "default", "evidence_hash": "4" * 64}).raise_for_status()
    v3_client.post("/api/v3/cluster/qualifications", json={"device_uuid": "GPU-3050-P1", "pool": "aux_cuda", "task_type": "ocr.extract", "model_lock": "default", "evidence_hash": "5" * 64}).raise_for_status()
    asr_json_bytes = b'{"language":"zh","segments":[{"start":0.0,"end":1.8,"text":"\xe4\xbd\xa0\xe4\xbb\xa5\xe4\xb8\xba\xe8\xbf\x99\xe6\x98\xaf\xe7\xbb\x93\xe5\xb1\x80\xe5\x90\x97"}]}'
    asr_aid = _upload_bytes(v3_client, pid, asr_json_bytes, "application/json", "asr.json")
    for _ in range(4):
        la = v3_client.post("/api/v1/workers/w3050-p1/lease", json={}).json()
        if not la:
            break
        v3_client.post(f"/api/v1/workers/w3050-p1/jobs/{la['job_id']}/commit", json={"attempt_id": la["attempt_id"], "fence": la["fence"], "output_asset_ids": [asr_aid]}).raise_for_status()
    ref_after = v3_client.get(f"/api/v3/references/{ref_real['reference_id']}/analysis").json()
    assert ref_after["track_status"]["asr"] == "COMPLETE"
    assert any(e["field"] == "asr_dialogue" and e["kind"] == "observed" for e in ref_after["evidence"])

    # 3. True Asset-Reusing SVML Batch Factory: 2 hooks x 1 ending across 3 scenes = 6 total slots, shared middle + shared ending -> ONLY 4 unique video jobs!
    rec = v3_client.post("/api/v3/recipes", json={"project_id": pid, "reference_analysis_ids": [ref_real["reference_id"]]}).json()
    adp = v3_client.post(f"/api/v3/recipes/{rec['recipe_id']}/adapt", json={"target_market": "US", "language": "en-US", "seconds": 12.0}).json()
    assert "dimensions" in adp["originality_similarity"]
    appv = v3_client.post(f"/api/v3/adaptations/{adp['adaptation_id']}/approve", json={"revision": 1}).json()
    prev = v3_client.post("/api/v3/production/preview", json={"workflow_draft_id": appv["workflow_draft_id"], "project_id": pid, "variant_factors": {"hook": ["mystery_open", "dialogue_open"], "ending": ["cliffhanger"]}, "quantity": 2}).json()
    prun = v3_client.post("/api/v3/production/runs", json={"plan_id": prev["plan_id"], "approval_id": "appr-p3"}).json()
    m_reuse = prun["measured_reuse"]
    assert m_reuse["total_scene_slots"] == 6
    assert m_reuse["unique_video_jobs_dispatched"] == 4
    assert m_reuse["reused_scene_slots"] == 2
    assert m_reuse["measured_reuse_ratio"] == round(2 / 6, 4)

    # Complete all unique video + tts jobs -> must render 2 REAL per-variant 12.0s (±1f) master MP4s reusing shared assets!
    slot_mp4_id = _upload_bytes(v3_client, pid, _make_mp4(tmp_path / "slot_clip.mp4", dur_s=4.0, width=480, height=270, audio_src="aevalsrc=0.4*sin(2*PI*660*t)*(0.5+0.5*sin(2*PI*2.5*t)):s=48000:d=4.0"), "video/mp4", "slot_clip.mp4")
    slot_wav_id = _upload_bytes(v3_client, pid, _make_wav(tmp_path / "slot_tts.wav", dur_s=1.5), "audio/wav", "slot_tts.wav")
    while True:
        lv = v3_client.post("/api/v1/workers/w5070-p1/lease", json={}).json()
        if not lv:
            break
        v3_client.post(f"/api/v1/workers/w5070-p1/jobs/{lv['job_id']}/commit", json={"attempt_id": lv["attempt_id"], "fence": lv["fence"], "output_asset_ids": [slot_mp4_id]}).raise_for_status()
    while True:
        la = v3_client.post("/api/v1/workers/w3050-p1/lease", json={}).json()
        if not la:
            break
        v3_client.post(f"/api/v1/workers/w3050-p1/jobs/{la['job_id']}/commit", json={"attempt_id": la["attempt_id"], "fence": la["fence"], "output_asset_ids": [slot_wav_id]}).raise_for_status()

    arts_resp = v3_client.get(f"/api/v3/production/runs/{prun['run_id']}/artifacts").json()
    assert arts_resp["state"] == "SUCCEEDED", f"Unexpected state={arts_resp.get('state')} findings={arts_resp.get('quality_findings')} masters={[a for a in arts_resp.get('artifacts', []) if a.get('kind') == 'variant_master']}"
    masters = [a for a in arts_resp["artifacts"] if a.get("kind") == "variant_master"]
    assert len(masters) == 2
    assert all(m["qc_passed"] is True and len(m["reused_asset_ids"]) >= 1 for m in masters)


def test_phase4_real_visual_dag_branches_loops_retries_plugins_invalidate_and_triggers(v3_client: TestClient, tmp_path: Path):
    proj = v3_client.post("/api/v1/projects", json={"title": "P4通用DAG引擎验证", "prompt": "多分支工作流"}).json()
    pid = proj["id"]

    # 1. Cyclic DAG MUST be rejected (422)
    cyc = v3_client.post("/api/v1/workflows", json={"schema": {"nodes": [{"id": "a", "depends_on": ["b"]}, {"id": "b", "depends_on": ["a"]}]}})
    assert cyc.status_code == 422

    # 2. Register a REAL executable plugin script + verify metadata-only stub plugin is REJECTED!
    plug_py = tmp_path / "brand_watermark_plugin.py"
    plug_py.write_text(
        "import json, sys\n"
        "req = json.loads(sys.stdin.read())\n"
        "print(json.dumps({'watermarked': True, 'node': req['node_id'], 'mode': req['context']['inputs'].get('mode')}))\n",
        encoding="utf-8",
    )
    v3_client.post("/api/v1/plugins", json={"id": "brand-watermark-v1", "name": "品牌水印插件", "version": "1.2.0", "capabilities": ["overlay.brand"], "entrypoint": str(plug_py)}).raise_for_status()
    v3_client.post("/api/v1/plugins", json={"id": "stub-no-exec", "name": "空壳插件", "version": "0.1.0", "capabilities": ["none"]}).raise_for_status()
    stub_wf = v3_client.post("/api/v1/workflows", json={"schema": {"nodes": [{"id": "bad_p", "kind": "plugin", "config": {"plugin_id": "stub-no-exec"}}]}}).json()
    stub_run = v3_client.post(f"/api/v1/workflows/{stub_wf['id']}/runs", json={"project_id": pid}).json()
    assert stub_run["state"] == "FAILED", "Metadata-only plugin without entrypoint/webhook MUST fail!"

    # 3. Author an arbitrary DAG with: transform -> condition -> (true_branch: loop + flaky_retry + plugin) vs (false_branch: skipped!)
    dag_schema = {
        "name": "自由编排条件+循环+重试+插件DAG",
        "nodes": [
            {"id": "prep", "kind": "transform", "config": {"mode": "$inputs.mode", "tag": "v3"}},
            {"id": "cond", "kind": "condition", "depends_on": ["prep"], "config": {"expression": "nodes.prep.mode == 'hd'"}},
            {"id": "hd_loop", "kind": "loop", "config": {"over": "inputs.languages"}},
            {"id": "fast_skip", "kind": "transform", "config": {"note": "should_be_skipped"}},
            {"id": "flaky_step", "kind": "custom_check", "depends_on": ["hd_loop"], "max_retries": 2, "config": {"simulate_fail_times": 1}},
            {"id": "plug_step", "kind": "plugin", "depends_on": ["flaky_step"], "config": {"plugin_id": "brand-watermark-v1"}},
        ],
        "edges": [
            {"from": "cond", "to": "hd_loop", "when": "nodes.cond.matched == True"},
            {"from": "cond", "to": "fast_skip", "when": "nodes.cond.matched == False"},
        ],
    }
    wf = v3_client.post("/api/v1/workflows", json={"schema": dag_schema, "version": "3.0.0"}).json()
    run = v3_client.post(f"/api/v1/workflows/{wf['id']}/runs", json={"project_id": pid, "inputs": {"mode": "hd", "languages": ["zh-CN", "en-US", "ja-JP"]}}).json()
    assert run["state"] == "SUCCEEDED"
    nstates = run["outputs"]["node_states"]
    nouts = run["outputs"]["node_outputs"]
    assert nstates["cond"] == "SUCCEEDED" and nouts["cond"]["matched"] is True
    assert nstates["hd_loop"] == "SUCCEEDED" and nouts["hd_loop"]["count"] == 3
    assert nstates["fast_skip"] == "SKIPPED_BY_CONDITION"
    assert nstates["flaky_step"] == "SUCCEEDED" and nouts["flaky_step"]["attempt"] == 2  # Retried once and succeeded!
    assert nstates["plug_step"] == "SUCCEEDED" and nouts["plug_step"]["execution_mode"] == "subprocess" and nouts["plug_step"]["result"]["watermarked"] is True

    # 4. Upstream-change downstream partial recompute: invalidate `flaky_step` -> ONLY `flaky_step` & `plug_step` recompute (`prep`/`cond`/`hd_loop` untouched!)
    inv = v3_client.post(f"/api/v1/runs/{run['id']}/invalidate", json={"changed_inputs": ["node:flaky_step"]}).json()
    assert inv["affected_nodes"] == ["flaky_step", "plug_step"]
    assert inv["state"] == "SUCCEEDED"

    # 5. Real file_watch directory trigger & cron trigger polling
    watch_dir = tmp_path / "incoming_scripts"
    watch_dir.mkdir(parents=True, exist_ok=True)
    v3_client.post(f"/api/v1/workflows/{wf['id']}/triggers", json={"project_id": pid, "trigger_type": "file_watch", "config": {"watch_dir": str(watch_dir), "glob": "*.txt"}}).raise_for_status()
    v3_client.post(f"/api/v1/workflows/{wf['id']}/triggers", json={"project_id": pid, "trigger_type": "cron", "config": {"cron": "* * * * *", "inputs": {"mode": "hd", "languages": ["en-US"]}}}).raise_for_status()
    (watch_dir / "ep01.txt").write_text("new episode brief", encoding="utf-8")
    polled = v3_client.post("/api/v1/workflows/triggers/poll").json()
    assert polled["fired_count"] == 2
    assert all(r["state"] == "SUCCEEDED" for r in polled["runs"])

    # 6. Real NL-to-DAG compilation parses conditions, loops & enhance
    nl = v3_client.post("/api/v1/workflows/from-prompt", json={"prompt": "如果高清模式就多语言循环生成并超分增强后人工审批导出"}).json()
    kinds = {n["kind"] for n in nl["schema"]["nodes"]}
    assert {"condition", "loop", "enhance", "approval"}.issubset(kinds)


def test_phase5_cluster_reaper_cancel_tier_models_and_consistency(v3_client: TestClient, tmp_path: Path):
    # 1. Real disk SHA-256 verification on /api/v1/models/import (NEVER blindly offline_ready=True!)
    missing_imp = v3_client.post(
        "/api/v1/models/import",
        json={"registered_source_id": "fake-missing", "revision": "v1", "sha256": "a" * 64, "files": [{"path": str(tmp_path / "does_not_exist.safetensors")}]},
    ).json()
    assert missing_imp["offline_ready"] is False
    assert missing_imp["verification_status"] == "UNVERIFIED_MISSING_OR_MISMATCH"

    real_w = tmp_path / "real_weight.safetensors"
    real_w.write_bytes(b"real_safetensors_weight_payload_v3")
    real_sha = hashlib.sha256(real_w.read_bytes()).hexdigest()
    good_imp = v3_client.post(
        "/api/v1/models/import",
        json={"registered_source_id": "verified-wan", "revision": "v3", "sha256": real_sha, "files": [{"path": str(real_w), "sha256": real_sha}]},
    ).json()
    assert good_imp["offline_ready"] is True
    assert good_imp["verification_status"] == "VERIFIED_ON_DISK"

    # 2. Heartbeat cancel command delivery + GPU tier scoring + stale-lease reaper
    v3_client.post("/api/v1/workers/register", json={"worker_id": "w5080-p5", "hardware": {"pool": "video", "gpu_uuid": "GPU-5080-P5", "gpu_name": "RTX 5080 16GB", "vram_bytes": 16 * 1024**3}})
    v3_client.post("/api/v3/cluster/qualifications", json={"device_uuid": "GPU-5080-P5", "pool": "video", "task_type": "video.generate", "model_lock": "minimax-h3-nvfp4", "evidence_hash": "7" * 64})
    v3_client.post("/api/v3/cluster/qualifications", json={"device_uuid": "GPU-5080-P5", "pool": "video", "task_type": "video.generate", "model_lock": "wan-2.2-14b-nvfp4-lightx2v", "evidence_hash": "7" * 64})
    j_cancel = v3_client.post("/api/v1/jobs", json={"project_id": "p5-test", "capability": "video.generate", "params": {"frames": 81, "width": 1280, "height": 720}}).json()
    l_5080 = v3_client.post("/api/v1/workers/w5080-p5/lease", json={}).json()
    assert l_5080 is not None and l_5080["job_id"] == j_cancel["id"]
    v3_client.post(f"/api/v1/jobs/{j_cancel['id']}/cancel", json={"reason": "creator_aborted"}).raise_for_status()
    hb = v3_client.post("/api/v1/workers/w5080-p5/heartbeat", json={"version": "3.0.0", "active_attempt": l_5080["attempt_id"], "metrics": {"temp_celsius": 61, "power_watts": 225.0}}).json()
    assert any(c["type"] == "cancel_attempt" and c["attempt_id"] == l_5080["attempt_id"] for c in hb["commands"])

    # Stale worker lease reaper test: simulate expired last_seen on w5080-p5 holding a running job
    j_reap = v3_client.post("/api/v1/jobs", json={"project_id": "p5-test", "capability": "video.generate"}).json()
    l_reap = v3_client.post("/api/v1/workers/w5080-p5/lease", json={}).json()
    assert l_reap is not None and l_reap["job_id"] == j_reap["id"]
    from datetime import datetime, timedelta, timezone
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import WorkerModel

    with SessionLocal() as dbs:
        wrow = dbs.get(WorkerModel, "w5080-p5")
        assert wrow is not None
        wrow.last_seen = datetime.now(timezone.utc) - timedelta(minutes=15)
        dbs.commit()
    cl = v3_client.get("/api/v1/cluster").json()
    assert "w5080-p5" in cl["reaper"]["reaped_workers"]
    assert j_reap["id"] in cl["reaper"]["reclaimed_jobs"]
    reclaimed = v3_client.get(f"/api/v1/jobs/{j_reap['id']}").json()
    assert reclaimed["state"] == "queued"

    # 3. Cross-shot character consistency check + auto-fix + LoRA training job dispatch
    proj = v3_client.post("/api/v1/projects", json={"title": "P5一致性测试", "prompt": "人物一致性校验"}).json()
    pid = proj["id"]
    ref_mp4 = _upload_bytes(v3_client, pid, _make_mp4(tmp_path / "char_blue.mp4", dur_s=1.0, width=320, height=256, color="blue"), "video/mp4", "char_blue.mp4")
    drift_mp4 = _upload_bytes(v3_client, pid, _make_mp4(tmp_path / "shot_red.mp4", dur_s=1.0, width=320, height=256, color="red"), "video/mp4", "shot_red.mp4")
    ch = v3_client.post("/api/v1/characters", json={"project_id": pid, "name": "林汐", "appearance": "蓝色风衣", "ref_asset_ids": [ref_mp4]}).json()

    # Bind blue clip to shot 1 and red (drifted!) clip to shot 2 directly in DB
    from narralume_controller.models import ShotModel

    with SessionLocal() as dbs:
        s1 = dbs.get(ShotModel, proj["shots"][0]["id"])
        s2 = dbs.get(ShotModel, proj["shots"][1]["id"])
        assert s1 and s2
        s1.ref_asset_ids = [ref_mp4]
        s2.ref_asset_ids = [drift_mp4]
        dbs.commit()

    cc = v3_client.post(f"/api/v1/projects/{pid}/consistency/check", json={"threshold": 0.7, "auto_fix": True}).json()
    assert cc["status"] == "DRIFT_DETECTED"
    assert len(cc["auto_fix_jobs"]) == 1

    lora_res = v3_client.post(f"/api/v1/characters/{ch['id']}/train-lora", json={"steps": 400}).json()
    assert lora_res["character_id"] == ch["id"] and lora_res["job_id"]




