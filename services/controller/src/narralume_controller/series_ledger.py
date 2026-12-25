"""Series three-tier dynamic state ledger (oh-story aligned), cross-episode character inheritance, and novel_index.py splitting."""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from fastapi import HTTPException
from sqlalchemy import asc, select
from sqlalchemy.orm import Session

from .helpers import emit_event
from .models import CharacterBibleModel, ProjectModel, SeriesModel
from .paths import find_resource


@dataclass
class CharacterView:
    id: str
    name: str
    role: str = "lead"
    appearance: str = ""
    costume: str = ""
    voice_profile: dict[str, Any] = field(default_factory=dict)
    ref_asset_ids: list[str] = field(default_factory=list)
    lora_lock_id: str | None = None
    series_id: str | None = None
    project_id: str | None = None
    inherited: bool = False


def series_characters(db: Session, project: ProjectModel) -> list[CharacterView]:
    """Return merged character bibles: episode-level overrides series-level shared assets, voices & LoRA locks."""
    own = list(db.scalars(select(CharacterBibleModel).where(CharacterBibleModel.project_id == project.id).order_by(asc(CharacterBibleModel.created_at))))
    shared: list[CharacterBibleModel] = []
    if project.series_id:
        shared = list(
            db.scalars(
                select(CharacterBibleModel)
                .where(CharacterBibleModel.series_id == project.series_id)
                .order_by(asc(CharacterBibleModel.created_at))
            )
        )
    by_name: dict[str, CharacterView] = {}
    for c in sorted(shared, key=lambda r: (r.project_id is not None, r.created_at)):
        if c.project_id == project.id:
            continue
        prev = by_name.get(c.name)
        by_name[c.name] = CharacterView(
            id=c.id, name=c.name, role=c.role or (prev.role if prev else "lead"),
            appearance=c.appearance or (prev.appearance if prev else ""),
            costume=c.costume or (prev.costume if prev else ""),
            voice_profile={**(prev.voice_profile if prev else {}), **(c.voice_profile or {})},
            ref_asset_ids=list(dict.fromkeys([*(c.ref_asset_ids or []), *(prev.ref_asset_ids if prev else [])])),
            lora_lock_id=c.lora_lock_id or (prev.lora_lock_id if prev else None),
            series_id=c.series_id, project_id=c.project_id, inherited=True,
        )
    for c in own:
        base = by_name.get(c.name)
        by_name[c.name] = CharacterView(
            id=c.id, name=c.name, role=c.role or (base.role if base else "lead"),
            appearance=c.appearance or (base.appearance if base else ""),
            costume=c.costume or (base.costume if base else ""),
            voice_profile={**(base.voice_profile if base else {}), **(c.voice_profile or {})},
            ref_asset_ids=list(dict.fromkeys([*(c.ref_asset_ids or []), *(base.ref_asset_ids if base else [])])),
            lora_lock_id=c.lora_lock_id or (base.lora_lock_id if base else None),
            series_id=c.series_id or project.series_id, project_id=c.project_id, inherited=False,
        )
    return list(by_name.values())


def find_series_character(db: Session, project: ProjectModel, name: str) -> CharacterView | None:
    return next((c for c in series_characters(db, project) if c.name == name), None)


def normalize_story_bible(raw: dict[str, Any] | None) -> dict[str, Any]:
    """Ensure three-tier story_bible structure (static_bible, confirmed_state, draft_updates) preserving legacy keys."""
    base = json.loads(json.dumps(raw or {}))
    static = dict(base.get("static_bible") or {})
    static.setdefault("world_rules", base.get("world_rules", ""))
    static.setdefault("glossary", dict(base.get("glossary") or {}))
    static.setdefault("style_lock", dict(base.get("style_lock") or {}))
    static.setdefault("themes", list(base.get("themes") or []))
    confirmed = dict(base.get("confirmed_state") or {})
    confirmed.setdefault("ledger_revision", 0)
    confirmed.setdefault("last_confirmed_episode", 0)
    confirmed.setdefault("foreshadowing", [])
    confirmed.setdefault("character_states", {})
    confirmed.setdefault("prop_ownership", {})
    confirmed.setdefault("truth_vs_reader", [])
    confirmed.setdefault("episode_endings", {})
    confirmed.setdefault("revision_history", [])
    drafts = list(base.get("draft_updates") or [])
    return {**base, "static_bible": static, "confirmed_state": confirmed, "draft_updates": drafts}


def _merge_by_id(existing: list[dict[str, Any]], incoming: list[dict[str, Any]]) -> list[dict[str, Any]]:
    out = [dict(x) for x in existing if isinstance(x, dict)]
    by_id = {str(x["id"]): i for i, x in enumerate(out) if x.get("id")}
    for item in incoming:
        if not isinstance(item, dict):
            continue
        iid = str(item.get("id") or "")
        if iid and iid in by_id:
            out[by_id[iid]] = {**out[by_id[iid]], **item}
        else:
            if iid:
                by_id[iid] = len(out)
            out.append(dict(item))
    return out


def commit_ledger(
    db: Session,
    series_id: str,
    *,
    expected_ledger_revision: int,
    episode_number: int,
    delta: dict[str, Any],
    author: str = "screenwriter",
) -> dict[str, Any]:
    """Optimistic-lock transactional ledger commit; returns structured 409 on revision conflict for recovery."""
    series = db.scalar(select(SeriesModel).where(SeriesModel.id == series_id).with_for_update())
    if series is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "剧集不存在"})
    bible = normalize_story_bible(series.story_bible)
    confirmed = bible["confirmed_state"]
    current_rev = int(confirmed.get("ledger_revision") or 0)
    touched = sorted(k for k in ("foreshadowing", "character_states", "prop_ownership", "truth_vs_reader", "episode_ending", "episode_endings") if k in delta and delta[k] is not None)
    if current_rev != expected_ledger_revision:
        since_changed = sorted({
            f
            for rec in (confirmed.get("revision_history") or [])
            if int(rec.get("revision") or 0) > expected_ledger_revision
            for f in (rec.get("changed_fields") or [])
        })
        conflict_fields = sorted(set(touched) | set(since_changed)) or ["ledger_revision"]
        raise HTTPException(
            status_code=409,
            detail={
                "code": "ledger_revision_conflict",
                "message": f"动态状态账本版本冲突（期望 v{expected_ledger_revision}，最新已到 v{current_rev}），请重读最新已确认账本后重新评审提交",
                "expected_ledger_revision": expected_ledger_revision,
                "current_ledger_revision": current_rev,
                "conflict_fields": conflict_fields,
                "latest_confirmed_state": confirmed,
            },
        )
    if isinstance(delta.get("foreshadowing"), list):
        confirmed["foreshadowing"] = _merge_by_id(confirmed.get("foreshadowing") or [], delta["foreshadowing"])
    if isinstance(delta.get("truth_vs_reader"), list):
        confirmed["truth_vs_reader"] = _merge_by_id(confirmed.get("truth_vs_reader") or [], delta["truth_vs_reader"])
    if isinstance(delta.get("character_states"), dict):
        cs = dict(confirmed.get("character_states") or {})
        for cname, st in delta["character_states"].items():
            cs[cname] = {**(cs.get(cname) or {}), **st, "ep": episode_number} if isinstance(st, dict) else st
        confirmed["character_states"] = cs
    if isinstance(delta.get("prop_ownership"), dict):
        po = dict(confirmed.get("prop_ownership") or {})
        for pname, st in delta["prop_ownership"].items():
            po[pname] = {**(po.get(pname) or {}), **st, "ep": episode_number} if isinstance(st, dict) else st
        confirmed["prop_ownership"] = po
    endings = dict(confirmed.get("episode_endings") or {})
    if delta.get("episode_ending") is not None:
        endings[str(episode_number)] = delta["episode_ending"]
    if isinstance(delta.get("episode_endings"), dict):
        endings.update({str(k): v for k, v in delta["episode_endings"].items()})
    confirmed["episode_endings"] = endings

    new_rev = current_rev + 1
    confirmed["ledger_revision"] = new_rev
    confirmed["last_confirmed_episode"] = max(int(confirmed.get("last_confirmed_episode") or 0), int(episode_number))
    history = [*(confirmed.get("revision_history") or []), {"revision": new_rev, "episode_number": episode_number, "changed_fields": touched, "author": author, "at": datetime.now(UTC).isoformat()}]
    confirmed["revision_history"] = history[-50:]
    bible["confirmed_state"] = confirmed
    bible["draft_updates"] = [d for d in (bible.get("draft_updates") or []) if int(d.get("episode_number") or -1) != int(episode_number)]
    series.story_bible = bible
    ev = emit_event(db, "series.ledger.committed", {"series_id": series.id, "ledger_revision": new_rev, "episode_number": episode_number, "changed_fields": touched, "author": author})
    db.commit()
    return {"series_id": series.id, "ledger_revision": new_rev, "confirmed_state": confirmed, "static_bible": bible["static_bible"], "audit_event_id": ev.id}


def build_episode_ledger_snapshot(db: Session, project: ProjectModel) -> dict[str, Any] | None:
    """Build deterministic series static bible + dynamic ledger + previous episode ending snapshot for director_dir."""
    if not project.series_id:
        return None
    series = db.get(SeriesModel, project.series_id)
    if series is None:
        return None
    bible = normalize_story_bible(series.story_bible)
    confirmed = bible["confirmed_state"]
    prev_ep = int(project.episode_number or 1) - 1
    ep_num = int(project.episode_number or 1)
    prev_ending = (confirmed.get("episode_endings") or {}).get(str(prev_ep)) if prev_ep >= 1 else None
    chars = series_characters(db, project)
    ref_bible = bible.get("reference_bible")
    if isinstance(ref_bible, dict):
        clean_pacing = [{k: v for k, v in p.items() if k != "text_excerpt"} if isinstance(p, dict) else p for p in (ref_bible.get("pacing_notes") or [])]
        ref_bible = {**ref_bible, "pacing_notes": clean_pacing}
    adapted_bible = bible.get("adapted_series_bible")
    ep_card = None
    if isinstance(adapted_bible, dict):
        ep_card = next(
            (c for c in (adapted_bible.get("episode_cards") or []) if isinstance(c, dict) and int(c.get("episode_number") or 0) == ep_num),
            None,
        )
    return {
        "series_id": series.id,
        "series_title": series.title,
        "logline": series.logline,
        "genre": series.genre,
        "episode_number": ep_num,
        "ledger_revision": int(confirmed.get("ledger_revision") or 0),
        "static_bible": bible["static_bible"],
        "confirmed_state": {k: v for k, v in confirmed.items() if k != "revision_history"},
        "previous_episode_ending": prev_ending,
        **({"reference_bible": ref_bible} if ref_bible else {}),
        **({"series_dna": bible["series_dna"]} if bible.get("series_dna") else {}),
        **({"adapted_series_bible": adapted_bible} if adapted_bible else {}),
        **({"episode_adaptation_card": ep_card} if ep_card else {}),
        "characters": [
            {"name": c.name, "role": c.role, "appearance": c.appearance, "costume": c.costume, "ref_asset_ids": c.ref_asset_ids, "voice_profile": c.voice_profile, "lora_lock_id": c.lora_lock_id, "inherited": c.inherited}
            for c in chars
        ],
    }


def split_novel_to_series(
    db: Session,
    series: SeriesModel,
    *,
    novel_text: str,
    unit_override: str | None = None,
    ignore_preamble: bool = True,
    max_episodes: int | None = None,
    create_projects: bool = True,
    aspect: str | None = None,
    duration_seconds: int | None = None,
) -> dict[str, Any]:
    """Deterministically split novel text via locked vendor/drama-skills/.../novel_index.py (zero self-written regex)."""
    from . import production

    script = find_resource("vendor", "drama-skills", "skills", "short-drama-novel-analyze", "scripts", "novel_index.py")
    if not script.is_file():
        raise HTTPException(status_code=500, detail={"code": "novel_index_missing", "message": "缺少锁定的 novel_index.py 拆章脚本"})
    if not novel_text.strip():
        raise HTTPException(status_code=422, detail={"code": "empty_novel", "message": "小说正文不能为空"})
    with tempfile.TemporaryDirectory(prefix="narralume-novel-") as tmp:
        src = Path(tmp) / "novel.txt"
        src.write_text(novel_text, encoding="utf-8")
        cmd = [sys.executable, str(script), "index", str(src)]
        if unit_override:
            cmd += ["--unit", unit_override]
        if ignore_preamble:
            cmd.append("--ignore-preamble")
        proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60, check=False)
        try:
            index_doc = json.loads(proc.stdout)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail={"code": "novel_index_failed", "message": f"拆章脚本输出异常：{(proc.stderr or proc.stdout)[:400]}"}) from exc
    chapters = list(index_doc.get("chapters") or [])
    if not chapters:
        raise HTTPException(status_code=422, detail={"code": "no_chapters_detected", "message": "未检测到有效章节标题", "problems": index_doc.get("problems") or []})
    if max_episodes is not None and max_episodes > 0:
        chapters = chapters[:max_episodes]
    lines = novel_text.split("\n")
    existing_eps = {int(p.episode_number): p for p in db.scalars(select(ProjectModel).where(ProjectModel.series_id == series.id))}
    created_projects: list[dict[str, Any]] = []
    episode_plan: list[dict[str, Any]] = []
    proj_settings: dict[str, Any] = {"production_type": "drama", **({"aspect": aspect} if aspect else {}), **({"duration_seconds": duration_seconds} if duration_seconds else {})}
    for ch in chapters:
        ep_num = int(ch["sequence"])
        snippet = "\n".join(lines[max(0, int(ch["line_start"]) - 1) : int(ch["line_end"])]).strip()
        ep_title = f"第{ep_num}集 {ch.get('title') or ch.get('heading') or ''}".strip()
        entry = {"episode_number": ep_num, "title": ep_title, "heading": ch.get("heading", ""), "char_count": ch.get("char_count", len(snippet)), "line_start": ch["line_start"], "line_end": ch["line_end"]}
        if create_projects:
            proj = existing_eps.get(ep_num)
            if proj is None:
                proj = production.create_project(db, title=ep_title, prompt=snippet, active_mode="auto", series_id=series.id, episode_number=ep_num, settings=proj_settings)
                existing_eps[ep_num] = proj
            entry["project_id"] = proj.id
            created_projects.append({"project_id": proj.id, "episode_number": ep_num, "title": proj.title})
        episode_plan.append(entry)
    bible = normalize_story_bible(series.story_bible)
    bible["novel_index"] = {"chapter_unit": index_doc.get("chapter_unit"), "chapter_count": len(chapters), "problems": index_doc.get("problems") or [], "warnings": index_doc.get("warnings") or [], "episodes": episode_plan}
    series.story_bible = bible
    emit_event(db, "series.novel.split", {"series_id": series.id, "chapter_count": len(chapters), "created_count": len(created_projects)})
    db.commit()
    return {"series_id": series.id, "engine": "drama-skills/novel_index.py", "chapter_unit": index_doc.get("chapter_unit"), "chapter_count": len(chapters), "problems": index_doc.get("problems") or [], "warnings": index_doc.get("warnings") or [], "episodes": episode_plan, "projects": created_projects}
