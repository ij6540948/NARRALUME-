"""Commercial-grade deep viral adaptation, anti-reskin self-rewrite, single-scene rewrite & project promotion."""
from __future__ import annotations

import json, re
from datetime import datetime, timezone
from typing import Any

from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from adapters.agent_registry import run_specialist_agent
from adapters.originality_audit import check_multimodal_originality
from adapters.run_progression import sync_shots_to_timeline
from adapters.script_storyboard import build_shot_sound_cues
from adapters.studio_config import load_studio_settings
from narralume_controller import config as ctrl_config
from narralume_controller.helpers import record_revision
from narralume_controller.models import AdaptationModel, CharacterBibleModel, ProjectModel, RecipeModel, ReferenceModel, ShotModel
from narralume_controller.paths import find_config_dir

_DEFAULT_AXES = ("world_setting", "character_archetypes", "core_conflict_and_motif", "twist_mechanism", "cultural_transcreation", "visual_audio_grammar")
_MKT = {"US": "北美", "EU": "欧洲", "JP": "日本", "KR": "韩国", "SEA": "东南亚", "CN": "中文"}
_MOD = {"structure": "结构借鉴", "topic_change": "题材替换", "deep_rewrite": "深度重构", "localize": "跨文化改编", "multi_reference": "多参考融合", "creative_upgrade": "创意升级"}
_ADAPT_RULES = (
    '严格遵循 cross_market_adaptation.v2 输出合法 JSON，严禁改名换道具洗稿：'
    '{"title":"全新片名","logline":"新主角+新困境+新反转","world_bible":{"setting":"...","tone_and_visual_style":"...","core_motif":"..."},'
    '"reconstruction_matrix":{"world_setting":{"borrowed_dna":"...","new_design":"..."},"character_archetypes":{"borrowed_dna":"...","new_design":"..."},'
    '"core_conflict_and_motif":{"borrowed_dna":"...","new_design":"..."},"twist_mechanism":{"borrowed_dna":"...","new_design":"..."},'
    '"cultural_transcreation":{"borrowed_dna":"...","new_design":"..."},"visual_audio_grammar":{"borrowed_dna":"...","new_design":"..."}},'
    '"characters":[{"name":"...","role":"lead|antagonist|supporting","identity_and_flaw":"...","appearance":"...","costume":"...","voice_style":"..."}],'
    '"cultural_notes":["..."],"cta":"...","scenes":[{"scene_id":"sc-01","title":"...","beat_role":"golden_3s_hook|setup|escalation|plot_reversal|climax_cta",'
    '"original_mechanism_borrowed":"...","new_story_beat":"...","purpose":"...","characters":["..."],"dialogue":["角色：台词"],"subtext":"...","narration":null,'
    '"visual_prompt":"...","camera_shot_size":"closeup|medium|wide|over_shoulder","camera_movement":"push_in|tracking|static|orbit|pan_left|overhead",'
    '"lighting_mood":"...","audio_sfx_cue":"...","causal_link":"...","language":"...","estimated_seconds":4.0}],'
    '"alternatives":[{"variant":"A","hook":"..."},{"variant":"B","hook":"..."},{"variant":"C","hook":"..."}]}'
)
_AUD_RULES = '严格输出 JSON：{"verdict":"PASS|WARN_REVIEW|BLOCKED_SIMILARITY|BLOCKED_POLICY","reskin_risk":"low|medium|high","semantic_similarity_score":0.18,"reskin_evidence":["..."],"deep_rewrite_directives":["..."],"risks":["..."],"rewrite_suggestions":["..."],"disclaimer":"工程级原创与反洗稿预警，非正式法律保证"}'


def load_element_swap_config() -> dict[str, Any]:
    """Read editable `comfy_reinforce_workflows.element_swap` from `config/smart_editing_presets.json` (+ user override)."""
    merged, bdir = {}, find_config_dir()
    for fp in (bdir / "smart_editing_presets.json" if bdir else None, ctrl_config.settings.resolved_data_dir() / "config" / "smart_editing_presets.json"):
        if fp and fp.is_file():
            try:
                es = (json.loads(fp.read_text(encoding="utf-8")).get("comfy_reinforce_workflows") or {}).get("element_swap")
                if isinstance(es, dict):
                    merged.update(es)
            except Exception:
                continue
    return merged


def _constraint_directives(raw: list[Any] | None) -> dict[str, Any]:
    rc = [str(c).strip() for c in (raw or []) if str(c).strip()]
    cj = " ".join(rc).lower()
    return {"lipsync_required": any(k in cj for k in ("口型", "lipsync")), "bilingual_subtitles": any(k in cj for k in ("双语", "bilingual", "硬字幕")), "cultural_localization": any(k in cj for k in ("文化", "本土", "本地化", "localize")), "raw_constraints": rc}


def _collect_ref_evidence(db: Session, rec: RecipeModel | None) -> tuple[list[str], list[str], dict[str, Any] | None]:
    texts, dhashes, audio = [], [], None
    for rid in ((rec.analysis_revision_ids or []) if rec else []):
        r = db.get(ReferenceModel, rid)
        if not r or not isinstance(r.analysis_data, dict):
            continue
        texts.extend(str(e.get("text", "")) for e in (r.analysis_data.get("evidence") or []) if isinstance(e, dict) and e.get("kind") != "unknown")
        for sh in (r.analysis_data.get("shots") or []):
            if isinstance(sh, dict):
                texts.extend(str(ln.get("text") if isinstance(ln, dict) else ln) for ln in [*(sh.get("asr_lines") or []), *(sh.get("ocr_lines") or [])] if ln)
        dhashes.extend(r.analysis_data.get("keyframe_dhashes") or [])
        audio = audio or r.analysis_data.get("audio_features")
    return texts, dhashes, audio


def _norm_scene(raw: dict[str, Any], idx: int, lang: str, fb_s: float) -> dict[str, Any]:
    beats = ("golden_3s_hook", "plot_reversal", "climax_cta")
    br = str(raw.get("beat_role") or beats[min(idx, len(beats) - 1)])
    purp = str(raw.get("purpose") or raw.get("new_story_beat") or f"第{idx + 1}场戏剧推进").strip()
    return {
        "scene_id": str(raw.get("scene_id") or f"sc-{idx + 1:02d}"), "title": str(raw.get("title") or purp[:24]), "beat_role": br,
        "original_mechanism_borrowed": str(raw.get("original_mechanism_borrowed") or f"抽象节奏位：{br}"),
        "new_story_beat": str(raw.get("new_story_beat") or purp), "purpose": purp,
        "characters": [str(c).strip() for c in (raw.get("characters") or []) if str(c or "").strip()] or ["主角"],
        "dialogue": [str(x).strip() for x in (raw.get("dialogue") or []) if str(x or "").strip()],
        "subtext": str(raw.get("subtext") or ""), "narration": raw.get("narration"),
        "visual_prompt": str(raw.get("visual_prompt") or raw.get("new_story_beat") or purp),
        "camera_shot_size": str(raw.get("camera_shot_size") or ("closeup" if idx == 0 else "medium")),
        "camera_movement": str(raw.get("camera_movement") or ("push_in" if idx == 0 else "tracking")),
        "lighting_mood": str(raw.get("lighting_mood") or "电影高反差光影"),
        "audio_sfx_cue": str(raw.get("audio_sfx_cue") or "环境底噪衔接情绪重音"),
        "causal_link": raw.get("causal_link") or "因果必然推进至下一场冲突",
        "language": str(raw.get("language") or lang), "estimated_seconds": max(1.0, float(raw.get("estimated_seconds") or fb_s)),
        **({"needs_localization_handoff": True} if raw.get("needs_localization_handoff") else {}),
    }


def _offline_skeleton(brief: dict[str, Any], clean_traits: list[str], axes: list[str]) -> dict[str, Any]:
    mkt, lang, secs = str(brief.get("target_market", "US")), str(brief.get("target_language", "en-US")), float(brief.get("seconds", 60.0))
    aud, mode, asp = str(brief.get("audience_description", "short drama audience")), str(brief.get("mode", "localize")), str(brief.get("aspect", "9:16"))
    sb, tp, ws, ch = (str(brief.get(k) or "").strip() for k in ("user_story_brief", "new_theme_or_product", "new_world_setting", "new_characters_hint"))
    pres = [str(x).strip() for x in (brief.get("preserve_elements") or []) if str(x).strip()]
    ml, md = _MKT.get(mkt, mkt), _MOD.get(mode, mode)
    anchor, sl = tp or sb[:32] or f"{ml}原创短剧", round(max(2.0, secs / 3.0), 1)
    s3 = max(2.0, round(secs - 2 * sl, 1))
    names = [n.strip() for n in re.split(r"(?:\s+(?:vs\.?|VS\.?|versus)\s+|对决|对战|对抗|[、,，/;；\n]+|(?<=[\u4e00-\u9fff])(?:与|和)(?=[\u4e00-\u9fff]))", ch) if n and n.strip()] if ch else []
    chars = [{"name": nm[:24], "role": "lead" if i == 0 else ("antagonist" if i == 1 else "supporting"), "identity_and_flaw": f"围绕「{anchor}」展开的核心人物", "appearance": f"适配 {ws or ml + '当代舞台'} 的高辨识视觉造型", "costume": f"与「{tp or anchor}」身份一致的标志服饰", "voice_style": f"符合 {lang} 母语节奏的自然声线"} for i, nm in enumerate(names[:6])] or [
        {"name": "核心主角（待命名）", "role": "lead", "identity_and_flaw": f"处于「{anchor}」风暴中心的主动破局者", "appearance": "高对比电影轮廓与鲜明记忆点", "costume": f"契合 {ws or ml + '新舞台'} 的标志服装", "voice_style": f"{lang} 自然情绪声线"},
        {"name": "核心对手（待命名）", "role": "antagonist", "identity_and_flaw": f"与主角在「{anchor}」目标上正面对立的对手", "appearance": "与主角形成冷暖反差的压迫感", "costume": "权威感与危机感并存的服饰", "voice_style": f"{lang} 低沉克制声线"},
    ]
    c1, c2 = chars[0]["name"], chars[min(1, len(chars) - 1)]["name"]
    dna = clean_traits[0][:36] if clean_traits else "前3秒视觉悬念与情绪反差钩子"
    wb = {"setting": ws or f"{ml}市场全新原创时空舞台（围绕「{anchor}」建立真实质感）", "tone_and_visual_style": f"{asp} 电影级高反差构图与流畅剪辑节奏，彻底脱离参考片画面语言", "core_motif": tp or f"贯穿「{anchor}」全片的原创核心视觉道具与符号"}
    rm = {
        "world_setting": {"borrowed_dna": "抽象空间压迫感与信息密度", "new_design": wb["setting"]},
        "character_archetypes": {"borrowed_dna": "抽象人物权力差与对抗结构", "new_design": ch or f"全新重造「{c1}」与「{c2}」围绕「{anchor}」的利益与情感软肋"},
        "core_conflict_and_motif": {"borrowed_dna": f"抽象开场张力节奏（{dna}）", "new_design": sb or f"围绕「{anchor}」重建全新具体危机事件与原创核心道具"},
        "twist_mechanism": {"borrowed_dna": "中后段信息揭晓与预期违背时间节拍", "new_design": f"为「{anchor}」设计全新因果伏笔与二次反转（待 AI 补全细节）"},
        "cultural_transcreation": {"borrowed_dna": "抽象情绪爽点与共鸣曲线", "new_design": f"按 {ml}（{lang}）受众「{aud}」语境原生创作" + (f"（保留抽象元素：{'、'.join(pres)}）" if pres else "")},
        "visual_audio_grammar": {"borrowed_dna": "抽象切镜密度与声画情绪起落", "new_design": f"以 {asp} 景别递进、推镜特写与环境声效重构原创视听语法"},
    }
    scenes = [
        {"scene_id": "sc-01", "title": f"黄金3秒冷开场 · {anchor[:14]}", "beat_role": "golden_3s_hook", "original_mechanism_borrowed": f"前3秒悬念抓取节奏（{dna}）", "new_story_beat": f"在「{wb['setting'][:36]}」中，{sb or f'围绕「{anchor}」突发全新视觉危机'}", "purpose": f"黄金3秒原创视觉钩子（围绕：{anchor[:24]}）", "characters": [c1], "dialogue": [], "subtext": "表面冷静应对，暗藏迫在眉睫的真实代价", "narration": None, "visual_prompt": f"Cinematic {asp} close-up in {wb['setting']}, {c1} confronting {wb['core_motif']}, dramatic high-contrast lighting", "camera_shot_size": "closeup", "camera_movement": "push_in", "lighting_mood": "冷暖强对比悬疑光影", "audio_sfx_cue": "低频心跳鼓点切入环境实声", "causal_link": "视觉危机立即逼出核心对手与冲突升级", "language": lang, "estimated_seconds": sl, "needs_localization_handoff": True},
        {"scene_id": "sc-02", "title": f"冲突升级与反转 · {anchor[:14]}", "beat_role": "plot_reversal", "original_mechanism_borrowed": "中段预期违背与局势逆转节拍", "new_story_beat": f"{c1}与{c2}围绕「{wb['core_motif'][:30]}」正面交锋，揭开全新伏笔反转", "purpose": "中段原创冲突升级与因果反转", "characters": [c1, c2], "dialogue": [], "subtext": "针锋相对的表层话术下隐藏决定胜负的筹码", "narration": None, "visual_prompt": f"Over-the-shoulder medium tension shot in {wb['setting']}, {c1} facing {c2} over {wb['core_motif']}, tracking camera", "camera_shot_size": "over_shoulder", "camera_movement": "tracking", "lighting_mood": "压迫感侧逆光与阴影分割", "audio_sfx_cue": "道具落点脆响后骤停留白", "causal_link": "反转瞬间重写权力格局并推向高潮", "language": lang, "estimated_seconds": sl, "needs_localization_handoff": True},
        {"scene_id": "sc-03", "title": f"高潮落点与追更钩子 · {anchor[:14]}", "beat_role": "climax_cta", "original_mechanism_borrowed": "结尾高情绪释放与留白转化节拍", "new_story_beat": f"「{anchor}」核心悬念首轮兑现，并抛出更具冲击力的下集新悬念", "purpose": "原创高潮释放与目标市场转化钩子", "characters": [c1], "dialogue": [], "subtext": "表面胜局已定，真正更大的危机刚刚浮现", "narration": None, "visual_prompt": f"Wide-to-medium cinematic orbital shot in {wb['setting']}, {c1} holding {wb['core_motif']}, cliffhanger silhouette", "camera_shot_size": "medium", "camera_movement": "orbit", "lighting_mood": "高饱和主光与悬念暗角", "audio_sfx_cue": "主题旋律抬升接干脆收尾重音", "causal_link": "驱动目标市场观众完播与追更", "language": lang, "estimated_seconds": s3, "needs_localization_handoff": True},
    ]
    return {
        "title": f"{anchor[:24]}（{ml}原创重构方案）",
        "logline": f"{ml}市场 · {md}（{int(secs)}秒）— 围绕「{sb or anchor}」构建的全新原创骨架（待外接 AI 或创作者补全本土台词）",
        "world_bible": wb, "reconstruction_matrix": rm, "characters": chars,
        "cultural_notes": [f"严格遵循六维脱胎换骨重构轴：{', '.join(axes)}", "当前离线模式未伪造台词，已完整保留用户新题材/世界观/人物简报并生成 handoff_envelope.v1"],
        "cta": f"待按 {ml}（{lang}）受众语境补全原创结尾互动钩子", "scenes": scenes,
        "alternatives": [
            {"variant": "A", "hook": f"视觉危机冷开场：直击「{wb['core_motif'][:26]}」异常瞬间的电影特写"},
            {"variant": "B", "hook": f"人物反差对白开场：{c1} 与 {c2} 在「{wb['setting'][:22]}」的三秒交锋"},
            {"variant": "C", "hook": f"结果倒叙悬念开场：前置「{anchor[:24]}」反转后的震撼结局再回溯起因"},
        ],
        "handoff_envelope": {"schema": "handoff_envelope.v1", "capability": "adaptation.deep_reconstruct", "role": "adaptation", "brief": brief, "recipe_traits": clean_traits, "expected_output_schema": "cross_market_adaptation.v2", "created_at": datetime.now(timezone.utc).isoformat()},
    }


def is_empty_dialogue_skeleton(script: dict[str, Any] | None, adaptation_status: str | None = None) -> bool:
    sc = [s for s in ((script or {}).get("scenes") or []) if isinstance(s, dict)]
    has_dlg = any(str(ln or "").strip() for s in sc for ln in (s.get("dialogue") or []))
    st = str(adaptation_status or (script or {}).get("adaptation_status") or "")
    return (not has_dlg) and (st == "NEEDS_AI_HANDOFF_SKELETON" or bool((script or {}).get("handoff_envelope")) or (bool(sc) and all(s.get("needs_localization_handoff") for s in sc)))


def resolve_adaptation_qa_state(sim: dict[str, Any], script: dict[str, Any] | None, adaptation_status: str | None = None) -> str:
    if sim.get("status") == "WARN_HIGH_OVERLAP":
        return "SIMILARITY_WARNING_REQUIRES_REWRITE"
    if is_empty_dialogue_skeleton(script, adaptation_status):
        return "ORIGINALITY_INCOMPLETE_REQUIRES_LIVE_REWRITE"
    return "ORIGINALITY_INCOMPLETE_REQUIRES_SOURCE_EVIDENCE" if sim.get("status") == "INCOMPLETE_AUDIT" else "ORIGINALITY_VERIFIED_PENDING_HUMAN"


def _beat_strings(items: list[Any], *, is_recipe: bool = False) -> list[str]:
    keys = ("beat_role", "trait") if is_recipe else ("beat_role", "purpose", "new_story_beat")
    return [" ".join(str(x.get(k) or "").strip() for k in keys if str(x.get(k) or "").strip()) for x in (items or []) if isinstance(x, dict)]


def _adapted_texts(payload: dict[str, Any], *, include_beats: bool = True) -> list[str]:
    sc = payload.get("scenes") or []
    out = [str(ln) for s in sc for ln in (s.get("dialogue") or []) if str(ln or "").strip()]
    if include_beats:
        out.extend(str(s.get("new_story_beat") or "") for s in sc if str(s.get("new_story_beat") or "").strip())
    if (out or include_beats) and str(payload.get("logline") or "").strip():
        out.append(str(payload["logline"]).strip())
    return out


def _run_auditor(src_ctx: list[str], payload: dict[str, Any], sim: dict[str, Any], *, market: str, active_provider: dict[str, Any] | None, db: Session | None, ai_live: bool) -> dict[str, Any]:
    obj = dict((sim.get("dimensions") or {}).get("anti_reskin") or {})
    audit: dict[str, Any] = {**obj, "semantic_audit_executed": False, "reskin_evidence": [], "deep_rewrite_directives": [], "verdict": "BLOCKED_SIMILARITY" if obj.get("status") == "WARN_RESKIN_DETECTED" else "PASS"}
    if not ai_live:
        return audit
    ap = json.dumps({"source_excerpts": src_ctx[:10], "adapted_title": payload.get("title"), "adapted_logline": payload.get("logline"), "reconstruction_matrix": payload.get("reconstruction_matrix"), "adapted_scenes": [{"scene_id": s.get("scene_id"), "new_story_beat": s.get("new_story_beat"), "dialogue": s.get("dialogue")} for s in (payload.get("scenes") or [])], "objective_metrics": {"tfidf": (sim.get("dimensions") or {}).get("text_tfidf"), "anti_reskin": obj}}, ensure_ascii=False)[:4500]
    ar = run_specialist_agent("originality_compliance_auditor", ap, db=db, active_provider=active_provider, market=market, extra_rules=_AUD_RULES, required_keys=["verdict", "risks"])
    if ar.get("ok") and isinstance(ar.get("data"), dict):
        ad = ar["data"]
        sr = str(ad.get("reskin_risk") or ("high" if ad.get("verdict") == "BLOCKED_SIMILARITY" else audit.get("reskin_risk") or "low")).lower()
        fr = "high" if ("high" in {sr, str(audit.get("reskin_risk") or "")} or ad.get("verdict") == "BLOCKED_SIMILARITY") else sr
        audit.update({"semantic_audit_executed": True, "auditor_route_source": ar.get("route_source"), "verdict": str(ad.get("verdict") or audit["verdict"]), "reskin_risk": fr, "semantic_similarity_score": ad.get("semantic_similarity_score"), "reskin_evidence": list(ad.get("reskin_evidence") or []), "deep_rewrite_directives": list(ad.get("deep_rewrite_directives") or []), "risks": list(ad.get("risks") or []), "rewrite_suggestions": list(ad.get("rewrite_suggestions") or []), "disclaimer": str(ad.get("disclaimer") or "工程级原创与反洗稿预警，非正式法律保证")})
    return audit


def run_deep_viral_adaptation(
    recipe_traits: list[dict[str, Any]],
    source_evidence_texts: list[str],
    brief: dict[str, Any],
    active_provider: dict[str, Any] | None = None,
    source_dhashes: list[str] | None = None,
    source_audio: dict[str, Any] | None = None,
    db: Session | None = None,
) -> dict[str, Any]:
    """Run commercial-grade 6-axis deep viral reconstruction + anti-reskin audit + auto self-rewrite loop."""
    pol = load_studio_settings().get("viral_adaptation_policy") or {}
    mkt, lang, secs = str(brief.get("target_market", "US")), str(brief.get("target_language", "en-US")), float(brief.get("seconds", 60.0))
    axes = [str(x).strip() for x in (brief.get("reconstruct_axes") or []) if str(x).strip()] or list(pol.get("mandatory_reconstruct_axes") or _DEFAULT_AXES)
    depth = str(brief.get("rewrite_depth") or pol.get("default_rewrite_depth") or "deep_reconstruct")
    auto_rw = bool(pol.get("auto_rewrite_on_high_reskin", True)) if brief.get("auto_rewrite_on_reskin") is None else bool(brief.get("auto_rewrite_on_reskin"))
    c_dirs = _constraint_directives(brief.get("constraints"))
    clean_traits = [str(t.get("trait", "")).strip() for t in (recipe_traits or [])[:12] if isinstance(t, dict) and str(t.get("trait", "")).strip() and "NOT_RUN" not in str(t.get("trait", "")) and "未提供本地可解码" not in str(t.get("trait", ""))]
    src_ctx = [s.strip()[:200] for s in (source_evidence_texts or [])[:10] if s and s.strip()]
    base_p = json.dumps({"target_market": mkt, "target_language": lang, "audience": brief.get("audience_description"), "mode": brief.get("mode"), "seconds": secs, "aspect": brief.get("aspect", "9:16"), "rewrite_depth": depth, "reconstruct_axes": axes, "preserve_elements": list(brief.get("preserve_elements") or []), "constraints": c_dirs["raw_constraints"], "mandatory_user_creative_brief": {k: brief.get(k) or "" for k in ("user_story_brief", "new_theme_or_product", "new_world_setting", "new_characters_hint")}, "abstract_winning_recipe_traits": clean_traits or ["前3秒视觉悬念钩子与中段反转节奏"], "NEGATIVE_TABOO_SOURCE_EXCERPTS_FORBIDDEN_TO_COPY": src_ctx}, ensure_ascii=False)

    def _hydrate(data: dict[str, Any]) -> dict[str, Any]:
        fb = _offline_skeleton(brief, clean_traits, axes)
        rs = [s for s in (data.get("scenes") or []) if isinstance(s, dict)]
        scenes = [_norm_scene(s, i, lang, round(max(2.0, secs / max(1, len(rs))), 1)) for i, s in enumerate(rs)] or fb["scenes"]
        return {
            "title": str(data.get("title") or fb["title"]), "logline": str(data.get("logline") or fb["logline"]),
            "world_bible": {**fb["world_bible"], **(data.get("world_bible") if isinstance(data.get("world_bible"), dict) else {})},
            "reconstruction_matrix": {**fb["reconstruction_matrix"], **(data.get("reconstruction_matrix") if isinstance(data.get("reconstruction_matrix"), dict) else {})},
            "characters": [c for c in (data.get("characters") or []) if isinstance(c, dict) and str(c.get("name") or "").strip()] or fb["characters"],
            "cultural_notes": [str(x) for x in (data.get("cultural_notes") or fb["cultural_notes"]) if str(x or "").strip()],
            "cta": str(data.get("cta") or fb["cta"]), "scenes": scenes,
            "alternatives": ([a for a in (data.get("alternatives") or []) if isinstance(a, dict)] or fb["alternatives"])[:3],
        }

    res = run_specialist_agent("adaptation", base_p, db=db, active_provider=active_provider, market=mkt, extra_rules=_ADAPT_RULES, required_keys=["scenes"])
    ai_live = bool(res.get("ok") and isinstance((res.get("data") or {}).get("scenes"), list) and res["data"]["scenes"])
    payload = _hydrate(res["data"]) if ai_live else _offline_skeleton(brief, clean_traits, axes)
    src_beats = _beat_strings(recipe_traits or [], is_recipe=True)
    sim = check_multimodal_originality(source_evidence_texts, _adapted_texts(payload, include_beats=ai_live), source_beats=src_beats, adapted_beats=_beat_strings(payload["scenes"]), source_dhashes=source_dhashes, source_audio=source_audio, required_dimensions=("text_tfidf", "plot_structure"), reconstruction_matrix=payload["reconstruction_matrix"])
    audit = _run_auditor(src_ctx, payload, sim, market=mkt, active_provider=active_provider, db=db, ai_live=ai_live)
    auto_rewritten = False

    if ai_live and auto_rw and (sim["status"] == "WARN_HIGH_OVERLAP" or audit.get("reskin_risk") == "high" or audit.get("verdict") == "BLOCKED_SIMILARITY"):
        fb_msg = json.dumps({"ALERT": "初稿被反换名洗稿审查拦截！必须彻底推翻舞台、人物关系、核心事件、道具与反转逻辑重新创作！", "objective_skeleton_similarity": (sim.get("dimensions") or {}).get("anti_reskin"), "reskin_evidence": audit.get("reskin_evidence") or [], "deep_rewrite_directives": audit.get("deep_rewrite_directives") or ["彻底重建时代/行业舞台、人物身份与反转因果"]}, ensure_ascii=False)
        res2 = run_specialist_agent("adaptation", f"{base_p}\n\n【强制二次深度重构指令】\n{fb_msg}", db=db, active_provider=active_provider, market=mkt, extra_rules=_ADAPT_RULES, required_keys=["scenes"])
        if res2.get("ok") and isinstance((res2.get("data") or {}).get("scenes"), list) and res2["data"]["scenes"]:
            first_audit, payload = audit, _hydrate(res2["data"])
            sim = check_multimodal_originality(source_evidence_texts, _adapted_texts(payload, include_beats=True), source_beats=src_beats, adapted_beats=_beat_strings(payload["scenes"]), source_dhashes=source_dhashes, source_audio=source_audio, required_dimensions=("text_tfidf", "plot_structure"), reconstruction_matrix=payload["reconstruction_matrix"])
            audit = {**_run_auditor(src_ctx, payload, sim, market=mkt, active_provider=active_provider, db=db, ai_live=True), "first_pass_reskin_audit": first_audit}
            auto_rewritten = True

    if audit.get("reskin_risk") == "high" or audit.get("verdict") == "BLOCKED_SIMILARITY":
        sim["status"] = "WARN_HIGH_OVERLAP"
    return {**payload, "similarity": sim, "anti_reskin_audit": audit, "auto_rewritten": auto_rewritten, "route_source": res.get("route_source") or "offline_skeleton", "adaptation_status": "COMPLETED_BY_AI" if ai_live else "NEEDS_AI_HANDOFF_SKELETON", "skill_refs": res.get("loaded_skills") or [], "constraint_directives": c_dirs}


def rewrite_single_adaptation_scene(db: Session, adapt: AdaptationModel, scene_index: int, instruction: str, *, preserve_beat_role: bool = True, active_provider: dict[str, Any] | None = None) -> dict[str, Any]:
    """Deep-rewrite one target scene with continuity context, increment revision, and re-run 4D + anti-reskin audit."""
    script = dict(adapt.script or {})
    scenes = [dict(s) for s in (script.get("scenes") or []) if isinstance(s, dict)]
    if scene_index < 0 or scene_index >= len(scenes):
        raise IndexError(f"scene_index {scene_index} 超出分场范围（共 {len(scenes)} 场）")
    rec = db.get(RecipeModel, adapt.recipe_id) if adapt.recipe_id else None
    src_texts, src_dhashes, src_audio = _collect_ref_evidence(db, rec)
    target, brief = dict(scenes[scene_index]), (adapt.brief if isinstance(adapt.brief, dict) else {})
    rw_p = json.dumps({"instruction": instruction, "preserve_beat_role": preserve_beat_role, "world_bible": script.get("world_bible") or {}, "characters": script.get("characters") or [], "prev_scene": scenes[scene_index - 1] if scene_index > 0 else None, "target_scene": target, "next_scene": scenes[scene_index + 1] if scene_index + 1 < len(scenes) else None, "NEGATIVE_TABOO_SOURCE_EXCERPTS": [s[:180] for s in src_texts[:8] if s and s.strip()]}, ensure_ascii=False)
    res = run_specialist_agent("adaptation", rw_p, db=db, active_provider=active_provider, market=str(brief.get("target_market") or "CN"), extra_rules='仅重写当前目标场次，保持因果连贯并绝不抄袭参考片。严格返回单场 JSON：{"title":"...","beat_role":"...","new_story_beat":"...","purpose":"...","characters":["..."],"dialogue":["..."],"subtext":"...","visual_prompt":"...","camera_shot_size":"...","camera_movement":"...","lighting_mood":"...","audio_sfx_cue":"...","causal_link":"...","estimated_seconds":4.0}', required_keys=["new_story_beat"])
    if res.get("ok") and isinstance(res.get("data"), dict):
        d = res["data"].get("scene") if isinstance(res["data"].get("scene"), dict) else res["data"]
        for k in ("title", "new_story_beat", "purpose", "dialogue", "subtext", "visual_prompt", "camera_shot_size", "camera_movement", "lighting_mood", "audio_sfx_cue", "causal_link", "characters", "estimated_seconds"):
            if k in d and d[k] is not None:
                target[k] = d[k]
        if not preserve_beat_role and d.get("beat_role"):
            target["beat_role"] = str(d["beat_role"])
        target.pop("needs_ai_polish", None)
        if target.get("dialogue"):
            target.pop("needs_localization_handoff", None)
        route_src = str(res.get("route_source") or "external_ai")
    else:
        target["new_story_beat"] = f"{instruction}（已保留节拍：{target.get('beat_role') or 'scene'}）"
        target["visual_prompt"] = f"{instruction} | {target.get('visual_prompt') or ''}".strip(" |")
        target["needs_ai_polish"], target["user_rewrite_instruction"], route_src = True, instruction, "offline_instruction_preserved"

    scenes[scene_index] = target
    script["scenes"], script["revision"] = scenes, int(script.get("revision") or 1) + 1
    adapt.script, adapt.revision = script, int(adapt.revision or 1) + 1
    flag_modified(adapt, "script")
    sim = check_multimodal_originality(src_texts, _adapted_texts(script, include_beats=(route_src != "offline_instruction_preserved") or any(s.get("dialogue") for s in scenes)), source_beats=_beat_strings((rec.traits or []) if rec else [], is_recipe=True), adapted_beats=_beat_strings(scenes), source_dhashes=src_dhashes, source_audio=src_audio, required_dimensions=("text_tfidf", "plot_structure"), reconstruction_matrix=script.get("reconstruction_matrix"))
    adapt.qa_state = resolve_adaptation_qa_state(sim, script)
    adapt.brief = {**brief, "originality_similarity": sim, "anti_reskin_audit": (sim.get("dimensions") or {}).get("anti_reskin")}
    flag_modified(adapt, "brief")
    db.flush()
    return {"adaptation_id": adapt.id, "revision": adapt.revision, "scene_index": scene_index, "scene": target, "script": adapt.script, "QA_state": adapt.qa_state, "originality_similarity": sim, "anti_reskin_audit": (sim.get("dimensions") or {}).get("anti_reskin"), "route_source": route_src, "needs_ai_polish": bool(target.get("needs_ai_polish", False))}


def promote_adaptation_to_project(db: Session, adapt: AdaptationModel, *, target_mode: str = "guided", title: str | None = None) -> dict[str, Any]:
    """Promote an adapted viral blueprint into a full editable ProjectModel + CharacterBibleModel + ShotModel + timeline."""
    mode = target_mode if target_mode in {"guided", "assisted", "manual", "auto"} else "guided"
    script, brief = (adapt.script if isinstance(adapt.script, dict) else {}), (adapt.brief if isinstance(adapt.brief, dict) else {})
    logline = str(script.get("logline") or "").strip()
    proj_title = (title or "").strip() or str(script.get("title") or "").strip() or f"爆款原创改编 · {logline[:26] or adapt.id[:8]}"
    aspect = str(brief.get("aspect") or "9:16")
    presets = load_studio_settings().get("resolution_presets") or {}
    dims = (presets.get("direct_hd") or presets.get("standard_480p") or {"9:16": [720, 1280]}).get(aspect) or [720, 1280]
    wb = script.get("world_bible") if isinstance(script.get("world_bible"), dict) else {}
    style_mood = str(brief.get("style_mood") or wb.get("tone_and_visual_style") or "").strip()
    genre = str(brief.get("genre") or brief.get("mode") or "short_drama").strip()
    c_lip = bool((brief.get("constraint_directives") or {}).get("lipsync_required", False))
    scenes = [s for s in (script.get("scenes") or []) if isinstance(s, dict)]
    new_proj = ProjectModel(
        title=proj_title[:255], prompt=logline, active_mode=mode, status="in_progress",
        settings={"fps": {"num": 24, "den": 1}, "aspect": aspect, "width": int(dims[0]), "height": int(dims[1]), "duration_seconds": int(round(float(brief.get("seconds") or 60.0))), "locale": str(brief.get("target_language") or "zh-CN"), "market": str(brief.get("target_market") or "CN"), "genre": genre, "style_mood": style_mood, "source_adaptation_id": adapt.id, "source_recipe_id": adapt.recipe_id},
        script_data={"title": proj_title, "logline": logline, "world_bible": wb, "reconstruction_matrix": script.get("reconstruction_matrix") or {}, "cultural_notes": script.get("cultural_notes") or [], "cta": script.get("cta"), "scenes": scenes, "outline": [{"scene_id": s.get("scene_id"), "title": s.get("title") or s.get("purpose"), "beat_role": s.get("beat_role"), "summary": s.get("new_story_beat") or s.get("purpose")} for s in scenes], "source_adaptation_id": adapt.id, "source_recipe_id": adapt.recipe_id},
    )
    db.add(new_proj)
    db.flush()

    raw_chars = [c for c in (script.get("characters") or []) if isinstance(c, dict) and str(c.get("name") or "").strip()] or [{"name": nm, "role": "lead" if i == 0 else "supporting"} for i, nm in enumerate(dict.fromkeys(str(n).strip() for sc in scenes for n in (sc.get("characters") or []) if str(n or "").strip()))]
    seen_names, chars_created = set(), 0
    for c in raw_chars:
        nm = str(c.get("name") or "").strip()
        if not nm or nm.lower() in seen_names:
            continue
        seen_names.add(nm.lower())
        db.add(CharacterBibleModel(project_id=new_proj.id, name=nm[:128], role=str(c.get("role") or "supporting")[:64], appearance=str(c.get("appearance") or c.get("identity_and_flaw") or ""), costume=str(c.get("costume") or ""), voice_profile={"voice_style": str(c.get("voice_style") or ""), "identity_and_flaw": str(c.get("identity_and_flaw") or ""), "language": str(brief.get("target_language") or "zh-CN")}))
        chars_created += 1

    created_shots: list[ShotModel] = []
    for idx, sc in enumerate(scenes, start=1):
        dlgs, sfx = [str(x).strip() for x in (sc.get("dialogue") or []) if str(x or "").strip()], str(sc.get("audio_sfx_cue") or "").strip()
        ref_ids = list(dict.fromkeys(str(x) for x in [*(sc.get("bound_ref_asset_ids") or []), *(sc.get("ref_asset_ids") or [])] if str(x or "").strip()))
        pack_ids = list(dict.fromkeys(str(x) for x in (sc.get("bound_ref_pack_ids") or []) if str(x or "").strip()))
        lip_req = bool(sc.get("lipsync_required", c_lip))
        sh = ShotModel(
            project_id=new_proj.id, scene_id=str(sc.get("scene_id") or f"sc-{idx:02d}"), order_index=idx,
            title=str(sc.get("title") or sc.get("beat_role") or sc.get("purpose") or f"镜头 {idx:02d}")[:255],
            duration_frames=max(48, int(round(float(sc.get("estimated_seconds") or 4.0) * 24))),
            prompt=str(sc.get("visual_prompt") or sc.get("new_story_beat") or sc.get("purpose") or logline),
            camera={"shot_size": str(sc.get("camera_shot_size") or "medium"), "movement": str(sc.get("camera_movement") or "push_in"), "lighting_mood": str(sc.get("lighting_mood") or ""), "audio_sfx_cue": sfx, "dialogue_text": " ".join(dlgs), "beat_role": str(sc.get("beat_role") or ""), "subtext": str(sc.get("subtext") or ""), "bound_ref_pack_ids": pack_ids, "lipsync_required": lip_req},
            ref_asset_ids=ref_ids, locked=bool(sc.get("locked", False)),
            sound_cues=build_shot_sound_cues({"dialogues": dlgs, "sfx_text": sfx}),
            status="storyboard_ready",
        )
        db.add(sh)
        created_shots.append(sh)
    db.flush()
    sync_shots_to_timeline(new_proj, created_shots)
    record_revision(db, new_proj, "viral.promote_adaptation", {"adaptation_id": adapt.id, "recipe_id": adapt.recipe_id, "characters_created": chars_created, "shots_created": len(created_shots)})
    return {"project_id": new_proj.id, "title": new_proj.title, "active_mode": new_proj.active_mode, "route": f"/projects/{new_proj.id}/{new_proj.active_mode}", "characters_created": chars_created, "shots_created": len(created_shots)}
