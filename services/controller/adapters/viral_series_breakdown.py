"""Multi-episode reference series breakdown, 3-tier auth guard, upstream rea-video visual prescan & honest coverage."""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from adapters.rea_video_bridge import import_rea_video, run_rea_video_decompose
from adapters.trend_collector import fetch_authorized_media_ytdlp
from adapters.viral_cohorts_io import parse_fps
from narralume_controller import config as ctrl_config
from narralume_controller.models import RecipeModel, ReferenceModel
from narralume_controller.paths import find_config_dir

_TIER_MAP = {"owned": "owned", "licensed": "licensed", "public_reference": "public_reference", "public_reference_abstract_only": "public_reference"}
_PUBLIC_REF_ALLOWED_ACTIONS = {"read", "inspect", "audit", "analyze", "metadata_research", "structure_study", "register", "recipe", "adapt"}
_READ_ONLY_ACTIONS = {"read", "inspect", "audit"}
_KEY_SHOT_ROLES = {"hook", "golden_3s_hook", "turning_point", "climax", "climax_cta", "cliffhanger", "payoff", "foreshadow"}
_FACE_KEYWORDS = {"face", "人脸", "特写", "表情", "closeup", "portrait", "人物"}
_AUX_FIELDS = {"asr_transcript", "asr_dialogue", "ocr_text", "ocr_caption", "dialogue", "subtitle"}


def _mark_dirty(obj: Any, attr: str) -> None:
    try:
        flag_modified(obj, attr)
    except Exception:
        pass


def load_reference_breakdown_profiles() -> dict[str, dict[str, Any]]:
    """Load editable `reference_breakdown_profiles` strictly from `config/automation_strategies.json` (+ user override)."""
    profiles: dict[str, dict[str, Any]] = {}
    bdir = find_config_dir()
    for fp in (bdir / "automation_strategies.json" if bdir else None, ctrl_config.settings.resolved_data_dir() / "config" / "automation_strategies.json"):
        if not (fp and fp.is_file()):
            continue
        try:
            raw = json.loads(fp.read_text(encoding="utf-8")).get("reference_breakdown_profiles") or {}
            if isinstance(raw, dict):
                profiles.update({str(k): {**profiles.get(str(k), {}), **v} for k, v in raw.items() if isinstance(v, dict)})
        except Exception:
            continue
    return profiles


def get_breakdown_profile(goal_profile: str = "structure_study") -> tuple[str, dict[str, Any]]:
    profiles, name = load_reference_breakdown_profiles(), str(goal_profile or "").strip() or "structure_study"
    if name in profiles:
        return name, dict(profiles[name])
    if "structure_study" in profiles:
        return "structure_study", dict(profiles["structure_study"])
    first = next(iter(profiles), None)
    return (first, dict(profiles[first])) if first else (name, {})


def is_reference_revoked(ref: Any) -> bool:
    if ref is None:
        return False
    data = getattr(ref, "analysis_data", None)
    return bool(getattr(ref, "authorization_revoked", False) or (isinstance(data, dict) and data.get("authorization_revoked")))


def validate_reference_permission(permission: str, action: str, *, revoked: bool = False) -> dict[str, Any]:
    """3-tier authorization guard (`owned`, `licensed`, `public_reference` / `public_reference_abstract_only`)."""
    raw_perm, act = str(permission or "").strip(), str(action or "").strip().lower() or "analyze"
    tier = _TIER_MAP.get(raw_perm)
    if not tier:
        raise PermissionError(f"缺少合法素材授权声明（仅支持 owned / licensed / public_reference）：{raw_perm!r}")
    if revoked and act not in _READ_ONLY_ACTIONS:
        raise PermissionError("参考素材授权已撤销（authorization_revoked=True），禁止发起新的下载、拆解、改编、翻拍或译制派发；既有合法历史项目不受影响")
    if tier == "public_reference" and act not in _PUBLIC_REF_ALLOWED_ACTIONS:
        raise PermissionError(f"授权级别 `{raw_perm}` 仅限抽象结构学习，禁止执行 `{act}`（临时下载不等于合法取得素材授权，下载/翻拍/译制仅限 owned 或 licensed）")
    return {"allowed": True, "tier": tier, "permission": raw_perm, "action": act, "revoked": bool(revoked)}


def revoke_reference_authorization(db: Session | None, ref: ReferenceModel, reason: str = "") -> dict[str, Any]:
    """Mark `authorization_revoked=True` to block future dispatches while preserving lawful historical projects."""
    ts, clean_reason = datetime.now(timezone.utc).isoformat(), str(reason or "creator_revoked").strip()[:300]
    data = dict(ref.analysis_data) if isinstance(ref.analysis_data, dict) else {}
    data.update({"authorization_revoked": True, "authorization_revoked_at": ts, "authorization_revocation_reason": clean_reason, "historical_projects_preserved": True})
    ref.analysis_data = data
    setattr(ref, "authorization_revoked", True)
    _mark_dirty(ref, "analysis_data")
    if db is not None:
        db.flush()
    return {"reference_id": ref.id, "permission": ref.permission, "authorization_revoked": True, "revoked_at": ts, "reason": clean_reason, "future_dispatch_blocked": True, "historical_projects_preserved": True}


def _to_shot_ids(raw_shots: Any, idx_to_sid: dict[int, str]) -> list[str]:
    items = raw_shots if isinstance(raw_shots, list) else ([raw_shots] if raw_shots is not None else [])
    sids = [idx_to_sid.get(int(x), f"shot_{int(x):03d}") if (isinstance(x, int) or (isinstance(x, str) and x.isdigit())) else str(x or "").strip() for x in items]
    return list(dict.fromkeys(s for s in sids if s))


def _upstream_cast(breakdown: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if import_rea_video() is not None:
        try:
            from rea_video.entities import cast as rea_cast  # type: ignore

            out = rea_cast(breakdown) or {}
        except Exception:
            out = {}
    wv = breakdown.get("whole_video_vlm") if isinstance(breakdown.get("whole_video_vlm"), dict) else {}
    return {**{k: list(out.get(k) or wv.get(k) or breakdown.get(k) or []) for k in ("characters", "scenes", "props")}, "style": str(out.get("style") or wv.get("style") or ""), "source": out.get("source") or ("vlm" if wv else None), "face_shots": list(out.get("face_shots") or [])}


def extract_visual_clue_index(breakdown: dict[str, Any], *, engine: str = "rea-video") -> dict[str, Any]:
    """Extract cross-shot visual entities (`characters`, `scenes`, `props`, `face_shots`, `aspects`) from upstream `vendor/rea-video`."""
    shots = [r for r in (breakdown.get("shots") or []) if isinstance(r, dict)]
    idx_to_sid = {(i := int(r["index"]) if r.get("index") is not None else pos): str(r.get("id") or f"shot_{i:03d}") for pos, r in enumerate(shots, start=1)}
    cast_info = _upstream_cast(breakdown)
    face_shots = _to_shot_ids(cast_info.get("face_shots") or [], idx_to_sid)
    aspects_by_shot: dict[str, dict[str, Any]] = {}
    shot_clues: list[dict[str, Any]] = []
    for pos, r in enumerate(shots, start=1):
        idx = int(r["index"]) if r.get("index") is not None else pos
        sid, rf = idx_to_sid[idx], r.get("faces")
        face_val = float(rf.get("presence") or 0.0) if isinstance(rf, dict) else (float(rf) if isinstance(rf, (int, float)) else 0.0)
        if face_val >= 0.3 and sid not in face_shots:
            face_shots.append(sid)
        asp = r.get("aspects") if isinstance(r.get("aspects"), dict) else {}
        c_asp = {k: (v.get("result") if isinstance(v, dict) and v.get("result") else v) for k, v in asp.items() if v}
        if c_asp:
            aspects_by_shot[sid] = c_asp
        base = r.get("base") if isinstance(r.get("base"), dict) else {}
        raw_tags = [*(base.get("scene_text") or []), *((it.get("text") if isinstance(it, dict) else it) for it in ((r.get("text") or {}).get("items") or [])), *(f"{x.get('kind_zh') or x.get('kind') or ''} {x.get('description') or ''}" for x in ((r.get("material") or {}).get("references") or []) if isinstance(x, dict))]
        tags = list(dict.fromkeys(str(t).strip() for t in raw_tags if str(t or "").strip()))[:12]
        shot_clues.append({"shot_id": sid, "index": idx, "start_s": round(float(r.get("start") or 0.0), 3), "end_s": round(float(r.get("end") or 0.0), 3), "face_presence": round(face_val, 3), "label": str(base.get("label") or (r.get("deterministic") or {}).get("label") or ""), "tags": tags, "aspects": c_asp})
    ents = {k: [{**it, "shot_ids": _to_shot_ids(it.get("shot_ids") or it.get("shots"), idx_to_sid)} for it in (cast_info.get(k) or []) if isinstance(it, dict)] for k in ("characters", "scenes", "props")}
    return {"engine": engine, **ents, "face_shots": face_shots, "aspects": {"video": breakdown.get("aspects") or {}, "summary_lines": (breakdown.get("summary") or {}).get("aspects") or [], "by_shot": aspects_by_shot}, "shot_clues": shot_clues, "style": str(cast_info.get("style") or ""), "cast_source": cast_info.get("source")}


def run_rea_video_visual_prescan(video_path: Path, rea_dir: Path, *, lang: str = "zh", use_vlm: bool = False) -> dict[str, Any]:
    """Run native upstream `vendor/rea-video` visual pre-scan and build a cross-episode `visual_clue_index`."""
    rea_out = run_rea_video_decompose(video_path, rea_dir, lang=lang, requested_tracks=["shots", "ocr"], use_vlm=use_vlm)
    if not rea_out or rea_out.get("error") or not isinstance(rea_out.get("result"), dict) or not rea_out["result"]:
        return {"executed": False, "engine": str((rea_out or {}).get("engine") or "rea-video"), "error": str((rea_out or {}).get("error") or "rea_video_unavailable"), "vlm_used": False, "visual_clue_index": extract_visual_clue_index({}, engine="rea-video")}
    bd, eng = rea_out["result"], str(rea_out.get("engine") or "rea-video")
    return {"executed": True, "engine": eng, "vlm_used": bool(((bd.get("analysis") or {}).get("vlm") or {}).get("used")), "shot_count": len(bd.get("shots") or []), "video_md": rea_out.get("video_md"), "videomd_validation": rea_out.get("videomd_validation"), "visual_clue_index": extract_visual_clue_index(bd, engine=eng)}


def build_analysis_coverage(analysis_data: dict[str, Any] | None, goal_profile: str = "structure_study") -> dict[str, Any]:
    """Honestly report L1/L2/L3 coverage; `visual_semantics_analyzed` is True ONLY when real VLM semantics ran."""
    data = analysis_data if isinstance(analysis_data, dict) else {}
    resolved, prof = get_breakdown_profile(goal_profile or str(data.get("goal_profile") or "structure_study"))
    media_obs = bool(data.get("media_observed"))
    ts = data.get("track_status") if isinstance(data.get("track_status"), dict) else {}
    shots = [s for s in (data.get("shots") or []) if isinstance(s, dict)]
    all_ids = [str(s.get("shot_id") or f"shot_{i + 1:03d}") for i, s in enumerate(shots)] if media_obs else []
    all_set = set(all_ids)
    l1_ok = bool(media_obs and ts.get("shots") == "COMPLETE" and len(all_ids) > 0)
    vci = data.get("visual_clue_index") if isinstance(data.get("visual_clue_index"), dict) else {}
    l2_ok = bool(media_obs and (data.get("visual_prescan_executed") or any(vci.get(k) for k in ("shot_clues", "face_shots", "characters", "scenes", "props")) or bool((vci.get("aspects") or {}).get("by_shot"))))

    raw_vlm = [str(x) for x in (data.get("vlm_analyzed_shot_ids") or []) if x] + [str(s.get("shot_id") or "") for s in shots if isinstance(s.get("semantics") or s.get("vlm_semantics"), dict) and (s.get("semantics") or s.get("vlm_semantics"))]
    if isinstance(data.get("shot_semantics"), dict):
        raw_vlm += [str(sid) for sid, sem in data["shot_semantics"].items() if isinstance(sem, dict) and sem]
    scov = data.get("semantics_coverage") if isinstance(data.get("semantics_coverage"), dict) else {}
    if not raw_vlm and int(scov.get("batches_ok") or 0) > 0:
        skip = {str(x) for fb in (scov.get("failed_batches") or []) if isinstance(fb, dict) for x in (fb.get("shot_ids") or [])} | {str(x) for x in (scov.get("deferred_vlm_shot_ids") or [])}
        raw_vlm = [sid for sid in all_ids if sid not in skip]
    vlm_ids = list(dict.fromkeys(sid for sid in raw_vlm if sid and (not all_set or sid in all_set)))
    vis_sem, unindexed = len(vlm_ids) > 0, [sid for sid in all_ids if sid not in set(vlm_ids)]
    audio_ready = bool(data.get("audio_features") or ts.get("asr") == "COMPLETE" or ts.get("ocr") == "COMPLETE" or ts.get("audio_rhythm") == "COMPLETE")
    if not l1_ok:
        level = "L0_metadata_only"
    elif vis_sem and not unindexed:
        level = "L3_full_shot_deep"
    elif resolved == "pure_dubbing_localize" or (not prof.get("run_visual_semantics", True) and not vis_sem):
        level = "L2_dubbing_audio_only" if audio_ready else "L1_structural"
    else:
        level = "L2_goal_targeted" if (vis_sem or l2_ok) else "L1_structural"
    return {
        "l1_structural_complete": l1_ok, "l2_visual_prescan_complete": l2_ok, "visual_semantics_analyzed": vis_sem, "vlm_analyzed_shot_ids": vlm_ids, "unindexed_shot_ids": unindexed, "coverage_level": level,
        "goal_profile": resolved, "target_coverage_level": str(prof.get("coverage_level") or ""), "rolling_l3_window": int(prof.get("rolling_l3_lookahead_episodes", 0) or 0),
        "full_upfront_l3_supported": bool(prof.get("allow_full_upfront_l3", False)), "total_shots": len(all_ids), "vlm_coverage_ratio": round(len(vlm_ids) / len(all_ids), 4) if all_ids else 0.0,
    }


def _is_speaking_shot(shot: dict[str, Any]) -> bool:
    return bool(shot.get("asr_lines") or shot.get("ocr_lines") or shot.get("dialogues") or str(shot.get("dialogue_text") or "").strip() or shot.get("has_speech") or shot.get("speaking") or (shot.get("audio") or {}).get("voice_present") or float((shot.get("rea_forensics") or {}).get("speech_ratio") or 0.0) > 0.0 or str(shot.get("role") or "").strip().lower() in {"dialogue", "speaking", "monologue", "narration"})


def select_shots_for_deep_analysis(shots: list[dict[str, Any]], *, goal_profile: str = "structure_study", force_full_shot: bool = False, explicit_shot_ids: list[str] | None = None) -> list[dict[str, Any]]:
    """Flexible L3 selector: full upfront L3 (never silently downgraded), dubbing-only & config-driven stride study."""
    if not shots:
        return []
    resolved, prof = get_breakdown_profile(goal_profile)
    if explicit_shot_ids and not force_full_shot:
        wanted = {str(x).strip() for x in explicit_shot_ids if str(x).strip()}
        return [s for s in shots if str(s.get("shot_id") if isinstance(s, dict) else s) in wanted]
    if force_full_shot or resolved == "authorized_full_remake" or bool(prof.get("analyze_all_shots_vlm")):
        return list(shots)
    if resolved == "pure_dubbing_localize" or (not prof.get("run_visual_semantics", True) and int(prof.get("key_shot_stride", 0) or 0) == 0):
        return [s for s in shots if isinstance(s, dict) and _is_speaking_shot(s)]
    stride = int(prof.get("key_shot_stride", 4) or 4)
    if stride <= 1:
        return list(shots)
    last_i = len(shots) - 1
    return [s for i, s in enumerate(shots) if i == 0 or i == last_i or i % stride == 0 or (isinstance(s, dict) and str(s.get("role") or "").strip().lower() in _KEY_SHOT_ROLES)]


def backfill_early_foreshadow_shots(db: Session | None, references: list[ReferenceModel | str], clue_keywords: list[str]) -> list[dict[str, Any]]:
    """Query cross-episode `visual_clue_index` across earlier references and return early `(reference_id, shot_id)` targets."""
    kws = [str(k).strip().lower() for k in (clue_keywords or []) if str(k).strip()]
    if not kws:
        return []
    matches: dict[tuple[str, str], dict[str, Any]] = {}
    for item in references or []:
        ref = db.get(ReferenceModel, item) if isinstance(item, str) and db is not None else item
        if not ref or isinstance(ref, str) or is_reference_revoked(ref) or not isinstance(ref.analysis_data, dict):
            continue
        anl = ref.analysis_data
        vci = anl.get("visual_clue_index") if isinstance(anl.get("visual_clue_index"), dict) else {}
        analyzed = set(build_analysis_coverage(anl, str(anl.get("goal_profile") or "structure_study"))["vlm_analyzed_shot_ids"])
        idx_map = {i: str(s.get("shot_id") or f"shot_{i:03d}") for i, s in enumerate(anl.get("shots") or [], start=1) if isinstance(s, dict)}
        asp_root = vci.get("aspects") if isinstance(vci.get("aspects"), dict) else {}
        asp_map = asp_root.get("by_shot") if isinstance(asp_root.get("by_shot"), dict) else {k: v for k, v in asp_root.items() if str(k).startswith("shot_")}
        cands = [(b, _to_shot_ids(e.get("shot_ids") or e.get("shots") or e.get("shot_id"), idx_map), json.dumps(e, ensure_ascii=False).lower()) for b in ("characters", "scenes", "props") for e in (vci.get(b) or []) if isinstance(e, dict)]
        cands += [("shot_clues", [str(cl.get("shot_id") or "")], json.dumps(cl, ensure_ascii=False).lower()) for cl in (vci.get("shot_clues") or []) if isinstance(cl, dict)]
        cands += [("aspects", [str(sid)], json.dumps(av, ensure_ascii=False).lower()) for sid, av in (asp_map or {}).items()]
        cands += [("shot_evidence", [str(sh.get("shot_id") or "")], json.dumps({k: sh.get(k) for k in ("asr_lines", "ocr_lines", "rea_forensics", "semantics")}, ensure_ascii=False).lower()) for sh in (anl.get("shots") or []) if isinstance(sh, dict)]
        def _rec(sid: str, kw: str, src: str) -> None:
            ent = matches.setdefault((ref.id, sid), {"reference_id": ref.id, "shot_id": sid, "matched_keywords": [], "matched_sources": [], "already_vlm_analyzed": sid in analyzed})
            if kw not in ent["matched_keywords"]:
                ent["matched_keywords"].append(kw)
            if src not in ent["matched_sources"]:
                ent["matched_sources"].append(src)

        face_sids = _to_shot_ids(vci.get("face_shots") or [], idx_map)
        for src, sids, blob in cands:
            for kw in (k for k in kws if k in blob):
                for sid in (s for s in sids if s):
                    _rec(sid, kw, src)
        for kw in (k for k in kws if k in _FACE_KEYWORDS):
            for sid in face_sids:
                _rec(sid, kw, "face_shots")
    return list(matches.values())


def ingest_authorized_series_urls(urls: list[str], output_dir: Path, permission: str, *, allow_playlist: bool = True, max_episodes: int = 100, revoked: bool = False) -> list[dict[str, Any]]:
    """Download an authorized multi-episode playlist or URL list via bundled `yt_dlp` (strictly owned/licensed)."""
    validate_reference_permission(permission, "series_ingest", revoked=revoked)
    output_dir.mkdir(parents=True, exist_ok=True)
    downloaded: list[dict[str, Any]] = []
    try:
        import yt_dlp  # type: ignore

        for raw_url in urls:
            u = str(raw_url or "").strip()
            if not u or len(downloaded) >= max_episodes:
                break
            opts = {"format": "mp4/best", "outtmpl": str(output_dir / "%(playlist_index|01)s_%(id)s.%(ext)s"), "quiet": True, "no_warnings": True, "noplaylist": not allow_playlist, "playlistend": max_episodes - len(downloaded)}
            with yt_dlp.YoutubeDL(opts) as ydl:
                info = ydl.extract_info(u, download=True)
                entries = list(info.get("entries") or []) if isinstance(info, dict) and info.get("entries") else ([info] if isinstance(info, dict) else [])
                for ent in entries:
                    if not isinstance(ent, dict) or len(downloaded) >= max_episodes:
                        continue
                    rdl = ent.get("requested_downloads") or []
                    dl_fp = (rdl[0].get("filepath") if rdl and isinstance(rdl[0], dict) else None) or ent.get("filepath") or ydl.prepare_filename(ent)
                    if (fp := Path(str(dl_fp))).is_file() and fp.stat().st_size > 100:
                        downloaded.append({"episode_number": len(downloaded) + 1, "title": str(ent.get("title") or fp.stem), "url": str(ent.get("webpage_url") or u), "path": str(fp), "duration_s": float(ent.get("duration") or 0.0)})
    except ImportError:
        for u in urls[:max_episodes]:
            dl = fetch_authorized_media_ytdlp(u, str(output_dir), permission)
            if dl.get("path") and Path(str(dl["path"])).is_file():
                downloaded.append({"episode_number": len(downloaded) + 1, "title": Path(str(dl["path"])).stem, "url": u, "path": str(dl["path"]), "duration_s": 0.0})
    return downloaded


def sync_recipe_with_latest_aux_results(db: Session, recipe: RecipeModel) -> dict[str, Any]:
    """Pull latest committed ASR dialogue & OCR text from referenced `ReferenceModel`s into `RecipeModel.traits`."""
    existing = {(str(t.get("source_reference_id") or ""), str(t.get("trait") or "")) for t in (recipe.traits or []) if isinstance(t, dict)}
    added, aux_dialogues, skipped_revoked, traits = 0, [], [], list(recipe.traits or [])
    for ref_id in recipe.analysis_revision_ids or []:
        ref = db.get(ReferenceModel, ref_id)
        if not ref or not isinstance(ref.analysis_data, dict):
            continue
        if is_reference_revoked(ref):
            skipped_revoked.append(ref.id)
            continue
        tb = str(ref.analysis_data.get("timebase") or "24/1")
        rows: list[tuple[int, int, str, str, dict[str, Any] | None]] = []
        for ev in ref.analysis_data.get("evidence") or []:
            if isinstance(ev, dict):
                fn, txt = str(ev.get("field") or ""), str(ev.get("text") or "").strip()
                if txt and "NOT_RUN" not in txt and (fn in _AUX_FIELDS or ev.get("kind") == "observed"):
                    rows.append((int(ev.get("start_tick", 0)), int(ev.get("end_tick", 72)), fn or "observed_evidence", txt, {"reference_id": ref.id, "field": fn, "text": txt, "start_tick": ev.get("start_tick", 0)} if fn in _AUX_FIELDS else None))
        for sh in ref.analysis_data.get("shots") or []:
            if isinstance(sh, dict):
                for line in [*(sh.get("asr_lines") or []), *(sh.get("ocr_lines") or [])]:
                    sline = str(line.get("text") if isinstance(line, dict) else line or "").strip()
                    if sline:
                        rows.append((int(sh.get("start_tick", 0)), int(sh.get("end_tick", 72)), "shot_aux_dialogue", sline, {"reference_id": ref.id, "shot_id": sh.get("shot_id"), "text": sline}))
        for st, en, role, txt, dlg in rows:
            if dlg:
                aux_dialogues.append(dlg)
            if (ref.id, txt[:260]) not in existing:
                traits.append({"source_reference_id": ref.id, "source_sha256": ref.immutable_source_hash, "timebase": tb, "start_tick": st, "end_tick": en, "beat_role": role, "trait": txt[:260], "transfer_rule": "abstract_only", "permission_receipt": ref.permission})
                existing.add((ref.id, txt[:260]))
                added += 1
    if added > 0:
        recipe.traits, recipe.revision = traits, int(recipe.revision or 1) + 1
        _mark_dirty(recipe, "traits")
    return {"recipe_id": recipe.id, "revision": int(recipe.revision or 1), "synced_traits_added": added, "aux_dialogue_count": len(aux_dialogues), "aux_dialogues": aux_dialogues[:80], "skipped_revoked_reference_ids": skipped_revoked}


def aggregate_series_references(db: Session, project_id: str, reference_ids: list[str], *, series_title: str = "", goal_profile: str = "structure_study") -> dict[str, Any]:
    """Aggregate multi-episode `ReferenceModel`s with per-episode `analysis_coverage`, `visual_clue_index` & auth status."""
    episodes, all_dlgs, all_traits = [], [], []
    total_shots, total_dur_s, l1_eps, l2_eps, l3_eps, vlm_total, revoked_eps = 0, 0.0, 0, 0, 0, 0, 0
    clue_totals = {"characters": 0, "scenes": 0, "props": 0, "face_shots": 0}
    for ep_idx, rid in enumerate(reference_ids, start=1):
        ref = db.get(ReferenceModel, rid)
        if not ref or not isinstance(ref.analysis_data, dict):
            continue
        anl, shots = ref.analysis_data, [s for s in (ref.analysis_data.get("shots") or []) if isinstance(s, dict)]
        cov, revoked = build_analysis_coverage(anl, goal_profile=str(anl.get("goal_profile") or goal_profile)), is_reference_revoked(ref)
        vci = anl.get("visual_clue_index") if isinstance(anl.get("visual_clue_index"), dict) else {}
        vci_sum = {"executed": bool(anl.get("visual_prescan_executed") or cov["l2_visual_prescan_complete"]), "engine": vci.get("engine"), **{f"{k}_count": len(vci.get(k) or []) for k in clue_totals}}
        for k in clue_totals:
            clue_totals[k] += vci_sum[f"{k}_count"]
        l1_eps, l2_eps, l3_eps, vlm_total, revoked_eps, total_shots = l1_eps + int(cov["l1_structural_complete"]), l2_eps + int(cov["l2_visual_prescan_complete"]), l3_eps + int(cov["coverage_level"] == "L3_full_shot_deep"), vlm_total + len(cov["vlm_analyzed_shot_ids"]), revoked_eps + int(revoked), total_shots + cov["total_shots"]
        ep_dur = float((anl.get("probe") or {}).get("duration_s") or sum(float(s.get("duration_s") or 0.0) for s in shots))
        if ep_dur <= 0.0:
            fps = max(1e-6, parse_fps(str(anl.get("timebase") or "24/1")))
            ticks = (int(anl.get("end_tick") or 0) - int(anl.get("origin_tick") or 0)) or sum(max(0, int(s.get("end_tick") or 0) - int(s.get("start_tick") or 0)) for s in shots)
            ep_dur = max(0.0, ticks / fps)
        total_dur_s += ep_dur
        ep_dlgs = [str(x.get("text") if isinstance(x, dict) else x) for s in shots for x in [*(s.get("asr_lines") or []), *(s.get("ocr_lines") or [])] if str(x.get("text") if isinstance(x, dict) else x).strip()] + [str(ev["text"]) for ev in (anl.get("evidence") or []) if isinstance(ev, dict) and str(ev.get("field") or "") in _AUX_FIELDS and ev.get("text")]
        all_dlgs.extend(ep_dlgs)
        ns = anl.get("narrative_summary") or {}
        episodes.append({"episode_number": ep_idx, "reference_id": ref.id, "source_asset_id": ref.source_asset_id, "permission": ref.permission, "authorization_revoked": revoked, "revocation_reason": anl.get("authorization_revocation_reason"), "shot_count": cov["total_shots"], "duration_s": round(ep_dur, 2), "hook_strategy": ns.get("hook_strategy") or (ns.get("structural_attribution") or [""])[0], "narrative_arc": ns.get("narrative_arc") or f"第{ep_idx}集结构（实测 {cov['total_shots']} 镜 / {round(ep_dur, 1)}s）", "dialogue_samples": ep_dlgs[:8], "track_status": anl.get("track_status") or {}, "analysis_coverage": cov, "visual_clue_summary": vci_sum})
        all_traits.append({"source_reference_id": ref.id, "source_sha256": ref.immutable_source_hash, "beat_role": f"episode_{ep_idx:02d}_arc", "trait": f"第{ep_idx}集（{cov['total_shots']}镜/{round(ep_dur, 1)}s）：{ns.get('narrative_arc') or ns.get('hook_strategy') or '节奏结构'}", "transfer_rule": "abstract_only", "permission_receipt": ref.permission})
    return {"project_id": project_id, "series_title": series_title or "多集参考剧集解析", "episode_count": len(episodes), "total_shots_observed": total_shots, "total_duration_s": round(total_dur_s, 2), "dialogue_lines_extracted": len(all_dlgs), "coverage_summary": {"l1_complete_episodes": l1_eps, "l2_prescan_episodes": l2_eps, "l3_full_episodes": l3_eps, "vlm_analyzed_shots": vlm_total, "total_shots": total_shots, "revoked_episodes": revoked_eps}, "visual_clue_index_summary": clue_totals, "episodes": episodes, "series_traits": all_traits}
