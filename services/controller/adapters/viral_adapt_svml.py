"""Cross-market AI original adaptation, sklearn originality guard & Hypit SVML compiler (X05, X06)."""
from __future__ import annotations

import itertools
from typing import Any

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

from adapters.cognition_router import invoke_cognition_json
from adapters.playbook_loader import load_playbook_excerpts


def check_originality_similarity(source_texts: list[str], adapted_texts: list[str]) -> dict[str, Any]:
    """Compute real TF-IDF cosine similarity between source reference evidence and adapted script (X05-05)."""
    src = [t.strip() for t in source_texts if t and t.strip()]
    adp = [t.strip() for t in adapted_texts if t and t.strip()]
    if not src or not adp:
        return {"max_similarity": 0.0, "status": "PASS", "threshold": 0.35, "engine": "scikit-learn-tfidf"}
    vec = TfidfVectorizer(analyzer="char_wb", ngram_range=(2, 4))
    mat = vec.fit_transform(src + adp)
    sims = cosine_similarity(mat[len(src) :], mat[: len(src)])
    max_sim = round(float(np.max(sims)), 4) if sims.size else 0.0
    return {
        "max_similarity": max_sim,
        "threshold": 0.35,
        "status": "WARN_HIGH_OVERLAP" if max_sim > 0.35 else "PASS",
        "engine": "scikit-learn-tfidf",
    }


def adapt_recipe_cross_market(
    recipe_traits: list[dict[str, Any]],
    source_evidence_texts: list[str],
    brief: dict[str, Any],
    active_provider: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Generate genuine localized original multi-scene script + hook alternatives + similarity audit (X05)."""
    market = str(brief.get("target_market", "US"))
    lang = str(brief.get("target_language", "en-US"))
    seconds = float(brief.get("seconds", 60.0))
    audience = str(brief.get("audience_description", "short drama audience"))
    mode = str(brief.get("mode", "localize"))
    playbooks = load_playbook_excerpts("adapt", market, max_skills=3, max_chars_each=600)
    pb_text = "\n\n".join(f"[{p['name']}]\n{p['excerpt']}" for p in playbooks)
    trait_summary = "；".join(str(t.get("trait", "")) for t in recipe_traits[:6]) or "3秒强钩子与反转节奏"

    sys_p = (
        "你是叙光跨文化原创改编编剧。仅借用抽象结构与节奏特征，100% 原创人物、故事、场景与台词，严禁抄袭原片。\n"
        f"{pb_text}\n\n"
        '严格返回 JSON：{"logline":"...","scenes":[{"scene_id":"sc-01","purpose":"...","characters":["..."],"dialogue":["..."],'
        '"narration":null,"causal_link":"...","language":"...","estimated_seconds":15.0}],"cta":"...","alternatives":[{"variant":"A","hook":"..."},{"variant":"B","hook":"..."}]}'
    )
    user_p = f"目标市场：{market}；语言：{lang}；受众：{audience}；改编模式：{mode}；时长：{seconds}s；抽象配方特征：{trait_summary}"
    res = invoke_cognition_json(sys_p, user_p, active_provider=active_provider)

    if res["ok"] and isinstance((res["data"] or {}).get("scenes"), list) and res["data"]["scenes"]:
        d = res["data"]
        scenes = d["scenes"]
        logline = str(d.get("logline") or f"[{market}/{lang}] 原创本土化短剧")
        cta = str(d.get("cta") or "Follow for the next episode")
        alts = d.get("alternatives") or [{"variant": "A", "hook": "Visual mystery cold open"}, {"variant": "B", "hook": "Conflict-first dialogue open"}]
    else:
        is_zh = lang.lower().startswith("zh")
        s_len = round(max(6.0, seconds / 3.0), 1)
        logline = (
            f"【{market} 本土原创·{mode}】基于「{trait_summary[:40]}」抽象节奏打造的 {int(seconds)} 秒原创短剧，面向 {audience}。"
            if is_zh
            else f"[{market} Original {mode}] A {int(seconds)}s localized short drama tailored for {audience}, adapting only abstract pacing ({trait_summary[:48]})."
        )
        scenes = [
            {"scene_id": "sc-01", "purpose": "0-3s visual hook & inciting stakes", "characters": ["林川" if is_zh else "Maya Chen"], "dialogue": ["你把真正的底牌藏在协议第几页？" if is_zh else "You hid the real clause on page nine—and thought I wouldn't check."], "narration": None, "causal_link": "Establishes immediate conflict", "language": lang, "estimated_seconds": s_len},
            {"scene_id": "sc-02", "purpose": "Mid-episode escalation & reversal", "characters": ["林川", "沈砚"] if is_zh else ["Maya Chen", "Marcus Vance"], "dialogue": ["现在退出还来得及，否则全城都会看到这份录音。" if is_zh else "Walk away now, or everyone upstairs hears the second recording."], "narration": None, "causal_link": "Flips power balance with visual prop", "language": lang, "estimated_seconds": s_len},
            {"scene_id": "sc-03", "purpose": "Emotional payoff & cliffhanger CTA", "characters": ["林川" if is_zh else "Maya Chen"], "dialogue": ["好戏才刚开始，下一集见分晓。" if is_zh else "That was only round one—check the security feed."], "narration": None, "causal_link": "High-retention episode hook", "language": lang, "estimated_seconds": max(6.0, round(seconds - 2 * s_len, 1))},
        ]
        cta = "追更下一集解锁最终反转" if is_zh else "Watch Episode 2 for the full reveal"
        alts = [
            {"variant": "A", "hook": "倒叙危机特写 3 秒强切入" if is_zh else "In-medias-res close-up crisis hook"},
            {"variant": "B", "hook": "双人对峙台词直接抛底牌" if is_zh else "High-stakes confrontation dialogue hook"},
        ]

    adapted_lines = [line for sc in scenes for line in (sc.get("dialogue") or [])] + [logline]
    sim_report = check_originality_similarity(source_evidence_texts, adapted_lines)
    return {"logline": logline, "scenes": scenes, "cta": cta, "alternatives": alts, "similarity": sim_report, "route_source": res["route_source"], "skill_refs": [p["name"] for p in playbooks]}


def expand_svml_variants(
    recipe_id: str,
    factors: dict[str, list[Any]],
    max_variants: int,
    scenes: list[dict[str, Any]] | None = None,
) -> tuple[list[dict[str, Any]], float]:
    """Compile genuine `@hypit/markup@1` SVML variant templates and compute shared-shot reuse ratio."""
    scene_list = scenes or [{"scene_id": "sc-01", "purpose": "hook"}, {"scene_id": "sc-02", "purpose": "body"}, {"scene_id": "sc-03", "purpose": "cta"}]
    shared_ids = [s["scene_id"] for s in scene_list[1:-1]] if len(scene_list) >= 3 else []
    override_ids = [s["scene_id"] for s in scene_list if s["scene_id"] not in shared_ids]
    if not factors:
        factors = {"hook": ["visual_mystery"], "ending": ["cliffhanger_cta"]}
    keys = sorted(factors.keys())
    combos = list(itertools.islice(itertools.product(*(factors[k] for k in keys)), max(1, min(max_variants, 100))))
    variants: list[dict[str, Any]] = []
    for idx, values in enumerate(combos, start=1):
        assign = dict(zip(keys, values))
        vid = f"{recipe_id}_v{idx:03d}"
        svml_doc = (
            '<?svml using="@hypit/markup@1"?>\n'
            f'<svml id="{vid}" recipe="{recipe_id}">\n'
            '  <import from="@hypit/script@1"/>\n'
            '  <import as="visual" from="@hypit/visual-track@1"/>\n'
            '  <import as="caption" from="@hypit/caption@1"/>\n'
            f'  <script id="variant-script" hook="{assign.get("hook", "")}" ending="{assign.get("ending", "")}">\n'
            + "".join(f'    <scene id="{s.get("scene_id")}" shared="{str(s.get("scene_id") in shared_ids).lower()}">{s.get("purpose", "")}</scene>\n' for s in scene_list)
            + "  </script>\n</svml>"
        )
        variants.append({"variant_id": vid, "assignments": assign, "shared_scene_ids": shared_ids, "override_scene_ids": override_ids, "svml_template": svml_doc})
    total_slots = max(1, len(variants) * len(scene_list))
    unique_renders = len(shared_ids) + len(variants) * len(override_ids)
    reuse_ratio = round(max(0.0, 1.0 - unique_renders / total_slots), 3) if len(variants) > 1 else 0.0
    return variants, reuse_ratio
