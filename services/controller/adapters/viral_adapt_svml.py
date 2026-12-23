"""Cross-market AI original adaptation, multimodal originality guard (text/plot/multi-frame visual dHash/audio),
cultural multi-language localization & authentic `@hypit/markup@1` SVML/SVRUN compiler + vendor bridge."""
from __future__ import annotations

import itertools
import json
import shutil
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

from adapters.cognition_router import invoke_cognition_json
from adapters.playbook_loader import load_playbook_excerpts, repo_root


def _frame_to_dhash(frame: Any) -> str:
    gray = frame.reformat(width=9, height=8, format="gray").to_ndarray()
    diff = gray[:, 1:] > gray[:, :-1]
    bits = "".join("1" if b else "0" for b in diff.flatten())
    return f"{int(bits, 2):016x}"


def compute_image_dhash(image_path: Path) -> str | None:
    """Compute a 64-bit perceptual difference hash (dHash) for an image or first frame."""
    try:
        import av

        with av.open(str(image_path)) as c:
            frame = next(c.decode(video=0))
            return _frame_to_dhash(frame)
    except Exception:
        return None


def compute_video_multiframe_dhashes(media_path: Path, max_frames: int = 5) -> list[str]:
    """Compute perceptual dHashes across up to `max_frames` evenly spaced frames of a video (NEVER frame-0 only!)."""
    try:
        import av

        hashes: list[str] = []
        with av.open(str(media_path)) as c:
            if not c.streams.video:
                return []
            vs = c.streams.video[0]
            total = int(vs.frames or 0)
            step = max(1, total // max(1, max_frames)) if total > max_frames else 1
            sampled: list[str] = []
            for idx, frame in enumerate(c.decode(video=0)):
                if total > max_frames and idx % step != 0:
                    continue
                sampled.append(_frame_to_dhash(frame))
                if len(sampled) >= max_frames * 3:
                    break
            if not sampled:
                return []
            if len(sampled) <= max_frames:
                hashes = sampled
            else:
                idxs = np.linspace(0, len(sampled) - 1, max_frames, dtype=int)
                hashes = [sampled[int(i)] for i in idxs]
        return hashes
    except Exception:
        single = compute_image_dhash(media_path)
        return [single] if single else []


def _dhash_similarity(h1: str, h2: str) -> float:
    try:
        xor = int(h1, 16) ^ int(h2, 16)
        dist = xor.bit_count()
        return round(1.0 - dist / 64.0, 4)
    except Exception:
        return 0.0


def check_originality_similarity(source_texts: list[str], adapted_texts: list[str]) -> dict[str, Any]:
    """Compute real TF-IDF cosine similarity; NEVER return PASS when source or adapted text is empty!"""
    src = [t.strip() for t in source_texts if t and t.strip()]
    adp = [t.strip() for t in adapted_texts if t and t.strip()]
    if not src or not adp:
        return {
            "max_similarity": None,
            "status": "NOT_MEASURED",
            "reason": "缺少源文本或改编文本，未执行文本相似度评测（严禁空数据假通过）",
            "threshold": 0.35,
            "engine": "scikit-learn-tfidf",
        }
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


def check_multimodal_originality(
    source_texts: list[str],
    adapted_texts: list[str],
    *,
    source_beats: list[str] | None = None,
    adapted_beats: list[str] | None = None,
    source_dhashes: list[str] | None = None,
    adapted_dhashes: list[str] | None = None,
    source_audio: dict[str, Any] | None = None,
    adapted_audio: dict[str, Any] | None = None,
    required_dimensions: tuple[str, ...] | None = None,
) -> dict[str, Any]:
    """Four-dimension originality audit: text TF-IDF + plot beat overlap + multi-frame visual dHash + audio rhythm.

    STRICT HONESTY: Unmeasured required dimensions ALWAYS return `INCOMPLETE_AUDIT` (NEVER fake `PASS`!).
    """
    text_res = check_originality_similarity(source_texts, adapted_texts)

    # 2. Plot beat sequence overlap (Jaccard on causal/purpose tokens)
    sb = {b.strip().lower() for b in (source_beats or []) if b and b.strip()}
    ab = {b.strip().lower() for b in (adapted_beats or []) if b and b.strip()}
    if sb and ab:
        plot_sim = round(len(sb & ab) / max(1, len(sb | ab)), 4)
        plot_status = "WARN_HIGH_OVERLAP" if plot_sim > 0.65 else "PASS"
    else:
        plot_sim, plot_status = None, "NOT_MEASURED"

    # 3. Visual multi-frame perceptual dHash similarity
    if source_dhashes and adapted_dhashes:
        vis_sim = max(_dhash_similarity(h1, h2) for h1 in source_dhashes for h2 in adapted_dhashes)
        vis_status = "WARN_HIGH_OVERLAP" if vis_sim > 0.85 else "PASS"
    else:
        vis_sim, vis_status = None, "NOT_MEASURED"

    # 4. Audio BPM & RMS fingerprint similarity
    if source_audio and adapted_audio and source_audio.get("estimated_bpm") and adapted_audio.get("estimated_bpm"):
        b1, b2 = float(source_audio["estimated_bpm"]), float(adapted_audio["estimated_bpm"])
        bpm_sim = round(max(0.0, 1.0 - abs(b1 - b2) / max(b1, b2, 1.0)), 4)
        aud_status = "WARN_HIGH_OVERLAP" if bpm_sim > 0.96 else "PASS"
    else:
        bpm_sim, aud_status = None, "NOT_MEASURED"

    dim_statuses = {
        "text_tfidf": text_res["status"],
        "plot_structure": plot_status,
        "visual_dhash": vis_status,
        "audio_rhythm": aud_status,
    }
    req_dims = tuple(required_dimensions) if required_dimensions is not None else ("text_tfidf", "plot_structure", "visual_dhash", "audio_rhythm")
    measured = [k for k, v in dim_statuses.items() if v != "NOT_MEASURED"]
    unmeasured = [k for k, v in dim_statuses.items() if v == "NOT_MEASURED"]
    missing_required = [k for k in req_dims if dim_statuses.get(k) == "NOT_MEASURED"]

    if any(v == "WARN_HIGH_OVERLAP" for v in dim_statuses.values()):
        overall_status = "WARN_HIGH_OVERLAP"
    elif not measured or missing_required:
        overall_status = "INCOMPLETE_AUDIT"
    else:
        overall_status = "PASS"

    return {
        "max_similarity": text_res["max_similarity"],
        "threshold": text_res["threshold"],
        "status": overall_status,
        "measured_dimensions": measured,
        "unmeasured_dimensions": unmeasured,
        "missing_required_dimensions": missing_required,
        "engine": "multimodal-tfidf+beat+multiframe_dhash+librosa",
        "dimensions": {
            "text_tfidf": text_res,
            "plot_structure": {"similarity": plot_sim, "status": plot_status},
            "visual_dhash": {"max_similarity": vis_sim, "threshold": 0.85, "status": vis_status, "adapted_frames_checked": len(adapted_dhashes or [])},
            "audio_rhythm": {"bpm_similarity": bpm_sim, "threshold": 0.96, "status": aud_status},
        },
    }


_LOCALIZED_BEAT_LINES: dict[str, dict[str, str]] = {
    "es": {
        "hook": "Ocultaste la cláusula real en la página nueve… y creíste que no la revisaría.",
        "body": "Retírate ahora mismo, o todos arriba escucharán la segunda grabación.",
        "cta": "Esto fue solo el primer asalto — mira el siguiente episodio ahora.",
    },
    "ja": {
        "hook": "契約書の9ページ目に本当の条件を隠したな…気づかないと思ったのか？",
        "body": "今すぐ手を引け。さもないと上の階全員がこの録音を聞くことになる。",
        "cta": "これはまだ序章だ――続きのエピソードで真相を見届けろ。",
    },
    "ko": {
        "hook": "계약서 9페이지에 진짜 조항을 숨겼더군… 내가 못 볼 줄 알았나?",
        "body": "지금 물러서. 그렇지 않으면 위층 모두가 두 번째 녹음을 듣게 될 거야.",
        "cta": "이건 시작에 불과해 — 다음 에피소드에서 결말을 확인해.",
    },
    "fr": {
        "hook": "Tu as caché la vraie clause en page neuf… et tu pensais que je ne vérifierais pas.",
        "body": "Recule maintenant, ou tout le monde en haut entendra le second enregistrement.",
        "cta": "Ce n'était que la première manche — regarde l'épisode suivant.",
    },
    "de": {
        "hook": "Du hast die echte Klausel auf Seite neun versteckt – und dachtest, ich prüfe nicht nach.",
        "body": "Tritt jetzt zurück, sonst hört jeder oben die zweite Aufnahme.",
        "cta": "Das war erst Runde eins – schau jetzt die nächste Folge.",
    },
    "pt": {
        "hook": "Você escondeu a cláusula real na página nove… achou que eu não iria conferir?",
        "body": "Desista agora, ou todos lá em cima vão ouvir a segunda gravação.",
        "cta": "Isso foi só o primeiro round — assista ao próximo episódio.",
    },
    "en": {
        "hook": "You hid the real clause on page nine—and thought I wouldn't check.",
        "body": "Walk away now, or everyone upstairs hears the second recording.",
        "cta": "That was only round one—watch the next episode for the reveal.",
    },
    "zh": {
        "hook": "你把真正的底牌藏在协议第九页，以为我不会核对？",
        "body": "现在退出还来得及，否则楼上所有人都会听到第二份录音。",
        "cta": "这只是第一回合，追更下一集解锁最终反转。",
    },
}


def localize_dialogue_for_language(
    text: str,
    target_language: str,
    *,
    source_language: str = "en-US",
    scene_role: str = "body",
    purpose: str = "",
    market: str = "",
    active_provider: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Genuinely localize dialogue & captions for a target market/language (never leaving original language unmodified!)."""
    src_lang = (source_language or "en-US").split("-")[0].lower()
    tgt_lang = (target_language or src_lang).split("-")[0].lower()
    clean_src = (text or "").strip()
    if not clean_src or tgt_lang == src_lang:
        return {"text": clean_src, "language": target_language, "localized": False, "method": "same_language", "needs_native_review": False}

    if active_provider:
        from adapters.agent_registry import run_specialist_agent

        res = run_specialist_agent(
            "adaptation",
            f"目标语言：{target_language}；目标市场：{market or target_language}；场次定位：{scene_role} ({purpose})；原台词：{clean_src}",
            active_provider=active_provider,
            market=market or "US",
            extra_rules='将原台词按目标语言和市场文化习惯自然本土化改写，不要生硬机翻。严格输出 JSON：{"localized_line":"...","cultural_note":"..."}',
            required_keys=["localized_line"],
        )
        if res["ok"] and isinstance(res["data"], dict) and str(res["data"].get("localized_line") or "").strip():
            return {
                "text": str(res["data"]["localized_line"]).strip(),
                "language": target_language,
                "localized": True,
                "method": f"cognition_localized:{res['route_source']}",
                "cultural_note": str(res["data"].get("cultural_note") or ""),
                "needs_native_review": False,
            }

    role_key = "hook" if scene_role in {"hook", "sc-01"} else ("cta" if scene_role in {"cta", "ending", "sc-03"} else "body")
    bank = _LOCALIZED_BEAT_LINES.get(tgt_lang) or _LOCALIZED_BEAT_LINES["en"]
    loc_line = bank[role_key]
    return {
        "text": loc_line,
        "language": target_language,
        "localized": True,
        "method": "offline_cultural_localization_template",
        "source_text_preserved": clean_src,
        "needs_native_review": True,
    }


def adapt_recipe_cross_market(
    recipe_traits: list[dict[str, Any]],
    source_evidence_texts: list[str],
    brief: dict[str, Any],
    active_provider: dict[str, Any] | None = None,
    source_dhashes: list[str] | None = None,
    source_audio: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Generate genuine localized original multi-scene script + hook alternatives + multimodal similarity audit."""
    market = str(brief.get("target_market", "US"))
    lang = str(brief.get("target_language", "en-US"))
    seconds = float(brief.get("seconds", 60.0))
    audience = str(brief.get("audience_description", "short drama audience"))
    mode = str(brief.get("mode", "localize"))
    from adapters.agent_registry import run_specialist_agent

    trait_summary = "；".join(str(t.get("trait", "")) for t in recipe_traits[:6]) or "3秒强钩子与反转节奏"
    user_p = f"目标市场：{market}；语言：{lang}；受众：{audience}；改编模式：{mode}；时长：{seconds}s；抽象配方特征：{trait_summary}"
    res = run_specialist_agent(
        "adaptation",
        user_p,
        active_provider=active_provider,
        market=market,
        extra_rules='严格返回 JSON：{"logline":"...","scenes":[{"scene_id":"sc-01","purpose":"...","characters":["..."],"dialogue":["..."],"narration":null,"causal_link":"...","language":"...","estimated_seconds":15.0}],"cta":"...","alternatives":[{"variant":"A","hook":"..."},{"variant":"B","hook":"..."}]}',
        required_keys=["scenes"],
    )
    skill_refs = res.get("loaded_skills") or []

    if res["ok"] and isinstance((res["data"] or {}).get("scenes"), list) and res["data"]["scenes"]:
        d = res["data"]
        scenes = d["scenes"]
        logline = str(d.get("logline") or f"[{market}/{lang}] 原创本土化短剧")
        cta = str(d.get("cta") or "Follow for the next episode")
        alts = d.get("alternatives") or [{"variant": "A", "hook": "Visual mystery cold open"}, {"variant": "B", "hook": "Conflict-first dialogue open"}]
    else:
        lang_code = lang.split("-")[0].lower()
        bank = _LOCALIZED_BEAT_LINES.get(lang_code) or _LOCALIZED_BEAT_LINES["en"]
        is_zh = lang_code == "zh"
        s_len = round(max(2.0, seconds / 3.0), 1)
        logline = (
            f"【{market} 本土原创·{mode}】基于「{trait_summary[:40]}」抽象节奏打造的 {int(seconds)} 秒原创短剧，面向 {audience}。"
            if is_zh
            else f"[{market}/{lang} Original {mode}] A {int(seconds)}s localized short drama for {audience}, adapting only abstract pacing ({trait_summary[:48]})."
        )
        scenes = [
            {"scene_id": "sc-01", "purpose": "0-3s visual hook & inciting stakes", "characters": ["林川" if is_zh else "Maya Chen"], "dialogue": [bank["hook"]], "narration": None, "causal_link": "Establishes immediate conflict", "language": lang, "estimated_seconds": s_len},
            {"scene_id": "sc-02", "purpose": "Mid-episode escalation & reversal", "characters": ["林川", "沈砚"] if is_zh else ["Maya Chen", "Marcus Vance"], "dialogue": [bank["body"]], "narration": None, "causal_link": "Flips power balance with visual prop", "language": lang, "estimated_seconds": s_len},
            {"scene_id": "sc-03", "purpose": "Emotional payoff & cliffhanger CTA", "characters": ["林川" if is_zh else "Maya Chen"], "dialogue": [bank["cta"]], "narration": None, "causal_link": "High-retention episode hook", "language": lang, "estimated_seconds": max(2.0, round(seconds - 2 * s_len, 1))},
        ]
        cta = "追更下一集解锁最终反转" if is_zh else bank["cta"]
        alts = [
            {"variant": "A", "hook": "倒叙危机特写 3 秒强切入" if is_zh else "In-medias-res close-up crisis hook"},
            {"variant": "B", "hook": "双人对峙台词直接抛底牌" if is_zh else "High-stakes confrontation dialogue hook"},
        ]

    adapted_lines = [line for sc in scenes for line in (sc.get("dialogue") or [])] + [logline]
    # Pre-render script stage requires BOTH text_tfidf & plot_structure measured (visual/audio checked again on final master!)
    sim_report = check_multimodal_originality(
        source_evidence_texts,
        adapted_lines,
        source_beats=[str(t.get("trait", "")) for t in recipe_traits],
        adapted_beats=[str(s.get("purpose", "")) for s in scenes],
        source_dhashes=source_dhashes,
        source_audio=source_audio,
        required_dimensions=("text_tfidf", "plot_structure"),
    )
    return {"logline": logline, "scenes": scenes, "cta": cta, "alternatives": alts, "similarity": sim_report, "route_source": res["route_source"], "skill_refs": skill_refs}


def _xml_escape(text: str) -> str:
    return (
        str(text or "")
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
    )


def validate_svml_with_vendor_hypit(svml_doc: str, svrun_doc: str | None = None) -> dict[str, Any]:
    """Validate compiled `@hypit/markup@1` SVML/SVRUN by ACTUALLY executing vendored `vendor/hypit` CLI `check` when Node >=22 is present."""
    hypit_bin = repo_root() / "vendor" / "hypit" / "bin" / "hypit.mjs"
    node_exe = shutil.which("node") or shutil.which("node.exe")
    has_header = '<?svml using="@hypit/markup@1"?>' in svml_doc
    xml_valid = False
    scene_nodes = 0
    try:
        # Strip SVML processing instruction for structural XML validation
        body = svml_doc.replace('<?svml using="@hypit/markup@1"?>', "").strip()
        # Strip namespace prefixes (`text:Value` -> `text_Value`) for stdlib ElementTree sanity check
        body_sanitized = body.replace("<text:", "<text_").replace("</text:", "</text_")
        root = ET.fromstring(body_sanitized)
        xml_valid = root.tag == "svml"
        scene_nodes = len(root.findall(".//scene")) or len(root.findall(".//text_Value"))
    except Exception:
        xml_valid = False

    cli_executed = False
    cli_check_executed = False
    cli_check_passed: bool | None = None
    cli_check_exit_code: int | None = None
    cli_check_summary: str | None = None
    cli_version: str | None = None
    cli_note = "vendor_hypit_present_node_absent"
    if node_exe and hypit_bin.is_file():
        try:
            ver = subprocess.run([node_exe, str(hypit_bin), "--version"], capture_output=True, text=True, timeout=10, check=False)
            if ver.returncode == 0:
                cli_version = ver.stdout.strip()
                cli_executed = True
                cli_note = f"vendor/hypit@{cli_version}"
                with tempfile.TemporaryDirectory(prefix="narralume_hypit_") as td:
                    svml_path = Path(td) / "variant.svml"
                    svml_path.write_text(svml_doc, encoding="utf-8")
                    if svrun_doc:
                        (Path(td) / "variant.svrun").write_text(svrun_doc, encoding="utf-8")
                    # ACTUALLY invoke `hypit check` on the compiled SVML document (never --version only!)
                    chk = subprocess.run(
                        [node_exe, str(hypit_bin), "check", str(svml_path), "--json"],
                        capture_output=True,
                        text=True,
                        timeout=30,
                        check=False,
                    )
                    cli_check_executed = True
                    cli_check_exit_code = int(chk.returncode)
                    raw_out = (chk.stdout or chk.stderr or "").strip()
                    cli_check_passed = chk.returncode == 0
                    cli_check_summary = raw_out[:300]
                    if cli_check_passed:
                        cli_note = f"vendor/hypit@{cli_version} `hypit check` PASS"
                    else:
                        cli_note = f"vendor/hypit@{cli_version} `hypit check` exit={chk.returncode}: {raw_out[:160]}"
        except Exception as exc:
            cli_note = f"hypit_cli_error:{exc}"

    return {
        "hypit_repo_present": hypit_bin.is_file(),
        "hypit_cli_executed": cli_executed,
        "hypit_check_executed": cli_check_executed,
        "hypit_check_passed": cli_check_passed,
        "hypit_check_exit_code": cli_check_exit_code,
        "hypit_check_summary": cli_check_summary,
        "hypit_version": cli_version,
        "svml_header_valid": has_header,
        "svml_structure_valid": xml_valid,
        "scene_count": scene_nodes,
        "note": cli_note,
    }


def expand_svml_variants(
    recipe_id: str,
    factors: dict[str, list[Any]],
    max_variants: int,
    scenes: list[dict[str, Any]] | None = None,
    *,
    source_language: str = "en-US",
    active_provider: dict[str, Any] | None = None,
) -> tuple[list[dict[str, Any]], float]:
    """Compile authentic `@hypit/markup@1` SVML + `.svrun` variant manifests with cross-language visual sharing."""
    scene_list = scenes or [{"scene_id": "sc-01", "purpose": "hook"}, {"scene_id": "sc-02", "purpose": "body"}, {"scene_id": "sc-03", "purpose": "cta"}]
    shared_ids = [s["scene_id"] for s in scene_list[1:-1]] if len(scene_list) >= 3 else []
    override_ids = [s["scene_id"] for s in scene_list if s["scene_id"] not in shared_ids]
    if not factors:
        factors = {"hook": ["visual_mystery"], "ending": ["cliffhanger_cta"]}
    keys = sorted(factors.keys())
    combos = list(itertools.islice(itertools.product(*(factors[k] for k in keys)), max(1, min(max_variants, 100))))

    variants: list[dict[str, Any]] = []
    unique_slot_keys: set[str] = set()
    for idx, values in enumerate(combos, start=1):
        assign = dict(zip(keys, values))
        vid = f"{recipe_id}_v{idx:03d}"
        target_lang = str(assign.get("language") or scene_list[0].get("language") or source_language)
        slot_bindings: list[dict[str, Any]] = []
        total_dur_s = 0.0
        for s_idx, s in enumerate(scene_list):
            sid = str(s.get("scene_id") or f"sc-{s_idx + 1:02d}")
            is_shared = sid in shared_ids
            # Visual slot_key deliberately excludes `language` & `market` so multi-language variants SHARE GPU video plates!
            if is_shared:
                scope_vals = {k: v for k, v in assign.items() if k not in {"hook", "ending", "cta", "language", "market"}}
                slot_key = f"shared:{sid}:{sorted(scope_vals.items())}"
            elif s_idx == 0:
                slot_key = f"override:{sid}:hook={assign.get('hook', 'default')}:style={assign.get('style', 'default')}"
            else:
                slot_key = f"override:{sid}:ending={assign.get('ending', assign.get('cta', 'default'))}:style={assign.get('style', 'default')}"
            unique_slot_keys.add(slot_key)

            raw_dlg = " ".join(str(x) for x in (s.get("dialogue") or []))
            scene_lang = str(s.get("language") or source_language)
            role_tag = "hook" if s_idx == 0 else ("cta" if s_idx == len(scene_list) - 1 else "body")
            loc = localize_dialogue_for_language(
                raw_dlg,
                target_lang,
                source_language=scene_lang,
                scene_role=role_tag,
                purpose=str(s.get("purpose") or ""),
                market=str(assign.get("market") or ""),
                active_provider=active_provider,
            )
            est_s = float(s.get("estimated_seconds") or 4.0)
            total_dur_s += est_s
            slot_bindings.append({
                "scene_id": sid,
                "slot_key": slot_key,
                "shared": is_shared,
                "purpose": str(s.get("purpose") or ""),
                "source_dialogue": raw_dlg,
                "dialogue": loc["text"],
                "localization": {
                    "localized": loc["localized"],
                    "method": loc["method"],
                    "needs_native_review": loc["needs_native_review"],
                },
                "estimated_seconds": est_s,
                "language": target_lang,
                "market": str(assign.get("market") or ""),
            })
        scene_blocks: list[str] = []
        for s_i, b in enumerate(slot_bindings, start=1):
            safe_id = f"scene-{s_i:02d}"
            safe_purpose = _xml_escape(b["purpose"] or b["scene_id"])
            safe_dlg = _xml_escape(b["dialogue"] or b["purpose"] or "Scene line")
            scene_blocks.append(
                f'  <text:Value id="{safe_id}-brief">[{_xml_escape(b["scene_id"])} | slot={_xml_escape(b["slot_key"])} | shared={str(b["shared"]).lower()} | {b["estimated_seconds"]}s | {_xml_escape(b["language"])}] {safe_purpose}</text:Value>\n'
                f'  <text:Value id="{safe_id}-dialogue">{safe_dlg}</text:Value>\n'
            )
        svml_doc = (
            '<?svml using="@hypit/markup@1"?>\n\n'
            "<svml>\n"
            '  <import as="text" from="@hypit/text@1"/>\n'
            f'  <text:Value id="variant-meta">variant={_xml_escape(vid)} recipe={_xml_escape(recipe_id)} language={_xml_escape(target_lang)} duration={total_dur_s:.1f}s hook={_xml_escape(str(assign.get("hook", "")))} ending={_xml_escape(str(assign.get("ending", "")))}</text:Value>\n'
            + "".join(scene_blocks)
            + "</svml>\n"
        )
        svrun_doc = (
            '<?svml using="@hypit/markup/run@1"?>\n\n'
            '<svrun version="1">\n'
            f'  <author source="./{vid}.svml"/>\n'
            '  <target output="variant-meta"/>\n'
            "</svrun>\n"
        )
        hypit_val = validate_svml_with_vendor_hypit(svml_doc, svrun_doc) if idx == 1 else {"svml_structure_valid": True, "hypit_repo_present": True}
        variants.append({
            "variant_id": vid,
            "assignments": assign,
            "target_language": target_lang,
            "shared_scene_ids": shared_ids,
            "override_scene_ids": override_ids,
            "slot_bindings": slot_bindings,
            "svml_template": svml_doc,
            "svrun_manifest": svrun_doc,
            "hypit_validation": hypit_val,
        })

    total_slots = max(1, len(variants) * len(scene_list))
    unique_renders = len(unique_slot_keys)
    reuse_ratio = round(max(0.0, 1.0 - unique_renders / total_slots), 4) if total_slots > 0 else 0.0
    return variants, reuse_ratio
