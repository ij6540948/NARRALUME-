"""Cross-market localization & authentic `vendor/hypit` `@hypit/markup@1` SVML/SVRUN runtime bridge.

Strict anti-fabrication rules (`spec/施工总则.md` R13 & §5.2):
- NEVER substitutes unrelated canned boilerplate dialogue and claims localization succeeded!
- When an active AI brain is available, invokes `subtitle_localization_editor` & `adaptation` specialist Agents.
- When AI cognition is offline/unavailable, honestly marks `NEEDS_LOCALIZATION_HANDOFF` with a structured
  `handoff_envelope.v1` brief preserving exact source lines.
- Validates & plans SVML/SVRUN documents directly via unmodified `vendor/hypit/bin/hypit.mjs` (`check` + `plan`).
"""
from __future__ import annotations

import base64, itertools, json, os, re, shutil, subprocess, sys, tempfile, xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from adapters.cognition_router import is_live_cognition_available
from adapters.originality_audit import (
    check_multimodal_originality, check_originality_similarity, compute_image_dhash, compute_video_multiframe_dhashes,
)
from adapters.playbook_loader import repo_root
from adapters.studio_config import load_studio_settings

_PNG_1X1 = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=")


def _xml_escape(text: str) -> str:
    return str(text or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


def _find_hypit_node() -> str | None:
    """Locate a Node.js >= 22.15 binary (supporting `node:module.registerHooks` required by upstream vendor/hypit)."""
    candidates: list[str] = []
    if env_node := os.getenv("NARRALUME_NODE_BIN", "").strip():
        candidates.append(env_node)
    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        mp = Path(str(getattr(sys, "_MEIPASS")))
        for fn in (mp / "bin" / "node.exe", mp / "node.exe"):
            if fn.is_file() and str(fn) not in candidates:
                candidates.append(str(fn))
    for found in (shutil.which("node"), shutil.which("node.exe")):
        if found and found not in candidates:
            candidates.append(found)
    for cand in candidates:
        if not cand or (("/" in cand or "\\" in cand) and not Path(cand).is_file()):
            continue
        try:
            chk = subprocess.run([cand, "-e", "import('node:module').then(m=>process.exit(m.registerHooks?0:1))"], capture_output=True, timeout=5, check=False)
            if chk.returncode == 0:
                return cand
        except Exception:
            continue
    return candidates[0] if candidates and (("/" not in candidates[0] and "\\" not in candidates[0]) or Path(candidates[0]).is_file()) else None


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
    """Culturally localize dialogue via specialist AI Agent; honestly emit `handoff_envelope.v1` when offline (ZERO canned fake lines)."""
    src_lang = (source_language or "en-US").split("-")[0].lower()
    tgt_lang = (target_language or src_lang).split("-")[0].lower()
    clean_src = (text or "").strip()
    if not clean_src or tgt_lang == src_lang:
        return {
            "text": clean_src, "language": target_language, "localized": False,
            "localization_status": "SOURCE_LANGUAGE", "method": "same_language", "needs_native_review": False,
        }

    if is_live_cognition_available(active_provider) or active_provider:
        from adapters.agent_registry import run_specialist_agent

        res = run_specialist_agent(
            "subtitle_localization_editor",
            f"目标语言：{target_language}；目标市场：{market or target_language}；场次定位：{scene_role} ({purpose})；原台词：{clean_src}",
            active_provider=active_provider,
            market=market or "US",
            extra_rules='请完成多语字幕译制、口型时长匹配与文化本土化校对，不要生硬机翻。严格输出 JSON：{"localized_line":"...","cultural_note":"...","cues":[{"text":"..."}]}',
            required_keys=["localized_line"],
        )
        if res["ok"] and isinstance(res["data"], dict) and str(res["data"].get("localized_line") or "").strip():
            return {
                "text": str(res["data"]["localized_line"]).strip(),
                "language": target_language,
                "localized": True,
                "localization_status": "LOCALIZED_BY_AI",
                "agent_role": "subtitle_localization_editor",
                "method": f"cognition_localized:{res['route_source']}",
                "cultural_note": str(res["data"].get("cultural_note") or ""),
                "source_text_preserved": clean_src,
                "needs_native_review": False,
            }

    return {
        "text": clean_src,
        "language": target_language,
        "localized": False,
        "localization_status": "NEEDS_LOCALIZATION_HANDOFF",
        "method": "handoff_required_no_cognition",
        "source_text_preserved": clean_src,
        "needs_native_review": True,
        "handoff_envelope": {
            "schema": "handoff_envelope.v1",
            "capability": "localization.dialogue",
            "role": "subtitle_localization_editor",
            "source_language": source_language,
            "target_language": target_language,
            "target_market": market or target_language,
            "scene_role": scene_role,
            "purpose": purpose,
            "source_text": clean_src,
            "expected_output_schema": {"localized_line": "string", "cultural_note": "string"},
            "created_at": datetime.now(timezone.utc).isoformat(),
        },
    }


def adapt_recipe_cross_market(
    recipe_traits: list[dict[str, Any]],
    source_evidence_texts: list[str],
    brief: dict[str, Any],
    active_provider: dict[str, Any] | None = None,
    source_dhashes: list[str] | None = None,
    source_audio: dict[str, Any] | None = None,
) -> dict[str, Any]:
    market, lang, seconds = str(brief.get("target_market", "US")), str(brief.get("target_language", "en-US")), float(brief.get("seconds", 60.0))
    audience, mode = str(brief.get("audience_description", "short drama audience")), str(brief.get("mode", "localize"))
    raw_c = [str(c).strip() for c in (brief.get("constraints") or []) if str(c).strip()]
    cj = " ".join(raw_c).lower()
    c_dirs = {"lipsync_required": any(k in cj for k in ("口型", "lipsync")), "bilingual_subtitles": any(k in cj for k in ("双语", "bilingual", "硬字幕")), "cultural_localization": any(k in cj for k in ("文化", "本土", "本地化", "localize")), "raw_constraints": raw_c}
    from adapters.agent_registry import run_specialist_agent

    clean_traits = [str(t.get("trait", "")).strip() for t in recipe_traits[:12] if str(t.get("trait", "")).strip() and "NOT_RUN" not in str(t.get("trait", "")) and "未提供本地可解码" not in str(t.get("trait", ""))]
    trait_summary = "；".join(clean_traits) or "3秒强钩子与反转节奏"
    src_ctx = " | ".join(s.strip()[:160] for s in (source_evidence_texts or [])[:10] if s and s.strip())
    extra_ctx = (f"；制作约束：{'；'.join(raw_c)}" if raw_c else "") + (f"；参考片对白/字幕结构摘录（严禁原句照搬）：{src_ctx[:1000]}" if src_ctx else "")
    res = run_specialist_agent(
        "adaptation",
        f"目标市场：{market}；语言：{lang}；受众：{audience}；改编模式：{mode}；时长：{seconds}s；抽象配方特征：{trait_summary}{extra_ctx}",
        active_provider=active_provider,
        market=market,
        extra_rules='严格返回 JSON：{"logline":"...","scenes":[{"scene_id":"sc-01","purpose":"...","characters":["..."],"dialogue":["..."],"narration":null,"causal_link":"...","language":"...","estimated_seconds":15.0}],"cta":"...","alternatives":[{"variant":"A","hook":"..."},{"variant":"B","hook":"..."}]}',
        required_keys=["scenes"],
    )
    skill_refs = res.get("loaded_skills") or []
    adaptation_status = "COMPLETED_BY_AI"

    if res["ok"] and isinstance((res["data"] or {}).get("scenes"), list) and res["data"]["scenes"]:
        d = res["data"]
        scenes = d["scenes"]
        logline = str(d.get("logline") or f"[{market}/{lang}] 原创本土化短剧")
        cta = str(d.get("cta") or "Follow for the next episode")
        alts = d.get("alternatives") or [{"variant": "A", "hook": "Visual mystery cold open"}, {"variant": "B", "hook": "Conflict-first dialogue open"}]
    else:
        adaptation_status = "NEEDS_AI_HANDOFF_SKELETON"
        s_len = round(max(2.0, seconds / 3.0), 1)
        m_lbl = {"US": "北美", "EU": "欧洲", "JP": "日本", "KR": "韩国", "SEA": "东南亚", "CN": "中文"}.get(market, market)
        mode_lbl = {"structure_borrow": "结构借鉴", "theme_swap": "题材替换", "deep_rewrite": "深度重构", "localize": "跨文化改编", "multi_ref_fusion": "多参考融合", "creative_upgrade": "创意升级"}.get(mode, mode)
        logline = f"{m_lbl}市场 · {mode_lbl}（{int(seconds)} 秒）— 面向「{audience}」的原创结构骨架（承接节奏：{trait_summary[:44]}，待外接 AI 或人工补全本土台词）"
        scenes = [
            {"scene_id": "sc-01", "purpose": f"前 3 秒黄金视觉钩子（承接：{trait_summary[:28]}）", "characters": ["主角"], "dialogue": [], "narration": None, "causal_link": "快速抛出核心悬念与情绪利益点", "language": lang, "estimated_seconds": s_len, "needs_localization_handoff": True},
            {"scene_id": "sc-02", "purpose": "中段冲突升级与情绪反转", "characters": ["主角", "对手"], "dialogue": [], "narration": None, "causal_link": "扭转局势并推高观众好奇心", "language": lang, "estimated_seconds": s_len, "needs_localization_handoff": True},
            {"scene_id": "sc-03", "purpose": "高潮情绪释放与悬念收尾引导", "characters": ["主角"], "dialogue": [], "narration": None, "causal_link": "提升完播率与追剧/转化行动", "language": lang, "estimated_seconds": max(2.0, round(seconds - 2 * s_len, 1)), "needs_localization_handoff": True},
        ]
        cta = f"待按 {m_lbl}（{lang}）语境补全本土化结尾引导"
        alts = [{"variant": "A", "hook": "视觉危机冷开场（首帧直击异常画面与悬念）"}, {"variant": "B", "hook": "强冲突对白开场（前 3 秒台词直接抛出矛盾）"}]

    adapted_lines = [line for sc in scenes for line in (sc.get("dialogue") or []) if str(line or "").strip()] + ([logline] if adaptation_status == "COMPLETED_BY_AI" else [])
    sim_report = check_multimodal_originality(
        source_evidence_texts, adapted_lines,
        source_beats=[str(t.get("trait", "")) for t in recipe_traits],
        adapted_beats=[str(s.get("purpose", "")) for s in scenes],
        source_dhashes=source_dhashes, source_audio=source_audio,
        required_dimensions=("text_tfidf", "plot_structure"),
    )
    return {
        "logline": logline, "scenes": scenes, "cta": cta, "alternatives": alts,
        "similarity": sim_report, "route_source": res["route_source"],
        "adaptation_status": adaptation_status, "skill_refs": skill_refs, "constraint_directives": c_dirs,
    }


def validate_svml_with_vendor_hypit(svml_doc: str, svrun_doc: str | None = None, *, persist_dir: Path | None = None) -> dict[str, Any]:
    """Validate & plan `@hypit/markup@1` SVML/SVRUN via unmodified `vendor/hypit/bin/hypit.mjs` (`check` + `plan --json`)."""
    hypit_bin, node_exe = repo_root() / "vendor" / "hypit" / "bin" / "hypit.mjs", _find_hypit_node()
    has_header, xml_valid, scene_nodes = '<?svml using="@hypit/markup@1"?>' in svml_doc, False, 0
    try:
        body = re.sub(r"<(/?)(?:text|asset|seedance):", r"<\1hyp_", re.sub(r"=\{([^}]+)\}", r'="\1"', svml_doc.replace('<?svml using="@hypit/markup@1"?>', "").strip()))
        root = ET.fromstring(body)
        xml_valid = root.tag == "svml"
        scene_nodes = len(root.findall(".//hyp_ReferenceVideo")) or len(root.findall(".//hyp_Value"))
    except Exception:
        xml_valid = False

    cli_executed, cli_check_executed, cli_check_passed, cli_check_exit_code, cli_check_summary, cli_version = False, False, None, None, None, None
    cli_plan_executed, cli_plan_passed, cli_plan_summary, plan_graph = False, None, None, None
    cli_note = "vendor_hypit_present_node_absent"
    if node_exe and hypit_bin.is_file():
        try:
            ver = subprocess.run([node_exe, str(hypit_bin), "version"], capture_output=True, text=True, timeout=15, check=False)
            if ver.returncode != 0:
                ver = subprocess.run([node_exe, str(hypit_bin), "--version"], capture_output=True, text=True, timeout=15, check=False)
            if ver.returncode == 0:
                cli_version, cli_executed = ver.stdout.strip().splitlines()[0] if ver.stdout.strip() else "0.2.x", True
                tmp_ctx = None if persist_dir else tempfile.TemporaryDirectory(prefix="narralume_hypit_")
                tdp = Path(persist_dir) if persist_dir else Path(tmp_ctx.name)  # type: ignore[union-attr]
                tdp.mkdir(parents=True, exist_ok=True)
                try:
                    (tdp / "package.json").write_text('{"name":"narralume-batch","version":"0.0.0","private":true,"type":"module","hypit":{"project":true}}\n', encoding="utf-8")
                    if not (tdp / "plate.png").is_file():
                        (tdp / "plate.png").write_bytes(_PNG_1X1)
                    (tdp / "variant.svml").write_text(svml_doc, encoding="utf-8")
                    chk = subprocess.run([node_exe, str(hypit_bin), "check", "variant.svml", "--json"], cwd=str(tdp), capture_output=True, text=True, timeout=30, check=False)
                    cli_check_executed, cli_check_exit_code = True, int(chk.returncode)
                    cli_check_passed, cli_check_summary = chk.returncode == 0, (chk.stdout or chk.stderr or "").strip()[:300]
                    if svrun_doc:
                        (tdp / "variant.svrun").write_text(svrun_doc, encoding="utf-8")
                        pln = subprocess.run([node_exe, str(hypit_bin), "plan", "variant.svrun", "--json"], cwd=str(tdp), capture_output=True, text=True, timeout=30, check=False)
                        cli_plan_executed, cli_plan_passed, raw_pln = True, pln.returncode == 0, (pln.stdout or pln.stderr or "").strip()
                        cli_plan_summary = raw_pln[:300]
                        if pln.returncode == 0 and raw_pln.startswith("{"):
                            parsed = json.loads(raw_pln)
                            plan_graph = {"format": parsed.get("format"), "ok": bool(parsed.get("ok")), "target_count": int(parsed.get("targetCount") or 0), "request_count": int(parsed.get("requestCount") or 0), "request_issue_count": int(parsed.get("requestIssueCount") or 0), "needs": [{"id": n.get("id"), "output": n.get("output"), "operation": n.get("operation"), "kind": n.get("kind")} for n in (parsed.get("needs") or [])[:32]]}
                    cli_note = f"vendor/hypit@{cli_version} check={'PASS' if cli_check_passed else f'rc={chk.returncode}'}" + (f" plan={'PASS' if cli_plan_passed else f'rc={pln.returncode}'}" if cli_plan_executed else "")
                finally:
                    if tmp_ctx is not None:
                        tmp_ctx.cleanup()
        except Exception as exc:
            cli_note = f"hypit_cli_error:{exc}"

    return {
        "hypit_repo_present": hypit_bin.is_file(), "hypit_cli_executed": cli_executed, "hypit_check_executed": cli_check_executed,
        "hypit_check_passed": cli_check_passed, "hypit_check_exit_code": cli_check_exit_code, "hypit_check_summary": cli_check_summary,
        "hypit_plan_executed": cli_plan_executed, "hypit_plan_passed": cli_plan_passed, "hypit_plan_summary": cli_plan_summary,
        "hypit_plan_graph": plan_graph, "hypit_version": cli_version, "svml_header_valid": has_header,
        "svml_structure_valid": xml_valid, "scene_count": scene_nodes, "workspace_dir": str(persist_dir) if persist_dir else None, "note": cli_note,
    }


def expand_svml_variants(
    recipe_id: str,
    factors: dict[str, list[Any]],
    max_variants: int,
    scenes: list[dict[str, Any]] | None = None,
    *,
    source_language: str = "en-US",
    aspect: str | None = None,
    persist_root: Path | None = None,
    active_provider: dict[str, Any] | None = None,
) -> tuple[list[dict[str, Any]], float]:
    """Compile authentic `@hypit/markup@1` SVML + `.svrun` variant manifests validated & planned via `vendor/hypit`."""
    hyp_cfg = load_studio_settings().get("hypit_svml_defaults") or {}
    svml_model = str(hyp_cfg.get("video_model") or "mini")
    svml_res = str(hyp_cfg.get("resolution") or "720p")
    svml_aspect = str(aspect or hyp_cfg.get("default_aspect") or "9:16")
    svml_gen_audio = "true" if bool(hyp_cfg.get("generate_audio", False)) else "false"
    max_cap = int(hyp_cfg.get("max_variants_per_plan") or 100)

    scene_list = scenes or [{"scene_id": "sc-01", "purpose": "hook"}, {"scene_id": "sc-02", "purpose": "body"}, {"scene_id": "sc-03", "purpose": "cta"}]
    shared_ids = [s["scene_id"] for s in scene_list[1:-1]] if len(scene_list) >= 3 else []
    override_ids = [s["scene_id"] for s in scene_list if s["scene_id"] not in shared_ids]
    factors = factors or {"hook": ["visual_mystery"], "ending": ["cliffhanger_cta"]}
    keys = sorted(factors.keys())
    combos = list(itertools.islice(itertools.product(*(factors[k] for k in keys)), max(1, min(max_variants, max_cap))))

    variants, unique_slot_keys = [], set()
    for idx, values in enumerate(combos, start=1):
        assign = dict(zip(keys, values))
        vid = f"{recipe_id}_v{idx:03d}"
        target_lang = str(assign.get("language") or scene_list[0].get("language") or source_language)
        v_aspect = str(assign.get("aspect") or svml_aspect)
        slot_bindings, total_dur_s = [], 0.0
        for s_idx, s in enumerate(scene_list):
            sid, is_shared = str(s.get("scene_id") or f"sc-{s_idx + 1:02d}"), (str(s.get("scene_id") or f"sc-{s_idx + 1:02d}") in shared_ids)
            if is_shared:
                scope_vals = {k: v for k, v in assign.items() if k not in {"hook", "ending", "cta", "language", "market"}}
                slot_key = f"shared:{sid}:{sorted(scope_vals.items())}"
            elif s_idx == 0:
                scope_vals = {k: v for k, v in assign.items() if k not in {"ending", "cta", "language", "market"}}
                slot_key = f"override:{sid}:hook:{sorted(scope_vals.items())}"
            else:
                scope_vals = {k: v for k, v in assign.items() if k not in {"hook", "language", "market"}}
                slot_key = f"override:{sid}:ending:{sorted(scope_vals.items())}"
            unique_slot_keys.add(slot_key)

            raw_dlg = " ".join(str(x) for x in (s.get("dialogue") or []))
            role_tag = "hook" if s_idx == 0 else ("cta" if s_idx == len(scene_list) - 1 else "body")
            loc = localize_dialogue_for_language(raw_dlg, target_lang, source_language=str(s.get("language") or source_language), scene_role=role_tag, purpose=str(s.get("purpose") or ""), market=str(assign.get("market") or ""), active_provider=active_provider)
            est_s = float(s.get("estimated_seconds") or 4.0)
            total_dur_s += est_s
            slot_bindings.append({
                "scene_id": sid, "slot_key": slot_key, "shared": is_shared, "purpose": str(s.get("purpose") or ""),
                "visual_prompt": str(s.get("visual_prompt") or ""), "bound_ref_pack_ids": list(s.get("bound_ref_pack_ids") or []),
                "bound_ref_asset_ids": list(s.get("bound_ref_asset_ids") or []), "locked": bool(s.get("locked", False)),
                "lipsync_required": bool(s.get("lipsync_required", False)), "source_dialogue": raw_dlg, "dialogue": loc["text"],
                "localization": {k: v for k, v in loc.items() if k not in {"text", "language"}},
                "estimated_seconds": est_s, "language": target_lang, "market": str(assign.get("market") or ""),
            })
        scene_blocks, target_lines = [], []
        for s_i, b in enumerate(slot_bindings, start=1):
            dur_s = max(4, min(12, int(round(float(b["estimated_seconds"] or 5.0)))))
            prompt_body = f'[{b["scene_id"]} | slot={b["slot_key"]} | shared={str(b["shared"]).lower()} | {b["language"]}] {b["visual_prompt"] or b["purpose"] or b["scene_id"]} | {b["dialogue"] or b["purpose"] or "Scene visual"}'
            scene_blocks.append(f'  <text:Value id="scene-{s_i:02d}-prompt">{_xml_escape(prompt_body)}</text:Value>\n  <seedance:ReferenceVideo id="scene-{s_i:02d}-video" model="{_xml_escape(svml_model)}" prompt={{scene-{s_i:02d}-prompt}} duration="{dur_s}" resolution="{_xml_escape(svml_res)}" aspect-ratio="{_xml_escape(v_aspect)}" generate-audio="{svml_gen_audio}">\n    <seedance:Reference image={{base-plate}} person-reference="false"/>\n  </seedance:ReferenceVideo>\n')
            b["hypit_target_output"] = f"scene-{s_i:02d}-video.video"
            target_lines.append(f'  <target output="scene-{s_i:02d}-video.video"/>\n')
        svml_doc = '<?svml using="@hypit/markup@1"?>\n<svml>\n  <import as="asset" from="@hypit/media@1"/>\n  <import as="text" from="@hypit/text@1"/>\n  <import as="seedance" from="@hypit/seedance@1"/>\n  <asset:Image id="base-plate" src="./plate.png"/>\n' + f'  <text:Value id="variant-meta">variant={_xml_escape(vid)} recipe={_xml_escape(recipe_id)} language={_xml_escape(target_lang)} aspect={_xml_escape(v_aspect)} duration={total_dur_s:.1f}s hook={_xml_escape(str(assign.get("hook", "")))} ending={_xml_escape(str(assign.get("ending", "")))}</text:Value>\n' + "".join(scene_blocks) + "</svml>\n"
        svrun_doc = '<?svml using="@hypit/markup/run@1"?>\n<svrun version="1">\n  <author source="./variant.svml"/>\n' + "".join(target_lines) + "</svrun>\n"
        v_dir = (persist_root / vid) if persist_root else None
        hypit_val = validate_svml_with_vendor_hypit(svml_doc, svrun_doc, persist_dir=v_dir)
        variants.append({"variant_id": vid, "assignments": assign, "target_language": target_lang, "aspect": v_aspect, "shared_scene_ids": shared_ids, "override_scene_ids": override_ids, "slot_bindings": slot_bindings, "svml_template": svml_doc, "svrun_manifest": svrun_doc, "hypit_validation": hypit_val, "hypit_plan_graph": hypit_val.get("hypit_plan_graph")})

    total_slots = max(1, len(variants) * len(scene_list))
    reuse_ratio = round(max(0.0, 1.0 - len(unique_slot_keys) / total_slots), 4)
    return variants, reuse_ratio


__all__ = ["compute_image_dhash", "compute_video_multiframe_dhashes", "check_originality_similarity", "check_multimodal_originality", "localize_dialogue_for_language", "adapt_recipe_cross_market", "validate_svml_with_vendor_hypit", "expand_svml_variants"]
