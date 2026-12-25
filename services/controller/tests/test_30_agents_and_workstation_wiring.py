"""Wave3-A Verification: All 30 Specialist Agents Workstation Assist, Misroute/Wiring Fixes, Director UUID Scrubbing, Series Delete & Step 1 90s Pacing."""
from __future__ import annotations

import hashlib
import json
import re
import uuid
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

_UUID_RE = re.compile(r"\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b")
_PNG_1X1 = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc\xf8\xcf\xc0"
    b"\x00\x00\x03\x01\x01\x00\x18\xdd\x8d\xb0\x00\x00\x00\x00IEND\xaeB`\x82"
)


@pytest.fixture()
def w3_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("NARRALUME_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("NARRALUME_OFFLINE_MODE", "true")
    monkeypatch.setenv("NARRALUME_TEST_MODE", "1")
    from narralume_controller.config import settings
    from narralume_controller.db import Base, engine
    from narralume_controller.main import app

    monkeypatch.setattr(settings, "data_dir", str(tmp_path / "data"))
    monkeypatch.setattr(settings, "offline_mode", True)
    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)
    with TestClient(app) as client:
        yield client


def test_all_30_agents_workstation_assist_offline_and_404(w3_client: TestClient):
    cfg_path = Path(__file__).resolve().parents[3] / "config" / "agent_profiles_defaults.json"
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    role_specs = cfg["role_specs"]
    departments = cfg["departments"]
    assert len(role_specs) == 30

    ser = w3_client.post("/api/v1/series", json={"title": "夜雾灯塔连载", "logline": "海雾小镇三幕悬疑", "genre": "short_drama"}).json()
    proj = w3_client.post(
        "/api/v1/projects",
        json={"title": "第一集·雾港密电", "prompt": "雨夜码头截获神秘密电", "series_id": ser["id"], "settings": {"aspect": "9:16", "duration_seconds": 60}},
    ).json()
    fake_leaked_uuid = str(uuid.uuid4())

    for role, spec in role_specs.items():
        resp = w3_client.post(
            "/api/v3/agents/workstation-assist",
            json={
                "role": role,
                "station": "分镜与视觉工位",
                "prompt": f"[锁定：人物服装] 请优化 {fake_leaked_uuid} 所在项目的本工位方案",
                "project_id": proj["id"],
                "series_id": ser["id"],
                "context": {"project_id": proj["id"], "market": "CN", "focus": "前三秒强钩子"},
            },
        )
        assert resp.status_code == 200, f"role={role} failed: {resp.status_code} {resp.text}"
        body = resp.json()
        assert body["ok"] is True
        assert body["agent_role"] == role
        assert body["agent_title"] == spec["title"]
        assert body["department"] == departments[spec["department"]]
        assert body["mode"] == "local_template_fallback"
        assert body["provider_id"]
        assert body["model"]
        assert body["summary"] and not _UUID_RE.search(body["summary"]), f"UUID leaked in summary for {role}: {body['summary']}"
        assert "[锁定" not in body["summary"]
        assert not (body["summary"].startswith("{") and body["summary"].endswith("}"))
        assert isinstance(body["suggestions"], list) and len(body["suggestions"]) >= 1
        assert all(not _UUID_RE.search(s) and "[锁定" not in s for s in body["suggestions"])
        assert isinstance(body["structured_data"], dict)
        assert "设置 → AI 大脑与账号" in body["handoff_hint"] and "Ollama" in body["handoff_hint"]
        assert not _UUID_RE.search(resp.text), f"Raw UUID leaked in response body for {role}: {resp.text}"

    miss = w3_client.post(
        "/api/v3/agents/workstation-assist",
        json={"role": "nonexistent_specialist_role", "station": "测试工位", "prompt": "测试"},
    )
    assert miss.status_code == 404
    assert "未找到专家岗位" in str(miss.json())


def test_workstation_assist_live_llm_mode_and_sanitization(w3_client: TestClient, monkeypatch: pytest.MonkeyPatch):
    from adapters import agent_registry

    proj = w3_client.post("/api/v1/projects", json={"title": "霓虹回响", "prompt": "赛博都市悬疑"}).json()
    leaked_id = proj["id"]

    def _fake_live_llm(*_args, **_kwargs):
        return {
            "ok": True,
            "route_source": "litellm:gpt-4o",
            "model": "gpt-4o",
            "vendor": "openai_codex",
            "data": {
                "style_summary": "冷青与琥珀双色高反差影调",
                "color_palette": ["#0B1020", "#22D3EE", "#F59E0B"],
                "summary": f"[锁定：影调] 针对 {leaked_id} 建议采用雨夜霓虹冷暖撞色方案",
                "suggestions": [f"统一 {leaked_id} 主场景低照度高反差布光", "暗部保留青蓝层次"],
            },
        }

    monkeypatch.setattr(agent_registry, "invoke_cognition_json", _fake_live_llm)
    resp = w3_client.post(
        "/api/v3/agents/workstation-assist",
        json={"role": "art_director", "station": "美术影调工位", "prompt": "帮我定影调", "project_id": proj["id"]},
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["mode"] == "live_llm"
    assert body["provider_id"] == "openai_codex"
    assert body["model"] == "gpt-4o"
    assert body["handoff_hint"] == ""
    assert not _UUID_RE.search(body["summary"]) and "[锁定" not in body["summary"]
    assert "《霓虹回响》" in body["summary"]
    assert all(not _UUID_RE.search(s) for s in body["suggestions"])


def test_backend_agent_misroutes_and_wiring_fixes(w3_client: TestClient, monkeypatch: pytest.MonkeyPatch):
    from adapters import agent_registry, script_ingest_planner, viral_adapt_svml
    from narralume_controller import helpers as ctrl_helpers

    # 1. script_ingest_planner: series_bible MUST route to story_bible_architect (NOT scriptwriter)
    assert script_ingest_planner._FALLBACK_STAGES["series_bible"]["role"] == "story_bible_architect"
    resolved_roles: list[str] = []
    orig_resolve = ctrl_helpers.resolve_active_cognition_provider

    def _spy_resolve(db, role=None):
        if role:
            resolved_roles.append(role)
        return orig_resolve(db, role=role)

    monkeypatch.setattr(ctrl_helpers, "resolve_active_cognition_provider", _spy_resolve)
    ser = w3_client.post("/api/v1/series", json={"title": "架构师路由测试剧", "logline": "测试世界观架构师"}).json()
    prog = w3_client.post(f"/api/v1/series/{ser['id']}/progressive-plan", json={"stage": "series_bible", "target_episodes": 10})
    assert prog.status_code == 200, prog.text
    assert prog.json().get("agent_role") == "story_bible_architect"
    assert "story_bible_architect" in resolved_roles

    # 2. viral_adapt_svml: localize_dialogue_for_language MUST invoke subtitle_localization_editor
    called_agent_roles: list[str] = []
    orig_run_agent = agent_registry.run_specialist_agent

    def _spy_run_agent(role: str, user_prompt: str, **kwargs):
        called_agent_roles.append(role)
        if role == "subtitle_localization_editor":
            return {"ok": True, "route_source": "litellm:gpt-4o", "data": {"localized_line": "Tonight decides everything.", "cultural_note": "紧凑口型译法"}}
        if role == "asset_librarian":
            return {"ok": True, "route_source": "litellm:gpt-4o", "data": {"tags": ["人物特写", "雨夜"], "collection": "人物参考", "summary": "人物近景"}}
        if role == "recipe_synthesizer":
            return {"ok": True, "route_source": "litellm:gpt-4o", "data": {"traits": [{"trait": "前3秒视觉冲突钩子", "transfer_rule": "abstract_only", "weight": 0.9}], "conflicts": [{"axis": "pacing", "description": "参考A快切、参考B慢镜", "resolution": "开场快切中段放缓"}]}}
        if role == "ab_variant_strategist":
            return {"ok": True, "route_source": "litellm:gpt-4o", "data": {"variant_factors": {"hook": ["crisis_open", "dialogue_shock"]}, "shared_scene_indices": [1], "estimated_reuse_ratio": 0.6, "rationale": "共享中段底片放大产能"}}
        if role == "performance_growth_analyst":
            return {"ok": True, "route_source": "litellm:gpt-4o", "data": {"top_winning_factors": ["hook=crisis_open (+35%)"], "underperforming_factors": [], "prediction_error_diagnosis": "自然流量表现超预期", "next_iteration_actions": ["放大悬念开场变体"]}}
        if role == "voice_casting_director":
            return {"ok": True, "route_source": "litellm:gpt-4o", "data": {"voice_assignments": [{"character_name": "林川", "voice_hint": "calm_male_cn", "emotion_style": "沉稳克制"}]}}
        if role == "music_sfx_supervisor":
            return {"ok": True, "route_source": "litellm:gpt-4o", "data": {"bgm_cues": [{"start_frame": 0, "duration_frames": 240, "music_prompt": "悬疑低音弦乐与克制脉冲节拍，92 BPM，预留人声频段"}], "sfx_cues": []}}
        return orig_run_agent(role, user_prompt, **kwargs)

    monkeypatch.setattr(agent_registry, "run_specialist_agent", _spy_run_agent)
    loc = viral_adapt_svml.localize_dialogue_for_language("今晚决定一切。", "en-US", source_language="zh-CN", active_provider={"provider_id": "openai_codex"})
    assert loc["localized"] is True and loc["agent_role"] == "subtitle_localization_editor"
    assert "subtitle_localization_editor" in called_agent_roles

    # 3. nle_models_v4: director_understand_media passes active_provider so asset_librarian is NOT silently skipped
    proj = w3_client.post("/api/v1/projects", json={"title": "多岗联动项目", "prompt": "测试资产归档与音频调度"}).json()
    pid = proj["id"]
    sha = hashlib.sha256(_PNG_1X1).hexdigest()
    up = w3_client.post("/api/v1/assets/uploads", json={"sha256": sha, "size": len(_PNG_1X1), "media_type": "image/png", "filename": "hero.png"}).json()
    w3_client.put(f"/api/v1/assets/uploads/{up['upload_id']}/chunks/0", content=_PNG_1X1, headers={"x-chunk-sha256": sha}).raise_for_status()
    asset = w3_client.post(f"/api/v1/assets/uploads/{up['upload_id']}/commit", json={"sha256": sha, "project_id": pid}).json()
    w3_client.post("/api/v3/providers/connect", json={"provider_id": "openai_codex", "consent_scope": ["director.plan", "quality.semantic"]}).raise_for_status()
    um = w3_client.post(f"/api/v1/projects/{pid}/agent/understand-media", json={"asset_id": asset["id"], "question": "分析画面"})
    assert um.status_code == 200, um.text
    assert "asset_librarian" in called_agent_roles
    assert "人物特写" in (um.json().get("classification") or {}).get("tags", [])

    # 4. v3_viral_factory: recipe_synthesizer, ab_variant_strategist, performance_growth_analyst
    rec = w3_client.post("/api/v3/recipes", json={"project_id": pid, "reference_analysis_ids": []})
    assert rec.status_code == 200, rec.text
    rec_j = rec.json()
    assert "recipe_synthesizer" in called_agent_roles
    assert rec_j["provenance"]["recipe_synthesizer"]["agent_role"] == "recipe_synthesizer"
    assert any("前3秒视觉冲突钩子" in str(t.get("trait", "")) for t in rec_j["traits"])

    prev = w3_client.post("/api/v3/production/preview", json={"workflow_draft_id": "wfd-test-ab", "project_id": pid, "variant_factors": {"hook": ["mystery", "conflict"]}, "quantity": 2})
    assert prev.status_code == 200, prev.text
    assert "ab_variant_strategist" in called_agent_roles
    assert prev.json()["variant_strategy"]["agent_role"] == "ab_variant_strategist"

    run_r = w3_client.post("/api/v3/production/runs", json={"plan_id": prev.json()["plan_id"], "approval_id": "appr-1"})
    assert run_r.status_code == 200, run_r.text
    fb_get = w3_client.get(f"/api/v3/production/runs/{run_r.json()['run_id']}/feedback")
    assert fb_get.status_code == 200, fb_get.text
    assert fb_get.json()["growth_retrospective"]["agent_role"] == "performance_growth_analyst"
    assert "performance_growth_analyst" in called_agent_roles

    retro_r = w3_client.post("/api/v3/publish-monitors/retrospective", json={"run_id": run_r.json()["run_id"]})
    assert retro_r.status_code == 200 and retro_r.json()["growth_retrospective"]["agent_role"] == "performance_growth_analyst"

    # 5. auto_audio_dispatch: voice_casting_director + music_sfx_supervisor & ZERO hardcoded English BGM prompt
    from adapters.auto_audio_dispatch import dispatch_auto_audio_jobs
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import JobModel, ProjectModel, ShotModel, WorkerModel, WorkflowRunModel

    monkeypatch.setattr("adapters.auto_audio_dispatch.run_specialist_agent", _spy_run_agent)
    with SessionLocal() as db:
        proj_m = db.get(ProjectModel, pid)
        assert proj_m is not None
        shots_m = list(db.query(ShotModel).filter(ShotModel.project_id == pid).all())
        shots_m[0].sound_cues = [{"type": "dialogue", "speaker": "林川", "text": "所有人退后，密电已经解密。"}]
        w_aux = WorkerModel(id="w-aux-3050-audio", pool="aux_cuda", gpu_uuid="GPU-3050-A", gpu_name="RTX 3050 8GB", health="online")
        wf_run = WorkflowRunModel(workflow_id="auto-film-v1", project_id=pid, inputs={"include_audio": True, "include_bgm": True})
        db.add_all([w_aux, wf_run])
        db.flush()
        pos = {s.id: (i * 144, int(s.duration_frames or 144)) for i, s in enumerate(shots_m)}
        res_audio = dispatch_auto_audio_jobs(db, proj_m, wf_run, shots_m, [], pos, [w_aux], proj_fps=24.0, cursor_frame=480, lang="zh-CN", mood="悬疑暗调")
        db.commit()
        assert "voice_casting_director" in called_agent_roles
        assert "music_sfx_supervisor" in called_agent_roles
        bgm_job = db.query(JobModel).filter(JobModel.project_id == pid, JobModel.kind == "audio.music").first()
        assert bgm_job is not None
        bgm_prompt = str((bgm_job.params or {}).get("prompt") or "")
        assert "cinematic underscore for" not in bgm_prompt.lower()
        assert "悬疑低音弦乐" in bgm_prompt
        assert res_audio["audio_agents"]["music_sfx_supervisor"]["agent_role"] == "music_sfx_supervisor"

    # Also verify offline fallback BGM prompt is clean Chinese (never hardcoded English)
    monkeypatch.setattr("adapters.auto_audio_dispatch.run_specialist_agent", orig_run_agent)
    with SessionLocal() as db:
        proj_m = db.get(ProjectModel, pid)
        shots_m = list(db.query(ShotModel).filter(ShotModel.project_id == pid).all())
        w_aux = db.get(WorkerModel, "w-aux-3050-audio")
        wf_run2 = WorkflowRunModel(workflow_id="auto-film-v1", project_id=pid, inputs={"include_audio": True, "include_bgm": True})
        db.add(wf_run2)
        db.flush()
        pos = {s.id: (i * 144, int(s.duration_frames or 144)) for i, s in enumerate(shots_m)}
        dispatch_auto_audio_jobs(db, proj_m, wf_run2, shots_m, [], pos, [w_aux], proj_fps=24.0, cursor_frame=480, lang="zh-CN", mood="温情胶片")
        db.commit()
        bgm_jobs = db.query(JobModel).filter(JobModel.project_id == pid, JobModel.kind == "audio.music").all()
        offline_bgm_prompt = str((bgm_jobs[-1].params or {}).get("prompt") or "")
        assert "cinematic underscore for" not in offline_bgm_prompt.lower()
        assert "温情胶片" in offline_bgm_prompt and proj_m.title in offline_bgm_prompt


def test_director_graph_scrubs_uuids_and_lock_tags_and_signs_role(w3_client: TestClient):
    from adapters.director_graph import run_director_turn

    locked_shot_uuid = str(uuid.uuid4())
    proj_uuid = str(uuid.uuid4())
    asset_uuid = str(uuid.uuid4())

    turn = run_director_turn(
        project_title="暗潮码头",
        user_prompt=f"[锁定：角色外观、画风] 修改第1镜，改成雨夜追逐，参考 @{asset_uuid} 并同步项目 {proj_uuid}",
        existing_shots=[
            {"id": locked_shot_uuid, "order": 1, "title": "码头开场远景", "locked": True, "duration_frames": 144, "prompt": "雨夜码头"},
        ],
        project_assets=[{"id": asset_uuid, "original_name": "林川定妆照.png", "sha256": "a" * 64, "mime": "image/png"}],
        planning_depth="deep",
    )

    assert turn["agent_role"] == "director"
    assert not _UUID_RE.search(turn["reply"]), f"UUID leaked in reply: {turn['reply']}"
    assert "[锁定" not in turn["reply"]
    assert turn["critic_warnings"]
    for warn in turn["critic_warnings"]:
        assert not _UUID_RE.search(warn), f"UUID leaked in critic_warning: {warn}"
        assert "[锁定" not in warn
    assert any("第1镜（码头开场远景）" in w for w in turn["critic_warnings"])
    for pr in turn["proposals"]:
        for fld in ("title", "camera_plan", "description"):
            val = str(pr.get(fld) or "")
            assert not _UUID_RE.search(val), f"UUID leaked in proposal.{fld}: {val}"
            assert "[锁定" not in val
        for op in pr.get("operations") or []:
            for txt_k in ("title", "prompt"):
                val = str(op.get(txt_k) or "")
                assert not _UUID_RE.search(val), f"UUID leaked in op.{txt_k}: {val}"
                assert "[锁定" not in val

    # Also verify HTTP director session endpoint carries agent_role="director" with 0 UUID leaks
    proj = w3_client.post("/api/v1/projects", json={"title": "海雾追凶", "prompt": "悬疑短剧"}).json()
    sess = w3_client.post("/api/v1/agent/sessions", json={"project_id": proj["id"], "mode": "assisted"}).json()
    msg_r = w3_client.post(
        f"/api/v1/agent/sessions/{sess['id']}/messages",
        json={"text": f"[锁定：人物] 为项目 {proj['id']} 新增一场港口对峙特写", "planning_depth": "normal"},
    )
    assert msg_r.status_code == 200, msg_r.text
    mj = msg_r.json()
    assert mj["agent_role"] == "director"
    assert mj["message"]["agent_role"] == "director"
    assert not _UUID_RE.search(mj["message"]["text"]) and "[锁定" not in mj["message"]["text"]


def test_delete_series_unbinds_projects_clears_continuity_and_404(w3_client: TestClient):
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import SeriesContinuityEntryModel

    ser = w3_client.post("/api/v1/series", json={"title": "待删除测试系列", "logline": "解绑不删工程", "genre": "short_drama"}).json()
    sid = ser["id"]
    p1 = w3_client.post("/api/v1/projects", json={"title": "系列第1集", "prompt": "第一集", "series_id": sid, "episode_number": 1}).json()
    p2 = w3_client.post("/api/v1/projects", json={"title": "系列第2集", "prompt": "第二集", "series_id": sid, "episode_number": 2}).json()
    w3_client.post("/api/v1/characters", json={"series_id": sid, "project_id": p1["id"], "name": "林川"}).raise_for_status()
    w3_client.post("/api/v1/characters", json={"series_id": sid, "name": "系列专属配角"}).raise_for_status()
    w3_client.post(
        f"/api/v1/series/{sid}/continuity",
        json={"entity_type": "costume", "entity_id": "林川", "state_kind": "outfit", "effective_from_ep": 1, "payload": {"note": "黑色长风衣"}},
    ).raise_for_status()

    del_r = w3_client.delete(f"/api/v1/series/{sid}")
    assert del_r.status_code == 200, del_r.text
    dj = del_r.json()
    assert dj["deleted"] is True and dj["series_id"] == sid
    assert dj["unbound_projects"] == 2
    assert dj["cleared_continuity"] == 1

    # Both projects MUST remain intact with series_id unbound (None)
    for pid in (p1["id"], p2["id"]):
        pr = w3_client.get(f"/api/v1/projects/{pid}")
        assert pr.status_code == 200
        assert pr.json()["series_id"] is None

    # Continuity entries cleared & series removed -> second delete returns 404
    with SessionLocal() as db:
        rem_entries = db.query(SeriesContinuityEntryModel).filter(SeriesContinuityEntryModel.series_id == sid).all()
        assert rem_entries == []
    assert all(it["id"] != sid for it in w3_client.get("/api/v1/series").json()["items"])
    assert w3_client.delete(f"/api/v1/series/{sid}").status_code == 404


def test_step1_update_prompt_duration_aspect_regenerates_90s_storyboard(w3_client: TestClient):
    proj = w3_client.post("/api/v1/projects", json={"title": "短剧调参测试", "prompt": "旧创意", "settings": {"aspect": "16:9", "duration_seconds": 60}}).json()
    pid = proj["id"]

    new_prompt = "赛博古城雨夜反转：快递员误开时间胶囊引发全城追捕"
    upd = w3_client.post(
        f"/api/v1/projects/{pid}/commands",
        json={"command": "update_meta", "payload": {"prompt": new_prompt, "duration_seconds": 90, "aspect": "9:16"}},
    )
    assert upd.status_code == 200, upd.text
    up_proj = upd.json()["project"]
    assert up_proj["prompt"] == new_prompt
    assert up_proj["settings"]["duration_seconds"] == 90
    assert up_proj["settings"]["aspect"] == "9:16"
    assert up_proj["settings"]["width"] == 1080 and up_proj["settings"]["height"] == 1920

    scr = w3_client.post(
        f"/api/v1/projects/{pid}/ai/generate-script",
        json={"prompt": new_prompt, "genre": "short_drama", "duration_seconds": 90, "aspect": "9:16"},
    )
    assert scr.status_code == 200, scr.text
    assert "时间胶囊" in str(scr.json()["script"]["logline"])

    sb = w3_client.post(f"/api/v1/projects/{pid}/ai/generate-storyboard", json={"duration_seconds": 90, "aspect": "9:16"})
    assert sb.status_code == 200, sb.text
    sb_j = sb.json()
    shots = sb_j["project"]["shots"]
    assert sb_j["total_frames"] == 90 * 24
    assert len(shots) >= 18, f"90s storyboard must plan >=18 shots (not fixed 4), got {len(shots)}"
    assert all(int(s["duration_frames"]) <= 120 for s in shots)
    assert any("时间胶囊" in str(s.get("prompt") or "") for s in shots)


def test_cognition_router_native_audio_and_video_multimodal_passthrough(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Verify external AI receives BOTH vision keyframes AND raw audio/video files (LiteLLM, Gemini CLI, Claude CLI)."""
    from types import SimpleNamespace
    from adapters import cognition_router

    img_p = tmp_path / "frame.png"
    img_p.write_bytes(_PNG_1X1)
    wav_p = tmp_path / "voice.wav"
    wav_p.write_bytes(b"RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x80\x3e\x00\x00\x00\x7d\x00\x00\x02\x00\x10\x00data\x00\x00\x00\x00")
    mp4_p = tmp_path / "clip.mp4"
    mp4_p.write_bytes(b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom")

    # 1. LiteLLM multimodal block encoding: image_url + input_audio + video data URI
    captured_kw: dict[str, Any] = {}

    def _fake_completion(**kw):
        captured_kw.update(kw)
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content='{"verdict":"PASS","score":0.94}'))])

    monkeypatch.setattr(cognition_router.litellm, "completion", _fake_completion)
    out, is_rl, _, errs = cognition_router._invoke_candidate(
        {"vendor": "google_gemini", "auth_mode": "api_key", "api_key": "test-key", "model": "gemini/gemini-2.5-pro"},
        "你是多模态审片专家",
        "请结合画面与声音质检",
        None,
        None,
        [img_p],
        None,
        10.0,
        {},
        media_paths=[wav_p, mp4_p],
    )
    assert out and out["ok"] is True and not is_rl and not errs
    user_content = captured_kw["messages"][-1]["content"]
    assert isinstance(user_content, list)
    types = [b.get("type") for b in user_content]
    assert "image_url" in types and "input_audio" in types
    audio_blk = next(b for b in user_content if b.get("type") == "input_audio")
    assert audio_blk["input_audio"]["format"] == "wav" and audio_blk["input_audio"]["data"]
    assert any(
        b.get("type") == "image_url" and str((b.get("image_url") or {}).get("url", "")).startswith("data:video/mp4;base64,")
        for b in user_content
    )

    # 2. Gemini CLI (@file passthrough) & Claude CLI (--add-dir passthrough)
    cli_calls: list[tuple[list[str], str]] = []

    def _fake_subproc(cmd, **kw):
        cli_calls.append((list(cmd), str(kw.get("input") or "")))
        return SimpleNamespace(returncode=0, stdout='{"verdict":"PASS","score":0.92}', stderr="")

    monkeypatch.setattr(cognition_router.subprocess, "run", _fake_subproc)
    cognition_router._run_official_cli("gemini", ["-p"], "sys", "usr", 10.0, image_paths=[img_p], media_paths=[wav_p])
    cognition_router._run_official_cli("claude", ["-p"], "sys", "usr", 10.0, image_paths=[img_p], media_paths=[mp4_p])
    gemini_payload = " ".join(cli_calls[0][0]) + "\n" + cli_calls[0][1]
    claude_payload = " ".join(cli_calls[1][0]) + "\n" + cli_calls[1][1]
    assert f"@{wav_p.resolve().as_posix()}" in gemini_payload
    assert f"@{img_p.resolve().as_posix()}" in gemini_payload
    assert "--add-dir" in cli_calls[1][0] and str(mp4_p.resolve()) in claude_payload


def test_ai_qc_triage_and_understand_media_forward_raw_audio_video(w3_client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Verify both pure-audio QC and director understand-media forward raw media_paths to specialist agents."""
    from adapters import agent_registry, ai_qc_triage
    from narralume_controller.config import settings
    from narralume_controller.db import SessionLocal

    monkeypatch.setattr(settings, "offline_mode", False)
    captured_media: list[tuple[str, list[Path] | None]] = []

    def _spy_run(role: str, user_prompt: str, **kwargs):
        captured_media.append((role, kwargs.get("media_paths")))
        if role == "qc_inspector":
            return {"ok": True, "route_source": "litellm:gemini-2.5-pro", "data": {"verdict": "PASS", "score": 0.95, "issues": []}}
        return {"ok": True, "route_source": "litellm:gemini-2.5-pro", "data": {"summary": "人声饱满清晰，节奏紧凑"}}

    monkeypatch.setattr(agent_registry, "run_specialist_agent", _spy_run)
    w3_client.post("/api/v3/providers/connect", json={"provider_id": "google_gemini", "consent_scope": ["director.plan", "quality.semantic"]}).raise_for_status()

    wav_bytes = b"RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x80\x3e\x00\x00\x00\x7d\x00\x00\x02\x00\x10\x00data\x00\x00\x00\x00"
    wav_file = tmp_path / "dubbing.wav"
    wav_file.write_bytes(wav_bytes)
    with SessionLocal() as db:
        findings, hint = ai_qc_triage.external_ai_multimodal_qc(db, wav_file, "主角激昂对白")
        assert len(findings) == 1 and findings[0]["status"] == "PASS" and hint is None
    assert any(r == "qc_inspector" and mp and wav_file in mp for r, mp in captured_media)

    proj = w3_client.post("/api/v1/projects", json={"title": "听觉测试", "prompt": "测试声音多模态"}).json()
    sha = hashlib.sha256(wav_bytes).hexdigest()
    up = w3_client.post("/api/v1/assets/uploads", json={"sha256": sha, "size": len(wav_bytes), "media_type": "audio/wav", "filename": "dialogue.wav"}).json()
    w3_client.put(f"/api/v1/assets/uploads/{up['upload_id']}/chunks/0", content=wav_bytes, headers={"x-chunk-sha256": sha}).raise_for_status()
    asset = w3_client.post(f"/api/v1/assets/uploads/{up['upload_id']}/commit", json={"sha256": sha, "project_id": proj["id"]}).json()
    um = w3_client.post(f"/api/v1/projects/{proj['id']}/agent/understand-media", json={"asset_id": asset["id"], "question": "这段配音情绪够不够强烈？"})
    assert um.status_code == 200, um.text
    assert um.json()["vision_mode"] == "live_multimodal_vlm"
    assert any(r == "director" and mp and len(mp) == 1 and mp[0].suffix == ".wav" for r, mp in captured_media)

    # Also verify extensionless vault media bytes sniff cleanly in cognition_router
    from adapters.cognition_router import _encode_media_block
    raw_no_ext = tmp_path / "sha256_no_ext_object"
    raw_no_ext.write_bytes(wav_bytes)
    blk = _encode_media_block(raw_no_ext)
    assert blk and blk["type"] == "input_audio" and blk["input_audio"]["format"] == "wav"


def test_auto_pipeline_invokes_prompt_engineer_to_rewrite_tool_prompts(w3_client: TestClient, monkeypatch: pytest.MonkeyPatch):
    """Verify automated production uses prompt_engineer skill to rewrite raw shot prompts & negative prompts for target engines."""
    from adapters import agent_registry, auto_pipeline
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import JobModel, ProjectModel, WorkerModel, WorkflowRunModel

    called_engines: list[str] = []

    def _spy_run(role: str, user_prompt: str, **kwargs):
        if role == "prompt_engineer":
            called_engines.append(user_prompt)
            return {
                "ok": True,
                "route_source": "litellm:claude-sonnet",
                "data": {
                    "optimized_prompt": "anamorphic close-up, rain-soaked neon harbor, slow dolly-in, hero in dark trench coat looking up",
                    "negative_prompt": "extra fingers, watermark, flickering clothes",
                    "lighting_note": "冷青高反差雨夜侧逆光",
                },
            }
        return {"ok": False, "data": None, "route_source": "offline"}

    monkeypatch.setattr(agent_registry, "run_specialist_agent", _spy_run)
    w3_client.post("/api/v3/providers/connect", json={"provider_id": "anthropic_claude", "consent_scope": ["director.plan", "script.adapt"]}).raise_for_status()
    proj = w3_client.post("/api/v1/projects", json={"title": "雨夜自动精修测试", "prompt": "雨夜港口特写"}).json()
    with SessionLocal() as db:
        proj_m = db.get(ProjectModel, proj["id"])
        assert proj_m is not None
        db.add(WorkerModel(id="w-vid-opt", pool="video", gpu_uuid="GPU-OPT", gpu_name="RTX 5070 Ti", health="online"))
        wf_run = WorkflowRunModel(workflow_id="auto-film-v1", project_id=proj_m.id, inputs={"auto_optimize_prompts": True})
        db.add(wf_run)
        db.flush()
        auto_pipeline.dispatch_auto_generation_jobs(db, proj_m, wf_run, capability="video.generate", skip_auto_audio=True)
        db.commit()
        jobs = db.query(JobModel).filter(JobModel.project_id == proj_m.id, JobModel.kind == "video.generate").all()
        assert jobs and called_engines
        assert "目标工具与引擎：video.generate" in called_engines[0]
        assert "anamorphic close-up" in str((jobs[0].params or {}).get("prompt") or "")
        assert "flickering clothes" in str((jobs[0].params or {}).get("negative_prompt") or "")


def test_extensionless_asset_vault_video_and_audio_qc_through_run_progression(w3_client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """R5-BLOCK-1: Real extensionless 64-hex AssetVault files for BOTH video/mp4 and audio/wav MUST pass typed media_paths to qc_inspector through run_progression."""
    import subprocess
    from adapters import agent_registry, run_progression
    from adapters.asset_vault import AssetVault
    from adapters.media_engine import find_ffmpeg_binary
    from narralume_controller.config import settings
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import JobModel, WorkflowRunModel

    monkeypatch.setattr(settings, "offline_mode", False)
    w3_client.post("/api/v3/providers/connect", json={"provider_id": "google_gemini", "consent_scope": ["quality.semantic"]}).raise_for_status()
    proj = w3_client.post("/api/v1/projects", json={"title": "无后缀Vault多模态质检", "prompt": "测试视频与纯音频质检穿透"}).json()
    pid = proj["id"]

    ff = find_ffmpeg_binary("ffmpeg") or "ffmpeg"
    tmp_mp4 = tmp_path / "src_vid.mp4"
    subprocess.run(
        [ff, "-y", "-f", "lavfi", "-i", "testsrc=duration=1.5:size=480x270:rate=24", "-f", "lavfi", "-t", "1.5", "-i", "sine=frequency=440:duration=1.5:sample_rate=48000", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ar", "48000", "-shortest", str(tmp_mp4)],
        check=True,
        capture_output=True,
    )
    mp4_bytes = tmp_mp4.read_bytes()
    tmp_wav = tmp_path / "src_aud.wav"
    subprocess.run([ff, "-y", "-f", "lavfi", "-i", "sine=frequency=520:duration=1.2:sample_rate=48000", "-ac", "2", str(tmp_wav)], check=True, capture_output=True)
    wav_bytes = tmp_wav.read_bytes()

    def _upload(raw: bytes, mime: str, name: str) -> dict[str, Any]:
        sha = hashlib.sha256(raw).hexdigest()
        u = w3_client.post("/api/v1/assets/uploads", json={"sha256": sha, "size": len(raw), "media_type": mime, "filename": name}).json()
        w3_client.put(f"/api/v1/assets/uploads/{u['upload_id']}/chunks/0", content=raw, headers={"x-chunk-sha256": sha}).raise_for_status()
        return w3_client.post(f"/api/v1/assets/uploads/{u['upload_id']}/commit", json={"sha256": sha, "project_id": pid}).json()

    vid_asset = _upload(mp4_bytes, "video/mp4", "clip.mp4")
    aud_asset = _upload(wav_bytes, "audio/wav", "voice.wav")
    vault = AssetVault(settings.resolved_data_dir() / "vault")
    assert vault.object_path(vid_asset["sha256"]).suffix == ""
    assert vault.object_path(aud_asset["sha256"]).suffix == ""

    seen_qc: list[tuple[list[str], list[str]]] = []

    def _spy_qc(role: str, user_prompt: str, **kwargs):
        if role == "qc_inspector":
            imgs = [p.suffix for p in (kwargs.get("image_paths") or [])]
            meds = [p.suffix for p in (kwargs.get("media_paths") or []) if p.is_file()]
            seen_qc.append((imgs, meds))
            return {"ok": True, "route_source": "litellm:gemini-2.5-pro", "data": {"verdict": "PASS", "score": 0.96, "issues": []}}
        return {"ok": False, "data": None, "route_source": "offline"}

    monkeypatch.setattr(agent_registry, "run_specialist_agent", _spy_qc)
    with SessionLocal() as db:
        wf_run = WorkflowRunModel(workflow_id="auto-film-v1", project_id=pid, state="RUNNING", inputs={}, outputs={"dispatched_job_ids": []})
        db.add(wf_run)
        db.flush()
        j_vid = JobModel(project_id=pid, kind="video.generate", input_digest="v-r5-1", state="succeeded", outputs=[vid_asset["id"]], params={"prompt": "港口镜头"}, idempotency_key="r5-v1")
        j_aud = JobModel(project_id=pid, kind="audio.tts", input_digest="a-r5-1", state="succeeded", outputs=[aud_asset["id"]], params={"prompt": "主角对白"}, idempotency_key="r5-a1")
        db.add_all([j_vid, j_aud])
        db.flush()
        run_progression._maybe_retry_single_job(db, wf_run, j_vid, vault)
        run_progression._maybe_retry_single_job(db, wf_run, j_aud, vault)
        db.commit()

    assert len(seen_qc) == 2, f"Expected both video/mp4 and audio/wav to invoke qc_inspector, got {seen_qc}"
    assert ".mp4" in seen_qc[0][1] and len(seen_qc[0][0]) >= 1
    assert ".wav" in seen_qc[1][1] and seen_qc[1][0] == []



