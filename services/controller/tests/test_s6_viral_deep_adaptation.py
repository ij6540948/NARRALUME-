"""Stage S6A verification suite: viral deep adaptation, dynamic skill/genre-card routing, 8-dim anti-reskin 409 gate, public-study-prep, 3 backend disconnect closures & F09 score writeback."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from adapters.ai_director import Director
from fastapi import FastAPI
from fastapi.testclient import TestClient
from narralume_controller import config, production, series_activities, storage_gc
from narralume_controller import db as dbm
from narralume_controller.helpers import load_config
from narralume_controller.models import (
    AdaptationModel,
    AssetModel,
    Base,
    JobModel,
    ProductionPlanModel,
    ProductionRunModel,
    ProjectModel,
    RecipeModel,
    ReferenceModel,
    SeriesModel,
)
from narralume_controller.routers import core_v1, s3_commercial, series_ops, v3_viral_factory
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

REPO_ROOT = Path(__file__).resolve().parents[3]


def _session_gen(Session):
    with Session() as db:
        yield db


@pytest.fixture()
def ctx(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    eng = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(eng)
    Session = sessionmaker(bind=eng, autoflush=False, autocommit=False, expire_on_commit=False)
    monkeypatch.setattr(dbm, "SessionLocal", Session)
    monkeypatch.setattr(config.settings, "data_dir", str(tmp_path / "data"))
    monkeypatch.setattr(config.settings, "offline_mode", False)

    async def _fake_launch(_db, _job, *_same):
        return None

    async def _fake_start_batch(_db, _batch_id, _runs):
        return None

    monkeypatch.setattr(production, "launch_job", _fake_launch)
    monkeypatch.setattr(production, "start_batch", _fake_start_batch)

    app = FastAPI()
    for r in (core_v1.router, series_ops.router, s3_commercial.router, v3_viral_factory.router):
        app.include_router(r)
    app.dependency_overrides[dbm.get_db] = lambda: (yield from _session_gen(Session))
    yield TestClient(app), Session, tmp_path


def _sample_study() -> dict[str, Any]:
    return {
        "one_line": "外卖员三秒遭遇当众羞辱，靠暗藏证据当场反杀",
        "genre": "职场逆袭",
        "want": "看被低估的小人物凭实力夺回尊严",
        "beats": [
            {"from": 0, "to": 3, "role": "钩子", "what": "主管当众泼咖啡撕单", "why": "瞬间拉起不公感", "feeling": 7},
            {"from": 3, "to": 25, "role": "转折", "what": "掏出原厂质检单揭穿偷工减料", "why": "局势翻盘", "feeling": 9},
        ],
        "promises": [{"what": "他究竟掌握什么底牌", "at": 2, "paid": 20}],
        "people": [{"who": "林强", "role": "主角", "want": "守住尊严", "blocked": "黑心主管陈霸"}],
        "lines": [{"at": 2, "way": "以退为进的反问"}],
        "reasons": [{"why": "前3秒强视觉羞辱", "proof": "0-3s动作冲突", "from": 0, "to": 3, "sure": "中"}],
        "weak": ["反派动机略单薄"],
        "keep": [{"name": "3秒不公钩子+公开反转", "how": "先让主角在公共场合被错怪，再凭硬证物当场翻盘", "fits": "短剧", "fails": "铺垫过长", "swap": "行业与身份"}],
        "avoid": ["林强", "陈霸", "咖啡泼脸原桥段", "原厂质检单"],
        "unsure": [],
        "hook_3s": {"type": "羞辱反差钩", "trigger": "公共场合误判", "visual_action": "泼咖啡撕单", "curiosity_gap": "主角为何毫不慌张"},
        "narrative_engine": {"core_premise": "低调实干者被傲慢掌权者当众轻视后以行业铁证反制", "conflict_loop": "压迫→亮证→反扑→升级", "escalation_axis": "围观群体风向反转", "payoff_mechanism": "权威验真当场打脸"},
        "character_topology": [{"role_slot": "隐藏实力者", "desire": "保住行业清白", "leverage_over": "掌握原始底账", "weakness": "初登场身处低位", "power_shift": "被动挨打→掌控全局"}],
        "rhythm_metrics": {"hook_seconds": 3, "first_turn_at": 12, "climax_at": 25, "beat_density": "high", "pacing_pattern": "先抑后扬"},
        "reusable_modules": [{"module_name": "公开场合铁证翻盘", "mechanism": "第三方见证+可核验物证", "portable_to_genres": ["古装权谋", "悬疑规则"], "failure_condition": "缺少前文铺垫"}],
        "bone_vs_skin": {"abstract_bones": ["3秒公开压迫开场", "第三方见证反转"], "proprietary_skin": ["林强", "陈霸", "绝密原片台词：这杯咖啡你舔干净"]},
    }


def _sample_blueprint() -> dict[str, Any]:
    return {
        "world_and_stakes": "明代江南造船官坊，三日内交不出抗风龙骨图纸全坊问斩",
        "story_core": "流放木匠沈砚用失传榫卯模型在总督验船现场揭穿贪腐监造官",
        "characters_rebuilt": [{"name": "沈砚", "role": "流放匠人", "desire": "洗清父辈沉船冤案", "flaw": "性情孤直", "leverage": "独创鲁班水密舱模型", "arc": "隐忍求生→当众翻案"}],
        "relationship_topology": [{"pair": "沈砚↔陆监造", "dynamic": "明面囚徒与监官，暗地冤案见证人与真凶"}],
        "hook_and_reversals": {"opening_hook": "验船大典当场斩缆试水，新船龙骨发出断裂异响", "reversal": "沈砚抛出父辈暗记铜尺当场验出偷换劣木"},
        "beat_mapping": [{"beat": "开场", "function": "3秒危机引爆", "content": "船坞试水龙骨崩裂"}],
        "keep_vs_reinvent_diff": [{"dimension": "世界观", "kept": "公开验真翻盘骨架", "reinvented": "现代外卖→明代官船造船冤案"}],
        "dialogue_and_visual_voice": {"voice": "古风利落短句，零现代职场词", "visual_motif": "赤铜鲁班尺与松香木屑"},
    }


def _make_8dim_findings(level_overrides: dict[str, tuple[str, str]] | None = None) -> list[dict[str, Any]]:
    items = load_config("director.json")["original"]["items"]
    ov = level_overrides or {}
    out = []
    for it in items:
        lv, fix = ov.get(it, ("没撞", ""))
        out.append({"item": it, "level": lv, "theirs": "原片情节" if lv == "太像了" else "", "mine": "新稿对应处" if lv == "太像了" else "", "why": "高度重合需重构" if lv == "太像了" else "结构独立重造", "fix": fix})
    return out


def test_1_options_discover_15_genre_cards_and_all_skill_paths_exist(ctx):
    client, _, _ = ctx
    opts = client.get("/api/v3/viral/options").json()
    genres = opts["adaptation_genres"]
    assert len(genres) == 15
    assert {"逆袭", "古装权谋", "悬疑规则", "复仇打脸", "重生穿越"}.issubset({g["id"] for g in genres})
    assert all(g["name"] and g["skill_rel"] for g in genres)
    assert len(opts["keep_lock_options"]) >= 5
    assert len(opts["reinvent_target_options"]) >= 5
    assert len(opts["multi_ref_role_options"]) >= 4
    modes_by_id = {m["id"]: m for m in opts["modes"]}
    assert modes_by_id["topic_change"]["requires_authorized_remake"] is False
    assert modes_by_id["licensed_remake"]["requires_authorized_remake"] is True

    # Verify EVERY vendor skill path declared in config/viral.json and config/director.json exists on disk
    vcfg = load_config("viral.json")["adaptation_skill_routing"]
    all_vpaths = [
        *vcfg["default_deep_skills"],
        *vcfg["series_adapt_plan_skills"],
        *(p for plist in vcfg["mode_skills"].values() for p in plist),
    ]
    for vp in all_vpaths:
        assert (REPO_ROOT / vp).is_file(), f"Missing vendor skill in viral.json: {vp}"

    dcfg = load_config("director.json")
    for role_name in ("study", "adapt", "blend", "original", "improve", "series_adapt_plan"):
        spec = dcfg[role_name]
        base = REPO_ROOT / "vendor" / "shuohao-skills" / "skills" / spec["skill"]
        for m in spec["methods"]:
            assert (base / m).resolve().is_file(), f"Missing skill in director.json[{role_name}]: {m}"
    # Guardrail 2 & 4 checks: adaptation-craft.md unbound from defaults; rubric-source-analysis.md unbound from original
    for role_name in ("adapt", "blend", "improve"):
        assert not any("adaptation-craft.md" in m for m in dcfg[role_name]["methods"])
    assert not any("rubric-source-analysis.md" in m for m in dcfg["original"]["methods"])
    assert len(dcfg["original"]["items"]) == 8


def test_2_dynamic_skill_routing_and_authorized_remake_guard(ctx, monkeypatch: pytest.MonkeyPatch):
    client, _, _ = ctx
    # Unauthorized ref (public_reference_abstract_only)
    ref_pub = client.post("/api/v3/references", json={"permission": "public_reference_abstract_only", "source_asset_id_or_metadata": {"title": "公开样本", "text": "原片台词：这杯咖啡你舔干净"}}).json()["reference_id"]
    # Owned ref
    ref_own = client.post("/api/v3/references", json={"permission": "owned", "source_asset_id_or_metadata": {"title": "自有样本", "text": "自有原创短剧首集"}}).json()["reference_id"]

    monkeypatch.setattr(Director, "_ask", lambda self, prompt, *_, **__: json.dumps(_sample_study(), ensure_ascii=False))
    assert client.post(f"/api/v3/references/{ref_pub}/study", json={}).status_code == 200
    assert client.post(f"/api/v3/references/{ref_own}/study", json={}).status_code == 200

    rec_pub = client.post("/api/v3/recipes", json={"reference_analysis_ids": [ref_pub]}).json()["recipe_id"]
    rec_own = client.post("/api/v3/recipes", json={"reference_analysis_ids": [ref_own]}).json()["recipe_id"]

    # 1. Cross-genre deep adaptation (`topic_change` + target_genre="逆袭"): loads story-and-character-craft, episode-architecture, oh-story, screenwriting-skills, genre-card 逆袭; NEVER loads adaptation-craft.md
    asked: list[str] = []
    adapt_out = {"summary": "跨题材深度重构", "alternatives": [{"title": "古装船坞翻案", "change": "明代官船冤案引擎", "idea": "明代流放匠人沈砚用铜尺在验船大典当场反杀贪腐监造官。", "blueprint": _sample_blueprint()}]}
    monkeypatch.setattr(Director, "_ask", lambda self, prompt, *_, **__: asked.append(prompt) or json.dumps(adapt_out, ensure_ascii=False))
    r_deep = client.post(
        f"/api/v3/recipes/{rec_pub}/adapt",
        json={
            "target_market": "CN",
            "language": "zh-CN",
            "mode": "topic_change",
            "target_genre": "逆袭",
            "keep_locks": ["hook_rhythm", "reversal_cadence"],
            "reinvent_targets": ["world_and_era", "protagonist_and_cast"],
            "quantity": 1,
            "request": "移植为明代造船官坊冤案逆袭",
        },
    )
    assert r_deep.status_code == 200, r_deep.text
    prompt_deep = asked[-1]
    assert "一句话故事核" in prompt_deep  # story-and-character-craft.md
    assert "逆袭题材卡" in prompt_deep  # genre-cards/逆袭.md
    assert "sw-truby-anatomy" in prompt_deep
    assert "stage4-characters-settings.md" in prompt_deep
    assert "改编压缩" not in prompt_deep  # adaptation-craft.md MUST NOT load
    assert r_deep.json()["alternatives"][0]["blueprint"]["story_core"] == _sample_blueprint()["story_core"]

    # 2. Explicit faithful_ip / licensed_remake on unauthorized ref -> HTTP 403 remake_rights_required!
    r_deny = client.post(f"/api/v3/recipes/{rec_pub}/adapt", json={"mode": "licensed_remake", "quantity": 1})
    assert r_deny.status_code == 403 and r_deny.json()["detail"]["code"] == "remake_rights_required"
    r_deny2 = client.post(f"/api/v3/recipes/{rec_pub}/adapt", json={"mode": "faithful_ip", "quantity": 1})
    assert r_deny2.status_code == 403 and r_deny2.json()["detail"]["code"] == "remake_rights_required"

    # 3. Explicit licensed_remake on owned ref -> 200 and DOES load adaptation-craft.md + remake.md!
    asked.clear()
    r_remake = client.post(f"/api/v3/recipes/{rec_own}/adapt", json={"mode": "licensed_remake", "quantity": 1})
    assert r_remake.status_code == 200, r_remake.text
    assert "adaptation-craft.md" in asked[0] and "remake.md" in asked[0]


def test_3_eight_dim_originality_audit_and_hard_409_approve_gate(ctx, monkeypatch: pytest.MonkeyPatch):
    client, _, _ = ctx
    ref_unauth = client.post("/api/v3/references", json={"permission": "authorized_analysis_only", "source_asset_id_or_metadata": {"title": "对标样本", "text": "外卖员林强被陈霸泼咖啡后亮质检单反杀"}}).json()["reference_id"]
    ref_owned = client.post("/api/v3/references", json={"permission": "owned", "source_asset_id_or_metadata": {"title": "自有作品", "text": "自有剧本内容"}}).json()["reference_id"]

    monkeypatch.setattr(Director, "_ask", lambda self, prompt, *_, **__: json.dumps(_sample_study(), ensure_ascii=False))
    client.post(f"/api/v3/references/{ref_unauth}/study", json={})
    client.post(f"/api/v3/references/{ref_owned}/study", json={})

    rec_unauth = client.post("/api/v3/recipes", json={"reference_analysis_ids": [ref_unauth]}).json()["recipe_id"]
    rec_owned = client.post("/api/v3/recipes", json={"reference_analysis_ids": [ref_owned]}).json()["recipe_id"]
    rec_free = client.post("/api/v3/recipes", json={"reference_analysis_ids": []}).json()["recipe_id"]

    adapt_out = {"summary": "两版方案", "alternatives": [{"title": "版本A", "change": "换骨版", "idea": "明代船坞冤案沈砚铜尺翻盘。", "blueprint": _sample_blueprint()}]}
    monkeypatch.setattr(Director, "_ask", lambda self, prompt, *_, **__: json.dumps(adapt_out, ensure_ascii=False))
    adp_unauth = client.post(f"/api/v3/recipes/{rec_unauth}/adapt", json={"quantity": 1}).json()
    adp_owned = client.post(f"/api/v3/recipes/{rec_owned}/adapt", json={"quantity": 1}).json()
    adp_free = client.post(f"/api/v3/recipes/{rec_free}/adapt", json={"quantity": 1}).json()

    # Reference-free original & owned remake MUST pass /approve directly without 409!
    assert client.post(f"/api/v3/adaptations/{adp_free['adaptation_id']}/approve", json={"revision": 1}).status_code == 200
    assert client.post(f"/api/v3/adaptations/{adp_owned['adaptation_id']}/approve", json={"revision": 1}).status_code == 200

    # Unauthorized ref BEFORE /original -> 409 originality_check_required!
    aid = adp_unauth["adaptation_id"]
    r_req = client.post(f"/api/v3/adaptations/{aid}/approve", json={"revision": 1})
    assert r_req.status_code == 409 and r_req.json()["detail"]["code"] == "originality_check_required"
    assert r_req.json()["detail"]["variant_ids"] == ["v001"]

    # Run /original detecting shallow skin swap -> verifies prompt receives blueprint + study + anti-template-repair + sw-truby-anatomy
    orig_prompts: list[str] = []
    reskin_reply = {
        "versions": [
            {
                "version": "A",
                "skin_swap_detected": True,
                "skin_swap_evidence": "仅把外卖员改名厨师、咖啡换成汤，人物拓扑与转折链100%同构",
                "originality_verdict": "blocked_shallow_reskin",
                "structural_distance_score": 1,
                "rewrite_directives": ["重造主角核心软肋与硬阻力", "更换破局证据链而非当众亮单"],
                "findings": _make_8dim_findings({"人设名字与外皮换壳风险": ("太像了", "彻底重构世界观与人物双向筹码")}),
            }
        ]
    }
    monkeypatch.setattr(Director, "_ask", lambda self, prompt, *_, **__: orig_prompts.append(prompt) or json.dumps(reskin_reply, ensure_ascii=False))
    r_orig_bad = client.post(f"/api/v3/adaptations/{aid}/original", json={"alternatives": adp_unauth["alternatives"]})
    assert r_orig_bad.status_code == 200, r_orig_bad.text
    assert "anti-template-repair.md" in orig_prompts[0] and "sw-truby-anatomy" in orig_prompts[0] and "rubric-source-analysis" not in orig_prompts[0]
    assert "沈砚" in orig_prompts[0] and "blueprint" in orig_prompts[0]
    orig_obj = r_orig_bad.json()["alternatives"][0]["original"]
    assert orig_obj["skin_swap_detected"] is True
    assert orig_obj["originality_verdict"] == "blocked_shallow_reskin"
    assert len(orig_obj["checks"]) == 8 and len(orig_obj["findings"]) == 8

    # Approve MUST return 409 shallow_reskin_blocked with rewrite_directives (cannot be bypassed!)
    r_blk = client.post(f"/api/v3/adaptations/{aid}/approve", json={"revision": 1})
    assert r_blk.status_code == 409
    assert r_blk.json()["detail"]["code"] == "shallow_reskin_blocked"
    assert r_blk.json()["detail"]["variant_ids"] == ["v001"]
    assert len(r_blk.json()["detail"]["rewrite_directives"]) >= 2

    # Run /original with passing 8-dim audit -> approve MUST succeed 200!
    pass_reply = {
        "versions": [
            {
                "version": "A",
                "skin_swap_detected": False,
                "skin_swap_evidence": "",
                "originality_verdict": "pass",
                "structural_distance_score": 5,
                "rewrite_directives": [],
                "findings": _make_8dim_findings(),
            }
        ]
    }
    monkeypatch.setattr(Director, "_ask", lambda self, prompt, *_, **__: json.dumps(pass_reply, ensure_ascii=False))
    r_orig_ok = client.post(f"/api/v3/adaptations/{aid}/original", json={"alternatives": adp_unauth["alternatives"]})
    assert r_orig_ok.status_code == 200
    assert r_orig_ok.json()["alternatives"][0]["original"]["originality_verdict"] == "pass"
    r_ok = client.post(f"/api/v3/adaptations/{aid}/approve", json={"revision": 1})
    assert r_ok.status_code == 200 and r_ok.json()["approved_revision"] == 1


def test_4_public_link_403_preserved_and_public_study_prep_succeeds(ctx, monkeypatch: pytest.MonkeyPatch):
    client, Session, _ = ctx
    ref_id = client.post(
        "/api/v3/references",
        json={"permission": "public_reference_abstract_only", "source_asset_id_or_metadata": {"url": "https://example.com/viral/999", "title": "海外爆款短剧公开样本"}},
    ).json()["reference_id"]

    # 1. /analyze MUST STILL return HTTP 403 media_ingest_unauthorized (rights.py untouched!)
    r_ana = client.post(f"/api/v3/references/{ref_id}/analyze", json={})
    assert r_ana.status_code == 403 and r_ana.json()["detail"]["code"] == "media_ingest_unauthorized"

    # 2. /public-study-prep writes lawful public metadata summary without any media.ingest job!
    r_prep = client.post(
        f"/api/v3/references/{ref_id}/public-study-prep",
        json={
            "title": "海外短剧公开元数据样本",
            "summary": "公开梗概：前3秒展现继承人被赶出家族庄园，随后依靠旧契约逆袭翻盘。",
            "source_url": "https://example.com/viral/999",
            "tags": ["短剧", "逆袭"],
        },
    )
    assert r_prep.status_code == 200, r_prep.text
    pd = r_prep.json()
    assert pd["reference_id"] == ref_id and pd["status"] == "ready_for_study" and pd["source_kind"] == "public_metadata" and pd["video_md_chars"] > 30
    with Session() as db:
        assert db.scalar(select(JobModel).where(JobModel.kind == "media.ingest")) is None
        ref = db.get(ReferenceModel, ref_id)
        assert ref.analysis_data["meta"]["source_kind"] == "public_metadata"

    # 3. /study immediately succeeds 200 without 403 or 409!
    monkeypatch.setattr(Director, "_ask", lambda self, prompt, *_, **__: json.dumps(_sample_study(), ensure_ascii=False))
    r_study = client.post(f"/api/v3/references/{ref_id}/study", json={})
    assert r_study.status_code == 200 and r_study.json()["study"]["hook_3s"]["type"] == "羞辱反差钩"


def test_5_three_backend_disconnects_closed_anti_backflow_and_series_adapt_plan(ctx, monkeypatch: pytest.MonkeyPatch):
    client, Session, _ = ctx
    raw_secret_dialogue = "绝密原片台词：这杯咖啡你舔干净_DO_NOT_LEAK_DOWNSTREAM"
    with Session() as db:
        series = SeriesModel(title="明代官船冤案", genre="古装权谋", story_bible={"static_bible": {"world_rules": "明代漕运法度"}})
        db.add(series)
        db.flush()
        ep1 = production.create_project(db, "第1集 验船惊变", "沈砚在官船试水现场揭穿贪腐", series_id=series.id, episode_number=1)
        ref_unauth = ReferenceModel(
            project_id=ep1.id,
            permission="authorized_analysis_only",
            immutable_source_hash="a" * 64,
            video_md=f"# 原片逐镜记录\n00:01 主角喊出：{raw_secret_dialogue}",
            analysis_data={"title": "现代外卖对标片", "episode_number": 1, "study": _sample_study()},
        )
        ref_owned = ReferenceModel(
            project_id=ep1.id,
            permission="owned",
            immutable_source_hash="b" * 64,
            video_md="自有原片完整台词_OWNED_ALLOWED",
            analysis_data={"title": "自有参考", "study": _sample_study()},
        )
        db.add_all([ref_unauth, ref_owned])
        db.flush()
        rec = RecipeModel(
            project_id=ep1.id,
            analysis_revision_ids=[ref_unauth.id],
            traits=[{"source_reference_id": ref_unauth.id, "source_sha256": "a" * 64, "timebase": "second", "start_tick": 0, "end_tick": 25, "trait": "3秒公开压迫+第三方铁证翻盘", "transfer_rule": "abstract_only", "permission_receipt": "authorized_analysis_only"}],
            originality_constraints=["只学结构不搬外皮", "严禁出现咖啡泼脸桥段"],
            conflicts=["节奏冲突按明代戏韵调整"],
        )
        db.add(rec)
        db.commit()
        sid, ep1_id, ref_unauth_id, ref_owned_id, rec_id = series.id, ep1.id, ref_unauth.id, ref_owned.id, rec.id

    # Disconnect 3: prepare_episode_run forwards recipe_id/strategy/source/scope/reference_ids into proj.settings & run.inputs
    prep_res = series_activities.prepare_episode_run(
        sid,
        ep1_id,
        {"mode": "auto", "recipe_id": rec_id, "strategy": "topic_change", "source": "viral_recipe", "scope": "season_1", "reference_ids": [ref_unauth_id]},
        generation=1,
    )
    assert prep_res["skip"] is False
    with Session() as db:
        ep = db.get(ProjectModel, ep1_id)
        assert ep.settings["production_setup"]["recipe_id"] == rec_id
        assert ep.settings["production_setup"]["strategy"] == "topic_change"
        assert ep.settings["production_setup"]["source"] == "viral_recipe"
        assert ep.settings["production_setup"]["scope"] == "season_1"
        assert ref_unauth_id in ep.settings["reference_ids"]
        ep.settings = {**ep.settings, "adaptation_blueprint": _sample_blueprint()}
        db.commit()

    # Cross-episode adapt-plan endpoint (POST /api/v3/references/series/{series_id}/adapt-plan)
    plan_prompts: list[str] = []
    adapt_plan_reply = {
        "series_dna": {"core_hook_formula": "3秒当众压迫+权威验真反转", "escalation_pattern": "单坊→全府→朝廷", "pacing_profile": "每集双反转", "abstract_bones": ["公开验真"], "forbidden_skin": ["林强", "咖啡"]},
        "adapted_series_bible": {
            "world_premise": "明代江南官船造船体系与海禁贪腐暗流",
            "series_engine": {"core_loop": "查验劣材→官场反扑→破局升阶"},
            "core_characters": [{"name": "沈砚", "role": "流放匠人"}],
            "episode_cards": [{"episode_number": 1, "title": "验船惊变", "goal": "阻止劣质官船下水", "hook": "龙骨试水断裂", "conflict": "监造官倒打一耙", "turn": "亮出赤铜鲁班尺", "climax": "总督当场封船", "ending_hook": "密折指向京城大员", "handoff_state": "沈砚被钦点限期七日重造龙骨"}],
        },
    }
    monkeypatch.setattr(Director, "_ask", lambda self, prompt, *_, **__: plan_prompts.append(prompt) or json.dumps(adapt_plan_reply, ensure_ascii=False))
    r_plan = client.post(
        f"/api/v3/references/series/{sid}/adapt-plan",
        json={"target_genre": "古装权谋", "target_market": "CN", "episode_count": 3, "keep_locks": ["hook_rhythm"], "reinvent_targets": ["world_and_era"]},
    )
    assert r_plan.status_code == 200, r_plan.text
    assert "sw-series-engine-bible" in plan_prompts[0] and "sw-chinese-series-practice" in plan_prompts[0] and "古装权谋" in plan_prompts[0]
    assert raw_secret_dialogue not in plan_prompts[0]  # Desensitized DNA only!

    # Disconnect 1 & 2: director_dir writes adaptation_contract.json + desensitized reference.md + enriched series_bible.json, and injects into Director.prompt & Director.chief!
    with Session() as db:
        ep = db.get(ProjectModel, ep1_id)
        cwd = production.director_dir(ep)
        contract_file = cwd / "adaptation_contract.json"
        ref_md_file = cwd / "reference.md"
        bible_file = cwd / "series_bible.json"
        assert contract_file.is_file() and ref_md_file.is_file() and bible_file.is_file()

        contract = json.loads(contract_file.read_text(encoding="utf-8"))
        assert contract["recipe_id"] == rec_id and contract["anti_backflow_enforced"] is True
        assert contract["adaptation_blueprint"]["story_core"] == _sample_blueprint()["story_core"]
        assert contract["production_setup"]["strategy"] == "topic_change"
        assert len(contract["traits"]) == 1

        # CRITICAL ANTI-BACKFLOW: unauthorized reference raw video_md MUST NOT appear in reference.md!
        ref_md_text = ref_md_file.read_text(encoding="utf-8")
        assert raw_secret_dialogue not in ref_md_text
        assert "3秒公开压迫+第三方铁证翻盘" in ref_md_text

        # Disconnect 2: series_bible.json contains adapted_series_bible & episode_adaptation_card!
        sb = json.loads(bible_file.read_text(encoding="utf-8"))
        assert sb["adapted_series_bible"]["world_premise"].startswith("明代江南官船")
        assert sb["episode_adaptation_card"]["episode_number"] == 1 and sb["episode_adaptation_card"]["title"] == "验船惊变"

        # Director.prompt & Director.chief receive adaptation_contract.json!
        (cwd / "production.json").write_text(json.dumps({"id": "drama"}), encoding="utf-8")
        (cwd / "style.json").write_text(json.dumps({"id": production.director().styles()[0]["id"]}), encoding="utf-8")
        story_prompt = production.director().prompt("story", cwd)
        assert "改编契约与反回流约束" in story_prompt and rec_id in story_prompt
        assert raw_secret_dialogue not in story_prompt

        chief_prompts: list[str] = []
        monkeypatch.setattr(Director, "_ask", lambda self, prompt, *_, **__: chief_prompts.append(prompt) or json.dumps({"pass": True, "say": "符合契约无回流", "back_to": "", "change": ""}, ensure_ascii=False))
        production.director().chief("script", ["story"], [], cwd)
        assert "adaptation_contract" in chief_prompts[0] and "反回流红线" in chief_prompts[0]

        # Verify owned reference IS allowed full video_md in reference.md
        own_proj = production.create_project(db, "自有翻拍", "翻拍测试", settings={"reference_ids": [ref_owned_id]})
        own_cwd = production.director_dir(own_proj)
        assert "自有原片完整台词_OWNED_ALLOWED" in (own_cwd / "reference.md").read_text(encoding="utf-8")


def test_6_f09_feedback_score_writeback_to_recipe(ctx):
    client, Session, _ = ctx
    with Session() as db:
        proj = production.create_project(db, "F09分数回写", "测试")
        _, size, sha = storage_gc.configured_vault().store_bytes(b"FAKE-FINAL-BYTES")
        film = AssetModel(project_id=proj.id, sha256=sha, size=size, mime="video/mp4", original_name="ep1.mp4")
        rec = RecipeModel(project_id=proj.id, traits=[{"trait": "强钩子"}], provenance={"title": "待校准配方", "status": "draft", "market": "CN"})
        db.add_all([film, rec])
        db.flush()
        adapt = AdaptationModel(project_id=proj.id, recipe_id=rec.id, workflow_draft_id="wfd-f09-test", brief={"target_market": "CN"})
        plan = ProductionPlanModel(project_id=proj.id, workflow_draft_id="wfd-f09-test", variants=[{"variant_id": "v001", "change": "A"}])
        db.add_all([adapt, plan])
        db.flush()
        run = ProductionRunModel(project_id=proj.id, plan_id=plan.id, state="succeeded")
        db.add(run)
        db.commit()
        rec_id, run_id = rec.id, run.id

    csv_body = "\n".join([
        "platform,run_id,variant_id,views,likes,comments,shares,completion_rate",
        f"douyin,{run_id},v001,100000,8000,1000,1000,0.65",
        f"douyin,{run_id},v001,50000,5000,500,500,0.55",
    ])
    res = client.post("/api/v3/production/feedback/import", json={"format": "csv", "content": csv_body})
    assert res.status_code == 200, res.text
    body = res.json()
    assert rec_id in body["updated_recipes"]
    upd = body["updated_recipes"][rec_id]
    assert upd["metrics_summary"]["sample_count"] == 2
    assert upd["metrics_summary"]["total_views"] == 150000
    assert upd["metrics_summary"]["avg_completion_rate"] == 0.6
    assert upd["metrics_summary"]["avg_engagement_rate"] == 0.11
    assert 0 < upd["score"] <= 100

    with Session() as db:
        reloaded = db.get(RecipeModel, rec_id)
        assert reloaded.provenance["score"] == upd["score"]
        assert reloaded.provenance["metrics_summary"]["total_views"] == 150000

    listed = client.get("/api/v3/recipes", params={"q": "待校准"}).json()["items"][0]
    assert listed["score"] == upd["score"]
    assert listed["metrics_summary"]["sample_count"] == 2
