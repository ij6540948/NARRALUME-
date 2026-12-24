"""Consolidated Closure Verification Suite for Waves 9–12:
- Wave 9: Multi-image batch edit, conversational multi-turn image/video edit, >2 multi-keyframe video,
  control signal extraction (canny/depth/pose), Farneback optical-flow smoothness compare, body proportion consistency.
- Wave 10: Resumable HTTP Range downloader offline guard, ComfyUI VRAM/cache control, live step-preview frames,
  unattended batch queue, director media VLM understanding & batch create, compound clips, .cube 3D LUTs,
  color space matrix, font bundle ZIP, shot cinematography metadata.
- Wave 11: Windows DPAPI / HMAC credential protection roundtrip, autostart config, LAN/CSRF security,
  updates/components, shared storage probe, human non_auto_redo lock, chapter planning & segmented merge,
  explainable auto-take dedupe/scoring, QC/consistency auto-parameter retune, multi-episode batch, LoRA dataset & style bible.
- Wave 12: Heterogeneous GPU qualification, independent verification cognition role, explainable cohort topic suggestions,
  golden blind-eval registry, privacy & fault-injection zero-leakage regression (A24-08, A26-17, X08-05).
"""
from __future__ import annotations

import hashlib
import io
import os
from pathlib import Path

import av
import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image


def _make_png(color: tuple[int, int, int] = (91, 107, 255), size: tuple[int, int] = (320, 180)) -> bytes:
    im = Image.new("RGB", size, color)
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return buf.getvalue()


def _make_mp4(path: Path) -> bytes:
    with av.open(str(path), mode="w") as container:
        vs = container.add_stream("h264", rate=24)
        vs.width, vs.height, vs.pix_fmt = 320, 180, "yuv420p"
        for i in range(24):
            arr = np.zeros((180, 320, 3), dtype=np.uint8)
            arr[:, :, 0] = (i * 9) % 255
            arr[40:140, 40 + i * 4 : 120 + i * 4, 1] = 200
            arr[:, :, 2] = 140
            frame = av.VideoFrame.from_ndarray(arr, format="rgb24")
            for pkt in vs.encode(frame):
                container.mux(pkt)
        for pkt in vs.encode():
            container.mux(pkt)
    return path.read_bytes()


def _upload(client: TestClient, pid: str, name: str, mime: str, data: bytes) -> dict:
    sha = hashlib.sha256(data).hexdigest()
    init = client.post("/api/v1/assets/uploads", json={"sha256": sha, "size": len(data), "media_type": mime, "filename": name}).json()
    assert client.put(f"/api/v1/assets/uploads/{init['upload_id']}/chunks/0", content=data, headers={"x-chunk-sha256": sha}).status_code == 200
    c = client.post(f"/api/v1/assets/uploads/{init['upload_id']}/commit", json={"sha256": sha, "project_id": pid})
    assert c.status_code == 200
    return c.json()


@pytest.fixture()
def client(tmp_path: Path):
    db_file = tmp_path / "closure_waves.db"
    os.environ["NARRALUME_DB_URL"] = f"sqlite:///{db_file.as_posix()}"
    os.environ["NARRALUME_DATA_DIR"] = str(tmp_path / "data")
    os.environ["NARRALUME_DISABLE_SCHEDULER"] = "1"
    os.environ["NARRALUME_NO_SEED"] = "1"
    os.environ["NARRALUME_OFFLINE_MODE"] = "1"

    from narralume_controller import config as ctrl_cfg
    from narralume_controller import db as ctrl_db
    from narralume_controller import main as ctrl_main

    ctrl_cfg.settings = ctrl_cfg.ControllerSettings()
    ctrl_db.engine = ctrl_db.create_engine(ctrl_cfg.settings.resolved_db_url(), connect_args={"check_same_thread": False})
    ctrl_db.SessionLocal.configure(bind=ctrl_db.engine)
    ctrl_db.init_db()
    app = ctrl_main.create_app()
    with TestClient(app) as c:
        yield c
    ctrl_db.engine.dispose()


def test_wave9_multiturn_multikeyframe_control_signals_optical_flow_and_body_consistency(client: TestClient, tmp_path: Path):
    proj = client.post("/api/v1/projects", json={"title": "闭环波次九", "prompt": "动作与光流验证"}).json()
    pid = proj["id"]
    img1 = _upload(client, pid, "kf1.png", "image/png", _make_png((80, 120, 220)))
    img2 = _upload(client, pid, "kf2.png", "image/png", _make_png((180, 90, 90)))
    img3 = _upload(client, pid, "kf3.png", "image/png", _make_png((60, 180, 140)))
    vid = _upload(client, pid, "motion_sample.mp4", "video/mp4", _make_mp4(tmp_path / "m.mp4"))

    # Multi-image batch edit (A05-21) & Multi-turn conversational edit (A05-22, A07-18)
    be = client.post(f"/api/v1/projects/{pid}/images/edit", json={"operation": "lighting_color", "source_asset_id": img1["id"], "batch_asset_ids": [img2["id"], img3["id"]], "prompt": "冷调暮色"}).json()
    assert be["queued_count"] == 3

    t1 = client.post(f"/api/v1/projects/{pid}/media-sessions/turn", json={"media_kind": "image", "source_asset_id": img1["id"], "operation": "add_object", "instruction": "添加提灯"}).json()
    t2 = client.post(f"/api/v1/projects/{pid}/media-sessions/turn", json={"media_kind": "image", "session_id": t1["session"]["id"], "source_asset_id": img1["id"], "operation": "lighting_color", "instruction": "增强暖光"}).json()
    assert len(t2["session"]["turns"]) == 2
    assert len(client.get(f"/api/v1/projects/{pid}/media-sessions").json()["items"]) >= 1

    # >2 Multi-keyframe video + Control signals (A06-07, A28-07)
    for stype in ("canny_edge", "depth_proxy", "pose_silhouette"):
        cs = client.post(f"/api/v1/projects/{pid}/control-signals/extract", json={"source_asset_id": img1["id"], "signal_type": stype})
        assert cs.status_code == 200 and cs.json()["meta"]["signal_type"] == stype

    vg = client.post(f"/api/v1/projects/{pid}/videos/generate", json={"prompt": "多关键帧过渡", "engine": "minimax_h3", "keyframe_asset_ids": [img1["id"], img2["id"], img3["id"]]}).json()
    assert vg["queued_count"] == 1

    # Video batch edit + mask keyframes occlusion interpolation (A07-19, A28-06)
    ve = client.post(f"/api/v1/projects/{pid}/videos/edit", json={
        "edit_mode": "remove_object",
        "source_video_asset_id": vid["id"],
        "mask_keyframes": [{"time_s": 0.0, "x": 40, "y": 40, "w": 80, "h": 80}, {"time_s": 1.0, "x": 120, "y": 40, "w": 80, "h": 80}],
    }).json()
    assert ve["queued_count"] == 1

    # Farneback optical-flow smoothness compare (A28-08) & Body proportion vector (A09-04)
    mc = client.post(f"/api/v1/projects/{pid}/qc/motion-compare", json={"video_asset_ids": [vid["id"]]}).json()
    assert mc["recommended_asset_id"] == vid["id"]
    assert mc["candidates"][0]["engine"] == "opencv_farneback_optical_flow"
    assert 0.0 <= mc["candidates"][0]["smoothness_score"] <= 1.0

    from adapters.motion_qc import extract_body_proportion_vector
    bv = extract_body_proportion_vector(np.full((180, 320, 3), 120, dtype=np.uint8))
    assert bv.shape == (6,)


def test_wave10_models_vram_live_preview_director_vlm_and_pro_nle_lut_compound(client: TestClient, tmp_path: Path):
    proj = client.post("/api/v1/projects", json={"title": "闭环波次十", "prompt": "专业调色与显存缓存"}).json()
    pid = proj["id"]
    img = _upload(client, pid, "hero.png", "image/png", _make_png((110, 140, 210)))

    # Offline mode strictly blocks external weight downloads (A17-02/03, A26-17 zero-leakage!)
    dl_blocked = client.post("/api/v1/models/downloads/start", json={"model_id": "test", "url": "https://example.com/a.bin", "filename": "a.bin"})
    assert dl_blocked.status_code == 403

    # ComfyUI VRAM control, shared component cache policy & unattended batch (A17-11..13, A18-11/14)
    vc = client.post("/api/v1/models/vram-control", json={"action": "update_policy", "pin_shared_components": True, "eviction_policy": "priority_aware", "max_cached_models": 3}).json()
    assert vc["eviction_policy"] == "priority_aware" and vc["max_cached_models"] == 3

    ub = client.post("/api/v1/queues/unattended-batch", json={"name": "夜间批跑", "project_ids": [pid], "start_hour_local": 23, "max_gpu_temp_c": 80}).json()
    assert ub["status"] == "scheduled"

    # Live step-preview frame push & read (A18-06)
    j = client.post("/api/v1/jobs", json={"project_id": pid, "capability": "image.generate"}).json()
    pf = client.post(f"/api/v1/jobs/{j['id']}/preview-frame?step=2&total_steps=4", content=_make_png((200, 120, 40)))
    assert pf.status_code == 200
    gf = client.get(f"/api/v1/jobs/{j['id']}/preview-frame")
    assert gf.status_code == 200 and gf.headers["content-type"] == "image/png"

    # Director media understanding & batch create (A14-03, A14-10)
    um = client.post(f"/api/v1/projects/{pid}/agent/understand-media", json={"asset_id": img["id"]}).json()
    assert "hero.png" in um["summary"]
    bc = client.post(f"/api/v1/projects/{pid}/agent/batch-create", json={"prompts": ["镜头A", "镜头B"], "kind": "image.generate"}).json()
    assert bc["queued_count"] == 2

    # Pro NLE: .cube 3D LUT, Color Space, Compound Clip, Font Bundle ZIP, Shot Metadata (A25-04/08/09/17/18)
    lut = client.post(f"/api/v1/projects/{pid}/luts", json={"name": "青橙电影LUT", "preset": "cinema_teal_orange"}).json()
    assert lut["applied"] is True and Path(lut["lut"]["path"]).is_file()
    cs = client.patch(f"/api/v1/projects/{pid}/timeline/color-space", json={"working_space": "ACEScg", "output_space": "Rec.2020", "transfer_function": "bt709"}).json()
    assert cs["color_config"]["output_space"] == "Rec.2020"
    cc = client.post(f"/api/v1/projects/{pid}/timeline/compound-clip", json={"name": "开场复合序列", "clip_ids": []}).json()
    assert cc["compound_clip"]["id"].startswith("comp-")
    fb = client.post(f"/api/v1/projects/{pid}/exports/font-bundle").json()
    assert fb["bytes"] > 100
    shot_id = proj["shots"][0]["id"]
    sm = client.patch(f"/api/v1/projects/{pid}/shots/{shot_id}/metadata", json={"lens_mm": 50, "aperture": "f/1.8", "iso": 400, "focus_target": "主角双眸"}).json()
    assert sm["camera"]["cinematography_meta"]["aperture"] == "f/1.8"


def test_wave11_and_wave12_dpapi_chapters_take_scoring_remediation_governance_and_privacy(client: TestClient, tmp_path: Path):
    ser = client.post("/api/v1/series", json={"title": "闭环长剧系列", "logline": "6集连续悬疑"}).json()
    proj = client.post("/api/v1/projects", json={"title": "闭环第一集", "prompt": "长片分章与隐私安全", "series_id": ser["id"]}).json()
    pid = proj["id"]
    shot0 = proj["shots"][0]["id"]

    # Windows DPAPI / HMAC credential protection roundtrip + LAN/CSRF + Autostart + Offline Update Check (A19-07/09/13, A26-07/08/18)
    sec = client.patch("/api/v1/system/security", json={"lan_session_required": True, "csrf_guard_enabled": True, "test_secret": "ultra-secret-token-2026"}).json()
    assert sec["secret_check"]["roundtrip_ok"] is True
    auto_s = client.post("/api/v1/system/autostart", json={"enabled": True, "preserve_config_on_uninstall": True, "apply_registry": False}).json()
    assert auto_s["enabled"] is True and auto_s["preserve_config_on_uninstall"] is True
    upd = client.get("/api/v1/system/updates").json()
    assert upd["offline_mode"] is True and upd["rollback_supported"] is True
    comps = client.get("/api/v1/system/components").json()
    assert comps["total"] >= 4
    ss = client.post("/api/v1/storage/shared-config", json={"backend": "local_fs"}).json()
    assert ss["reachable"] is True

    # Human non_auto_redo lock (A26-11) & Style Bible + LoRA Dataset (A28-03, A28-10)
    hl = client.patch(f"/api/v1/projects/{pid}/shots/{shot0}/human-lock", json={"non_auto_redo": True}).json()
    assert hl["non_auto_redo"] is True
    sb = client.patch(f"/api/v1/projects/{pid}/style-bible", json={"visual_tone": "冷调电影感", "lens_language": "35mm推镜"}).json()
    assert sb["style_bible"]["visual_tone"] == "冷调电影感"
    ds = client.post(f"/api/v1/projects/{pid}/lora-datasets", json={"character_name": "林汐", "trigger_word": "linxi_v1", "asset_ids": []}).json()
    assert ds["trigger_word"] == "linxi_v1"

    # Long-form chapter planning + Auto-take selection + Auto-remediation + Multi-episode batch (A20-06/11..20, A28-11/14)
    ch = client.post(f"/api/v1/projects/{pid}/chapters/plan", json={"max_chapter_seconds": 12}).json()
    assert ch["total_chapters"] >= 1
    sel = client.post(f"/api/v1/projects/{pid}/shots/{shot0}/auto-select-take").json()
    assert "rationale" in sel
    rem = client.post(f"/api/v1/projects/{pid}/auto-remediate").json()
    assert "consistency" in rem
    pol = client.patch("/api/v1/automation/policies", json={"model_selection_strategy": "sync_av_preferred", "auto_quant_by_vram": True, "max_parallel_episodes": 4}).json()
    assert pol["model_selection_strategy"] == "sync_av_preferred"
    sbatch = client.post(f"/api/v1/series/{ser['id']}/batch-produce").json()
    assert sbatch["episodes_count"] >= 1 and sbatch["dispatched_jobs_count"] >= 3  # shot0 was human-locked & skipped!

    # Wave 12: GPU Qualifications, Verification Role, Topic Suggestions, Blind Eval & Privacy Audit (X01-07, X02-07, X03-07, A24-01/10, A27-15, X08-05)
    q_ap = client.post("/api/v1/cluster/qualifications", json={"worker_id": "w-5070ti", "gpu_name": "RTX 5070 Ti", "pool": "video", "approved": True}).json()
    assert q_ap["approved"] is True
    ver = client.post("/api/v1/cognition/verify", json={"project_id": pid, "subject": "script", "content": {"logline": "雨夜悬疑反转短剧第一集，三秒建立冲突并展开人物行动"}}).json()
    assert ver["verdict"] == "DEFERRED_NO_LIVE_AI" and ver["live_ai_verified"] is False
    ts = client.get("/api/v1/trends/topic-suggestions?market=US").json()
    assert ts["evidence_count"] == 0 and ts["suggestions"] == []  # honest zero-fabrication when empty!
    be = client.post("/api/v1/benchmarks/blind-eval", json={"candidate_a_label": "Wan2.2", "candidate_b_label": "MiniMaxH3", "winner": "B"}).json()
    assert be["winner"] == "B"
    pa = client.get("/api/v1/system/privacy-audit").json()
    assert pa["offline_mode"] is True and pa["telemetry_disabled"] is True and pa["secret_redaction_active"] is True
