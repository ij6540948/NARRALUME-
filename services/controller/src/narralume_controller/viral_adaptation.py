"""Thin viral deep-adaptation orchestration: dynamic skill/genre-card routing, desensitized contracts, anti-reskin 409 gate & cross-episode adapt-plan."""
from __future__ import annotations

import json
import re
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import yaml
from fastapi import HTTPException
from sqlalchemy.orm import Session

from . import rights
from .helpers import emit_event, load_config
from .models import (
    AdaptationModel,
    ProjectModel,
    RecipeModel,
    ReferenceModel,
    SeriesModel,
)
from .paths import find_resource

_FRONTMATTER_RE = re.compile(r"^---\s*\n(.*?)\n---\s*\n?(.*)$", re.DOTALL)


def _routing_cfg(cfg: dict[str, Any] | None = None) -> dict[str, Any]:
    return dict((cfg or load_config("viral.json")).get("adaptation_skill_routing") or {})


def _to_skill_rel(vendor_rel: str) -> str | None:
    parts = [p for p in str(vendor_rel).strip().replace("\\", "/").split("/") if p]
    if not parts:
        return None
    found = find_resource(*parts)
    if found is None or not found.is_file():
        return None
    return ("../../../" + "/".join(parts[1:])) if parts[0] == "vendor" else str(found)


def _parse_genre_card(path: Path, vendor_dir_rel: str) -> dict[str, Any]:
    raw = path.read_text(encoding="utf-8", errors="replace")
    meta, body = {}, raw
    if m := _FRONTMATTER_RE.match(raw):
        try:
            parsed = yaml.safe_load(m.group(1))
            meta = parsed if isinstance(parsed, dict) else {}
        except yaml.YAMLError:
            meta = {}
        body = m.group(2)
    summary = next((ln.strip().lstrip("#>-* ").strip() for ln in body.splitlines() if ln.strip() and not ln.strip().startswith("#")), "")[:160]
    vendor_rel = f"{vendor_dir_rel.rstrip('/')}/{path.name}"
    aliases = [str(a).strip() for a in (meta.get("aliases") or []) if str(a).strip()]
    return {"id": path.stem, "name": str(meta.get("genre") or path.stem).strip(), "aliases": aliases, "form": str(meta.get("form") or "").strip(), "summary": summary, "vendor_path": vendor_rel, "skill_rel": _to_skill_rel(vendor_rel)}


def discover_genre_cards(cfg: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    """Dynamically scan vendor genre-cards/*.md without hardcoding card filenames."""
    dir_rel = str(_routing_cfg(cfg).get("genre_cards_dir") or "vendor/drama-skills/skills/short-drama-develop/references/genre-cards")
    cards_dir = find_resource(*[p for p in dir_rel.replace("\\", "/").split("/") if p])
    if cards_dir is None or not cards_dir.is_dir():
        return []
    return [_parse_genre_card(p, dir_rel) for p in sorted(cards_dir.glob("*.md"), key=lambda x: x.stem)]


def resolve_genre_card(target_genre: str | None, cfg: dict[str, Any] | None = None) -> dict[str, Any] | None:
    needle = str(target_genre or "").strip().lower()
    if not needle:
        return None
    for card in discover_genre_cards(cfg):
        tokens = {card["id"].lower(), card["name"].lower(), *(a.lower() for a in card.get("aliases") or [])}
        if needle in tokens:
            return card
    return None


def is_reference_authorized_remake(ref: ReferenceModel, cfg: dict[str, Any] | None = None) -> bool:
    allowed = set(_routing_cfg(cfg).get("authorized_permissions") or ("owned", "licensed"))
    rec = rights.reference_rights_record(ref)
    if rec.get("revoked") or ref.permission == "revoked" or rights.is_record_expired(rec):
        return False
    return str(ref.permission or "") in allowed


def refs_all_authorized_remake(refs: list[ReferenceModel], cfg: dict[str, Any] | None = None) -> bool:
    return bool(refs) and all(is_reference_authorized_remake(r, cfg) for r in refs)


def resolve_adaptation_skills(
    mode: str,
    refs: list[ReferenceModel],
    *,
    target_genre: str | None = None,
    role: str = "adapt",
    cfg: dict[str, Any] | None = None,
) -> list[str]:
    """Dynamically resolve verified vendor skill paths per mode, rights status, role & target genre."""
    routing = _routing_cfg(cfg)
    remake_modes = set(routing.get("authorized_remake_modes") or ("faithful_ip", "licensed_remake"))
    mode_skills = routing.get("mode_skills") or {}
    if role == "series_adapt_plan":
        raw_paths = list(routing.get("series_adapt_plan_skills") or [])
    elif mode in remake_modes:
        if not refs_all_authorized_remake(refs, cfg):
            raise HTTPException(status_code=403, detail={"code": "remake_rights_required", "message": "忠实翻拍/授权改编模式仅允许全部参考素材均为自有（owned）或正式授权（licensed）"})
        raw_paths = list(mode_skills.get(mode) or [])
    else:
        raw_paths = [*list(routing.get("default_deep_skills") or []), *list(mode_skills.get(mode) or [])]
    resolved = [rel for p in raw_paths if (rel := _to_skill_rel(p))]
    if (card := resolve_genre_card(target_genre, cfg)) and card.get("skill_rel"):
        resolved.append(str(card["skill_rel"]))
    return list(dict.fromkeys(resolved))


def desensitize_reference_dna(ref: ReferenceModel) -> dict[str, Any]:
    """Extract abstract structural DNA only; never leaks raw original dialogue or shot transcripts."""
    study = (ref.analysis_data or {}).get("study") if isinstance((ref.analysis_data or {}).get("study"), dict) else {}
    beats = [{k: b.get(k) for k in ("from", "to", "role", "why", "feeling") if k in b} for b in (study.get("beats") or []) if isinstance(b, dict)]
    bone = study.get("bone_vs_skin") if isinstance(study.get("bone_vs_skin"), dict) else {}
    return {
        "reference_id": ref.id, "permission": ref.permission, "genre": study.get("genre") or "", "want": study.get("want") or "",
        "hook_3s": study.get("hook_3s"), "narrative_engine": study.get("narrative_engine"), "rhythm_metrics": study.get("rhythm_metrics"),
        "reusable_modules": study.get("reusable_modules") or [], "abstract_bones": bone.get("abstract_bones") or [],
        "keep_techniques": [{k: it.get(k) for k in ("name", "how", "fits", "fails", "swap") if k in it} for it in (study.get("keep") or []) if isinstance(it, dict)],
        "beat_skeleton": beats,
        "forbidden_skin": list(dict.fromkeys([*(study.get("avoid") or []), *(bone.get("proprietary_skin") or [])])),
    }


def build_adaptation_contract(db: Session, project: ProjectModel, references: list[ReferenceModel]) -> dict[str, Any] | None:
    """Build desensitized adaptation_contract.json payload from project.settings & real RecipeModel."""
    s = dict(project.settings or {})
    prod_setup = dict(s.get("production_setup") or {})
    recipe_id = str(s.get("recipe_id") or prod_setup.get("recipe_id") or "").strip() or None
    adaptation_id = str(s.get("adaptation_id") or "").strip() or None
    blueprint = s.get("adaptation_blueprint")
    rec = db.get(RecipeModel, recipe_id) if recipe_id else None
    adapt = db.get(AdaptationModel, adaptation_id) if adaptation_id else None
    if rec is None and adapt is not None:
        rec = db.get(RecipeModel, adapt.recipe_id)
        recipe_id = rec.id if rec else adapt.recipe_id
    if not any([rec, adapt, blueprint, prod_setup, references]):
        return None
    authorized_remake = refs_all_authorized_remake(references) if references else False
    brief = dict((adapt.brief or {}) if adapt else {})
    forbidden_skin = list(dict.fromkeys([*(rec.originality_constraints if rec else []), *(x for r in references for x in desensitize_reference_dna(r).get("forbidden_skin", []))]))
    return {
        "contract_version": "s6.adaptation_contract.v1", "project_id": project.id, "recipe_id": recipe_id,
        "recipe_revision": int(rec.revision) if rec else None, "adaptation_id": adaptation_id, "variant_id": s.get("variant_id"),
        "mode": s.get("adaptation_mode") or brief.get("requested_mode") or brief.get("mode") or prod_setup.get("strategy"),
        "target_genre": s.get("target_genre") or brief.get("target_genre"),
        "authorized_remake": authorized_remake, "anti_backflow_enforced": bool(references) and not authorized_remake,
        "production_setup": prod_setup, "traits": list(rec.traits or []) if rec else [],
        "originality_constraints": list(rec.originality_constraints or []) if rec else [], "conflicts": list(rec.conflicts or []) if rec else [],
        "forbidden_proprietary_skin": forbidden_skin, "adaptation_blueprint": blueprint,
        "reference_dna_summary": [desensitize_reference_dna(r) for r in references],
    }


def render_reference_md(references: list[ReferenceModel], contract: dict[str, Any] | None = None) -> str:
    """Render reference.md for director_dir: full source ONLY for owned/licensed refs; desensitized DNA otherwise."""
    sections, traits = [], (contract or {}).get("traits") or []
    for ref in references:
        if is_reference_authorized_remake(ref):
            study = (ref.analysis_data or {}).get("study")
            block = (ref.video_md or "") + (f"\n\n## 剧本深拆\n{json.dumps(study, ensure_ascii=False)}" if study else "")
            sections.append(block.strip())
        else:
            ref_traits = [t.get("trait") for t in traits if isinstance(t, dict) and t.get("source_reference_id") == ref.id and t.get("trait")]
            payload = {"desensitized_dna": desensitize_reference_dna(ref), "abstract_traits": ref_traits, "notice": "未授权参考已强制脱敏：严禁回流原片台词、人名、场景或逐镜照搬。"}
            sections.append("## 脱敏结构基因（仅学骨架，严禁原片外皮回流）\n" + json.dumps(payload, ensure_ascii=False, indent=2))
    return "\n\n".join(s for s in sections if s)


def normalize_originality_result(raw_version: dict[str, Any]) -> dict[str, Any]:
    """Normalize 8-dimension anti-reskin audit output with strict skin-swap & distance consistency."""
    findings = list(raw_version.get("findings") or raw_version.get("checks") or [])
    too_close = [f for f in findings if isinstance(f, dict) and f.get("level") == "太像了"]
    skin_flag = bool(raw_version.get("skin_swap_detected", False)) or any(f.get("item") == "人设名字与外皮换壳风险" for f in too_close) or len(too_close) >= 2
    raw_score = raw_version.get("structural_distance_score")
    score = max(1, min(5, round(raw_score))) if isinstance(raw_score, (int, float)) else (1 if skin_flag else (2 if too_close else 4))
    raw_verdict = str(raw_version.get("originality_verdict") or "").strip()
    verdict = "blocked_shallow_reskin" if (skin_flag or raw_verdict in {"fail", "blocked_shallow_reskin"}) else ("needs_rewrite" if (too_close or raw_verdict == "needs_rewrite" or score <= 2) else "pass")
    directives = list(dict.fromkeys([*(str(x).strip() for x in (raw_version.get("rewrite_directives") or []) if str(x).strip()), *(str(f.get("fix") or "").strip() for f in too_close if str(f.get("fix") or "").strip())]))
    evidence = str(raw_version.get("skin_swap_evidence") or "").strip() or ("；".join(str(f.get("why") or f.get("item") or "") for f in too_close if f.get("why") or f.get("item")) if too_close else "")
    return {"findings": findings, "checks": findings, "skin_swap_detected": skin_flag, "skin_swap_evidence": evidence, "originality_verdict": verdict, "structural_distance_score": score, "rewrite_directives": directives, "seen": False}


def assert_adaptation_originality_gate(db: Session, adapt: AdaptationModel, *, exclusions: list[str] | None = None) -> None:
    """Hard HTTP 409 gate blocking unverified or shallow-reskin adaptations of non-owned/non-licensed references."""
    rec = db.get(RecipeModel, adapt.recipe_id)
    if rec is None or not rec.analysis_revision_ids:
        return
    cfg = load_config("viral.json")
    refs = [r for i in rec.analysis_revision_ids if (r := db.get(ReferenceModel, i)) is not None]
    if not refs or refs_all_authorized_remake(refs, cfg):
        return
    excluded = set(exclusions or [])
    selected = [a for a in (adapt.alternatives or []) if a.get("variant_id") not in excluded]
    unchecked = [str(a.get("variant_id")) for a in selected if not isinstance(a.get("original"), dict) or not (a["original"].get("findings") or a["original"].get("checks"))]
    if unchecked:
        raise HTTPException(status_code=409, detail={"code": "originality_check_required", "message": "未授权参考改编开拍前必须先完成反洗稿原创度体检", "variant_ids": unchecked})
    gate_cfg = dict(cfg.get("originality_gate") or {})
    blocked_verdicts = set(gate_cfg.get("blocked_verdicts") or ("fail", "blocked_shallow_reskin"))
    blocked_levels = set(gate_cfg.get("blocked_item_levels") or ("太像了",))
    blocked_ids, directives = [], []
    for a in selected:
        orig = a.get("original") or {}
        findings = orig.get("findings") or orig.get("checks") or []
        has_close = any(isinstance(f, dict) and f.get("level") in blocked_levels for f in findings)
        if bool(orig.get("skin_swap_detected")) or str(orig.get("originality_verdict") or "") in blocked_verdicts or has_close:
            blocked_ids.append(str(a.get("variant_id")))
            directives.extend(str(x).strip() for x in (orig.get("rewrite_directives") or []) if str(x).strip())
            directives.extend(str(f.get("fix") or "").strip() for f in findings if isinstance(f, dict) and f.get("level") in blocked_levels and str(f.get("fix") or "").strip())
    if blocked_ids:
        raise HTTPException(status_code=409, detail={"code": "shallow_reskin_blocked", "message": "检测到浅层换名/换壳洗稿风险，请按诊断意见深度重构后再开拍", "variant_ids": blocked_ids, "rewrite_directives": list(dict.fromkeys(directives))})


def build_public_study_summary_md(ref: ReferenceModel, *, title: str | None = None, summary: str | None = None, source_url: str | None = None, tags: list[str] | None = None) -> tuple[str, str, str, list[str]]:
    """Build lawful public metadata/abstract text summary without ever downloading media."""
    data = ref.analysis_data or {}
    clean_title, clean_url, clean_summary = str(title or data.get("title") or "").strip(), str(source_url or data.get("url") or "").strip(), str(summary or data.get("summary") or "").strip()
    clean_tags = list(dict.fromkeys(str(t).strip() for t in (tags or []) if str(t).strip()))
    if not clean_title and not clean_summary:
        raise HTTPException(status_code=422, detail={"code": "public_metadata_required", "message": "请至少提供公开标题或内容摘要后再进入深拆准备"})
    lines = [f"# {clean_title or '公开参考元数据摘要'}", "", "- 来源类型：public_metadata（仅公开元数据与抽象摘要，未下载原视频）"]
    if clean_url:
        lines.append(f"- 公开链接：{clean_url}")
    if clean_tags:
        lines.append(f"- 公开标签：{'、'.join(clean_tags)}")
    lines += ["", "## 公开内容摘要", clean_summary or f"基于公开标题「{clean_title}」及元数据信息整理的结构研究样本。"]
    return "\n".join(lines), clean_title or "公开参考元数据摘要", clean_url, clean_tags


def build_series_adapt_plan(db: Session, series: SeriesModel, paired_refs: list[tuple[int, ReferenceModel]], req: Any, consult_fn: Callable[..., dict[str, Any]]) -> dict[str, Any]:
    """Generate cross-episode series_dna & adapted_series_bible via series-engine & Chinese-series skills."""
    from . import series_ledger

    bible = series_ledger.normalize_story_bible(series.story_bible)
    refs = [r for _, r in paired_refs]
    if not refs and not bible.get("reference_bible") and not str(req.request or "").strip():
        raise HTTPException(status_code=409, detail={"code": "no_series_references", "message": "该剧集尚无参考拆解资料或改编要求，请先导入参考或填写改编方向"})
    extra_skills = resolve_adaptation_skills(req.mode, refs, target_genre=req.target_genre, role="series_adapt_plan")
    context = {
        "series": {"series_id": series.id, "title": series.title, "logline": series.logline, "genre": series.genre},
        "target_genre": req.target_genre, "target_market": req.target_market, "language": req.language, "mode": req.mode,
        "episode_count": int(req.episode_count or max(len(paired_refs), 3)), "keep_locks": req.keep_locks, "reinvent_targets": req.reinvent_targets,
        "reference_bible": bible.get("reference_bible") or {}, "episode_reference_dna": [{"episode_number": n, **desensitize_reference_dna(r)} for n, r in paired_refs],
    }
    answer = consult_fn("series_adapt_plan", series.id, context, str(req.request or "").strip() or "基于参考剧集的结构基因，跨集重构一部全新原创连续剧总纲与分集卡", req.handoff, req.answer, extra_skills=extra_skills)
    if req.handoff:
        return answer
    adapted_bible = {**dict(answer.get("adapted_series_bible") or {}), "target_genre": req.target_genre, "target_market": req.target_market, "language": req.language, "mode": req.mode, "keep_locks": list(req.keep_locks or []), "reinvent_targets": list(req.reinvent_targets or []), "updated_at": datetime.now(UTC).isoformat()}
    bible["series_dna"], bible["adapted_series_bible"] = dict(answer.get("series_dna") or {}), adapted_bible
    series.story_bible = bible
    emit_event(db, "series.adapt_plan.generated", {"series_id": series.id, "target_genre": req.target_genre, "episode_cards": len(adapted_bible.get("episode_cards") or []), "skills_count": len(extra_skills)})
    return {"series_id": series.id, "target_genre": req.target_genre, "target_market": req.target_market, "mode": req.mode, "skills_loaded": extra_skills, "series_dna": bible["series_dna"], "adapted_series_bible": adapted_bible}
