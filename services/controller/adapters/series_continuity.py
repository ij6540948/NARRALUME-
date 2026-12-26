"""Cross-episode & intra-episode continuity inheritance, SQLite optimistic CAS ledger, locks & impact-scope calculator."""
from __future__ import annotations

from datetime import datetime, timezone
import re
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from narralume_controller.models import (
    AssetModel,
    CharacterBibleModel,
    ProjectModel,
    ReferencePackModel,
    SeriesContinuityEntryModel,
    SeriesModel,
    ShotModel,
)


class ContinuityVersionConflictError(RuntimeError):
    """Raised when optimistic CAS rejects a stale continuity write (never silently overwrite)."""

    def __init__(self, entry_id: str, expected_version: int, actual_version: int | None):
        super().__init__(f"连续性记录 `{entry_id}` 版本冲突（预期 v{expected_version}，当前 v{actual_version}），请重新读取审核后重试")
        self.entry_id, self.expected_version, self.actual_version = entry_id, expected_version, actual_version


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def authorized_asset_ids_for_project(db: Session, proj: ProjectModel) -> set[str]:
    allowed_pids: set[str] = {proj.id}
    if proj.series_id:
        allowed_pids.update(db.scalars(select(ProjectModel.id).where(ProjectModel.series_id == proj.series_id)).all())
    ids = set(db.scalars(select(AssetModel.id).where((AssetModel.project_id.is_(None)) | (AssetModel.project_id.in_(list(allowed_pids))))).all())
    bound_ids = [str(x).strip() for x in ((proj.settings or {}).get("bound_pack_ids") or []) if str(x or "").strip()]
    if bound_ids:
        for pk in db.scalars(select(ReferencePackModel).where(ReferencePackModel.id.in_(bound_ids))).all():
            ids.update(str(aid).strip() for aid in (pk.ref_asset_ids or []) if str(aid or "").strip())
    return ids


def resolve_effective_characters(db: Session, proj: ProjectModel) -> list[CharacterBibleModel]:
    by_name: dict[str, CharacterBibleModel] = {}
    ordered: list[CharacterBibleModel] = []
    if proj.series_id:
        for c in db.scalars(select(CharacterBibleModel).where(CharacterBibleModel.series_id == proj.series_id).order_by(CharacterBibleModel.created_at)).all():
            if (k := c.name.strip().lower()) and k not in by_name:
                by_name[k] = c
                ordered.append(c)
    for c in db.scalars(select(CharacterBibleModel).where(CharacterBibleModel.project_id == proj.id).order_by(CharacterBibleModel.created_at)).all():
        k = c.name.strip().lower()
        if k in by_name:
            ordered[ordered.index(by_name[k])] = c
            by_name[k] = c
        else:
            if k:
                by_name[k] = c
            ordered.append(c)
    return ordered


def collect_character_ref_assets(chars: list[CharacterBibleModel], *, authorized_ids: set[str] | None = None, max_refs: int = 9) -> list[str]:
    out: list[str] = []
    for c in chars:
        for aid in c.ref_asset_ids or []:
            s = str(aid or "").strip()
            if s and s not in out and (authorized_ids is None or s in authorized_ids):
                out.append(s)
                if len(out) >= max_refs:
                    return out
    return out


def resolve_effective_reference_packs(db: Session, proj: ProjectModel) -> list[ReferencePackModel]:
    proj_ids = {proj.id}
    if proj.series_id:
        proj_ids.update(db.scalars(select(ProjectModel.id).where(ProjectModel.series_id == proj.series_id)).all())
    bound_ids = [str(x).strip() for x in ((proj.settings or {}).get("bound_pack_ids") or []) if str(x or "").strip()]
    cond = (ReferencePackModel.project_id.is_(None)) | (ReferencePackModel.project_id.in_(list(proj_ids)))
    if bound_ids:
        cond = cond | (ReferencePackModel.id.in_(bound_ids))
    packs = db.scalars(select(ReferencePackModel).where(cond).order_by(ReferencePackModel.updated_at.desc())).all()
    bound_set = set(bound_ids)
    by_key: dict[tuple[str, str], ReferencePackModel] = {}
    for pk in packs:
        k = (pk.pack_type, pk.name.strip().lower())
        if k not in by_key or pk.project_id == proj.id or pk.id in bound_set:
            by_key[k] = pk
    return list(by_key.values())


def _scene_num(scene_id: str | None) -> int | None:
    if not scene_id:
        return None
    m = re.search(r"(\d+)$", str(scene_id).strip())
    return int(m.group(1)) if m else None


def query_effective_continuity_entries(
    db: Session, series_id: str, episode_number: int, *, scene_id: str | None = None, shot_id: str | None = None, order_index: int | None = None, include_drafts: bool = False
) -> list[SeriesContinuityEntryModel]:
    """Resolve active cross-episode AND intra-episode (scene/shot/order_index) continuity entries."""
    q = select(SeriesContinuityEntryModel).where(SeriesContinuityEntryModel.series_id == series_id, SeriesContinuityEntryModel.status == "active", SeriesContinuityEntryModel.effective_from_ep <= int(episode_number))
    if not include_drafts:
        q = q.where(SeriesContinuityEntryModel.draft_state == "approved")
    rows = db.scalars(q.order_by(SeriesContinuityEntryModel.effective_from_ep, SeriesContinuityEntryModel.effective_order_index, SeriesContinuityEntryModel.created_at)).all()
    out: list[SeriesContinuityEntryModel] = []
    for r in rows:
        if r.effective_to_ep is not None and int(episode_number) > int(r.effective_to_ep):
            continue
        if int(r.effective_from_ep) == int(episode_number):
            if r.effective_order_index is not None and order_index is not None:
                if int(order_index) < int(r.effective_order_index):
                    continue
            else:
                if r.effective_from_shot_id and shot_id and r.effective_from_shot_id != shot_id:
                    continue
                if r.effective_from_scene_id and scene_id and r.effective_from_scene_id != scene_id:
                    r_sn, q_sn = _scene_num(r.effective_from_scene_id), _scene_num(scene_id)
                    if r_sn is None or q_sn is None or q_sn < r_sn:
                        continue
        out.append(r)
    return out


def upsert_continuity_entry_cas(
    db: Session, series_id: str, *, entry_id: str | None = None, expected_version: int | None = None,
    entity_type: str = "character_state", entity_id: str = "", state_kind: str = "attribute",
    effective_from_ep: int = 1, effective_to_ep: int | None = None, effective_from_scene_id: str | None = None,
    effective_from_shot_id: str | None = None, effective_order_index: int | None = None, draft_state: str | None = None,
    status: str | None = None, locked: bool = False, source_origin: str | None = None, asset_version_ref: str | None = None,
    payload: dict[str, Any] | None = None, updated_by_run_id: str | None = None, force_unlock: bool = False,
) -> SeriesContinuityEntryModel:
    """Create or optimistically update a continuity entry via atomic CAS (`WHERE id=? AND version=?`)."""
    if entry_id:
        cur = db.get(SeriesContinuityEntryModel, entry_id)
        if not cur or cur.series_id != series_id:
            raise KeyError(f"连续性记录 `{entry_id}` 不存在")
        if cur.locked and not force_unlock:
            raise PermissionError(f"连续性记录 `{entry_id}` 已锁定，禁止自动覆盖")
        exp_v = int(expected_version if expected_version is not None else cur.version)
        res = db.execute(
            update(SeriesContinuityEntryModel)
            .where(SeriesContinuityEntryModel.id == entry_id, SeriesContinuityEntryModel.version == exp_v)
            .values(
                entity_type=entity_type or cur.entity_type, entity_id=entity_id or cur.entity_id, state_kind=state_kind or cur.state_kind,
                effective_from_ep=int(effective_from_ep), effective_to_ep=effective_to_ep, effective_from_scene_id=effective_from_scene_id,
                effective_from_shot_id=effective_from_shot_id, effective_order_index=effective_order_index, draft_state=draft_state or cur.draft_state,
                status=status or cur.status, locked=bool(locked), version=exp_v + 1, previous_version_id=f"{cur.id}:v{exp_v}",
                source_origin=source_origin or cur.source_origin, asset_version_ref=asset_version_ref if asset_version_ref is not None else cur.asset_version_ref,
                payload=payload if payload is not None else cur.payload, updated_by_run_id=updated_by_run_id, updated_at=datetime.now(timezone.utc),
            )
        )
        if int(res.rowcount or 0) != 1:
            db.expire(cur)
            fresh = db.get(SeriesContinuityEntryModel, entry_id)
            raise ContinuityVersionConflictError(entry_id, exp_v, fresh.version if fresh else None)
        db.expire(cur)
        updated = db.get(SeriesContinuityEntryModel, entry_id)
        assert updated is not None
        return updated

    row = SeriesContinuityEntryModel(
        series_id=series_id, entity_type=entity_type, entity_id=entity_id or "series", state_kind=state_kind,
        effective_from_ep=int(effective_from_ep), effective_to_ep=effective_to_ep, effective_from_scene_id=effective_from_scene_id,
        effective_from_shot_id=effective_from_shot_id, effective_order_index=effective_order_index, draft_state=draft_state or "approved",
        status=status or "active", locked=bool(locked), version=1, source_origin=source_origin or "manual", asset_version_ref=asset_version_ref,
        payload=payload or {}, updated_by_run_id=updated_by_run_id,
    )
    db.add(row)
    db.flush()
    return row


def resolve_effective_style_bible(db: Session, proj: ProjectModel) -> dict[str, Any]:
    base: dict[str, Any] = {}
    if proj.series_id and (ser := db.get(SeriesModel, proj.series_id)) is not None:
        if isinstance((sb := (ser.story_bible or {}).get("style_bible")), dict):
            base.update({k: v for k, v in sb.items() if v})
    if isinstance((ep_sb := (proj.settings or {}).get("shooting_style_bible")), dict):
        base.update({k: v for k, v in ep_sb.items() if v})
    return base


def resolve_effective_creative_instructions(db: Session, proj: ProjectModel, *, shot: ShotModel | None = None) -> str:
    parts: list[str] = []
    if proj.series_id and (ser := db.get(SeriesModel, proj.series_id)) is not None:
        bible = ser.story_bible or {}
        if bible.get("worldview"):
            parts.append(f"世界观：{str(bible['worldview'])[:240]}")
        if bible.get("creative_rules"):
            parts.append(f"全剧准则：{str(bible['creative_rules'])[:240]}")
        entries = query_effective_continuity_entries(db, proj.series_id, int(proj.episode_number or 1), scene_id=shot.scene_id if shot else None, shot_id=shot.id if shot else None, order_index=shot.order_index if shot else None)
        summaries = [e for e in entries if e.entity_type == "episode_summary" and int(e.effective_from_ep) < int(proj.episode_number or 1)]
        if summaries:
            parts.append("前情连续性：" + "；".join(f"第{e.effective_from_ep}集:{str((e.payload or {}).get('summary') or '')[:90]}" for e in summaries[-3:]))
        active_states = [e for e in entries if e.entity_type in {"character_state", "costume", "prop_state", "scene_state", "plot_debt", "foreshadow"}]
        if active_states:
            parts.append("生效状态：" + "；".join(f"{e.entity_id}({e.entity_type}):{str((e.payload or {}).get('note') or (e.payload or {}).get('summary') or '')[:70]}" for e in active_states[-6:]))
    if (ep_instr := str((proj.settings or {}).get("creative_instructions") or "").strip()):
        parts.append(f"本集导演要求：{ep_instr[:320]}")
    return " | ".join(parts)


def get_entity_locks(db: Session, proj: ProjectModel) -> dict[str, Any]:
    locks: dict[str, Any] = {"series_bible": False, "script": False, "episode": False, "character_ids": [], "scene_ids": [], "continuity_entry_ids": []}
    if proj.series_id:
        if (ser := db.get(SeriesModel, proj.series_id)) is not None:
            sl = (ser.story_bible or {}).get("locks") or {}
            locks["series_bible"] = bool(sl.get("series_bible", False))
            locks["character_ids"] = list(sl.get("character_ids") or [])
            if proj.id in {str(x) for x in (sl.get("episode_project_ids") or [])}:
                locks["episode"] = True
        for row in db.scalars(select(SeriesContinuityEntryModel).where(SeriesContinuityEntryModel.series_id == proj.series_id, SeriesContinuityEntryModel.locked.is_(True), SeriesContinuityEntryModel.status == "active")).all():
            locks["continuity_entry_ids"].append(row.id)
            if row.entity_type == "lock" and row.entity_id == proj.id:
                locks["episode"] = True
            elif row.entity_type in {"character_state", "costume"} and row.entity_id not in locks["character_ids"]:
                locks["character_ids"].append(row.entity_id)
    pl = (proj.settings or {}).get("locks") or {}
    locks["script"] = bool(pl.get("script", False))
    locks["episode"] = bool(locks["episode"] or pl.get("episode", False))
    for cid in pl.get("character_ids") or []:
        if cid not in locks["character_ids"]:
            locks["character_ids"].append(cid)
    locks["scene_ids"] = list(pl.get("scene_ids") or [])
    return locks


def is_shot_protected(shot: ShotModel, proj_locks: dict[str, Any] | None = None) -> bool:
    if shot.locked or bool((shot.camera or {}).get("non_auto_redo")):
        return True
    return bool(proj_locks and (proj_locks.get("episode") or (shot.scene_id and shot.scene_id in set(proj_locks.get("scene_ids") or []))))


def compute_project_impact_scope(db: Session, proj: ProjectModel, changed_inputs: list[str]) -> dict[str, Any]:
    shots = db.scalars(select(ShotModel).where(ShotModel.project_id == proj.id).order_by(ShotModel.order_index)).all()
    char_by_id = {c.id: c for c in resolve_effective_characters(db, proj)}
    locks = get_entity_locks(db, proj)
    video_shot_ids: list[str] = []
    audio_shot_ids: list[str] = []
    skipped_locked: list[str] = []
    affected_steps: set[str] = {"qc", "export"}

    def _add(sh: ShotModel, *, video: bool, audio: bool) -> None:
        if is_shot_protected(sh, locks):
            if sh.id not in skipped_locked:
                skipped_locked.append(sh.id)
            return
        if video and sh.id not in video_shot_ids:
            video_shot_ids.append(sh.id)
            affected_steps.add("video_gen")
        if audio and sh.id not in audio_shot_ids:
            audio_shot_ids.append(sh.id)
            affected_steps.add("audio_post")

    for raw in changed_inputs or []:
        tok = str(raw or "").strip()
        if tok.startswith("shot:") and (sh := next((s for s in shots if s.id == tok.split(":", 1)[1]), None)):
            _add(sh, video=True, audio=bool(sh.sound_cues))
        elif tok.startswith("dialogue:") and (sh := next((s for s in shots if s.id == tok.split(":", 1)[1]), None)):
            _add(sh, video=False, audio=True)
        elif tok.startswith("voice:"):
            cid = tok.split(":", 1)[1]
            cname = char_by_id[cid].name.lower() if cid in char_by_id else cid.lower()
            for sh in shots:
                if any(cname in str(c.get("speaker") or "").lower() or cname in str(c.get("text") or "").lower() for c in (sh.sound_cues or []) if isinstance(c, dict)):
                    _add(sh, video=False, audio=True)
        elif tok.startswith("character:"):
            cid = tok.split(":", 1)[1]
            cname = char_by_id[cid].name.lower() if cid in char_by_id else cid.lower()
            for sh in shots:
                if not cname or cname in f"{sh.title} {sh.prompt}".lower():
                    _add(sh, video=True, audio=False)
        elif tok.startswith("scene:"):
            scid = tok.split(":", 1)[1]
            for sh in shots:
                if sh.scene_id == scid:
                    _add(sh, video=True, audio=bool(sh.sound_cues))
        elif tok in {"script", "style", "storyboard", "brief", "all"}:
            for sh in shots:
                _add(sh, video=True, audio=(tok in {"script", "all"} and bool(sh.sound_cues)))
    return {"video_shot_ids": video_shot_ids, "audio_shot_ids": audio_shot_ids, "skipped_locked_shot_ids": skipped_locked, "affected_steps": sorted(affected_steps), "protected_locks": locks}


def append_episode_continuity_ledger(
    db: Session, series: SeriesModel, episode_proj: ProjectModel, *, summary: str = "",
    character_updates: list[dict[str, Any]] | None = None, resolved_hooks: list[str] | None = None, run_id: str | None = None,
) -> dict[str, Any]:
    ep_no = int(episode_proj.episode_number or 1)
    ep_summary = summary.strip() or str((episode_proj.script_data or {}).get("logline") or episode_proj.prompt or episode_proj.title)[:260]
    existing = db.scalar(select(SeriesContinuityEntryModel).where(SeriesContinuityEntryModel.series_id == series.id, SeriesContinuityEntryModel.entity_type == "episode_summary", SeriesContinuityEntryModel.entity_id == episode_proj.id))
    payload = {"project_id": episode_proj.id, "episode_number": ep_no, "title": episode_proj.title, "summary": ep_summary, "resolved_hooks": resolved_hooks or [], "recorded_at": _now_iso()}
    if existing and existing.locked:
        row, out_payload = existing, {**(existing.payload or {}), "locked_skipped": True}
    else:
        row = upsert_continuity_entry_cas(db, series.id, entry_id=existing.id if existing else None, expected_version=existing.version if existing else None, entity_type="episode_summary", entity_id=episode_proj.id, state_kind="summary", effective_from_ep=ep_no, source_origin="episode_complete", payload=payload, updated_by_run_id=run_id)
        out_payload = payload
    for upd in character_updates or []:
        if isinstance(upd, dict) and upd.get("entity_id"):
            upsert_continuity_entry_cas(db, series.id, entity_type=str(upd.get("entity_type") or "character_state"), entity_id=str(upd["entity_id"]), state_kind=str(upd.get("state_kind") or "attribute"), effective_from_ep=int(upd.get("effective_from_ep") or ep_no), effective_to_ep=upd.get("effective_to_ep"), effective_from_scene_id=upd.get("effective_from_scene_id"), effective_from_shot_id=upd.get("effective_from_shot_id"), effective_order_index=upd.get("effective_order_index"), source_origin="episode_complete", payload=upd, updated_by_run_id=run_id)
    return {"entry_id": row.id, "version": row.version, **out_payload}
