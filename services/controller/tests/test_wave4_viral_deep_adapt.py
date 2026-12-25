"""Wave4-Viral tests: Anti-Reskin Audit, 6-Axis Deep Adaptation + Self-Rewrite, Single-Scene Rewrite, Promote-to-Project & Element-Swap."""
from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

os.environ.setdefault("NARRALUME_TEST_MODE", "1")


@pytest.fixture()
def wave4_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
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


def _seed_ref_and_recipe(client: TestClient, source_dialogue: str) -> tuple[str, str, str]:
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import ReferenceModel

    proj = client.post("/api/v1/projects", json={"title": "爆款深度改编测试", "prompt": "反换皮重构测试"}).json()
    pid = proj["id"]
    ref = client.post(
        "/api/v3/references",
        json={"project_id": pid, "permission": "owned", "source_asset_id_or_metadata": {"title": "原爆款样片"}},
    ).json()
    rid = ref["reference_id"]
    with SessionLocal() as db:
        rm = db.get(ReferenceModel, rid)
        assert rm is not None
        rm.analysis_data = {
            "reference_id": rid,
            "revision": 1,
            "source_sha256": rm.immutable_source_hash,
            "timebase": "24/1",
            "origin_tick": 0,
            "end_tick": 240,
            "media_observed": True,
            "shots": [
                {"shot_id": "shot_001", "start_tick": 0, "end_tick": 80, "keyframe_asset_ids": [], "asr_lines": [{"text": source_dialogue}]},
                {"shot_id": "shot_002", "start_tick": 80, "end_tick": 160, "keyframe_asset_ids": []},
                {"shot_id": "shot_003", "start_tick": 160, "end_tick": 240, "keyframe_asset_ids": []},
            ],
            "evidence": [
                {
                    "field": "asr_dialogue",
                    "source_sha256": rm.immutable_source_hash,
                    "start_tick": 0,
                    "end_tick": 80,
                    "kind": "observed",
                    "text": source_dialogue,
                    "confidence": 0.98,
                    "method": "faster-whisper",
                    "engine_lock": "faster-whisper",
                    "asset_ids": [],
                    "documented_source": None,
                }
            ],
            "track_status": {"shots": "COMPLETE", "asr": "COMPLETE"},
        }
        db.commit()
    rec = client.post("/api/v3/recipes", json={"project_id": pid, "reference_analysis_ids": [rid]}).json()
    return pid, rid, rec["recipe_id"]


def test_wave4_1_detect_reskin_similarity_catches_cn_and_en_name_swaps_and_passes_genuine():
    from adapters.originality_audit import check_multimodal_originality, detect_reskin_similarity

    # 1. Empty inputs MUST return NOT_MEASURED (never fake pass)
    empty = detect_reskin_similarity([], [])
    assert empty["status"] == "NOT_MEASURED"
    assert empty["skeleton_similarity"] is None
    assert empty["reskin_risk"] == "unknown"

    empty_mm = check_multimodal_originality([], [])
    assert empty_mm["status"] == "INCOMPLETE_AUDIT"
    assert len(empty_mm["missing_required_dimensions"]) == 4
    assert empty_mm["dimensions"]["anti_reskin"]["status"] == "NOT_MEASURED"

    # 2. Chinese name/prop swap reskin MUST be caught as WARN_RESKIN_DETECTED & escalate check_multimodal_originality
    cn_src = ["林小雨在雨夜咖啡馆撞见未婚夫陈默把家传玉佩递给闺蜜苏晴，反手亮出录音笔揭穿阴谋"]
    cn_reskin = ["艾米丽在雨夜咖啡馆撞见未婚夫杰克把家传项链递给闺蜜露西，反手亮出手机录音揭穿阴谋"]
    cn_res = detect_reskin_similarity(cn_src, cn_reskin)
    assert cn_res["status"] == "WARN_RESKIN_DETECTED", cn_res
    assert cn_res["reskin_risk"] == "high"
    assert cn_res["skeleton_similarity"] is not None and cn_res["skeleton_similarity"] > 0.48
    assert cn_res["reason"]

    mm_reskin = check_multimodal_originality(cn_src, cn_reskin, source_beats=["hook"], adapted_beats=["hook_new"], required_dimensions=("text_tfidf", "plot_structure"))
    assert mm_reskin["dimensions"]["anti_reskin"]["status"] == "WARN_RESKIN_DETECTED"
    assert mm_reskin["status"] == "WARN_HIGH_OVERLAP"

    # 3. English name/prop swap reskin MUST also be caught as WARN_RESKIN_DETECTED
    en_src = ["Sarah walks into the rainy cafe and catches her fiance Mark handing the family jade pendant to Lucy, then reveals her voice recorder to expose the conspiracy."]
    en_reskin = ["Emily walks into the rainy cafe and catches her fiance Jack handing the family diamond necklace to Chloe, then reveals her phone recorder to expose the conspiracy."]
    en_res = detect_reskin_similarity(en_src, en_reskin)
    assert en_res["status"] == "WARN_RESKIN_DETECTED", en_res
    assert en_res["reskin_risk"] == "high"
    assert en_res["skeleton_similarity"] > 0.48

    # 4. Genuinely reconstructed story with complete 6-axis matrix MUST pass cleanly
    genuine_matrix = {
        "world_setting": {"borrowed_dna": "密闭雨夜空间的压迫张力", "new_design": "2089年低轨道深空维修站失重气闸舱"},
        "character_archetypes": {"borrowed_dna": "亲密关系下的信息不对等", "new_design": "失聪机械师陆野与隐瞒反应堆过载的主管周衡"},
        "core_conflict_and_motif": {"borrowed_dna": "当场反证揭露背叛的冲突结构", "new_design": "失重舱黑匣子脉冲芯片揭示伪造的氧气账本"},
        "twist_mechanism": {"borrowed_dna": "中段预期违背的局势反转节拍", "new_design": "启动电磁脉冲反锁逃生舱后揭晓真正的求救信号来自地球总部"},
    }
    cn_genuine = ["2089年低轨道维修站失重气闸舱内，失聪机械师核对氧气账本，引爆电磁脉冲封锁逃生通道反制伪造日志"]
    ok_cn = detect_reskin_similarity(cn_src, cn_genuine, reconstruction_matrix=genuine_matrix)
    assert ok_cn["status"] == "PASS", ok_cn
    assert ok_cn["reskin_risk"] == "low"
    assert ok_cn["matrix_audit"]["valid"] is True

    en_genuine = ["A deep-sea salvage diver decodes an encrypted sonar beacon inside a sunken freighter and floods the ballast chamber to trap the saboteur."]
    ok_en = detect_reskin_similarity(en_src, en_genuine, reconstruction_matrix=genuine_matrix)
    assert ok_en["status"] == "PASS", ok_en
    assert ok_en["reskin_risk"] == "low"


def test_wave4_2_deep_adapt_offline_skeleton_and_live_auto_rewrite_on_reskin(wave4_client: TestClient, monkeypatch: pytest.MonkeyPatch):
    src_line = "林小雨在雨夜咖啡馆撞见未婚夫陈默把家传玉佩递给闺蜜苏晴，反手亮出录音笔揭穿阴谋"
    _, _, rec_id = _seed_ref_and_recipe(wave4_client, src_line)

    # Part A: Offline honest skeleton preserves user brief across world_bible, 6-axis reconstruction_matrix, characters & rich scenes (ZERO fabricated dialogue)
    off_resp = wave4_client.post(
        f"/api/v3/recipes/{rec_id}/adapt",
        json={
            "target_market": "CN",
            "language": "zh-CN",
            "seconds": 36.0,
            "mode": "deep_rewrite",
            "user_story_brief": "深海打捞员在沉船货舱发现被篡改的声呐黑匣子，反手启动压载舱封锁困住内鬼",
            "new_theme_or_product": "深海加密声呐黑匣子",
            "new_world_setting": "马里亚纳海沟 4000 米深海作业潜艇舱室",
            "new_characters_hint": "潜航员沈岸、领航长韩锋",
        },
    )
    assert off_resp.status_code == 200, off_resp.text
    off = off_resp.json()
    assert off["adaptation_status"] == "NEEDS_AI_HANDOFF_SKELETON"
    assert off["handoff_envelope"]["schema"] == "handoff_envelope.v1"
    assert "马里亚纳海沟" in off["world_bible"]["setting"]
    assert "声呐黑匣子" in off["world_bible"]["core_motif"]
    for axis in ("world_setting", "character_archetypes", "core_conflict_and_motif", "twist_mechanism", "cultural_transcreation", "visual_audio_grammar"):
        assert axis in off["reconstruction_matrix"]
        assert off["reconstruction_matrix"][axis]["new_design"]
    assert any(c["name"] == "潜航员沈岸" for c in off["characters"])
    assert len(off["script"]["scenes"]) == 3
    for sc in off["script"]["scenes"]:
        assert sc["visual_prompt"] and sc["camera_shot_size"] and sc["original_mechanism_borrowed"] and sc["new_story_beat"]
        assert sc["dialogue"] == [] and sc["needs_localization_handoff"] is True
    assert "anti_reskin_audit" in off

    # Part B: Mocked live AI where Pass 1 returns a name-swapped reskin -> automatic 2nd-pass deep rewrite triggers & passes!
    import adapters.agent_registry as ar

    calls = {"adapt": 0, "audit": 0}

    def _fake_brain(sys_p: str, user_p: str, **kwargs: Any) -> dict[str, Any]:
        role = kwargs.get("task_role")
        if role == "adaptation":
            calls["adapt"] += 1
            if calls["adapt"] == 1:
                # Pass 1: blatant name-swap reskin!
                return {
                    "ok": True,
                    "route_source": "litellm:mock_pass1",
                    "data": {
                        "title": "雨夜咖啡馆的真相",
                        "logline": "艾米丽在雨夜咖啡馆撞见未婚夫杰克把家传项链递给闺蜜露西，反手亮出手机录音揭穿阴谋",
                        "world_bible": {"setting": "雨夜咖啡馆", "tone_and_visual_style": "冷暗雨夜", "core_motif": "家传项链"},
                        "reconstruction_matrix": {
                            "world_setting": {"borrowed_dna": "雨夜咖啡馆", "new_design": "雨夜咖啡馆"},
                            "character_archetypes": {"borrowed_dna": "未婚夫与闺蜜", "new_design": "艾米丽与杰克"},
                            "core_conflict_and_motif": {"borrowed_dna": "玉佩与录音笔", "new_design": "项链与手机录音"},
                            "twist_mechanism": {"borrowed_dna": "亮出录音", "new_design": "亮出手机录音"},
                            "cultural_transcreation": {"borrowed_dna": "都市冲突", "new_design": "都市冲突"},
                            "visual_audio_grammar": {"borrowed_dna": "推镜特写", "new_design": "推镜特写"},
                        },
                        "characters": [{"name": "艾米丽", "role": "lead", "identity_and_flaw": "女主", "appearance": "长发", "costume": "风衣", "voice_style": "清冷"}],
                        "cultural_notes": ["初稿换皮测试"],
                        "cta": "关注下集",
                        "scenes": [
                            {
                                "scene_id": "sc-01",
                                "title": "咖啡馆撞破",
                                "beat_role": "golden_3s_hook",
                                "original_mechanism_borrowed": "前3秒抓手",
                                "new_story_beat": "艾米丽在雨夜咖啡馆撞见未婚夫杰克把家传项链递给闺蜜露西，反手亮出手机录音揭穿阴谋",
                                "purpose": "开场撞破背叛",
                                "characters": ["艾米丽", "杰克"],
                                "dialogue": ["艾米丽：杰克，你把家传项链递给露西的时候，忘了关掉我的手机录音吧？"],
                                "subtext": "早有防备",
                                "visual_prompt": "Rainy cafe confrontation over necklace",
                                "camera_shot_size": "closeup",
                                "camera_movement": "push_in",
                                "lighting_mood": "冷蓝霓虹",
                                "audio_sfx_cue": "雨滴敲窗",
                                "causal_link": "揭穿阴谋",
                                "language": "zh-CN",
                                "estimated_seconds": 12.0,
                            }
                        ],
                        "alternatives": [{"variant": "A", "hook": "A"}, {"variant": "B", "hook": "B"}, {"variant": "C", "hook": "C"}],
                    },
                }
            # Pass 2: verify rewrite directive was delivered and return a genuinely reconstructed sci-fi deep-sea story!
            assert "强制二次深度重构指令" in user_p
            return {
                "ok": True,
                "route_source": "litellm:mock_pass2",
                "data": {
                    "title": "深海盲区4000米",
                    "logline": "深海潜航员沈岸在失压舱查出被篡改的声呐航迹，反锁压载水闸逼出幕后操纵者",
                    "world_bible": {"setting": "马里亚纳海沟4000米深海作业潜艇舱室", "tone_and_visual_style": "青绿仪表盘冷光与幽暗深水高压美学", "core_motif": "深海加密声呐黑匣子"},
                    "reconstruction_matrix": {
                        "world_setting": {"borrowed_dna": "密闭空间强压迫感", "new_design": "马里亚纳海沟4000米深海作业潜艇舱室"},
                        "character_archetypes": {"borrowed_dna": "高压博弈双人对抗", "new_design": "听觉敏锐的深海潜航员沈岸与伪造航迹的领航长韩锋"},
                        "core_conflict_and_motif": {"borrowed_dna": "当场反证的爆发冲突", "new_design": "声呐黑匣子脉冲频谱拆穿人为制造的沉船事故"},
                        "twist_mechanism": {"borrowed_dna": "中段局势逆转节拍", "new_design": "封锁压载舱后发现真正求救信号来自早已沉没的三号考察舰"},
                        "cultural_transcreation": {"borrowed_dna": "高密度悬疑爽感", "new_design": "硬核工业科幻与中文短剧极速反转节奏结合"},
                        "visual_audio_grammar": {"borrowed_dna": "三秒特写钩子与急停声效", "new_design": "仪表盘特写急推接声呐回波骤停"},
                    },
                    "characters": [
                        {"name": "沈岸", "role": "lead", "identity_and_flaw": "深海潜航员，因旧事故对同伴极度戒备", "appearance": "短发干练，眼角有疤", "costume": "橘黑深潜连体防护服", "voice_style": "沉稳低磁"},
                        {"name": "韩锋", "role": "antagonist", "identity_and_flaw": "领航长，为掩盖私吞遗物不惜封锁航线", "appearance": "金丝眼镜，神色冷峻", "costume": "深灰指挥制服", "voice_style": "理性冷静"},
                    ],
                    "cultural_notes": ["全面脱胎换骨重建深海硬核悬疑舞台"],
                    "cta": "三号舰的舱门究竟谁在敲击？点击追更第2集",
                    "scenes": [
                        {
                            "scene_id": "sc-01",
                            "title": "声呐异常回波",
                            "beat_role": "golden_3s_hook",
                            "original_mechanism_borrowed": "前3秒高密度危机冷开场",
                            "new_story_beat": "潜艇舱压警报拉响，沈岸盯着声呐黑匣子上一段多出三秒的异常回波",
                            "purpose": "建立深海危机与核心悬念道具",
                            "characters": ["沈岸"],
                            "dialogue": ["沈岸：四千米水下不该有规整的摩斯敲击声，除非有人改过航迹。"],
                            "subtext": "他已经锁定了艇内有人说谎",
                            "visual_prompt": "Extreme close-up of sonar oscilloscope glowing teal inside dark 4000m deep-sea submarine cabin, Shen An in orange-black dive suit, condensation on steel hull",
                            "camera_shot_size": "closeup",
                            "camera_movement": "push_in",
                            "lighting_mood": "仪表盘青绿冷光与红灯警报交替",
                            "audio_sfx_cue": "深海金属形变吱呀声伴随声呐滴答",
                            "causal_link": "异常波形直指领航长权限日志",
                            "language": "zh-CN",
                            "estimated_seconds": 12.0,
                        },
                        {
                            "scene_id": "sc-02",
                            "title": "压载舱反锁对峙",
                            "beat_role": "plot_reversal",
                            "original_mechanism_borrowed": "中段预期违背反制节拍",
                            "new_story_beat": "韩锋试图销毁存储模块，沈岸抢先落闸反锁压载通道并投屏原始声呐曲线",
                            "purpose": "身份与局势瞬间逆转",
                            "characters": ["沈岸", "韩锋"],
                            "dialogue": ["韩锋：你疯了？锁死压载舱我们谁都上不去！", "沈岸：上不去之前，先把三号舰的黑匣子放完。"],
                            "subtext": "以同归于尽逼出幕后真相",
                            "visual_prompt": "Over-the-shoulder tension confrontation in narrow submarine corridor, Shen An pulling heavy hydraulic bulkhead lever as Han Feng freezes under red strobe lights",
                            "camera_shot_size": "over_shoulder",
                            "camera_movement": "tracking",
                            "lighting_mood": "高压红色警戒频闪与金属反光",
                            "audio_sfx_cue": "液压水密门轰鸣锁死后全场静音",
                            "causal_link": "黑匣子播放出意想不到的真实求救声",
                            "language": "zh-CN",
                            "estimated_seconds": 12.0,
                        },
                        {
                            "scene_id": "sc-03",
                            "title": "舱外敲击留白",
                            "beat_role": "climax_cta",
                            "original_mechanism_borrowed": "结尾二次反转强留白钩子",
                            "new_story_beat": "黑匣子刚播到一半，潜艇舷窗外竟响起清晰的三声人类敲击",
                            "purpose": "推高世界观悬念驱动追更",
                            "characters": ["沈岸", "韩锋"],
                            "dialogue": ["沈岸：不对……这声音不是录音，是在窗外。"],
                            "subtext": "真正的危机远超两人预料",
                            "visual_prompt": "Slow orbital shot toward thick circular submarine porthole looking into pitch-black abyssal water as faint diving headlamp flickers outside",
                            "camera_shot_size": "medium",
                            "camera_movement": "orbit",
                            "lighting_mood": "深渊漆黑与舷窗外一束微弱白光",
                            "audio_sfx_cue": "沉闷而清晰的三声钢壳敲击回响",
                            "causal_link": "引爆下一集深海救援与真相揭晓",
                            "language": "zh-CN",
                            "estimated_seconds": 12.0,
                        },
                    ],
                    "alternatives": [
                        {"variant": "A", "hook": "水密门突然自动落锁的极端高压冷开场"},
                        {"variant": "B", "hook": "沈岸直接将损坏的黑匣子拍在领航台上的强对白开场"},
                        {"variant": "C", "hook": "倒叙舷窗外闪过潜水灯光再切回三分钟前的悬念开场"},
                    ],
                },
            }
        if role == "originality_compliance_auditor":
            calls["audit"] += 1
            if calls["audit"] == 1:
                return {
                    "ok": True,
                    "route_source": "litellm:mock_auditor1",
                    "data": {
                        "verdict": "BLOCKED_SIMILARITY",
                        "reskin_risk": "high",
                        "semantic_similarity_score": 0.91,
                        "reskin_evidence": ["把咖啡馆/玉佩/录音笔直接换名成咖啡馆/项链/手机录音，属典型换名洗稿"],
                        "deep_rewrite_directives": ["彻底更换为马里亚纳海沟深海潜艇舞台与声呐黑匣子反转"],
                        "risks": ["高危换名洗稿"],
                        "rewrite_suggestions": ["重建全新世界观与因果事件"],
                        "disclaimer": "工程预警",
                    },
                }
            return {
                "ok": True,
                "route_source": "litellm:mock_auditor2",
                "data": {
                    "verdict": "PASS",
                    "reskin_risk": "low",
                    "semantic_similarity_score": 0.09,
                    "reskin_evidence": [],
                    "deep_rewrite_directives": [],
                    "risks": [],
                    "rewrite_suggestions": [],
                    "disclaimer": "工程预警",
                },
            }
        return {"ok": False, "route_source": "unexpected"}

    monkeypatch.setattr(ar, "invoke_cognition_json", _fake_brain)
    live_resp = wave4_client.post(
        f"/api/v3/recipes/{rec_id}/adapt",
        json={
            "target_market": "CN",
            "language": "zh-CN",
            "seconds": 36.0,
            "mode": "deep_rewrite",
            "user_story_brief": "深海潜航员发现被篡改的声呐黑匣子",
            "new_theme_or_product": "深海加密声呐黑匣子",
            "new_world_setting": "马里亚纳海沟4000米深海作业潜艇",
            "auto_rewrite_on_reskin": True,
        },
    )
    assert live_resp.status_code == 200, live_resp.text
    live = live_resp.json()
    assert calls["adapt"] == 2, f"Expected 2 adaptation passes (reskin -> auto rewrite), got {calls}"
    assert calls["audit"] == 2
    assert live["auto_rewritten"] is True
    assert live["title"] == "深海盲区4000米"
    assert live["originality_similarity"]["status"] == "PASS"
    assert live["anti_reskin_audit"]["reskin_risk"] == "low"
    assert live["anti_reskin_audit"]["first_pass_reskin_audit"]["reskin_risk"] == "high"
    assert live["QA_state"] == "ORIGINALITY_VERIFIED_PENDING_HUMAN"


def test_wave4_3_rewrite_single_scene_increments_revision_and_reaudits(wave4_client: TestClient, monkeypatch: pytest.MonkeyPatch):
    src_line = "林小雨在雨夜咖啡馆撞见未婚夫陈默把家传玉佩递给闺蜜苏晴，反手亮出录音笔揭穿阴谋"
    _, _, rec_id = _seed_ref_and_recipe(wave4_client, src_line)
    adp = wave4_client.post(
        f"/api/v3/recipes/{rec_id}/adapt",
        json={"target_market": "CN", "language": "zh-CN", "seconds": 30.0, "user_story_brief": "古城修复师发现壁画暗格"},
    ).json()
    aid = adp["adaptation_id"]

    # Offline single-scene rewrite preserves instruction without crashing or fabricating fake dialogue
    rw_off = wave4_client.post(
        f"/api/v3/adaptations/{aid}/rewrite-scene",
        json={"scene_index": 1, "instruction": "加强壁画荧光颜料显影的视觉奇观与人物无声对峙", "preserve_beat_role": True},
    )
    assert rw_off.status_code == 200, rw_off.text
    d_off = rw_off.json()
    assert d_off["revision"] == 2
    assert d_off["needs_ai_polish"] is True
    assert "壁画荧光颜料显影" in d_off["scene"]["new_story_beat"]
    assert "壁画荧光颜料显影" in d_off["scene"]["visual_prompt"]
    assert d_off["scene"]["dialogue"] == []
    assert "anti_reskin" in d_off["originality_similarity"]["dimensions"]

    # Mocked live single-scene rewrite updates dialogue/visual/camera & increments revision again
    import adapters.agent_registry as ar

    def _fake_rw(sys_p: str, user_p: str, **kwargs: Any) -> dict[str, Any]:
        return {
            "ok": True,
            "route_source": "litellm:mock_rw",
            "data": {
                "title": "紫外光下的夹层密信",
                "beat_role": "climax_cta",
                "new_story_beat": "紫外灯扫过唐代供养人壁画，颜料层下浮现出用朱砂写就的失踪工匠遗言",
                "purpose": "以文物显影完成反转升级",
                "characters": ["修复师顾青"],
                "dialogue": ["顾青：这层矿物蓝是三年前补绘的——有人想把真正的名字永远封在墙里。"],
                "subtext": "她已识破馆长隐瞒的调包案",
                "visual_prompt": "Macro tracking shot under UV lamp sweeping across ancient Tang mural, hidden cinnabar calligraphy glowing beneath flaking azurite pigment",
                "camera_shot_size": "closeup",
                "camera_movement": "tracking",
                "lighting_mood": "暗室紫外荧光与壁画微尘",
                "audio_sfx_cue": "紫外灯管嗡鸣渐强接毛刷停顿",
                "causal_link": "朱砂遗言指向展柜里的赝品铜镜",
                "estimated_seconds": 10.0,
            },
        }

    monkeypatch.setattr(ar, "invoke_cognition_json", _fake_rw)
    rw_live = wave4_client.post(
        f"/api/v3/adaptations/{aid}/rewrite-scene",
        json={"scene_index": 1, "instruction": "改为紫外灯照出壁画暗层朱砂遗言", "preserve_beat_role": True},
    )
    assert rw_live.status_code == 200, rw_live.text
    d_live = rw_live.json()
    assert d_live["revision"] == 3
    assert d_live["needs_ai_polish"] is False
    assert d_live["scene"]["beat_role"] == "plot_reversal"  # preserved original beat_role!
    assert "紫外灯" in d_live["scene"]["new_story_beat"]
    assert d_live["scene"]["dialogue"] and "矿物蓝" in d_live["scene"]["dialogue"][0]
    assert d_live["originality_similarity"]["status"] == "PASS"


def test_wave4_4_promote_adaptation_to_project_creates_project_bible_shots_and_timeline(wave4_client: TestClient):
    from sqlalchemy import select
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import CharacterBibleModel, ProjectModel, RevisionModel, ShotModel

    _, _, rec_id = _seed_ref_and_recipe(wave4_client, "原片测试参考对白")
    adp = wave4_client.post(
        f"/api/v3/recipes/{rec_id}/adapt",
        json={
            "target_market": "CN",
            "language": "zh-CN",
            "aspect": "9:16",
            "seconds": 36.0,
            "user_story_brief": "非遗打铁花传人在废弃钢厂重启百米铁花秀对抗地产拆除",
            "new_theme_or_product": "非遗千度铁花非遗技艺",
            "new_world_setting": "冬夜废弃高炉钢铁老厂区",
            "new_characters_hint": "铁花传人许烈、开发总监赵明远",
        },
    ).json()
    aid = adp["adaptation_id"]

    prom = wave4_client.post(f"/api/v3/adaptations/{aid}/promote-project", json={"target_mode": "guided", "title": "千度铁花·原创短剧"})
    assert prom.status_code == 200, prom.text
    pj = prom.json()
    assert pj["title"] == "千度铁花·原创短剧"
    assert pj["active_mode"] == "guided"
    assert pj["route"] == f"/projects/{pj['project_id']}/guided"
    assert pj["characters_created"] >= 2
    assert pj["shots_created"] == 3

    with SessionLocal() as db:
        proj = db.get(ProjectModel, pj["project_id"])
        assert proj is not None
        assert proj.active_mode == "guided"
        assert proj.settings["aspect"] == "9:16"
        assert proj.settings["source_adaptation_id"] == aid
        assert proj.script_data["source_adaptation_id"] == aid
        assert "reconstruction_matrix" in proj.script_data and "world_bible" in proj.script_data
        chars = db.scalars(select(CharacterBibleModel).where(CharacterBibleModel.project_id == proj.id)).all()
        assert len(chars) == pj["characters_created"]
        assert any("许烈" in c.name for c in chars)
        shots = db.scalars(select(ShotModel).where(ShotModel.project_id == proj.id).order_by(ShotModel.order_index)).all()
        assert len(shots) == 3
        assert all(s.prompt and s.duration_frames >= 48 and s.camera.get("shot_size") for s in shots)
        assert all(s.sound_cues for s in shots)
        v1 = next(t for t in proj.timeline_data["tracks"] if t["id"] == "V1")
        assert len(v1["clips"]) == 3
        revs = db.scalars(select(RevisionModel).where(RevisionModel.project_id == proj.id, RevisionModel.command == "viral.promote_adaptation")).all()
        assert len(revs) == 1


def test_wave4_5_element_swap_remake_enforces_permission_consent_and_queues_video_retake(wave4_client: TestClient):
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import JobModel

    proj = wave4_client.post("/api/v1/projects", json={"title": "补11元素替换测试", "prompt": "元素替换"}).json()
    pid = proj["id"]

    # 1. public_reference MUST be blocked with HTTP 403
    pub_ref = wave4_client.post(
        "/api/v3/references",
        json={"project_id": pid, "permission": "public_reference", "source_asset_id_or_metadata": {"title": "公开参考"}},
    ).json()
    r_pub = wave4_client.post(
        f"/api/v3/references/{pub_ref['reference_id']}/element-swap",
        json={"swap_target": "character", "prompt": "替换为签约数字人主角", "portrait_brand_authorized": True, "consent_holder": "签约主体A"},
    )
    assert r_pub.status_code == 403, r_pub.text

    # 2. owned reference WITHOUT portrait_brand_authorized=True or WITHOUT consent_holder MUST be blocked with HTTP 422 CONSENT_REQUIRED
    own_ref = wave4_client.post(
        "/api/v3/references",
        json={"project_id": pid, "permission": "owned", "source_asset_id_or_metadata": {"title": "自有实拍底片"}},
    ).json()
    own_rid = own_ref["reference_id"]

    r_noconsent1 = wave4_client.post(
        f"/api/v3/references/{own_rid}/element-swap",
        json={"swap_target": "character", "prompt": "替换为品牌代言人", "portrait_brand_authorized": False, "consent_holder": "品牌方"},
    )
    assert r_noconsent1.status_code == 422
    assert r_noconsent1.json()["detail"]["code"] == "CONSENT_REQUIRED"

    r_noconsent2 = wave4_client.post(
        f"/api/v3/references/{own_rid}/element-swap",
        json={"swap_target": "product", "prompt": "替换手中瓶装饮品", "portrait_brand_authorized": True, "consent_holder": "   "},
    )
    assert r_noconsent2.status_code == 422
    assert r_noconsent2.json()["detail"]["code"] == "CONSENT_REQUIRED"

    # 3. Register online qualified video (50xx) worker (model_lock="default") -> owned + valid consent MUST queue and lease real video.retake job
    wave4_client.post(
        "/api/v1/workers/register",
        json={"worker_id": "w-5080-swap", "hardware": {"pool": "video", "gpu_uuid": "GPU-5080-SWAP", "gpu_name": "RTX 5080 16GB", "vram_bytes": 16 * 1024**3}},
    ).raise_for_status()
    from narralume_controller.models import QualificationModel

    with SessionLocal() as db:
        db.add(QualificationModel(device_uuid="GPU-5080-SWAP", pool="video", task_type="video.retake", workflow_sha="default", model_lock="default", evidence_hash="ev-5080-swap", enabled=True))
        db.commit()

    r_ok = wave4_client.post(
        f"/api/v3/references/{own_rid}/element-swap",
        json={
            "swap_target": "character",
            "target_asset_id": "asset-brand-actor-01",
            "prompt": "保留运镜与光影，将前景人物替换为授权主角形象",
            "portrait_brand_authorized": True,
            "consent_holder": "叙光自有签约艺人授权书 #2026-09",
        },
    )
    assert r_ok.status_code == 200, r_ok.text
    body = r_ok.json()
    assert body["kind"] == "video.retake"
    assert body["state"] == "queued"
    assert body["pool"] == "video"
    assert body["workflow_file"] == "video_wan_animate2_distilled.json"
    assert body["consent_recorded"] is True
    assert body["params"]["operation"] == "element_swap"
    assert body["params"]["portrait_brand_authorized"] is True
    assert body["params"]["consent_holder"] == "叙光自有签约艺人授权书 #2026-09"

    # R7-BLOCK-4a: Frontend workflow_variant="wan21_scail2" MUST select SCAIL-2 official workflow
    r_scail = wave4_client.post(
        f"/api/v3/references/{own_rid}/element-swap",
        json={
            "swap_target": "product",
            "target_asset_id": "asset-brand-bottle-01",
            "prompt": "替换桌上的瓶装饮品",
            "portrait_brand_authorized": True,
            "consent_holder": "品牌方正式授权书 #2026-10",
            "workflow_variant": "wan21_scail2",
        },
    )
    assert r_scail.status_code == 200, r_scail.text
    scail_body = r_scail.json()
    assert scail_body["workflow_file"] == "video_wan21_scail2_character_replacement_int8.json"
    assert scail_body["consent_recorded"] is True

    # R7-BLOCK-1: Real RTX 5080 worker lease MUST admit element_swap video.retake jobs (no .json model_lock deadlock!)
    r_lease = wave4_client.post("/api/v1/workers/w-5080-swap/lease", json={})
    assert r_lease.status_code == 200, r_lease.text
    assert r_lease.json().get("job_id") in {body["job_id"], scail_body["job_id"]}

    with SessionLocal() as db:
        job = db.get(JobModel, body["job_id"])
        assert job is not None
        assert job.kind == "video.retake"
        assert job.model_ids == ["default"]
        assert job.params["operation"] == "element_swap"
        assert job.params["workflow_file"] == "video_wan_animate2_distilled.json"
        assert job.params["reference_id"] == own_rid

    # 4. Revoking authorization MUST block subsequent element-swap with HTTP 403
    wave4_client.post(f"/api/v3/references/{own_rid}/revoke-authorization", json={"reason": "撤回授权"}).raise_for_status()
    r_rev = wave4_client.post(
        f"/api/v3/references/{own_rid}/element-swap",
        json={"swap_target": "character", "prompt": "再次尝试", "portrait_brand_authorized": True, "consent_holder": "授权主体"},
    )
    assert r_rev.status_code == 403, r_rev.text


def test_real_walkthrough_vs_character_hint_splits_into_two_characters():
    """Regression: `A vs B` in new_characters_hint MUST split into 2 distinct characters (lead & antagonist)."""
    from adapters.viral_deep_adapt import _offline_skeleton

    sk = _offline_skeleton(
        {
            "target_market": "CN",
            "target_language": "zh-CN",
            "new_theme_or_product": "悬疑非遗微短剧",
            "new_characters_hint": "盲人调香师陆沉 vs 表面温润的拍卖行鉴定师顾清",
        },
        [],
        ["world_setting"],
    )
    assert len(sk["characters"]) == 2
    assert sk["characters"][0]["role"] == "lead" and "陆沉" in sk["characters"][0]["name"]
    assert sk["characters"][1]["role"] == "antagonist" and "顾清" in sk["characters"][1]["name"]
    assert sk["characters"][0]["name"] != sk["characters"][1]["name"]

