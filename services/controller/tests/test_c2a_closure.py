"""C2-A closure tests covering all 6 modules and 24 backend requirements (zero hardcoding)."""
from __future__ import annotations

import json
import subprocess
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace

import pytest
from adapters import agent_tools
from adapters.orchestrator_bridge import OrchestratorUnavailable
from fastapi import FastAPI
from fastapi.testclient import TestClient
from narralume_controller import config, production, quality, storage_gc
from narralume_controller import db as dbm
from narralume_controller.helpers import load_config
from narralume_controller.models import AssetModel, Base, CastModel, CharacterBibleModel, EventLogModel, JobModel, ProviderConnectionModel, ShotModel, WorkerModel
from narralume_controller.routers import core_v1, desk, studio_ext, v3_cluster_cognition, wave3_ops
from PIL import Image
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

NAMES = load_config("tests.json")["names"]


@pytest.fixture()
def ctx(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    eng = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(eng)
    Session = sessionmaker(bind=eng, autoflush=False, autocommit=False, expire_on_commit=False)
    monkeypatch.setattr(dbm, "SessionLocal", Session)
    monkeypatch.setattr(config.settings, "data_dir", str(tmp_path / "data"))
    monkeypatch.setattr(config.settings, "offline_mode", False)
    launched: list[str] = []

    async def _fake_launch(_db, job, *_same):
        launched.append(job.id)

    monkeypatch.setattr(production, "launch_job", _fake_launch)
    app = FastAPI()
    for r in (core_v1.router, desk.router, studio_ext.router, v3_cluster_cognition.router, wave3_ops.router):
        app.include_router(r)

    def _override_db():
        with Session() as db:
            yield db

    app.dependency_overrides[dbm.get_db] = _override_db
    return TestClient(app), Session, tmp_path, launched


def _seed_media(Session, tmp_path: Path) -> tuple[str, str]:
    vault = storage_gc.configured_vault()
    img_path = tmp_path / "sample.png"
    Image.new("RGB", (128, 72), (32, 120, 210)).save(img_path, format="PNG")
    _, isz, isha = vault.store_bytes(img_path.read_bytes())
    vid_path = tmp_path / "sample.mp4"
    ffmpeg = quality._locate_media_tool("ffmpeg")
    assert ffmpeg
    subprocess.run([ffmpeg, "-y", "-v", "error", "-f", "lavfi", "-i", NAMES["small_film"], "-c:v", "libx264", "-pix_fmt", "yuv420p", str(vid_path)], check=True, timeout=60)
    _, vsz, vsha = vault.store_bytes(vid_path.read_bytes())
    with Session() as db:
        img = AssetModel(project_id="desk", sha256=isha, size=isz, mime="image/png", original_name="sample.png")
        vid = AssetModel(project_id="desk", sha256=vsha, size=vsz, mime="video/mp4", original_name="sample.mp4")
        db.add_all([img, vid])
        db.commit()
        return img.id, vid.id


def test_c2a_m1_make_capabilities_presets_and_job_preview(ctx):
    client, Session, tmp_path, launched = ctx
    img_id, vid_id = _seed_media(Session, tmp_path)

    opts = client.get("/api/v1/make/options").json()
    kind_caps = {k["id"]: k["capability"] for k in opts["kinds"]}
    assert kind_caps["condition"] == "video.condition" and kind_caps["inpaint"] == "video.inpaint"
    assert kind_caps["keyframe"] == "image.keyframe" and kind_caps["replace_element"] == "video.replace_element"
    assert len(opts["camera_presets"]) >= 8 and all({"id", "label", "motion", "preview_hint"} <= set(c) for c in opts["camera_presets"])
    assert len(opts["style_presets"]) >= 5

    j_cond = client.post("/api/v1/make", json={"kind": "condition", "text": "人物转身", "asset_ids": [vid_id], "camera_preset": "push", "style_preset": "short_drama_noir", "size": "480p", "ratio": NAMES["wide"]}).json()["items"][0]
    j_inp = client.post("/api/v1/make", json={"kind": "inpaint", "text": "抹除路人", "asset_ids": [vid_id], "mask_subject": "背景路人", "size": "480p", "ratio": NAMES["wide"]}).json()["items"][0]
    j_kf = client.post("/api/v1/make", json={"kind": "keyframe", "text": "开场首帧", "keyframe_role": "first", "ratio": NAMES["wide"]}).json()["items"][0]
    j_rep = client.post("/api/v1/make", json={"kind": "replace_element", "text": "替换为新商品", "asset_ids": [vid_id, img_id], "replace_target": "product", "size": "480p", "ratio": NAMES["wide"]}).json()["items"][0]
    assert (j_cond["kind"], j_inp["kind"], j_kf["kind"], j_rep["kind"]) == ("video.condition", "video.inpaint", "image.keyframe", "video.replace_element")
    assert j_cond["params"]["camera_preset"] == "push" and j_cond["params"]["style_preset"] == "short_drama_noir"
    assert "ComfyUI-WanAnimatePreprocess" in j_rep["params"]["custom_nodes"] and j_rep["params"]["replace_target"] == "product"
    assert all(j["id"] in launched for j in (j_cond, j_inp, j_kf, j_rep))

    for cap in ("video.condition", "video.inpaint", "image.keyframe", "video.replace_element"):
        rj = client.post("/api/v1/jobs", json={"project_id": "desk", "capability": cap, "params": {"prompt": "test"}})
        assert rj.status_code == 200 and rj.json()["kind"] == cap

    p0 = client.get(f"/api/v1/jobs/{j_cond['id']}/preview").json()
    assert p0["has_preview"] is False and p0["preview_url"] is None and p0["note"]
    with Session() as db:
        row = db.get(JobModel, j_cond["id"])
        row.events = [*row.events, {"state": "running", "preview_asset_id": img_id, "frame_index": 12}]
        db.commit()
    p1 = client.get(f"/api/v1/jobs/{j_cond['id']}/preview").json()
    assert p1["has_preview"] is True and p1["preview_url"] == f"/api/v1/assets/{img_id}/content" and p1["frame_index"] == 12
    with Session() as db:
        row = db.get(JobModel, j_kf["id"])
        row.outputs, row.state, row.progress = [img_id], "succeeded", 1.0
        db.commit()
    p2 = client.get(f"/api/v1/jobs/{j_kf['id']}/preview").json()
    assert p2["has_preview"] is True and p2["preview_url"] == f"/api/v1/assets/{img_id}/content"


def test_c2a_m2_one_click_project_and_wizard_setup(ctx, monkeypatch: pytest.MonkeyPatch):
    client, Session, tmp_path, _ = ctx
    img_id, _ = _seed_media(Session, tmp_path)

    async def _offline_run(_db, _run):
        raise OrchestratorUnavailable("temporal offline in test")

    monkeypatch.setattr(production, "launch_run", _offline_run)
    resp = client.post("/api/v1/projects/one-click", json={
        "idea": "雨夜追凶，三分钟高反转短剧", "asset_ids": [img_id], "goal": "抖音爆款完播",
        "production_type": "drama", "style_skill": "short_drama", "duration_seconds": 90,
        "aspect": NAMES["tall"], "budget_cap": 15.0, "confirm_storyboard_before_generate": True,
    })
    assert resp.status_code == 200
    body = resp.json()
    assert body["linked_assets"] == [img_id] and body["setup"]["budget_cap"] == 15.0
    assert body["project"]["settings"]["confirm_storyboard_before_generate"] is True
    assert body["project"]["settings"]["production_setup"]["goal"] == "抖音爆款完播"
    assert body["run"]["state"] == "QUEUED" and body["run"]["orchestrator"]["launch_deferred"] is True
    with Session() as db:
        evs = list(db.scalars(select(EventLogModel).where(EventLogModel.project_id == body["project"]["id"])))
        assert any(e.event_type == "project.one_click.created" for e in evs)


def test_c2a_m3_roles_methods_batch_reshoot_and_quality_policy(ctx):
    client, Session, _, launched = ctx
    roles = client.get("/api/v1/director/roles").json()
    assert roles["total"] >= 7 and {"director", "screenwriter", "storyboard_artist", "continuity_supervisor", "reviewer", "chief_director", "market_analyst"} <= {r["id"] for r in roles["items"]}
    created_role = client.post("/api/v1/director/roles", json={"id": "sound_designer", "name": "声音设计", "prompt_template": "设计全片拟音与情绪音乐", "skill_ref": "config/sound.json", "workflow_ref": "audio.mix", "model_slot": "external_sound", "input_docs": ["script.json"], "output_schema": "QualityReport", "enabled": True})
    assert created_role.status_code == 200 and created_role.json()["id"] == "sound_designer"
    updated_role = client.put("/api/v1/director/roles/sound_designer", json={"enabled": False, "name": "首席声音设计"})
    assert updated_role.status_code == 200 and updated_role.json()["enabled"] is False
    assert (Path(config.settings.data_dir) / "preferences" / "roles.json").is_file()

    methods = client.get("/api/v1/director/methods").json()
    assert {"short_drama", "commercial", "documentary", "animation"} <= {m["id"] for m in methods["items"]}
    saved_m = client.post("/api/v1/director/methods", json={"name": "我的冷峻长镜头", "genre": "short_drama", "pacing": "慢推进"}).json()
    assert (Path(config.settings.data_dir) / "preferences" / "director_methods.json").is_file()
    assert client.delete("/api/v1/director/methods/short_drama").status_code == 409
    assert client.delete(f"/api/v1/director/methods/{saved_m['id']}").status_code == 200

    with Session() as db:
        proj = production.create_project(db, "导演台测试", "多镜连拍", settings={"aspect": NAMES["wide"]})
        s1 = ShotModel(project_id=proj.id, order_index=1, title="镜1", prompt="男主走进雨巷", character_states=[{"who": "林远", "kind": "outfit", "now": "湿透的灰大衣"}])
        s2 = ShotModel(project_id=proj.id, order_index=2, title="镜2", prompt="林远抬头看灯塔")
        s3 = ShotModel(project_id=proj.id, order_index=3, title="镜3锁定", prompt="终场定格", locked=True)
        db.add_all([s1, s2, s3])
        db.commit()
        pid, s1_id, s2_id, s3_id = proj.id, s1.id, s2.id, s3.id

    res = client.post(f"/api/v1/projects/{pid}/shots/batch-reshoot", json={"shot_ids": [s3_id, s2_id], "keep_continuity": True, "note": "加强雨滴反光"}).json()
    assert res["skipped_locked_ids"] == [s3_id] and res["continuity_preserved"] is True and len(res["created_jobs"]) == 1
    assert res["created_jobs"][0]["shot_id"] == s2_id and res["created_jobs"][0]["id"] in launched
    assert res["created_jobs"][0]["params"]["continuity_context"]["prev_shot_id"] == s1_id
    pol = quality.quality_policy()
    assert pol["decision_authority"] == "ai_or_human" and pol["tools_report_facts_only"] is True
    assert load_config("platform.json")["studio_limits"]["max_batch_reshoot_shots"] >= 100


def test_c2a_m4_avatar_consent_and_multi_char_check(ctx):
    client, Session, tmp_path, _ = ctx
    img_id, vid_id = _seed_media(Session, tmp_path)
    with Session() as db:
        c = CastModel(kind="character", name="主角A", request={"photo_ids": []})
        db.add(c)
        db.commit()
        cid = c.id

    assert client.get(f"/api/v1/cast/{cid}/avatar-consent").json()["authorized"] is False
    assert client.put(f"/api/v1/cast/{cid}/avatar-consent", json={"authorized": True, "subject_type": "self", "sample_asset_ids": [], "reviewed_by_human": False}).status_code == 422
    assert client.put(f"/api/v1/cast/{cid}/avatar-consent", json={"authorized": True, "subject_type": "licensed_talent", "consent_proof_asset_id": img_id, "sample_asset_ids": [vid_id], "reviewed_by_human": False}).status_code == 422
    ok = client.put(f"/api/v1/cast/{cid}/avatar-consent", json={"authorized": True, "subject_type": "licensed_talent", "consent_proof_asset_id": img_id, "sample_asset_ids": [vid_id], "reviewed_by_human": True, "notes": "已签授权书并审看样片"})
    assert ok.status_code == 200 and ok.json()["authorized"] is True and client.get(f"/api/v1/cast/{cid}/avatar-consent").json()["reviewed_by_human"] is True

    with Session() as db:
        proj = production.create_project(db, "双人对手戏", "咖啡馆谈判", settings={"aspect": NAMES["wide"]})
        db.add_all([
            CharacterBibleModel(project_id=proj.id, name="林远", appearance="高瘦，风衣", ref_asset_ids=[img_id]),
            CharacterBibleModel(project_id=proj.id, name="苏晴", appearance="短发，白衬衫", ref_asset_ids=[img_id, vid_id]),
            ShotModel(project_id=proj.id, order_index=1, title="双人对峙", prompt="林远与苏晴对坐", camera={"people": ["林远", "苏晴"]}, sound_cues=[{"text": "谁寄的信？"}, {"speaker": "神秘人", "text": "不是我"}]),
        ])
        db.commit()
        pid = proj.id
    chk = client.post(f"/api/v1/projects/{pid}/continuity/multi-char-check").json()
    assert chk["shots_checked"] == 1 and len(chk["multi_char_shots"]) == 1 and len(chk["body_checks"]) == 2
    assert chk["multi_char_shots"][0]["dialogue_attribution_ok"] is False and chk["multi_char_shots"][0]["blocking_recorded"] is False
    assert any(i["kind"] == "body_consistency" for i in chk["issues"]) and chk["uncertain_items"]


def test_c2a_m5_understand_autoselect_autotune_websearch_sceneref_sandbox(ctx, monkeypatch: pytest.MonkeyPatch):
    client, Session, tmp_path, _ = ctx
    img_id, vid_id = _seed_media(Session, tmp_path)

    uv = client.post("/api/v1/agent/understand", json={"asset_id": vid_id, "question": "镜头内容"}).json()
    ui = client.post("/api/v1/agent/understand", json={"asset_id": img_id, "question": "构图色彩"}).json()
    assert uv["media_kind"] == "video" and uv["fabricated"] is False and uv["frames"] and uv["uncertainties"]
    assert ui["media_kind"] == "image" and ui["metadata"]["width"] == 128 and ui["uncertainties"]

    with Session() as db:
        db.add(WorkerModel(id=NAMES["gpu_big"], pool="video", gpu_uuid="U-BIG", gpu_name=NAMES["gpu_big"], vram_bytes=16 * 1024**3, health="online", last_seen=datetime.now(UTC), capability_manifest={"acceleration": {"arch": "sm_120_blackwell"}}))
        db.add(EventLogModel(event_type="benchmark.recorded", payload={"model_ref": NAMES["h3"], "quant_format": "NVFP4", "quality_score": 92.0, "total_s": 14.0, "reviewer_kind": "human"}))
        db.commit()
    sel = client.post("/api/v1/models/auto-select", json={"capability": "video.generate", "min_quality_score": 80.0, "prefer_speed": False}).json()
    assert sel["selected"]["model"] == NAMES["h3"] and sel["quant_validation"]["valid"] is True and sel["transparent_scoring"] is True
    assert client.post("/api/v1/models/auto-select", json={"capability": "video.generate", "max_vram_gb": 2.0}).status_code == 422

    tuned = client.post("/api/v1/models/auto-tune", json={"capability": "video.generate", "current_params": {"steps": 28, "cfg": 5.5}, "goal": "speed", "reason": "提速预览"}).json()
    assert tuned["quality_floor_enforced"] is True and tuned["tuned_params"]["steps"] < 28 and tuned["audit_event_id"]
    assert client.post("/api/v1/models/auto-tune", json={"capability": "video.generate", "current_params": {"steps": 12, "quality_score": 75.0}, "goal": "speed"}).status_code == 422

    assert client.get("/api/v1/agent/web-search/config").json()["enabled"] is False
    assert client.post("/api/v1/agent/web-search", json={"query": "cinema lens"}).status_code == 403
    assert client.put("/api/v1/agent/web-search/config", json={"enabled": True}).json()["enabled"] is True
    monkeypatch.setattr(config.settings, "offline_mode", True)
    assert client.post("/api/v1/agent/web-search", json={"query": "cinema lens"}).status_code == 503
    monkeypatch.setattr(config.settings, "offline_mode", False)

    class _MockSearchClient:
        def __init__(self, **_kw):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_a):
            return None

        def get(self, _url, **_kw):
            return SimpleNamespace(raise_for_status=lambda: None, json=lambda: {"results": [{"title": "Anamorphic Guide", "url": "https://example.org/lens", "content": "Lens notes", "engine": "searxng"}]})

    monkeypatch.setattr(agent_tools.httpx, "Client", _MockSearchClient)
    ws = client.post("/api/v1/agent/web-search", json={"query": "anamorphic"}).json()
    assert ws["count"] == 1 and ws["results"][0]["url"] == "https://example.org/lens" and ws["fetched_at"]

    with Session() as db:
        proj = production.create_project(db, "场景参考片", "海港", settings={"aspect": NAMES["wide"]})
        db.commit()
        pid = proj.id
    sref = client.post(f"/api/v1/projects/{pid}/scene-references", json={"title": "旧灯塔资料图", "asset_id": img_id, "source_license": "CC-BY-4.0", "location_name": "青岛栈桥", "coordinates": None}).json()
    assert sref["reference"]["coordinates"] is None and sref["reference"]["geo_required"] is False and len(sref["scene_references"]) == 1

    assert client.post("/api/v1/agent/sandbox/exec", json={"command": "powershell", "args": ["whoami"]}).status_code == 403
    assert client.post("/api/v1/agent/sandbox/exec", json={"command": "sha256sum", "args": ["-o", "out.txt"]}).status_code == 409
    sb_ok = client.post("/api/v1/agent/sandbox/exec", json={"command": "python-ast-check", "args": ["def hello():\n    return 1\n"]}).json()
    assert sb_ok["ok"] is True and json.loads(sb_ok["stdout"])["functions"] == ["hello"] and sb_ok["sandbox_isolated"] is True
    sb_probe = client.post("/api/v1/agent/sandbox/exec", json={"command": "ffprobe", "args": [vid_id], "confirmed": True, "confirmation_token": "tok-1"}).json()
    assert sb_probe["ok"] is True and sb_probe["audit_event_id"]


def test_c2a_m6_cognition_session_routing_and_quota(ctx):
    client, Session, _, _ = ctx
    with Session() as db:
        proj = production.create_project(db, "认知路由测试", "剧本", settings={"aspect": NAMES["wide"]})
        db.add(ProviderConnectionModel(provider_id="claude", consent_scope=["director.plan", "script.adapt"], state="ready", active=True))
        db.add(WorkerModel(id=NAMES["gpu_small"], pool="aux_cuda", gpu_uuid="U-AUX", gpu_name=NAMES["gpu_small"], vram_bytes=8 * 1024**3, health="online", last_seen=datetime.now(UTC)))
        db.commit()
        pid = proj.id

    q0 = client.get(f"/api/v3/cognition/sessions/{pid}/quota").json()
    assert q0["status"] == "ok" and q0["auto_switch_paid"] is False and q0["calls_used"] == 0

    r_high = client.post(f"/api/v3/cognition/sessions/{pid}/route", json={"role": "director.plan", "estimated_tokens": 2500, "summary_delta": "确定三幕结构"}).json()
    assert r_high["route"] == "external_single_subscription" and r_high["uses_video_pool"] is False and r_high["auto_switch_paid"] is False
    assert r_high["quota"]["context_summary_version"] == 1 and r_high["quota"]["calls_used"] == 1 and r_high["quota"]["tokens_used"] == 2500

    r_light = client.post(f"/api/v3/cognition/sessions/{pid}/route", json={"role": "subtitle.align", "task_kind": "ocr.extract", "estimated_tokens": 100}).json()
    assert r_light["route"] == "aux_pool" and r_light["target_pool"] == "aux_cuda" and r_light["uses_video_pool"] is False

    for st in ("rate_limited_429", "quota_exhausted", "timeout", "canceled"):
        r_err = client.post(f"/api/v3/cognition/sessions/{pid}/route", json={"role": "director.plan", "simulated_status": st}).json()
        assert r_err["status"] == st and r_err["route"] == "manual_handoff" and r_err["auto_switch_paid"] is False
        assert client.get(f"/api/v3/cognition/sessions/{pid}/quota").json()["status"] == st
