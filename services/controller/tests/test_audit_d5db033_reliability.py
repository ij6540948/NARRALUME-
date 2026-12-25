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
