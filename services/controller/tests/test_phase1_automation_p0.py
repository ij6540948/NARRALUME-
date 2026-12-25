"""Phase 1 P0 automation & viral pipeline regression tests (strictly real FastAPI + SQLite + adapters)."""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient


@pytest.fixture()
def p1_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("NARRALUME_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("NARRALUME_OFFLINE_MODE", "true")
    monkeypatch.setenv("NARRALUME_TEST_MODE", "1")
    from narralume_controller.config import settings
    from narralume_controller.db import Base, engine
    from narralume_controller.main import app

    settings.data_dir = str(tmp_path / "data")
    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)
    with TestClient(app) as client:
        yield client


def _make_mp4(path: Path, dur_s: float = 3.0) -> Path:
    from adapters.media_engine import find_ffmpeg_binary

    ff = find_ffmpeg_binary("ffmpeg") or shutil.which("ffmpeg")
    assert ff, "ffmpeg required"
    subprocess.run(
        [ff, "-y", "-f", "lavfi", "-i", f"testsrc=duration={dur_s}:size=640x384:rate=24", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(path)],
        check=True,
        capture_output=True,
    )
    return path


def _upload_bytes(client: TestClient, project_id: str, path: Path, mime: str) -> str:
    import hashlib

    data = path.read_bytes()
    sha = hashlib.sha256(data).hexdigest()
    init = client.post("/api/v1/assets/uploads", json={"sha256": sha, "size": len(data), "media_type": mime, "filename": path.name})
    assert init.status_code == 200, init.text
    uid = init.json()["upload_id"]
    put = client.put(f"/api/v1/assets/uploads/{uid}/chunks/0", content=data, headers={"x-chunk-sha256": sha})
    assert put.status_code == 200, put.text
    commit = client.post(f"/api/v1/assets/uploads/{uid}/commit", json={"sha256": sha, "project_id": project_id})
    assert commit.status_code == 200, commit.text
    return commit.json()["id"]


def test_p1_placeholder_shots_replaced_and_character_pack_refs_passed(p1_client: TestClient, tmp_path: Path):
    p1_client.post("/api/v1/workers/register", json={"worker_id": "w5080-a", "hardware": {"pool": "video", "gpu_uuid": "GPU-5080-A", "gpu_name": "RTX 5080 16GB", "vram_bytes": 16 * 1024**3}})
    p1_client.post("/api/v1/workers/register", json={"worker_id": "w3050-a", "hardware": {"pool": "aux_cuda", "gpu_uuid": "GPU-3050-A", "gpu_name": "RTX 3050 8GB", "vram_bytes": 8 * 1024**3}})

    # Create a series + project with a series-level character & ref asset + ReferencePack
    ser = p1_client.post("/api/v1/series", json={"title": "夜航测试剧", "logline": "赛博雨夜追查真相", "genre": "short_drama"}).json()
    proj = p1_client.post(
        "/api/v1/projects",
        json={"title": "第1集", "prompt": "林默在雨夜码头寻找失踪的胶片箱", "series_id": ser["id"], "episode_number": 1, "settings": {"confirm_storyboard_before_generate": False, "duration_seconds": 18}},
    ).json()
    pid = proj["id"]
    assert all((sh.get("camera") or {}).get("is_placeholder_default") is True for sh in proj["shots"])

    # Upload a tiny PNG as character & scene reference
    png = tmp_path / "char_ref.png"
    png.write_bytes(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc```\x00\x00\x00\x04\x00\x01\xf6\x178U\x00\x00\x00\x00IEND\xaeB`\x82")
    ref_aid = _upload_bytes(p1_client, pid, png, "image/png")

    from narralume_controller.db import SessionLocal
    from narralume_controller.models import CharacterBibleModel, ReferencePackModel

    with SessionLocal() as db:
        db.add(CharacterBibleModel(series_id=ser["id"], project_id=None, name="林默", role="lead", appearance="黑短发风衣", costume="湿透风衣", ref_asset_ids=[ref_aid]))
        db.add(ReferencePackModel(project_id=pid, pack_type="scene", name="雨夜码头", description="霓虹反光码头", ref_asset_ids=[ref_aid]))
        db.commit()

    run = p1_client.post("/api/v1/workflows/auto-film-v1/runs", json={"project_id": pid, "inputs": {"auto_approve": True}}).json()
    assert run["state"] == "RUNNING"

    # Untouched placeholder shots were replaced by storyboard with sound_cues!
    proj_after = p1_client.get(f"/api/v1/projects/{pid}").json()
    assert any(not (sh.get("camera") or {}).get("is_placeholder_default") for sh in proj_after["shots"])

    # Dispatched video jobs MUST receive series character ref_asset_ids + ReferencePack assets AND set character_ref=True!
    jobs = [p1_client.get(f"/api/v1/jobs/{jid}").json() for jid in run["outputs"]["dispatched_job_ids"]]
    vid_jobs = [j for j in jobs if j["kind"] == "video.generate"]
    assert vid_jobs and all(ref_aid in (j["input_assets"] or []) for j in vid_jobs)
    assert all(ref_aid in ((j["params"] or {}).get("character_ref_asset_ids") or []) for j in vid_jobs)
    assert all((j["params"] or {}).get("character_ref") is True for j in vid_jobs)

    # Deferred SFX should NOT have been dispatched with empty input_assets before video finished!
    sfx_jobs_initial = [j for j in jobs if j["kind"] == "audio.sfx"]
    assert all(bool(j["input_assets"]) for j in sfx_jobs_initial)

    # GET /projects/{id}/runs MUST return the active run for browser refresh recovery!
    runs_list = p1_client.get(f"/api/v1/projects/{pid}/runs").json()
    assert runs_list["items"] and runs_list["items"][0]["id"] == run["id"]

    # GET /projects/{id}/live-preview MUST expose multi-GPU `active_previews`!
    lp = p1_client.get(f"/api/v1/projects/{pid}/live-preview").json()
    assert "active_previews" in lp and lp["concurrent_jobs_count"] >= len(vid_jobs)


def test_p1_promote_upscale_uses_enhance_model_and_invalidate_resets_terminal_run(p1_client: TestClient, tmp_path: Path):
    p1_client.post("/api/v1/workers/register", json={"worker_id": "w5070-b", "hardware": {"pool": "video", "gpu_uuid": "GPU-5070-B", "gpu_name": "RTX 5070 Ti", "vram_bytes": 16 * 1024**3}})
    for ttype, lock in (("video.generate", "wan2.2-14b-lightx2v"), ("video.generate", "default"), ("enhance.video", "seedvr2-3b"), ("enhance.video", "default")):
        p1_client.post("/api/v3/cluster/qualifications", json={"device_uuid": "GPU-5070-B", "pool": "video", "task_type": ttype, "model_lock": lock, "evidence_hash": "3" * 64})
    proj = p1_client.post("/api/v1/projects", json={"title": "超分与局部重拍", "prompt": "海边灯塔短片", "settings": {"confirm_storyboard_before_generate": False}}).json()
    pid = proj["id"]
    sh0, sh1 = proj["shots"][0], proj["shots"][1]
    for extra in proj["shots"][2:]:
        p1_client.post(f"/api/v1/projects/{pid}/commands", json={"command": "delete_shot", "payload": {"shot_id": extra["id"]}})
    # Lock shot 0 (even before generated) & customize shot 1 (72f = 3s)
    p1_client.post(f"/api/v1/projects/{pid}/commands", json={"command": "update_shot", "payload": {"shot_id": sh0["id"], "locked": True, "duration_frames": 72}})
    p1_client.post(f"/api/v1/projects/{pid}/commands", json={"command": "update_shot", "payload": {"shot_id": sh1["id"], "duration_frames": 72}})

    run = p1_client.post("/api/v1/workflows/auto-film-v1/runs", json={"project_id": pid, "inputs": {"auto_approve": True, "include_audio": False, "auto_upscale_after_qc": True}}).json()
    # Locked shot 0 MUST NOT be dispatched!
    dispatched = [p1_client.get(f"/api/v1/jobs/{jid}").json() for jid in run["outputs"]["dispatched_job_ids"]]
    assert len(dispatched) == 1 and dispatched[0]["params"]["shot_id"] == sh1["id"]
    for mid in dispatched[0]["model_ids"] or []:
        p1_client.post("/api/v3/cluster/qualifications", json={"device_uuid": "GPU-5070-B", "pool": "video", "task_type": "video.generate", "model_lock": mid, "evidence_hash": "3" * 64})
    from adapters.capability_registry import resolve_capability_engine
    for mid in resolve_capability_engine("enhance.video")["model_ids"] or []:
        p1_client.post("/api/v3/cluster/qualifications", json={"device_uuid": "GPU-5070-B", "pool": "video", "task_type": "enhance.video", "model_lock": mid, "evidence_hash": "3" * 64})

    # Commit valid 3s video -> triggers PROMOTE_UPSCALE with enhance.video model (NOT video.generate model!)
    clip = _make_mp4(tmp_path / "shot3s.mp4", dur_s=3.0)
    vid_aid = _upload_bytes(p1_client, pid, clip, "video/mp4")
    lease1 = p1_client.post("/api/v1/workers/w5070-b/lease", json={}).json()
    assert lease1 is not None
    commit1 = p1_client.post(f"/api/v1/workers/w5070-b/jobs/{lease1['job_id']}/commit", json={"attempt_id": lease1["attempt_id"], "fence": lease1["fence"], "output_asset_ids": [vid_aid]})
    assert commit1.status_code == 200, commit1.text

    run_up = p1_client.get(f"/api/v1/runs/{run['id']}").json()
    up_jobs = [p1_client.get(f"/api/v1/jobs/{jid}").json() for jid in run_up["outputs"]["dispatched_job_ids"] if p1_client.get(f"/api/v1/jobs/{jid}").json()["kind"] == "enhance.video"]
    assert len(up_jobs) == 1, f"Expected enhance.video job, got state={run_up['state']} outputs={run_up['outputs']} logs={run_up['logs']}"
    assert up_jobs[0]["model_ids"] != dispatched[0]["model_ids"], "PROMOTE_UPSCALE must resolve enhance.video model, not copy video.generate!"
    assert up_jobs[0]["input_assets"] == [vid_aid]

    # Finish upscale -> run completes to terminal SUCCEEDED
    lease2 = p1_client.post("/api/v1/workers/w5070-b/lease", json={}).json()
    assert lease2 is not None and lease2["job_id"] == up_jobs[0]["id"]
    p1_client.post(f"/api/v1/workers/w5070-b/jobs/{lease2['job_id']}/commit", json={"attempt_id": lease2["attempt_id"], "fence": lease2["fence"], "output_asset_ids": [vid_aid]})
    done_run = p1_client.get(f"/api/v1/runs/{run['id']}").json()
    assert done_run["state"] in {"SUCCEEDED", "PARTIAL_COMPLETED"}

    # Now invalidate shot 1 -> terminal run state MUST reset to RUNNING & preserve resolution + Take!
    inv = p1_client.post(f"/api/v1/runs/{run['id']}/invalidate", json={"changed_inputs": [f"shot:{sh1['id']}"]}).json()
    assert inv["state"] == "RUNNING" and len(inv["requeued_job_ids"]) == 1
    rej = p1_client.get(f"/api/v1/jobs/{inv['requeued_job_ids'][0]}").json()
    assert rej["params"]["width"] > 0 and rej["params"]["height"] > 0 and "generation_resolution_mode" in rej["params"]

    # Lock shot 1 while requeued job is in flight -> late commit MUST NOT overwrite locked shot preview_url or selected_take_id!
    proj_before_lock = p1_client.get(f"/api/v1/projects/{pid}").json()
    sh1_before = next(s for s in proj_before_lock["shots"] if s["id"] == sh1["id"])
    p1_client.post(f"/api/v1/projects/{pid}/commands", json={"command": "update_shot", "payload": {"shot_id": sh1["id"], "locked": True}})
    clip2 = _make_mp4(tmp_path / "late_clip.mp4", dur_s=3.0)
    late_aid = _upload_bytes(p1_client, pid, clip2, "video/mp4")
    lease3 = p1_client.post("/api/v1/workers/w5070-b/lease", json={}).json()
    assert lease3 is not None
    p1_client.post(f"/api/v1/workers/w5070-b/jobs/{lease3['job_id']}/commit", json={"attempt_id": lease3["attempt_id"], "fence": lease3["fence"], "output_asset_ids": [late_aid]})
    proj_after_late = p1_client.get(f"/api/v1/projects/{pid}").json()
    sh1_after = next(s for s in proj_after_late["shots"] if s["id"] == sh1["id"])
    assert sh1_after["preview_url"] == sh1_before["preview_url"]
    assert sh1_after["selected_take_id"] == sh1_before["selected_take_id"]


def test_p1_viral_constraints_and_asr_read_into_adaptation(p1_client: TestClient):
    proj = p1_client.post("/api/v1/projects", json={"title": "爆款约束回归", "prompt": "都市逆袭"}).json()
    pid = proj["id"]
    ref = p1_client.post("/api/v3/references", json={"project_id": pid, "permission": "owned", "source_asset_id_or_metadata": {"title": "参考片"}}).json()
    p1_client.post(f"/api/v3/references/{ref['reference_id']}/analyze", json={"requested_tracks": ["shots", "audio"]})
    # Inject real ASR lines into reference analysis to verify adapt_recipe reads them
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import ReferenceModel

    with SessionLocal() as db:
        r = db.get(ReferenceModel, ref["reference_id"])
        ad = dict(r.analysis_data or {})
        ad["shots"][0]["asr_lines"] = [{"text": "三年前你毁掉我的合同，今晚轮到你还债"}]
        r.analysis_data = ad
        db.commit()

    rec = p1_client.post("/api/v3/recipes", json={"project_id": pid, "reference_analysis_ids": [ref["reference_id"]]}).json()
    adp = p1_client.post(
        f"/api/v3/recipes/{rec['recipe_id']}/adapt",
        json={
            "target_market": "US",
            "language": "en-US",
            "mode": "localize",
            "constraints": ["多语种原生配音与口型同步", "双语硬字幕烧录", "文化背景与人名地名本地化"],
        },
    )
    assert adp.status_code == 200, adp.text
    from narralume_controller.models import AdaptationModel

    with SessionLocal() as db:
        m = db.get(AdaptationModel, adp.json()["adaptation_id"])
        dirs = (m.brief or {}).get("constraint_directives") or {}
        assert dirs.get("lipsync_required") is True
        assert dirs.get("bilingual_subtitles") is True
        assert dirs.get("cultural_localization") is True


def test_p1_production_run_chains_lipsync_when_required(p1_client: TestClient, tmp_path: Path):
    p1_client.post("/api/v1/workers/register", json={"worker_id": "w-lip-vid", "hardware": {"pool": "video", "gpu_uuid": "GPU-LIP-V", "gpu_name": "RTX 5070 Ti", "vram_bytes": 16 * 1024**3}})
    p1_client.post("/api/v1/workers/register", json={"worker_id": "w-lip-aux", "hardware": {"pool": "aux_cuda", "gpu_uuid": "GPU-LIP-A", "gpu_name": "RTX 3050", "vram_bytes": 8 * 1024**3}})
    proj = p1_client.post("/api/v1/projects", json={"title": "爆款口型链测试", "prompt": "海外口型短剧"}).json()
    pid = proj["id"]
    clip = _make_mp4(tmp_path / "slot.mp4", dur_s=2.0)
    vid_aid = _upload_bytes(p1_client, pid, clip, "video/mp4")
    from adapters.media_engine import find_ffmpeg_binary
    wav = tmp_path / "slot.wav"
    subprocess.run([find_ffmpeg_binary("ffmpeg") or "ffmpeg", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=2.0:sample_rate=48000", "-ac", "2", str(wav)], check=True, capture_output=True)
    aud_aid = _upload_bytes(p1_client, pid, wav, "audio/wav")

    from adapters.viral_factory_exec import maybe_chain_production_lipsync
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import JobModel, ProductionPlanModel, ProductionRunModel

    with SessionLocal() as db:
        vj = JobModel(project_id=pid, kind="video.generate", input_digest="v1", state="succeeded", outputs=[vid_aid], params={"slot_key": "s1"}, idempotency_key="p1-lip-v1")
        aj = JobModel(project_id=pid, kind="audio.tts", input_digest="a1", state="succeeded", outputs=[aud_aid], params={"slot_key": "s1", "lipsync_required": True}, idempotency_key="p1-lip-a1")
        db.add_all([vj, aj])
        db.flush()
        plan = ProductionPlanModel(
            workflow_draft_id="wf-lip", project_id=pid,
            cost_estimate={"variant_manifest": [{"variant_id": "v-en", "target_language": "en-US", "slots": [{"scene_id": "sc1", "slot_key": "s1", "lipsync_required": True, "video_job_id": vj.id, "tts_job_id": aj.id}]}]},
        )
        db.add(plan)
        db.flush()
        prun = ProductionRunModel(plan_id=plan.id, project_id=pid, state="RUNNING", job_ids=[vj.id, aj.id])
        db.add(prun)
        db.flush()
        chained = maybe_chain_production_lipsync(db, prun, aj)
        db.commit()
        assert chained is True
        assert len(prun.job_ids) == 3
        lip_job = db.get(JobModel, prun.job_ids[-1])
        assert lip_job is not None and lip_job.kind == "audio.lip" and lip_job.input_assets == [vid_aid, aud_aid]
        slot_after = plan.cost_estimate["variant_manifest"][0]["slots"][0]
        assert slot_after["lipsync_job_id"] == lip_job.id and slot_after["video_job_id"] == lip_job.id
