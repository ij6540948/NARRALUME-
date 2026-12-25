"""Wave 4 Visual & 3D Previs Controller Tests (补15 图层拆解, 补21 数字人口播, 补02 三维白模预演台)."""
from __future__ import annotations

import hashlib
import io
import json
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select


@pytest.fixture()
def wave4_client(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("NARRALUME_TEST_MODE", "1")
    monkeypatch.setenv("NARRALUME_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("NARRALUME_DB_URL", f"sqlite:///{(tmp_path / 'wave4_visual.db').as_posix()}")
    monkeypatch.setenv("NARRALUME_NO_SEED", "1")
    monkeypatch.setenv("NARRALUME_DISABLE_SCHEDULER", "1")

    from narralume_controller import config, db, main
    from narralume_controller.routers import previs_reinforce_v6

    config.settings = config.ControllerSettings()
    db.engine = db.build_engine(config.settings.resolved_db_url())
    db.SessionLocal.configure(bind=db.engine)
    db.init_db(db.engine)
    app = main.create_app()
    if not any(getattr(r, "path", "") == "/api/v6/visual/previs/status" for r in app.routes):
        spa_routes = [r for r in app.router.routes if getattr(r, "path", "") == "/{full_path:path}"]
        for sr in spa_routes:
            app.router.routes.remove(sr)
        app.include_router(previs_reinforce_v6.router)
        app.router.routes.extend(spa_routes)
    with TestClient(app) as client:
        yield client, db, tmp_path


def _seed_project_and_assets(db_mod, tmp_path: Path):
    from adapters.asset_vault import AssetVault
    from narralume_controller.models import AssetModel, CharacterBibleModel, ProjectModel, ShotModel

    vault = AssetVault(tmp_path / "vault")
    png_bytes = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\nIDATx\x9cc\x00\x01\x00\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82"
    wav_bytes = b"RIFF$\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x80>\x00\x00\x00}\x00\x00\x02\x00\x10\x00data\x00\x00\x00\x00"
    _, img_sz, img_sha = vault.store_bytes(png_bytes)
    _, aud_sz, aud_sha = vault.store_bytes(wav_bytes)

    with db_mod.SessionLocal() as s:
        proj = ProjectModel(
            title="海雾预演短片",
            prompt="女主在灯塔下走向海岸线",
            settings={"aspect_ratio": "16:9"},
            script_data={"logline": "灯塔寻光", "scenes": [{"scene_id": "scene-01", "title": "海滩夜戏"}]},
        )
        s.add(proj)
        s.flush()
        char = CharacterBibleModel(project_id=proj.id, name="林晚", role="lead", appearance="黑长发", costume="风衣")
        shot1 = ShotModel(project_id=proj.id, scene_id="scene-01", order_index=1, title="镜头1 远景推入", duration_frames=96, prompt="海岸灯塔远景推进", camera={"movement": "push_in"})
        shot2 = ShotModel(project_id=proj.id, scene_id="scene-01", order_index=2, title="镜头2 特写回眸", duration_frames=72, prompt="女主特写回眸", camera={"shot_size": "closeup"})
        img_asset = AssetModel(project_id=proj.id, sha256=img_sha, size=img_sz, mime="image/png", original_name="hero_portrait.png")
        aud_asset = AssetModel(project_id=proj.id, sha256=aud_sha, size=aud_sz, mime="audio/wav", original_name="host_voice.wav")
        s.add_all([char, shot1, shot2, img_asset, aud_asset])
        s.commit()
        return proj.id, shot1.id, shot2.id, img_asset.id, aud_asset.id


def test_decompose_layers_job_dispatch_and_validation(wave4_client):
    client, db_mod, tmp_path = wave4_client
    pid, shot1_id, _, img_id, aud_id = _seed_project_and_assets(db_mod, tmp_path)

    # Non-image asset rejected cleanly with 422
    r_bad = client.post(f"/api/v6/visual/projects/{pid}/decompose-layers", json={"source_asset_id": aud_id, "layer_count": 4})
    assert r_bad.status_code == 422
    assert r_bad.json()["detail"]["code"] == "INVALID_SOURCE_IMAGE"

    # Valid base decompose-layers job uses canonical locked `image.generate` kind
    r = client.post(
        f"/api/v6/visual/projects/{pid}/decompose-layers",
        json={"source_asset_id": img_id, "layer_count": 5, "prompt": "separate foreground character and sky", "shot_id": shot1_id},
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["kind"] == "image.generate"
    assert body["operation"] == "decompose_layers"
    assert body["workflow_file"] == "image_qwen_image_layered.json"
    assert body["target_pool"] == "video"

    # Control variant selects unmodified control workflow JSON
    r_ctrl = client.post(
        f"/api/v6/visual/projects/{pid}/decompose-layers",
        json={"source_asset_id": img_id, "layer_count": 3, "use_control": True, "prompt": "lighthouse"},
    )
    assert r_ctrl.status_code == 200
    assert r_ctrl.json()["workflow_file"] == "image_qwen_image_layered_control.json"

    from narralume_controller.models import JobModel

    with db_mod.SessionLocal() as s:
        job = s.get(JobModel, body["job_id"])
        assert job is not None
        assert job.kind == "image.generate"
        assert job.input_assets == [img_id]
        assert job.params["operation"] == "decompose_layers"
        assert job.params["edit_mode"] == "decompose_layers"
        assert job.params["layer_count"] == 5
        assert job.params["parent_asset_id"] == img_id


def test_digital_human_consent_gate_direct_audio_and_tts_chaining(wave4_client):
    client, db_mod, tmp_path = wave4_client
    pid, _, _, img_id, aud_id = _seed_project_and_assets(db_mod, tmp_path)

    # 1. Missing consent flag -> HTTP 422 PORTRAIT_VOICE_CONSENT_REQUIRED
    r_no_auth = client.post(
        f"/api/v6/visual/projects/{pid}/digital-human",
        json={"portrait_asset_id": img_id, "audio_asset_id": aud_id, "portrait_voice_authorized": False, "consent_holder": "林晚本人"},
    )
    assert r_no_auth.status_code == 422
    assert r_no_auth.json()["detail"]["code"] == "PORTRAIT_VOICE_CONSENT_REQUIRED"

    # 2. Missing consent holder -> HTTP 422 PORTRAIT_VOICE_CONSENT_REQUIRED
    r_no_holder = client.post(
        f"/api/v6/visual/projects/{pid}/digital-human",
        json={"portrait_asset_id": img_id, "audio_asset_id": aud_id, "portrait_voice_authorized": True, "consent_holder": "   "},
    )
    assert r_no_holder.status_code == 422
    assert r_no_holder.json()["detail"]["code"] == "PORTRAIT_VOICE_CONSENT_REQUIRED"

    # 3. Authorized direct audio dispatch -> video.generate (operation=digital_human) + immutable audit event
    r_ok = client.post(
        f"/api/v6/visual/projects/{pid}/digital-human",
        json={
            "portrait_asset_id": img_id,
            "audio_asset_id": aud_id,
            "portrait_voice_authorized": True,
            "consent_holder": "林晚本人 (授权编号 #2026-01)",
            "consent_note": "短片宣发口播专用",
        },
    )
    assert r_ok.status_code == 200, r_ok.text
    d_ok = r_ok.json()
    assert d_ok["kind"] == "video.generate"
    assert d_ok["operation"] == "digital_human"
    assert d_ok["chained_tts"] is False
    assert d_ok["tts_job_id"] is None
    assert d_ok["consent_recorded"] is True
    assert d_ok["consent_record"]["authorized"] is True
    assert d_ok["consent_record"]["audit_event_id"]

    # 4. Authorized script_text without audio_asset_id -> chains audio.tts (aux_cuda) -> video.generate (digital_human)
    r_chain = client.post(
        f"/api/v6/visual/projects/{pid}/digital-human",
        json={
            "portrait_asset_id": img_id,
            "script_text": "欢迎来到叙光工作室，今天带来海岸短片幕后解析。",
            "speaker": "Vivian",
            "portrait_voice_authorized": True,
            "consent_holder": "林晚本人",
        },
    )
    assert r_chain.status_code == 200, r_chain.text
    d_chain = r_chain.json()
    assert d_chain["chained_tts"] is True
    assert d_chain["tts_job_id"]
    assert d_chain["state"] == "WAITING_DEPENDENCY"

    from narralume_controller.models import EventLogModel, JobModel

    with db_mod.SessionLocal() as s:
        tts_job = s.get(JobModel, d_chain["tts_job_id"])
        dh_job = s.get(JobModel, d_chain["job_id"])
        assert tts_job is not None and tts_job.kind == "audio.tts"
        assert tts_job.params["target_pool"] == "aux_cuda"
        assert tts_job.params["downstream_digital_human_job_id"] == dh_job.id
        assert dh_job is not None and dh_job.kind == "video.generate"
        assert dh_job.params["tts_job_id"] == tts_job.id
        assert dh_job.params["portrait_voice_authorized"] is True
        assert dh_job.params["consent_record"]["consent_holder"] == "林晚本人"

        consent_events = s.scalars(select(EventLogModel).where(EventLogModel.project_id == pid, EventLogModel.event_type == "digital_human.consent_recorded")).all()
        assert len(consent_events) == 2

        # 5. Completing chained TTS automatically unlocks downstream WAITING_DEPENDENCY digital-human job!
        from adapters.run_progression import advance_runs_on_job_complete

        tts_job.state = "succeeded"
        tts_job.outputs = [aud_id]
        advance_runs_on_job_complete(s, tts_job)
        s.commit()
        s.refresh(dh_job)
        assert dh_job.state in {"queued", "WAITING_DEVICE"}
        assert aud_id in (dh_job.input_assets or [])
        assert dh_job.params["audio_asset_id"] == aud_id


def test_previs_status_export_script_and_same_project_bundle_upload_and_import(wave4_client, monkeypatch):
    client, db_mod, tmp_path = wave4_client
    pid, shot1_id, shot2_id, _, _ = _seed_project_and_assets(db_mod, tmp_path)

    # 1. Previs status probe (mock fast offline sockets so test never sleeps)
    from adapters import toonflow_previs_bridge as tfb

    monkeypatch.setattr(tfb, "_http_probe", lambda _u, timeout_s=1.2: (False, None))
    monkeypatch.setattr(tfb, "_tcp_probe", lambda _u, timeout_s=1.2: False)
    r_st = client.get("/api/v6/visual/previs/status")
    assert r_st.status_code == 200
    st = r_st.json()
    assert st["toonflow"]["upstream_repo"] == "HBAI-Ltd/Toonflow-app" and st["toonflow"]["zero_modification"] is True
    assert st["blender_mcp"]["upstream_repo"] == "ahujasid/mcp-for-blender" and st["blender_mcp"]["zero_modification"] is True
    assert st["blender_mcp"]["endpoint"] == st["blender_mcp"]["url"]

    # 2. Export Toonflow previs packet v1 + downloadable JSON asset
    r_exp = client.post(f"/api/v6/visual/projects/{pid}/previs/export-script")
    assert r_exp.status_code == 200, r_exp.text
    exp = r_exp.json()
    assert exp["packet"]["schema"] == "toonflow_previs_packet.v1"
    assert exp["packet"]["project_id"] == pid
    assert len(exp["packet"]["characters"]) == 1 and exp["packet"]["characters"][0]["name"] == "林晚"
    assert len(exp["packet"]["shots"]) == 2
    assert exp["asset_id"] and exp["download_url"].endswith("/content")

    # 3. Upload Toonflow exportBundle ZIP (depth + whitebox + lineart + normal + keyframes + manifest) into SAME project!
    png_1x1 = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\nIDATx\x9cc\x00\x01\x00\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82"
    zbuf = io.BytesIO()
    with zipfile.ZipFile(zbuf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("manifest.json", json.dumps({"schema": "toonflow_export_bundle", "version": "1.0"}))
        zf.writestr("shot_01/shot_01_depth.mp4", b"FAKE_DEPTH_MP4_SHOT1")
        zf.writestr("shot_01/shot_01_whitebox.mp4", b"FAKE_WHITEBOX_MP4_SHOT1")
        zf.writestr("shot_01/shot_01_lineart.mp4", b"FAKE_LINEART_MP4_SHOT1")
        zf.writestr("shot_01/shot_01_normal.mp4", b"FAKE_NORMAL_MP4_SHOT1")
        zf.writestr("shot_01/shot_01_keyframe.png", png_1x1)
        zf.writestr("shot_02/shot_02_depth.mp4", b"FAKE_DEPTH_MP4_SHOT2")

    r_up = client.post(
        f"/api/v6/visual/projects/{pid}/previs/upload-bundle",
        files={"file": ("toonflow_export_bundle.zip", zbuf.getvalue(), "application/zip")},
    )
    assert r_up.status_code == 200, r_up.text
    up = r_up.json()
    assert up["project_id"] == pid
    assert up["imported_count"] == 7
    assert up["bound_shots"] == 2
    assert shot1_id in up["shot_bindings"] and shot2_id in up["shot_bindings"]

    from narralume_controller.models import AssetModel, ProjectModel, RevisionModel, ShotModel

    with db_mod.SessionLocal() as s:
        proj = s.get(ProjectModel, pid)
        sh1 = s.get(ShotModel, shot1_id)
        sh2 = s.get(ShotModel, shot2_id)
        assert proj is not None and sh1 is not None and sh2 is not None
        assert "previs_bundle" in (proj.script_data or {})
        pb1 = (sh1.camera or {}).get("previs_bundle") or {}
        assert pb1["depth_asset_id"] and pb1["whitebox_asset_id"] and pb1["lineart_asset_id"] and pb1["normal_asset_id"] and pb1["keyframe_asset_id"]
        assert pb1["control_signal_asset_id"] == pb1["depth_asset_id"]
        for aid in (pb1["depth_asset_id"], pb1["whitebox_asset_id"], pb1["keyframe_asset_id"]):
            assert aid in (sh1.ref_asset_ids or [])
            a_row = s.get(AssetModel, aid)
            assert a_row is not None and a_row.project_id == pid
            assert "三维白模预演" in (a_row.source or {}).get("tags", [])

        pb2 = (sh2.camera or {}).get("previs_bundle") or {}
        assert pb2["depth_asset_id"] in (sh2.ref_asset_ids or [])

        revs = s.scalars(select(RevisionModel).where(RevisionModel.project_id == pid, RevisionModel.command == "previs.import_bundle")).all()
        assert len(revs) == 1

    # 4. Reject Zip-Slip traversal safely with 422
    bad_zip = io.BytesIO()
    with zipfile.ZipFile(bad_zip, "w") as zf:
        zf.writestr("../escape_depth.mp4", b"evil")
    r_slip = client.post(
        f"/api/v6/visual/projects/{pid}/previs/upload-bundle",
        files={"file": ("evil.zip", bad_zip.getvalue(), "application/zip")},
    )
    assert r_slip.status_code == 422

    # 5. Directory import-bundle endpoint also works & rejects forbidden root
    local_dir = tmp_path / "toonflow_dir"
    local_dir.mkdir()
    (local_dir / "shot_02_whitebox.mp4").write_bytes(b"DIR_WHITEBOX_SHOT2")
    r_dir = client.post(f"/api/v6/visual/projects/{pid}/previs/import-bundle", json={"bundle_dir": str(local_dir)})
    assert r_dir.status_code == 200, r_dir.text
    assert shot2_id in r_dir.json()["shot_bindings"]

    r_root = client.post(f"/api/v6/visual/projects/{pid}/previs/import-bundle", json={"bundle_dir": "/"})
    assert r_root.status_code == 422


def test_r7_worker_lease_v1_preservation_and_aux_amd_exclusion(wave4_client):
    """Regression for R7-BLOCK-1 (RTX 50xx lease), R7-BLOCK-3 (V1.clips[0] intact), and R7-BLOCK-5 (aux_amd excluded from TTS)."""
    client, db_mod, tmp_path = wave4_client
    pid, _, _, img_id, aud_id = _seed_project_and_assets(db_mod, tmp_path)

    # Seed an existing V1 clip that MUST NOT be clobbered by decompose_layers or shot_id=None digital_human commits
    r_tl = client.post(
        f"/api/v1/projects/{pid}/timeline/commands",
        json={
            "command": "replace_tracks",
            "payload": {
                "tracks": [
                    {
                        "id": "V1",
                        "name": "视频轨",
                        "kind": "video",
                        "order": 1,
                        "locked": False,
                        "muted": False,
                        "clips": [
                            {
                                "id": "clip-keep-0",
                                "asset_id": "orig-v1-asset-keep",
                                "label": "原有主镜",
                                "timeline_start_frame": 0,
                                "timeline_duration_frames": 72,
                                "source_pts": 0,
                            }
                        ],
                    }
                ]
            },
        },
    )
    assert r_tl.status_code == 200, r_tl.text

    # 1. R7-BLOCK-5: Only aux_amd online -> digital-human chained TTS MUST stay WAITING_DEVICE (never queued for aux_amd)
    client.post(
        "/api/v1/workers/register",
        json={
            "worker_id": "w-amd-only",
            "hardware": {"pool": "aux_amd", "gpu_uuid": "GPU-AMD-ONLY", "gpu_name": "AMD Radeon RX 6700 XT", "vram_bytes": 12 * 1024**3},
        },
    ).raise_for_status()
    r_dh_amd = client.post(
        f"/api/v6/visual/projects/{pid}/digital-human",
        json={
            "portrait_asset_id": img_id,
            "script_text": "测试仅 AMD 在线时不应误判为 TTS 就绪。",
            "portrait_voice_authorized": True,
            "consent_holder": "林晚本人",
        },
    )
    assert r_dh_amd.status_code == 200, r_dh_amd.text
    from narralume_controller.models import JobModel

    with db_mod.SessionLocal() as s:
        tts_amd = s.get(JobModel, r_dh_amd.json()["tts_job_id"])
        assert tts_amd is not None and tts_amd.state == "WAITING_DEVICE"

    # 2. R7-BLOCK-1: Register real qualified RTX 5080 video worker (model_lock="default") -> MUST lease BOTH decompose_layers and digital_human!
    client.post(
        "/api/v1/workers/register",
        json={
            "worker_id": "w-5080-r7",
            "hardware": {"pool": "video", "gpu_uuid": "GPU-5080-R7", "gpu_name": "NVIDIA GeForce RTX 5080", "vram_bytes": 16 * 1024**3},
        },
    ).raise_for_status()
    from narralume_controller.models import QualificationModel

    with db_mod.SessionLocal() as s:
        s.add_all(
            [
                QualificationModel(device_uuid="GPU-5080-R7", pool="video", task_type="image.generate", workflow_sha="default", model_lock="default", evidence_hash="ev-5080-img", enabled=True),
                QualificationModel(device_uuid="GPU-5080-R7", pool="video", task_type="video.generate", workflow_sha="default", model_lock="default", evidence_hash="ev-5080-vid", enabled=True),
            ]
        )
        s.commit()

    r_dec = client.post(f"/api/v6/visual/projects/{pid}/decompose-layers", json={"source_asset_id": img_id, "layer_count": 3})
    assert r_dec.status_code == 200 and r_dec.json()["state"] == "queued"
    dec_job_id = r_dec.json()["job_id"]

    r_dh = client.post(
        f"/api/v6/visual/projects/{pid}/digital-human",
        json={
            "portrait_asset_id": img_id,
            "audio_asset_id": aud_id,
            "portrait_voice_authorized": True,
            "consent_holder": "林晚本人",
        },
    )
    assert r_dh.status_code == 200 and r_dh.json()["state"] == "queued"
    dh_job_id = r_dh.json()["job_id"]

    leased_ids: set[str] = set()
    for _ in range(2):
        r_lease = client.post("/api/v1/workers/w-5080-r7/lease", json={})
        assert r_lease.status_code == 200, r_lease.text
        body = r_lease.json()
        assert body.get("job_id") in {dec_job_id, dh_job_id}, f"Unexpected lease response: {body}"
        leased_ids.add(body["job_id"])
        # Commit each leased job -> R7-BLOCK-3 MUST preserve V1.clips[0] == orig-v1-asset-keep!
        r_commit = client.post(
            f"/api/v1/workers/w-5080-r7/jobs/{body['job_id']}/commit",
            json={"attempt_id": body["attempt_id"], "fence": body["fence"], "output_asset_ids": [img_id]},
        )
        assert r_commit.status_code == 200, r_commit.text

    assert leased_ids == {dec_job_id, dh_job_id}
    proj_after = client.get(f"/api/v1/projects/{pid}").json()
    v1_clips = next(t["clips"] for t in proj_after["timeline_data"]["tracks"] if t["id"] == "V1")
    assert v1_clips[0]["asset_id"] == "orig-v1-asset-keep"

