"""Hypit non-destructive editing authority, read-only materialization & true CoW OpenReel fork."""
from __future__ import annotations

import json, logging, subprocess, uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from fastapi import HTTPException
from sqlalchemy import desc, select
from sqlalchemy.orm import Session

from . import lineage, production, storage_gc, variants
from .helpers import default_timeline, emit_event, project_fps, record_revision, sync_timeline
from .models import AssetModel, JobModel, ProjectModel, ShotModel, TakeModel, WorkflowRunModel

log = logging.getLogger(__name__)
NATIVE_EFFECT_MODULES = ("@hypit/html-video", "@hypit/caption-fine", "@hypit/spatial")
SVML_EXTS = frozenset({".svml", ".svrun", ".svs"})
VALID_AUTHORITIES = frozenset({"hypit_program", "openreel_timeline", "native_timeline"})
AUTHORITY_ALIAS = {"hypit_program": "hypit", "openreel_timeline": "openreel", "native_timeline": "standard"}

def authority_alias(authority: str, derived_from: str | None = None) -> str:
    return "hypit" if authority == "hypit_program" else (("derived_openreel" if derived_from else "openreel") if authority == "openreel_timeline" else "standard")

def resolve_svml_folder(db: Session, project: ProjectModel, *, plan_id: str | None = None, variant_id: str | None = None) -> Path | None:
    if plan_id:
        for cand in ([variants.folder(plan_id) / variant_id] if variant_id else []) + [variants.folder(plan_id)]:
            if cand.is_dir():
                return cand
    hcfg = (project.settings or {}).get("hypit") or {}
    if raw := str(hcfg.get("svml_folder") or hcfg.get("folder") or "").strip():
        return Path(raw)
    run = db.scalar(select(WorkflowRunModel).where(WorkflowRunModel.project_id == project.id, WorkflowRunModel.workflow_id == variants.WORKFLOW).order_by(desc(WorkflowRunModel.created_at)).limit(1))
    if run and (rf := str((run.inputs or {}).get("folder") or "").strip()):
        return Path(rf)
    if pid := hcfg.get("plan_id"):
        vid = hcfg.get("variant_id")
        for cand in ([variants.folder(str(pid)) / str(vid)] if vid else []) + [variants.folder(str(pid))]:
            if cand.is_dir():
                return cand
    return None

def list_svml_files(folder_path: Path | None) -> list[Path]:
    return [p for p in sorted(folder_path.iterdir(), key=lambda x: x.name) if p.is_file() and not p.is_symlink() and p.suffix.lower() in SVML_EXTS] if folder_path and folder_path.is_dir() else []

def detect_native_effects(folder_path: Path | None, hypit_cfg: dict[str, Any] | None = None) -> list[str]:
    found: list[str] = []
    for f in (x for x in list_svml_files(folder_path) if x.suffix.lower() in {".svml", ".svs"}):
        text = f.read_text(encoding="utf-8", errors="replace")
        found.extend(m for m in NATIVE_EFFECT_MODULES if m in text and m not in found)
    for key in ("preserved_native_effects", "preserved_rendered_effects"):
        found.extend(str(m) for m in ((hypit_cfg or {}).get(key) or []) if str(m) not in found)
    return found

def resolve_editing_authority(db: Session, project: ProjectModel, folder_path: Path | None = None) -> str:
    hcfg = (project.settings or {}).get("hypit") or {}
    if (explicit := str(hcfg.get("editing_authority") or "").strip()) in VALID_AUTHORITIES:
        return explicit
    svml_dir = folder_path if folder_path is not None else resolve_svml_folder(db, project)
    if list_svml_files(svml_dir) or db.scalar(select(WorkflowRunModel.id).where(WorkflowRunModel.project_id == project.id, WorkflowRunModel.workflow_id == variants.WORKFLOW).limit(1)):
        return "hypit_program"
    return "openreel_timeline" if (project.timeline_data or {}).get("editor") else "native_timeline"

def _is_job_shared(db: Session, project_id: str, job: JobModel | None, asset_id: str | None) -> bool:
    if job is not None and job.project_id != project_id:
        return True
    other_takes = list(db.scalars(select(TakeModel).join(ShotModel).where(ShotModel.project_id != project_id)))
    if (job is not None and any(t.job_id == job.id for t in other_takes)) or (asset_id and any(asset_id in (t.output_asset_ids or []) for t in other_takes)):
        return True
    for other in db.scalars(select(ProjectModel).where(ProjectModel.id != project_id)):
        links = [ln for ln in (((other.settings or {}).get("hypit") or {}).get("receipt_links") or []) if isinstance(ln, dict)]
        if (job is not None and any(ln.get("job_id") == job.id for ln in links)) or (asset_id and any(ln.get("asset_id") == asset_id for ln in links)):
            return True
    return False

def count_shared_shots(db: Session, project: ProjectModel) -> int:
    seen: set[str] = {str((s.camera or {}).get("hypit_op_id") or s.id) for s in db.scalars(select(ShotModel).where(ShotModel.project_id == project.id)) if (s.camera or {}).get("hypit_shared")}
    for ln in ((project.settings or {}).get("hypit") or {}).get("receipt_links") or []:
        if isinstance(ln, dict) and ln.get("shared"):
            seen.add(str(ln.get("op_id") or ln.get("job_id") or ln.get("asset_id")))
    for t in db.scalars(select(TakeModel).join(ShotModel).where(ShotModel.project_id == project.id)):
        if _is_job_shared(db, project.id, db.get(JobModel, t.job_id) if t.job_id else None, t.output_asset_ids[0] if t.output_asset_ids else None):
            seen.add(str(t.shot_id))
    return len(seen)

def get_authority_status(db: Session, project: ProjectModel) -> dict[str, Any]:
    hcfg = (project.settings or {}).get("hypit") or {}
    svml_dir = resolve_svml_folder(db, project)
    svml_names = [f.name for f in list_svml_files(svml_dir)]
    effects = detect_native_effects(svml_dir, hcfg)
    authority = resolve_editing_authority(db, project, svml_dir)
    derived_from = hcfg.get("derived_from_project_id") or (project.settings or {}).get("derived_from_project_id")
    shots = list(db.scalars(select(ShotModel).where(ShotModel.project_id == project.id)))
    return {
        "project_id": project.id, "editing_authority": authority, "authority": authority_alias(authority, derived_from),
        "is_hypit_native": authority == "hypit_program", "is_derived": bool(derived_from),
        "read_only_materialized": bool(hcfg.get("last_inspected_at")) or any((s.camera or {}).get("hypit_read_only") for s in shots),
        "derived_from_project_id": derived_from, "source_project_id": derived_from,
        "svml_folder": svml_dir.as_posix() if svml_dir else None, "svml_files": svml_names, "svml_available": bool(svml_names),
        "can_fork_openreel": authority == "hypit_program", "shared_shot_count": count_shared_shots(db, project), "total_shot_count": len(shots),
        "has_native_effects": bool(effects), "has_native_motion": "@hypit/html-video" in effects or "@hypit/spatial" in effects,
        "has_native_captions": "@hypit/caption-fine" in effects, "native_effects": effects, "last_inspected_at": hcfg.get("last_inspected_at"),
    }


def _collect_build_operations(svml_dir: Path | None) -> list[dict[str, Any]]:
    if svml_dir is None or not svml_dir.is_dir():
        return []
    build_ids, manifests, seen = [], [], set()
    for base in (p for p in (svml_dir / ".hypit" / "runtimes" / "local", svml_dir / ".hypit") if p.is_dir()):
        for jp in sorted(base.rglob("*.json")):
            if (rp := jp.resolve()) in seen:
                continue
            seen.add(rp)
            try:
                doc = json.loads(jp.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if isinstance(doc, dict) and isinstance(doc.get("operations"), list):
                manifests.append(doc)
                if (bid := str(doc.get("id") or (jp.parent.name if jp.parent.name.startswith("bld_") else ""))).startswith("bld_") and bid not in build_ids:
                    build_ids.append(bid)
    for bid in build_ids[:1]:
        try:
            res = variants._hypit("inspect", bid, "--json", "--project", str(svml_dir), cwd=svml_dir)
            if res.returncode == 0 and res.stdout.strip().startswith("{") and isinstance((parsed := json.loads(res.stdout)).get("operations"), list) and parsed["operations"]:
                return [op for op in parsed["operations"] if isinstance(op, dict)]
        except (HTTPException, OSError, subprocess.SubprocessError, ValueError) as exc:
            log.debug("hypit inspect CLI fallback to local runtime manifests: %s", exc)
    return [op for m in manifests for op in (m.get("operations") or []) if isinstance(op, dict)]

def materialize_hypit_preview(db: Session, project: ProjectModel, *, plan_id: str | None = None, variant_id: str | None = None, read_only: bool = True) -> dict[str, Any]:
    svml_dir = resolve_svml_folder(db, project, plan_id=plan_id, variant_id=variant_id)
    hcfg = dict((project.settings or {}).get("hypit") or {})
    authority = resolve_editing_authority(db, project, svml_dir)
    if authority != "hypit_program" or ((project.timeline_data or {}).get("editor") and str(hcfg.get("editing_authority") or "") != "hypit_program"):
        raise HTTPException(status_code=409, detail={"code": "not_hypit_authority", "message": "仅原生脚本工程支持只读预览物化，避免覆盖当前时间线编辑内容"})
    effects, receipt_links = detect_native_effects(svml_dir, hcfg), []
    for idx, op in enumerate(_collect_build_operations(svml_dir), start=1):
        rec = op.get("receipt") if isinstance(op.get("receipt"), dict) else {}
        job_id = str(rec.get("id") or op.get("job_id") or "").strip() or None
        job = db.get(JobModel, job_id) if job_id else None
        aid = (job.outputs[0] if job and job.outputs else None) or (str(op.get("asset_id")) if op.get("asset_id") else None)
        receipt_links.append({"op_id": str(op.get("operation") or op.get("id") or f"op-{idx}"), "job_id": job.id if job else job_id, "asset_id": aid, "shared": bool(op.get("shared")) or _is_job_shared(db, project.id, job, aid)})
    if not receipt_links:
        for idx, job in enumerate(db.scalars(select(JobModel).where(JobModel.project_id == project.id, JobModel.idempotency_key.startswith("hypit-")).order_by(JobModel.created_at)), start=1):
            aid = job.outputs[0] if job.outputs else None
            receipt_links.append({"op_id": f"hypit-op-{idx}", "job_id": job.id, "asset_id": aid, "shared": _is_job_shared(db, project.id, job, aid)})

    existing = list(db.scalars(select(ShotModel).where(ShotModel.project_id == project.id).order_by(ShotModel.order_index)))
    by_op = {str((s.camera or {}).get("hypit_op_id")): s for s in existing if (s.camera or {}).get("hypit_op_id")}
    next_order, fps, materialized = max((s.order_index for s in existing), default=0) + 1, float(project_fps(project)), 0
    for idx, link in enumerate(receipt_links, start=1):
        op_id, job_id, aid, shared = link["op_id"], link["job_id"], link["asset_id"], link["shared"]
        if (shot := by_op.get(op_id)) is not None and shot.locked:
            continue
        job = db.get(JobModel, job_id) if job_id else None
        cam = {**(shot.camera if shot else {}), "hypit_read_only": bool(read_only), "hypit_op_id": op_id, "hypit_job_id": job_id, "hypit_asset_id": aid, "hypit_shared": shared, "hypit_authority": authority}
        if shot is None:
            dur_s = float((job.params or {}).get("duration_s") or 4.0) if job else 4.0
            shot = ShotModel(project_id=project.id, scene_id="hypit-preview", order_index=next_order, title=f"Hypit 镜 {idx}", duration_frames=max(1, round(dur_s * fps)), prompt=str((job.params or {}).get("prompt") or "") if job else "", ref_asset_ids=[aid] if aid else [], camera=cam, preview_url=f"/api/v1/assets/{aid}/content" if aid else None, status="generated" if aid else "storyboard_ready")
            db.add(shot)
            db.flush()
            next_order += 1
        else:
            shot.camera = cam
            if aid:
                shot.ref_asset_ids, shot.preview_url, shot.status = [aid], f"/api/v1/assets/{aid}/content", "generated"
        if aid:
            take = db.scalar(select(TakeModel).where(TakeModel.shot_id == shot.id, TakeModel.job_id == (job_id or ""))) or TakeModel(shot_id=shot.id, job_id=job_id or "", output_asset_ids=[aid], params={"source": "hypit_materialize", "read_only": bool(read_only), "shared": shared})
            db.add(take)
            db.flush()
            shot.selected_take_id = take.id
        materialized += 1

    all_shots = list(db.scalars(select(ShotModel).where(ShotModel.project_id == project.id).order_by(ShotModel.order_index)))
    sync_timeline(project, all_shots)
    project.timeline_data = {**(project.timeline_data or {}), "read_only": bool(read_only), "editing_authority": authority, "preserved_native_effects": effects}
    hcfg.update({"editing_authority": authority, "svml_folder": svml_dir.as_posix() if svml_dir else hcfg.get("svml_folder"), "last_inspected_at": datetime.now(UTC).isoformat(), "preserved_native_effects": effects, "receipt_links": receipt_links, **({"plan_id": plan_id} if plan_id else {}), **({"variant_id": variant_id} if variant_id else {})})
    project.settings = {**(project.settings or {}), "hypit": hcfg}
    emit_event(db, "hypit.materialized", {"project_id": project.id, "editing_authority": authority, "materialized_shots": materialized, "receipt_count": len(receipt_links)}, project_id=project.id)
    return {"project_id": project.id, "editing_authority": authority, "materialized": True, "read_only": bool(read_only), "materialized_shots": materialized, "shots_count": len(all_shots), "shared_shot_count": count_shared_shots(db, project), "shot_ids": [s.id for s in all_shots], "preserved_native_effects": effects, "receipt_links": receipt_links}

def _cow_clone_asset(db: Session, old: AssetModel, derived_pid: str, source_pid: str, cache: dict[str, AssetModel], copied: list[dict[str, Any]]) -> AssetModel:
    if old.id in cache:
        return cache[old.id]
    vault = storage_gc.configured_vault()
    if not (src_path := vault.object_path(old.sha256)).is_file():
        raise HTTPException(status_code=409, detail={"code": "source_asset_missing", "message": f"源素材文件尚未落盘，无法 CoW 复制：{old.id}"})
    _, size, sha = vault.store_bytes(src_path.read_bytes())
    new = AssetModel(project_id=derived_pid, sha256=sha, size=size, mime=old.mime, media_info=dict(old.media_info or {}), source={**(old.source or {}), "origin": "hypit_cow_fork", "cow_copy": True, "cow_copy_id": str(uuid.uuid4()), "source_asset_id": old.id, "source_project_id": source_pid, "derived_project_id": derived_pid}, immutable=True, original_name=old.original_name)
    db.add(new)
    db.flush()
    lineage.record_edges(db, [old.id], [new.id], relation="hypit_cow_fork", project_id=derived_pid)
    cache[old.id] = new
    copied.append({"old_asset_id": old.id, "new_asset_id": new.id, "sha256": sha, "bytes": size})
    return new

def fork_to_openreel(db: Session, source: ProjectModel, *, title: str | None = None, shot_ids: list[str] | None = None) -> dict[str, Any]:
    all_shots = list(db.scalars(select(ShotModel).where(ShotModel.project_id == source.id).order_by(ShotModel.order_index)))
    if shot_ids and any(sid not in {s.id for s in all_shots} for sid in shot_ids):
        raise HTTPException(status_code=404, detail={"code": "shot_not_found", "message": "所选镜头不属于源项目"})
    selected = [s for s in all_shots if not shot_ids or s.id in set(shot_ids)]
    svml_dir = resolve_svml_folder(db, source)
    effects = detect_native_effects(svml_dir, (source.settings or {}).get("hypit"))
    base_settings = {k: v for k, v in (source.settings or {}).items() if k not in {"trashed_at", "film", "linked_assets", "hypit"}}
    base_settings["hypit"] = {"editing_authority": "openreel_timeline", "derived_from_project_id": source.id, "source_svml_folder": svml_dir.as_posix() if svml_dir else None, "preserved_rendered_effects": effects, "forked_at": datetime.now(UTC).isoformat()}
    derived = production.create_project(db, (title or f"{source.title}（OpenReel 精剪派生）").strip(), source.prompt, active_mode="manual", series_id=source.series_id, episode_number=int(source.episode_number or 1), settings=base_settings)
    cache, copied, cloned_shots = {}, [], []
    remap = lambda aid: _cow_clone_asset(db, old, derived.id, source.id, cache, copied).id if aid and (old := db.get(AssetModel, aid)) else None  # noqa: E731

    for idx, s in enumerate(selected, start=1):
        new_prev = remap(s.preview_url.split("/")[-2] if s.preview_url and "/assets/" in s.preview_url else None)
        cam = {**(s.camera or {}), "hypit_read_only": False, "hypit_authority": "openreel_timeline", "cow_source_shot_id": s.id, "source_locked": bool(s.locked), **({"hypit_asset_id": remap(str((s.camera or {})["hypit_asset_id"]))} if (s.camera or {}).get("hypit_asset_id") else {})}
        ns = ShotModel(project_id=derived.id, scene_id=s.scene_id, order_index=idx, title=s.title, duration_frames=s.duration_frames, prompt=s.prompt, negative_prompt=s.negative_prompt, ref_asset_ids=[n for r in (s.ref_asset_ids or []) if (n := remap(r))], character_states=list(s.character_states or []), camera=cam, locked=False, sound_cues=list(s.sound_cues or []), preview_url=f"/api/v1/assets/{new_prev}/content" if new_prev else None, status=s.status)
        db.add(ns)
        db.flush()
        for t in db.scalars(select(TakeModel).where(TakeModel.shot_id == s.id).order_by(TakeModel.created_at)):
            outs = [n for aid in (t.output_asset_ids or []) if (n := remap(aid))]
            nt = TakeModel(shot_id=ns.id, job_id="", output_asset_ids=outs, input_digest=t.input_digest, params={**(t.params or {}), "cow_from_take_id": t.id}, actual_seed=t.actual_seed, model_lock_ids=list(t.model_lock_ids or []), workflow_sha=t.workflow_sha, scores=list(t.scores or []), approved=t.approved)
            db.add(nt)
            db.flush()
            if s.selected_take_id == t.id:
                ns.selected_take_id = nt.id
                ns.preview_url = ns.preview_url or (f"/api/v1/assets/{outs[0]}/content" if outs else None)
        cloned_shots.append(ns)

    rendered_film_id = remap(((source.settings or {}).get("film") or {}).get("asset_id"))
    tl = default_timeline(derived, cloned_shots)
    if effects and (v2 := next((t for t in tl["tracks"] if t["id"] == "V2"), None)) is not None:
        ref_aid, total_f = rendered_film_id or (copied[0]["new_asset_id"] if copied else None), max(1, sum(s.duration_frames for s in cloned_shots) or 144)
        v2["clips"].extend({"id": f"hypit-fx-{i}", "shot_id": None, "asset_id": ref_aid, "label": f"Hypit 渲染保留 ({eff})", "timeline_start_frame": 0, "timeline_duration_frames": total_f, "hypit_native_effect": eff, "rendered_passthrough": True} for i, eff in enumerate(effects, start=1))
    derived.timeline_data = {**tl, "editing_authority": "openreel_timeline", "derived_from_project_id": source.id, "preserved_rendered_effects": effects, "read_only": False}
    record_revision(db, derived, "hypit.fork_openreel", {"source_project_id": source.id, "copied_assets": len(copied)})
    emit_event(db, "hypit.forked_openreel", {"source_project_id": source.id, "derived_project_id": derived.id, "copied_count": len(copied), "preserved_rendered_effects": effects}, project_id=derived.id)
    return {"derived_project_id": derived.id, "source_project_id": source.id, "editing_authority": "openreel_timeline", "authority": "derived_openreel", "copy_on_write": True, "copied_shots": len(cloned_shots), "preserved_source": True, "copied_assets": copied, "preserved_rendered_effects": effects}
