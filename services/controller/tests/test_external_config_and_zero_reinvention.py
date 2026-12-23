"""Verification suite for External Editable Configs, Workflow Templates CRUD, Prefect DAG & Zero-Hardcoding."""
from __future__ import annotations

import os
from pathlib import Path

import pytest
from fastapi.testclient import TestClient


@pytest.fixture()
def ext_client(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("NARRALUME_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("NARRALUME_DB_URL", f"sqlite:///{(tmp_path / 'ext_cfg.db').as_posix()}")
    monkeypatch.setenv("NARRALUME_NO_SEED", "1")
    from narralume_controller import config, db, main

    config.settings = config.ControllerSettings()
    db.engine = db.build_engine(config.settings.resolved_db_url())
    db.SessionLocal.configure(bind=db.engine)
    db.init_db(db.engine)
    app = main.create_app()
    with TestClient(app) as client:
        yield client, tmp_path


def test_studio_settings_api_live_effects_and_reset(ext_client):
    client, _ = ext_client

    r0 = client.get("/api/v1/studio/settings")
    assert r0.status_code == 200
    s0 = r0.json()["settings"]
    assert s0["timeline_defaults"]["default_resolution_mode"] == "fast_draft_then_upscale"
    assert s0["nle_presets"]["prefer_mlt_melt"] is True

    # Patch subtitle font + max_single_pass_frames and confirm downstream adapters use them LIVE
    rp = client.patch(
        "/api/v1/studio/settings",
        json={
            "patch": {
                "timeline_defaults": {
                    "subtitle_font_name": "Noto Sans CJK SC",
                    "subtitle_font_size": 42,
                    "max_single_pass_frames": 65,
                }
            }
        },
    )
    assert rp.status_code == 200
    sp = rp.json()["settings"]
    assert sp["timeline_defaults"]["subtitle_font_name"] == "Noto Sans CJK SC"
    assert sp["timeline_defaults"]["subtitle_font_size"] == 42

    from adapters.auto_pipeline import plan_video_generation_frames
    from adapters.timeline_compositor import build_subtitle_text

    ass_text, count = build_subtitle_text({"fps": {"num": 24, "den": 1}, "tracks": []}, fallback_title="测试", fmt="ass")
    assert count == 1
    assert "Style: Default,Noto Sans CJK SC,42," in ass_text

    plan = plan_video_generation_frames(240, project_fps=24.0)
    all_segs = [plan["frames"], *plan["extend_segments"]]
    assert all(seg <= 65 for seg in all_segs), f"Expected segment frames <= 65 after config patch, got {plan}"

    # Reset back to factory defaults
    rr = client.post("/api/v1/studio/settings/reset")
    assert rr.status_code == 200
    assert rr.json()["settings"]["timeline_defaults"]["subtitle_font_name"] == "Microsoft YaHei"


def test_workflow_templates_crud_and_reset(ext_client):
    client, _ = ext_client

    r0 = client.get("/api/v1/studio/workflow-templates")
    assert r0.status_code == 200
    items = r0.json()["items"]
    ids = {x["id"] for x in items}
    assert len(items) >= 15
    assert "pipeline_auto_film_v1" in ids
    assert "comfyui_image_flux" in ids
    assert "comfyui_video_wan22_i2v" in ids

    # Create custom editable ComfyUI workflow template
    rc = client.put(
        "/api/v1/studio/workflow-templates/custom_test_wf",
        json={"content": {"name": "自定义测试工作流", "kind": "comfyui_workflow", "workflow": {"1": {"class_type": "SaveImage", "inputs": {}}}}},
    )
    assert rc.status_code == 200
    assert rc.json()["content"]["id"] == "custom_test_wf"

    rg = client.get("/api/v1/studio/workflow-templates/custom_test_wf")
    assert rg.status_code == 200
    assert rg.json()["content"]["name"] == "自定义测试工作流"

    rd = client.delete("/api/v1/studio/workflow-templates/custom_test_wf")
    assert rd.status_code == 200
    assert rd.json()["deleted"] is True

    r_miss = client.get("/api/v1/studio/workflow-templates/custom_test_wf")
    assert r_miss.status_code == 404

    rr = client.post("/api/v1/studio/workflow-templates/reset")
    assert rr.status_code == 200
    assert len(rr.json()["items"]) >= 15


def test_external_registries_and_prefect_dag_dispatch(ext_client):
    client, _ = ext_client
    from adapters.agent_registry import AGENT_DEPARTMENTS, AGENT_ROLE_SPECS
    from adapters.capability_registry import CAPABILITY_SLOT_META, load_capability_registry

    assert len(AGENT_DEPARTMENTS) == 6
    assert len(AGENT_ROLE_SPECS) == 30

    caps = load_capability_registry()
    assert len(CAPABILITY_SLOT_META) >= 13
    assert len(caps["pipeline_presets"]) >= 3

    # Verify DAG execution routes through locked Prefect orchestrator bridge
    p = client.post("/api/v1/projects", json={"title": "DAG Prefect Test", "aspect_ratio": "16:9", "fps": {"num": 24, "den": 1}}).json()
    pid = p["id"]
    dag_body = {
        "schema": {
            "nodes": [
                {"id": "n1", "kind": "custom_check", "title": "诊断校验"},
                {"id": "n2", "kind": "approval", "title": "人工确认", "depends_on": ["n1"]},
            ]
        },
        "version": "1.0.0",
    }
    w = client.post("/api/v1/workflows", json=dag_body)
    assert w.status_code == 200, w.text
    wid = w.json()["id"]
    run = client.post(f"/api/v1/workflows/{wid}/runs", json={"project_id": pid, "inputs": {"idea": "test prefect orchestration"}})
    assert run.status_code == 200, run.text
    outs = run.json().get("outputs") or {}
    assert outs.get("orchestrator") == "prefect_unified"
    n1_out = (outs.get("node_outputs") or {}).get("n1") or {}
    assert (n1_out.get("orchestrator") or {}).get("engine") in {"prefect_native_flow", "prefect", "prefect_local", "prefect_ephemeral", "temporal"}
    assert (n1_out.get("orchestrator") or {}).get("prefect_flow_run_id")

    # Verify backend timeline split/delete delegates to unified upstream @openreel/core bridge
    tl_split = client.post(
        f"/api/v1/projects/{pid}/timeline/commands",
        json={"command": "replace_tracks", "payload": {"tracks": [{"id": "V1", "kind": "video", "name": "V1", "locked": False, "muted": False, "clips": [{"id": "c1", "asset_id": "a1", "timeline_start_frame": 0, "timeline_duration_frames": 96, "source_pts": 0}, {"id": "c2", "asset_id": "a2", "timeline_start_frame": 96, "timeline_duration_frames": 48, "source_pts": 0}]}]}},
    )
    assert tl_split.status_code == 200
    sp = client.post(f"/api/v1/projects/{pid}/timeline/commands", json={"command": "split_clip", "payload": {"clip_id": "c1", "split_frame": 48}})
    assert sp.status_code == 200
    sp_tl = sp.json()["timeline"]
    assert sp_tl.get("nle_edit_engine") in {"@openreel/core"} or str(sp_tl.get("nle_edit_engine", "")).startswith("opentimelineio")
    assert len(sp_tl["tracks"][0]["clips"]) == 3
    dp = client.post(f"/api/v1/projects/{pid}/timeline/commands", json={"command": "delete_clip", "payload": {"clip_id": "c1", "ripple": True}})
    assert dp.status_code == 200
    assert dp.json()["timeline"]["tracks"][0]["clips"][0]["timeline_start_frame"] == 0
