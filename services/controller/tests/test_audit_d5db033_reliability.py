"""Regression suite for the independent d5db033 architecture audit high-risk findings:
lease CAS atomicity & ownership, artifact-less success, storyboard dialogue loss,
unattended template-storyboard handoff and honest OOM bookkeeping."""
from __future__ import annotations

import hashlib
import os
import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient


@pytest.fixture(scope="module")
def rel_client(tmp_path_factory):
    data_dir = tmp_path_factory.mktemp("narralume_d5db033")
    os.environ["NARRALUME_DATA_DIR"] = str(data_dir)
    os.environ["NARRALUME_DB_URL"] = f"sqlite:///{(data_dir / 'd5db033.db').as_posix()}"
    os.environ["NARRALUME_NO_SEED"] = "1"

    from narralume_controller import config, db, main

    config.settings = config.ControllerSettings()
    db.engine = db.build_engine(config.settings.resolved_db_url())
    db.SessionLocal.configure(bind=db.engine)
    db.init_db(db.engine)
    app = main.create_app()
    with TestClient(app) as c:
        yield c


def _wav(path: Path, dur_s: float = 1.0) -> bytes:
    from adapters.media_engine import find_ffmpeg_binary

    ff = find_ffmpeg_binary("ffmpeg") or "ffmpeg"
    subprocess.run([ff, "-y", "-f", "lavfi", "-i", f"sine=frequency=440:duration={dur_s}:sample_rate=48000", "-ac", "2", str(path)], check=True, capture_output=True)
    return path.read_bytes()


def _upload(client: TestClient, pid: str, raw: bytes, mime: str, name: str) -> str:
    sha = hashlib.sha256(raw).hexdigest()
    u = client.post("/api/v1/assets/uploads", json={"sha256": sha, "size": len(raw), "media_type": mime, "filename": name}).json()
    client.put(f"/api/v1/assets/uploads/{u['upload_id']}/chunks/0", content=raw, headers={"x-chunk-sha256": sha})
    return client.post(f"/api/v1/assets/uploads/{u['upload_id']}/commit", json={"sha256": sha, "project_id": pid}).json()["id"]


def _aux_worker(client: TestClient, wid: str, uuid_: str) -> None:
    client.post("/api/v1/workers/register", json={"worker_id": wid, "hardware": {"pool": "aux_cuda", "gpu_uuid": uuid_, "gpu_name": "RTX 3050 8GB", "vram_bytes": 8 * 1024**3}}).raise_for_status()
    for lock in ("qwen3-tts-0.6b", "default"):
        client.post("/api/v3/cluster/qualifications", json={"device_uuid": uuid_, "pool": "aux_cuda", "task_type": "audio.tts", "model_lock": lock, "evidence_hash": "7" * 64}).raise_for_status()


def _tts_job(client: TestClient, pid: str, shot_id: str) -> dict:
    return client.post("/api/v1/jobs", json={"project_id": pid, "capability": "audio.tts", "params": {"shot_id": shot_id, "speaker": "主角", "track_id": "A1"}}).json()


SEVEN_LINE_SCENES = [
    {"scene_id": "scene-01", "title": "第一场", "summary": "雨夜车站", "dialogues": [
        {"speaker": "林川", "line": "这封信寄出的日期是十年前。"},
        {"speaker": "沈砚", "line": "那你为什么现在才拆开？"},
        {"speaker": "林川", "line": "因为它昨天才送到。"},
    ]},
    {"scene_id": "scene-02", "title": "第二场", "summary": "信纸特写", "dialogues": [
        {"speaker": "沈砚", "line": "背面只有一行字。"},
        {"speaker": "林川", "line": "别坐最后一班车。"},
    ]},
    {"scene_id": "scene-03", "title": "第三场", "summary": "列车进站", "dialogues": [
        {"speaker": "广播", "line": "末班列车即将进站。"},
        {"speaker": "林川", "line": "可时刻表上根本没有这趟车。"},
    ]},
]


def test_lease_cas_never_double_assigns_a_job_under_race(rel_client: TestClient, monkeypatch):
    from narralume_controller import db as dbm
    from narralume_controller.models import JobModel
    from narralume_controller.routers import core_v1

    _aux_worker(rel_client, "w-cas-a", "GPU-CAS-A")
    proj = rel_client.post("/api/v1/projects", json={"title": "租约原子性", "prompt": "并发"}).json()
    job = _tts_job(rel_client, proj["id"], proj["shots"][0]["id"])

    original = core_v1.rank_candidates_for_worker

    def racing(db, w, cands):
        ranked = original(db, w, cands)
        with dbm.SessionLocal() as s2:  # another worker wins the same job between SELECT and UPDATE
            row = s2.get(JobModel, job["id"])
            row.state, row.worker_id, row.attempt_id, row.fence = "leased", "w-cas-other", "att-other", int(row.fence or 0) + 1
            s2.commit()
        return ranked

    monkeypatch.setattr(core_v1, "rank_candidates_for_worker", racing)
    res = rel_client.post("/api/v1/workers/w-cas-a/lease", json={}).json()
    assert res is None or res.get("job_id") != job["id"]
    with dbm.SessionLocal() as s3:
        row = s3.get(JobModel, job["id"])
        assert row.worker_id == "w-cas-other" and row.attempt_id == "att-other"


def test_commit_requires_real_artifacts_and_owning_worker(rel_client: TestClient, tmp_path: Path):
    _aux_worker(rel_client, "w-art-a", "GPU-ART-A")
    _aux_worker(rel_client, "w-art-b", "GPU-ART-B")
    proj = rel_client.post("/api/v1/projects", json={"title": "产物校验", "prompt": "无产物不得成功"}).json()
    pid, sh0 = proj["id"], proj["shots"][0]["id"]
    job = _tts_job(rel_client, pid, sh0)

    lease = None
    for _ in range(6):
        lease = rel_client.post("/api/v1/workers/w-art-a/lease", json={}).json()
        if lease and lease["job_id"] == job["id"]:
            break
    assert lease and lease["job_id"] == job["id"]

    # 1. "succeeded" via event stream is refused (must commit with artifacts)
    ev = rel_client.post(f"/api/v1/workers/w-art-a/jobs/{job['id']}/events", json={"attempt_id": lease["attempt_id"], "fence": lease["fence"], "seq": 1, "state": "succeeded"})
    assert ev.status_code == 422
    # 2. A foreign worker cannot commit someone else's lease
    foreign = rel_client.post(f"/api/v1/workers/w-art-b/jobs/{job['id']}/commit", json={"attempt_id": lease["attempt_id"], "fence": lease["fence"], "output_asset_ids": []})
    assert foreign.status_code == 409
    # 3. Empty artifact list -> 422 and job honestly FAILED (never succeeded)
    empty = rel_client.post(f"/api/v1/workers/w-art-a/jobs/{job['id']}/commit", json={"attempt_id": lease["attempt_id"], "fence": lease["fence"], "output_asset_ids": []})
    assert empty.status_code == 422
    assert rel_client.get(f"/api/v1/jobs/{job['id']}").json()["state"] == "failed"

    # 4. Retry -> nonexistent asset id rejected; valid asset accepted; hash mismatch rejected
    rel_client.post(f"/api/v1/jobs/{job['id']}/retry", json={"reason": "retest"}).raise_for_status()
    lease2 = None
    for _ in range(6):
        lease2 = rel_client.post("/api/v1/workers/w-art-a/lease", json={}).json()
        if lease2 and lease2["job_id"] == job["id"]:
            break
    assert lease2 and lease2["job_id"] == job["id"]
    ghost = rel_client.post(f"/api/v1/workers/w-art-a/jobs/{job['id']}/commit", json={"attempt_id": lease2["attempt_id"], "fence": lease2["fence"], "output_asset_ids": ["asset-does-not-exist"]})
    assert ghost.status_code == 422

    rel_client.post(f"/api/v1/jobs/{job['id']}/retry", json={"reason": "retest-2"}).raise_for_status()
    lease3 = None
    for _ in range(6):
        lease3 = rel_client.post("/api/v1/workers/w-art-a/lease", json={}).json()
        if lease3 and lease3["job_id"] == job["id"]:
            break
    assert lease3 and lease3["job_id"] == job["id"]
    aid = _upload(rel_client, pid, _wav(tmp_path / "ok.wav"), "audio/wav", "ok.wav")
    bad_hash = rel_client.post(f"/api/v1/workers/w-art-a/jobs/{job['id']}/commit", json={"attempt_id": lease3["attempt_id"], "fence": lease3["fence"], "output_asset_ids": [aid], "output_hashes": ["0" * 64]})
    assert bad_hash.status_code == 422

    rel_client.post(f"/api/v1/jobs/{job['id']}/retry", json={"reason": "retest-3"}).raise_for_status()
    lease4 = None
    for _ in range(6):
        lease4 = rel_client.post("/api/v1/workers/w-art-a/lease", json={}).json()
        if lease4 and lease4["job_id"] == job["id"]:
            break
    ok = rel_client.post(f"/api/v1/workers/w-art-a/jobs/{job['id']}/commit", json={"attempt_id": lease4["attempt_id"], "fence": lease4["fence"], "output_asset_ids": [aid], "metrics": {"model_used": "qwen3-tts-0.6b"}})
    assert ok.status_code == 200
    final = rel_client.get(f"/api/v1/jobs/{job['id']}").json()
    assert final["state"] == "succeeded"


def test_balance_subdivision_keeps_every_dialogue_line():
    from adapters.playbook_loader import balance_shot_frames

    five = [{"speaker": "A", "line": f"第{i}句台词内容"} for i in range(1, 6)]
    shots = balance_shot_frames([{"scene_id": "scene-01", "title": "长镜", "duration_frames": 480, "prompt": "p", "dialogues": five}], 20, fps=24, max_shot_seconds=5.0, preferred_shot_seconds=4.0)
    assert len(shots) >= 4
    assert all(s["duration_frames"] <= 120 for s in shots)
    kept = [d["line"] for s in shots for d in s["dialogues"]]
    assert kept == [d["line"] for d in five]


def test_storyboard_preserves_all_seven_structured_dialogues_and_subtitles(rel_client: TestClient):
    proj = rel_client.post("/api/v1/projects", json={"title": "七句对白拆镜", "prompt": "雨夜车站悬疑", "settings": {"genre": "short_drama", "duration_seconds": 90}}).json()
    pid = proj["id"]
    rel_client.post(f"/api/v1/projects/{pid}/commands", json={"command": "update_script", "payload": {"logline": "雨夜车站", "scenes": SEVEN_LINE_SCENES}}).raise_for_status()
    sb = rel_client.post(f"/api/v1/projects/{pid}/ai/generate-storyboard", json={"duration_seconds": 90, "aspect": "9:16"}).json()

    cov = sb["dialogue_coverage"]
    assert cov["script_lines"] == 7 and cov["missing"] == 0
    expected = [d["line"] for sc in SEVEN_LINE_SCENES for d in sc["dialogues"]]
    got = [c["text"] for s in sb["project"]["shots"] for c in (s.get("sound_cues") or []) if c.get("type", "dialogue") == "dialogue"]
    assert sorted(got) == sorted(expected), f"dialogue lines lost: expected 7, got {len(got)}"
    assert sb["total_frames"] == 90 * 24

    tl = rel_client.get(f"/api/v1/projects/{pid}").json()["timeline_data"]
    t1 = next(t for t in tl["tracks"] if t["kind"] == "subtitle")
    assert sorted(c["text"] for c in t1["clips"]) == sorted(expected)


def test_unattended_strict_mode_never_dispatches_template_storyboard(rel_client: TestClient, monkeypatch):
    from adapters import auto_pipeline

    proj = rel_client.post("/api/v1/projects", json={"title": "无人值守模板拦截", "prompt": "夜班自动生产", "settings": {"confirm_storyboard_before_generate": False}}).json()
    pid = proj["id"]
    before = len(proj["shots"])
    rel_client.post(f"/api/v1/projects/{pid}/commands", json={"command": "update_script", "payload": {"logline": "x", "scenes": SEVEN_LINE_SCENES}}).raise_for_status()

    def fake_template_sb(*args, **kwargs):
        return {"shots": [{"scene_id": "scene-01", "title": "T", "shot_size": "medium", "movement": "static", "duration_frames": 120, "prompt": "p", "dialogues": []}], "total_frames": 120, "target_frames": 120, "is_template_draft": True, "route_source": "local_template_draft", "dialogue_coverage": {"missing": 0}}

    monkeypatch.setattr(auto_pipeline, "generate_storyboard_from_script", fake_template_sb)
    run = rel_client.post("/api/v1/workflows/auto-film-v1/runs", json={"project_id": pid, "inputs": {"require_real_ai": True, "regenerate_storyboard": True}}).json()
    assert run["state"] == "WAITING_AI_HANDOFF"
    assert not (run.get("outputs") or {}).get("dispatched_job_ids")
    assert len(rel_client.get(f"/api/v1/projects/{pid}").json()["shots"]) == before


def test_t06_t07_ref_weights_capacity_warning_and_multiturn_auto_chaining(rel_client: TestClient):
    """T06/T07: Image refs preserve ref_weights + report truncation honestly; multi-turn edit auto-chains from prior succeeded output."""
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import JobModel

    proj = rel_client.post("/api/v1/projects", json={"title": "参考权重与多轮编辑链", "prompt": "测试"}).json()
    pid = proj["id"]
    aids = [_upload(rel_client, pid, b"\x89PNG\r\n\x1a\n" + bytes([i]) * 24, "image/png", f"r{i}.png") for i in range(5)]

    # 1. T06: 5 references -> 3 applied, 2 dropped, explicit capacity_warning + ref_weights persisted
    pack = rel_client.post(
        "/api/v1/reference-packs",
        json={"project_id": pid, "name": "主角包", "pack_type": "character", "ref_asset_ids": aids[:4], "ref_weights": {aids[0]: 0.9, aids[1]: 0.5}},
    ).json()
    gen = rel_client.post(
        f"/api/v1/projects/{pid}/images/generate",
        json={"prompt": "雨夜主角特写", "reference_pack_ids": [pack["id"]], "ref_asset_ids": [aids[4]]},
    ).json()
    assert len(gen["applied_ref_ids"]) == 3 and len(gen["dropped_ref_ids"]) == 2
    assert gen["capacity_warning"] and "上限" in gen["capacity_warning"]
    assert gen["ref_weights"].get(aids[0]) == 0.9

    # 2. T07: Multi-turn edit chains turn 2 automatically from turn 1's succeeded output asset!
    t1 = rel_client.post(
        f"/api/v1/projects/{pid}/media-sessions/turn",
        json={"media_kind": "image", "source_asset_id": aids[0], "operation": "natural_edit", "instruction": "外套改为深蓝色"},
    ).json()
    sid = t1["session"]["id"]
    t1_job_id = t1["turn"]["job_id"]
    out_t1_id = _upload(rel_client, pid, b"\x89PNG\r\n\x1a\n" + b"T1OUT" * 8, "image/png", "t1_out.png")
    with SessionLocal() as dbs:
        j1 = dbs.get(JobModel, t1_job_id)
        j1.state = "succeeded"
        j1.outputs = [out_t1_id]
        dbs.commit()

    t2 = rel_client.post(
        f"/api/v1/projects/{pid}/media-sessions/turn",
        json={"media_kind": "image", "session_id": sid, "source_asset_id": aids[0], "operation": "natural_edit", "instruction": "增加雨滴反光"},
    ).json()
    assert t2["turn"]["source_asset_id"] == out_t1_id
    assert t2["turn"]["chained_from_turn"] == 1


def test_t11_compound_clip_offset_replacement_effects_and_missing_asset_blocks_export(tmp_path: Path):
    """T11: flatten_compound_clips propagates offset/replacement/effects; missing source assets BLOCK export instead of shortening video."""
    import av
    import numpy as np
    from adapters.media_engine import render_timeline_headless
    from adapters.mlt_exporter import export_mlt_xml, flatten_compound_clips

    # 1. Compound clip offset (10 -> 100), replacement asset, and outer blur effect preserved!
    tl_comp = {
        "compound_clips": {
            "c1": {
                "id": "c1",
                "clips": [{"id": "sub1", "asset_id": "orig-a", "timeline_start_frame": 10, "timeline_duration_frames": 48, "effects": ["contrast"]}],
            }
        }
    }
    outer_clips = [{
        "id": "outer-1", "compound_clip_id": "c1", "asset_id": "orig-a",
        "replacement_asset_id": "rep-b", "timeline_start_frame": 100, "timeline_duration_frames": 48,
        "effects": ["blur"],
    }]
    flat = flatten_compound_clips(tl_comp, outer_clips)
    assert len(flat) == 1
    assert flat[0]["timeline_start_frame"] == 100
    assert flat[0]["asset_id"] == "rep-b"
    assert "blur" in flat[0]["effects"] and "contrast" in flat[0]["effects"]

    # 2. 2-clip timeline where clip 2 file is missing MUST FAIL export with MISSING_SOURCE_ASSETS (never silently render 2s video!)
    vid1 = tmp_path / "c1.mp4"
    with av.open(str(vid1), mode="w") as c:
        s = c.add_stream("libx264", rate=24)
        s.width, s.height, s.pix_fmt = 128, 128, "yuv420p"
        for _ in range(24):
            for pkt in s.encode(av.VideoFrame.from_ndarray(np.full((128, 128, 3), (200, 40, 40), dtype=np.uint8), format="rgb24")):
                c.mux(pkt)
        for pkt in s.encode():
            c.mux(pkt)
    plan_missing = {
        "id": "tl-missing", "fps": {"num": 24, "den": 1},
        "tracks": [{"id": "V1", "kind": "video", "order": 1, "muted": False, "clips": [
            {"id": "k1", "asset_id": "a1", "timeline_start_frame": 0, "timeline_duration_frames": 24},
            {"id": "k2", "asset_id": "a2-missing", "timeline_start_frame": 24, "timeline_duration_frames": 24},
        ]}],
    }
    with pytest.raises(FileNotFoundError, match="MISSING_SOURCE_ASSETS"):
        export_mlt_xml(plan_missing, {"a1": vid1}, tmp_path / "bad.mlt")
    res = render_timeline_headless(plan_missing, tmp_path / "bad.mp4", {"a1": vid1})
    assert res["status"] == "FAILED" and res["error_code"] == "MISSING_SOURCE_ASSETS" and res["deliverable"] is False


def test_t12_brand_animation_presets_emit_distinct_mlt_keyframes():
    """T12: Brand transform.animation presets compile to distinct native MLT keyframe strings."""
    from adapters.mlt_filters import affine_geometry_str

    outputs = {
        anim: affine_geometry_str({"transform": {"x": 0, "y": 0, "scale": 1.0, "opacity": 1.0, "animation": anim}, "timeline_duration_frames": 72}, 1920, 1080, 24.0)
        for anim in ("fade_in", "slide_left", "zoom_in", "none")
    }
    assert len(set(outputs.values())) == 4, f"animation presets collapsed to identical geometry: {outputs}"
    assert ";" in outputs["fade_in"] and ":0;" in outputs["fade_in"]
    assert ";" in outputs["slide_left"] and outputs["slide_left"].startswith("0=")
    assert ";" in outputs["zoom_in"] and "1920x1080" in outputs["zoom_in"]
    assert outputs["none"] == "0/0:1920x1080:100"


def test_t13_t14_dag_empty_qc_offline_ai_honesty_and_rea_no_monkeypatch(rel_client: TestClient):
    """T13/T14: DAG QC with 0 assets & offline AI never return SUCCEEDED; REA bridge has zero monkey-patching & honest VIDEO.md check."""
    from adapters import rea_video_bridge as rvb

    proj = rel_client.post("/api/v1/projects", json={"title": "DAG诚实状态测试", "prompt": "测试"}).json()
    pid = proj["id"]

    # T13a: QC node on empty project -> WAITING_MEDIA (NOT SUCCEEDED!)
    wf_qc = rel_client.post("/api/v1/workflows", json={"schema": {"nodes": [{"id": "qc1", "kind": "qc", "config": {}}]}}).json()
    run_qc = rel_client.post(f"/api/v1/workflows/{wf_qc['id']}/runs", json={"project_id": pid}).json()
    assert run_qc["state"] == "WAITING_MEDIA"
    assert run_qc["outputs"]["node_states"]["qc1"] == "WAITING_MEDIA"
    assert run_qc["outputs"]["node_outputs"]["qc1"]["passed"] is False

    # T13b: Offline AI cognition node -> WAITING_MANUAL (NOT SUCCEEDED!)
    wf_ai = rel_client.post("/api/v1/workflows", json={"schema": {"nodes": [{"id": "ai1", "kind": "cognition", "config": {"role": "director"}}]}}).json()
    run_ai = rel_client.post(f"/api/v1/workflows/{wf_ai['id']}/runs", json={"project_id": pid}).json()
    assert run_ai["state"] == "WAITING_MANUAL"
    assert run_ai["outputs"]["node_states"]["ai1"] == "WAITING_MANUAL"

    # T14: REA bridge has zero runtime monkey-patching & rejects header-only fake VIDEO.md validation
    src = Path(rvb.__file__).read_text(encoding="utf-8")
    assert "rmedia.ffprobe =" not in src and "rmedia.require_tools =" not in src
    val = rvb._validate_videomd_with_upstream("# fake header only", None)
    assert val["validated"] is False


def test_t10_live_preview_api_validates_magic_bytes_and_reports_idle_or_active_honestly(rel_client: TestClient):
    """T10: /projects/{id}/live-preview always returns HTTP 200 (zero 404 console spam) & /jobs/{id}/preview-frame rejects non-images."""
    import base64

    proj = rel_client.post("/api/v1/projects", json={"title": "T10实况采样测试", "prompt": "测试"}).json()
    pid = proj["id"]

    # 1. Idle project -> HTTP 200 with has_live_preview=False
    idle = rel_client.get(f"/api/v1/projects/{pid}/live-preview")
    assert idle.status_code == 200
    assert idle.json()["has_live_preview"] is False
    assert idle.json()["active_job_id"] is None

    # 2. Register online worker so job queues cleanly, then create a job
    rel_client.post(
        "/api/v1/workers/register",
        json={"worker_id": "w-t10-gpu", "pool": "video", "gpu_name": "RTX 5070 Ti", "vram_total_mb": 16384, "capabilities": ["image.generate", "video.generate"]},
    )
    job = rel_client.post("/api/v1/jobs", json={"project_id": pid, "capability": "image.generate", "params": {"prompt": "rainy neon harbor", "shot_id": "shot-t10-1"}}).json()
    jid = job["id"]

    before_frame = rel_client.get(f"/api/v1/projects/{pid}/live-preview").json()
    assert before_frame["has_live_preview"] is False
    assert before_frame["active_job_id"] == jid

    # 3. Invalid bytes MUST be rejected with HTTP 400
    bad = rel_client.post(f"/api/v1/jobs/{jid}/preview-frame?step=3&total_steps=20", content=b"NOT_AN_IMAGE", headers={"Content-Type": "image/png"})
    assert bad.status_code == 400
    assert bad.json()["detail"]["code"] == "invalid_preview_image"

    # 4. Valid 1x1 PNG bytes accepted + returned with exact headers & zero tech jargon in engine_note
    tiny_png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
    ok = rel_client.post(f"/api/v1/jobs/{jid}/preview-frame?step=7&total_steps=20", content=tiny_png, headers={"Content-Type": "image/png"})
    assert ok.status_code == 200
    assert ok.json()["step"] == 7 and ok.json()["total_steps"] == 20

    frame_res = rel_client.get(f"/api/v1/jobs/{jid}/preview-frame")
    assert frame_res.status_code == 200
    assert frame_res.headers["content-type"].startswith("image/png")
    assert frame_res.headers["x-preview-step"] == "7"
    assert frame_res.headers["x-preview-total-steps"] == "20"
    assert frame_res.content == tiny_png

    active = rel_client.get(f"/api/v1/projects/{pid}/live-preview").json()
    assert active["has_live_preview"] is True
    assert active["step"] == 7 and active["total_steps"] == 20
    assert active["shot_id"] == "shot-t10-1"
    assert "ComfyUI" not in active["engine_note"]
