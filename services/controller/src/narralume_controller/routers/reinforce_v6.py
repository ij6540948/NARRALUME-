"""Wave 4 Editing & Export Reinforcement Router (`/api/v6/reinforce`).

Implements 4 locked-OSS workflows:
- `补24` Jianying / CapCut portable draft ZIP export (`pyJianYingDraft`)
- `补18` Text-based non-destructive ripple cuts across `V1`/`A1`/`T1` with full `record_revision` Undo
- `补17` Smart multi-mode rough cut (`auto-editor` + `PySceneDetect` + `faster-whisper`) writing editable timelines
- `补19` Long-video-to-multi-shorts analyzer & 9:16 editable child project builder (`PySceneDetect` + OpenCV)
"""
from __future__ import annotations

import copy
import subprocess
import tempfile
import uuid
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from adapters.asset_vault import AssetVault
from adapters.jianying_exporter import export_jianying_draft_zip
from adapters.long_to_shorts import analyze_long_video_to_shorts, build_short_clip_timeline
from adapters.media_engine import find_ffmpeg_binary, probe_media
from adapters.series_continuity import authorized_asset_ids_for_project
from adapters.smart_reframe import smart_reframe_video
from adapters.smart_rough_cut import list_rough_cut_presets, load_smart_editing_presets, run_smart_rough_cut
from adapters.transcript_clip_editor import apply_transcript_cuts_to_timeline, extract_transcript_segments

from ..config import settings
from ..db import get_db
from ..helpers import assert_expected_revision, canonical_sha256, emit_event, record_revision, safe_filename_part
from ..models import AssetModel, JobModel, ProjectModel, RevisionModel

router = APIRouter(prefix="/api/v6/reinforce", tags=["v6-reinforce"])


def _vault() -> AssetVault:
    return AssetVault(settings.resolved_data_dir() / "vault")


def _project_or_404(db: Session, project_id: str) -> ProjectModel:
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    return proj


def _project_assets(db: Session, proj: ProjectModel) -> list[AssetModel]:
    auth_ids = list(authorized_asset_ids_for_project(db, proj))
    rows: list[AssetModel] = []
    for i in range(0, len(auth_ids), 500):
        rows.extend(db.scalars(select(AssetModel).where(AssetModel.id.in_(auth_ids[i : i + 500]))).all())
    return rows


def _fps_from_project(proj: ProjectModel) -> int:
    fps_obj = (proj.timeline_data or {}).get("fps") or (proj.settings or {}).get("fps") or {"num": 24, "den": 1}
    if isinstance(fps_obj, dict):
        return max(1, int(round(float(fps_obj.get("num", 24)) / max(1.0, float(fps_obj.get("den", 1))))))
    return max(1, int(round(float(fps_obj or 24))))


def _t1_subtitles(timeline_data: dict[str, Any] | None) -> list[dict[str, Any]]:
    for trk in (timeline_data or {}).get("tracks") or []:
        if trk.get("id") == "T1" or trk.get("kind") == "subtitle":
            return list(trk.get("clips") or [])
    return []


def _resolve_target_media(db: Session, proj: ProjectModel, explicit_asset_id: str | None = None) -> tuple[AssetModel, Path]:
    vault = _vault()
    if explicit_asset_id:
        row = db.get(AssetModel, explicit_asset_id)
        if not row:
            raise HTTPException(status_code=404, detail={"code": "asset_not_found", "message": f"素材 {explicit_asset_id} 不存在"})
        return row, vault.object_path(row.sha256)
    for trk in (proj.timeline_data or {}).get("tracks") or []:
        if trk.get("id") in {"V1", "A1"} or trk.get("kind") in {"video", "audio"}:
            for clip in trk.get("clips") or []:
                aid = str(clip.get("asset_id") or "")
                row = db.get(AssetModel, aid) if aid else None
                if row and vault.object_path(row.sha256).is_file():
                    return row, vault.object_path(row.sha256)
    rows = db.scalars(
        select(AssetModel).where(AssetModel.project_id == proj.id).order_by(desc(AssetModel.created_at))
    ).all()
    for row in rows:
        if (row.mime or "").startswith(("video/", "audio/")) and vault.object_path(row.sha256).is_file():
            return row, vault.object_path(row.sha256)
    raise HTTPException(status_code=422, detail={"code": "no_media_asset", "message": "当前项目缺少可分析的视频或音频素材"})


def _ensure_pre_edit_revision(db: Session, proj: ProjectModel, command: str) -> None:
    cur = db.get(RevisionModel, proj.current_revision) if proj.current_revision else None
    if cur is None or (cur.snapshot or {}).get("timeline_data") != proj.timeline_data:
        record_revision(db, proj, command, {"reason": "baseline_before_reinforce_edit"})


# 1. `补24` POST /api/v6/reinforce/projects/{project_id}/export-jianying
class JianyingExportReq(BaseModel):
    aspect: str | None = None
    title: str | None = None


@router.post("/projects/{project_id}/export-jianying")
def export_project_jianying(
    project_id: str,
    req: JianyingExportReq | None = Body(default=None),
    db: Session = Depends(get_db),
):
    proj = _project_or_404(db, project_id)
    body = req or JianyingExportReq()
    vault = _vault()
    assets = _project_assets(db, proj)
    resolver = {a.id: vault.object_path(a.sha256) for a in assets}
    meta = {a.id: {"original_name": a.original_name, "mime": a.mime} for a in assets}
    aspect = str(body.aspect or (proj.settings or {}).get("aspect") or "16:9")
    title = str(body.title or proj.title or "NARRALUME草稿")
    out_zip = vault.exports_dir / f"{project_id}_{uuid.uuid4().hex[:8]}_jianying.zip"
    jy_res = export_jianying_draft_zip(title, proj.timeline_data or {}, resolver, meta, out_zip, aspect=aspect)

    zip_bytes = out_zip.read_bytes()
    _, size, digest = vault.store_bytes(zip_bytes)
    download_filename = f"{safe_filename_part(title, 'jianying_draft')}_jianying_draft.zip"
    asset = AssetModel(
        project_id=project_id,
        sha256=digest,
        size=size,
        mime="application/zip",
        media_info={"draft_name": jy_res["draft_name"], "compatibility_report": jy_res["compatibility_report"]},
        source={"kind": "export.jianying", "library": "pyJianYingDraft"},
        original_name=download_filename,
    )
    db.add(asset)
    db.flush()
    job = JobModel(
        project_id=project_id,
        kind="render.final",
        params={"format": "jianying", "aspect": aspect, "draft_name": jy_res["draft_name"], "compatibility_report": jy_res["compatibility_report"]},
        state="succeeded",
        progress=1.0,
        outputs=[asset.id],
        idempotency_key=f"jy-{project_id}-{uuid.uuid4().hex[:10]}",
    )
    db.add(job)
    emit_event(db, "export.jianying_ready", {"project_id": project_id, "asset_id": asset.id, "clips_exported": jy_res["clips_exported"]}, project_id=project_id)
    db.commit()
    return {
        "job_id": job.id,
        "id": job.id,
        "project_id": project_id,
        "state": job.state,
        "asset_id": asset.id,
        "download_url": f"/api/v1/assets/{asset.id}/content",
        "filename": download_filename,
        "download_filename": download_filename,
        "download_mime": "application/zip",
        "bytes": size,
        "draft_name": jy_res["draft_name"],
        "tracks_exported": jy_res["tracks_exported"],
        "clips_exported": jy_res["clips_exported"],
        "subtitles_exported": jy_res["subtitles_exported"],
        "compatibility_report": jy_res["compatibility_report"],
    }


# 2. `补18` POST /api/v6/reinforce/projects/{project_id}/transcript/extract
class TranscriptExtractReq(BaseModel):
    asset_id: str | None = None
    language: str | None = None


@router.post("/projects/{project_id}/transcript/extract")
def extract_project_transcript(
    project_id: str,
    req: TranscriptExtractReq | None = Body(default=None),
    db: Session = Depends(get_db),
):
    proj = _project_or_404(db, project_id)
    body = req or TranscriptExtractReq()
    asset, media_path = _resolve_target_media(db, proj, body.asset_id)
    res = extract_transcript_segments(media_path, language=body.language, existing_subtitles=_t1_subtitles(proj.timeline_data))
    return {"project_id": project_id, "asset_id": asset.id, **res}


# 3. `补18` POST /api/v6/reinforce/projects/{project_id}/transcript/apply-cuts
class TranscriptApplyCutsReq(BaseModel):
    segments: list[dict[str, Any]]
    deleted_segment_ids: list[str] = Field(default_factory=list)
    asset_id: str | None = None
    ripple_subtitles: bool = True
    expected_revision: str | None = None


@router.post("/projects/{project_id}/transcript/apply-cuts")
def apply_project_transcript_cuts(project_id: str, req: TranscriptApplyCutsReq, db: Session = Depends(get_db)):
    proj = _project_or_404(db, project_id)
    assert_expected_revision(proj, req.expected_revision)
    _ensure_pre_edit_revision(db, proj, "transcript.pre_cut_snapshot")

    fps = _fps_from_project(proj)
    res = apply_transcript_cuts_to_timeline(
        proj.timeline_data or {},
        req.segments,
        req.deleted_segment_ids,
        asset_id=req.asset_id,
        fps=fps,
        ripple_subtitles=req.ripple_subtitles,
    )
    new_tl = dict(res["timeline_data"])
    new_tl["render_hash"] = canonical_sha256(new_tl)
    proj.timeline_data = new_tl
    flag_modified(proj, "timeline_data")
    rev = record_revision(
        db,
        proj,
        "transcript.apply_cuts",
        {
            "deleted_segment_ids": res["deleted_segment_ids"],
            "removed_frames": res["removed_frames"],
            "total_frames": res["total_frames"],
            "ripple_subtitles": req.ripple_subtitles,
        },
    )
    proj.timeline_data = {**proj.timeline_data, "revision_id": rev.id}
    proj.timeline_data["render_hash"] = canonical_sha256(proj.timeline_data)
    flag_modified(proj, "timeline_data")
    emit_event(db, "transcript.cuts_applied", {"project_id": project_id, "revision_id": rev.id, "undo_revision_id": rev.parent_id, "removed_frames": res["removed_frames"]}, project_id=project_id)
    db.commit()
    return {"project_id": project_id, "revision_id": rev.id, "undo_revision_id": rev.parent_id, "engine": res.get("engine_used"), "ripple_subtitles": req.ripple_subtitles, **res}


# 4. `补17` GET /api/v6/reinforce/smart-rough-cut/presets
@router.get("/smart-rough-cut/presets")
def get_smart_rough_cut_presets():
    return list_rough_cut_presets()


# 5. `补17` POST /api/v6/reinforce/projects/{project_id}/smart-rough-cut
class SmartRoughCutReq(BaseModel):
    mode: str = "talking_head"
    asset_ids: list[str] = Field(default_factory=list)
    apply_to_timeline: bool = True
    expected_revision: str | None = None


@router.post("/projects/{project_id}/smart-rough-cut")
def execute_project_smart_rough_cut(project_id: str, req: SmartRoughCutReq, db: Session = Depends(get_db)):
    proj = _project_or_404(db, project_id)
    assert_expected_revision(proj, req.expected_revision)
    vault = _vault()
    media_entries: list[dict[str, Any]] = []
    t1_subs = _t1_subtitles(proj.timeline_data)
    if req.asset_ids:
        for idx, aid in enumerate(req.asset_ids):
            a = db.get(AssetModel, aid)
            if a and vault.object_path(a.sha256).is_file():
                media_entries.append({"asset_id": a.id, "path": vault.object_path(a.sha256), "name": a.original_name or a.id, "mime": a.mime, "existing_subtitles": t1_subs if idx == 0 else []})
    else:
        a, p = _resolve_target_media(db, proj)
        media_entries.append({"asset_id": a.id, "path": p, "name": a.original_name or a.id, "mime": a.mime, "existing_subtitles": t1_subs})
    if not media_entries:
        raise HTTPException(status_code=422, detail={"code": "no_media_asset", "message": "未找到可用于智能粗剪的视频或音频素材"})

    fps = _fps_from_project(proj)
    prev_tracks = {
        str(t.get("id")): copy.deepcopy(t)
        for t in ((proj.timeline_data or {}).get("tracks") or [])
        if isinstance(t, dict) and str(t.get("id")) in {"V2", "A2", "A3"}
    }
    try:
        res = run_smart_rough_cut(req.mode, media_entries, fps=fps)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"code": "invalid_rough_cut_mode", "message": str(exc)}) from exc

    new_tl = res["timeline_data"]
    if prev_tracks and isinstance(new_tl, dict):
        merged_tracks = []
        for trk in new_tl.get("tracks") or []:
            tid = str(trk.get("id")) if isinstance(trk, dict) else ""
            if tid in prev_tracks and not (trk.get("clips") or []):
                merged_tracks.append(prev_tracks[tid])
            else:
                merged_tracks.append(trk)
        new_tl["tracks"] = merged_tracks
    if isinstance(new_tl, dict):
        new_tl["render_hash"] = canonical_sha256(new_tl)

    if not req.apply_to_timeline:
        return {
            "project_id": project_id,
            "applied": False,
            "revision_id": proj.current_revision,
            "undo_revision_id": None,
            "engine": res.get("engine_used"),
            **res,
            "timeline_data": new_tl,
        }

    _ensure_pre_edit_revision(db, proj, "smart_rough_cut.pre_snapshot")
    proj.timeline_data = new_tl
    flag_modified(proj, "timeline_data")
    rev = record_revision(
        db,
        proj,
        f"smart_rough_cut.{req.mode}",
        {"mode": req.mode, "clips_created": res["clips_created"], "removed_silence_s": res["removed_silence_s"], "engine_used": res["engine_used"]},
    )
    proj.timeline_data = {**proj.timeline_data, "revision_id": rev.id}
    proj.timeline_data["render_hash"] = canonical_sha256(proj.timeline_data)
    flag_modified(proj, "timeline_data")
    emit_event(db, "smart_rough_cut.applied", {"project_id": project_id, "mode": req.mode, "revision_id": rev.id, "clips_created": res["clips_created"]}, project_id=project_id)
    db.commit()
    return {"project_id": project_id, "applied": True, "revision_id": rev.id, "undo_revision_id": rev.parent_id, "engine": res.get("engine_used"), **res}


# 6. `补19` POST /api/v6/reinforce/projects/{project_id}/long-to-shorts/analyze
class LongToShortsAnalyzeReq(BaseModel):
    asset_id: str | None = None
    clip_count: int | None = None
    min_s: float | None = None
    max_s: float | None = None
    target_aspect: str | None = None


@router.post("/projects/{project_id}/long-to-shorts/analyze")
def analyze_project_long_to_shorts(
    project_id: str,
    req: LongToShortsAnalyzeReq | None = Body(default=None),
    db: Session = Depends(get_db),
):
    proj = _project_or_404(db, project_id)
    body = req or LongToShortsAnalyzeReq()
    asset, media_path = _resolve_target_media(db, proj, body.asset_id)
    res = analyze_long_video_to_shorts(
        media_path,
        clip_count=body.clip_count,
        min_s=body.min_s,
        max_s=body.max_s,
        target_aspect=body.target_aspect,
        existing_subtitles=_t1_subtitles(proj.timeline_data),
    )
    norm_clips = [
        {
            **c,
            "clip_id": str(c.get("clip_id") or f"clip-{c.get('clip_index', idx)}"),
            "score": c.get("score") if c.get("score") is not None else c.get("reference_score"),
            "transcript_excerpt": str(c.get("transcript_excerpt") or c.get("transcript_preview") or ""),
        }
        for idx, c in enumerate(res.get("clips") or [], start=1)
    ]
    return {"project_id": project_id, "asset_id": asset.id, **{**res, "clips": norm_clips}}


# 7. `补19` POST /api/v6/reinforce/projects/{project_id}/long-to-shorts/create
class LongToShortsCreateReq(BaseModel):
    asset_id: str | None = None
    clips: list[dict[str, Any]] = Field(default_factory=list)
    selected_clips: list[dict[str, Any]] = Field(default_factory=list)
    create_child_projects: bool = True
    render_reframed: bool = False
    target_aspect: str = "9:16"
    clip_count: int | None = None


def _trim_and_reframe(src_path: Path, start_s: float, end_s: float, target_aspect: str) -> tuple[bytes, dict[str, Any]]:
    ff = find_ffmpeg_binary("ffmpeg")
    if not ff:
        raise RuntimeError("FFmpeg 未就绪")
    with tempfile.TemporaryDirectory(prefix="narralume_l2s_") as tmp:
        trimmed = Path(tmp) / "trimmed.mp4"
        reframed = Path(tmp) / "reframed.mp4"
        dur = max(0.5, end_s - start_s)
        r = subprocess.run(
            [ff, "-y", "-ss", f"{start_s:.3f}", "-t", f"{dur:.3f}", "-i", str(src_path), "-c:v", "libx264", "-preset", "veryfast", "-c:a", "aac", str(trimmed)],
            capture_output=True, text=True, timeout=120, check=False,
        )
        src_for_reframe = trimmed if (r.returncode == 0 and trimmed.is_file()) else src_path
        try:
            import cv2

            cv2.ocl.setUseOpenCL(False)
        except Exception:
            pass
        meta = smart_reframe_video(src_for_reframe, reframed, target_aspect=target_aspect, smart_track=True)
        return reframed.read_bytes(), meta


@router.post("/projects/{project_id}/long-to-shorts/create")
def create_project_shorts(project_id: str, req: LongToShortsCreateReq, db: Session = Depends(get_db)):
    proj = _project_or_404(db, project_id)
    vault = _vault()
    src_asset, src_path = _resolve_target_media(db, proj, req.asset_id)
    cfg = dict(load_smart_editing_presets().get("long_to_shorts") or {})
    disclaimer = str(cfg.get("score_disclaimer") or "参考评分（仅供参考）")
    clips = list(req.selected_clips or req.clips or [])
    if not clips:
        analysis = analyze_long_video_to_shorts(
            src_path, clip_count=req.clip_count, target_aspect=req.target_aspect, existing_subtitles=_t1_subtitles(proj.timeline_data)
        )
        clips = list(analysis.get("clips") or [])
    if not clips:
        raise HTTPException(status_code=422, detail={"code": "no_short_clips", "message": "未分析出可生成的短视频切片"})

    fps = _fps_from_project(proj)
    dims = {"9:16": (1080, 1920), "1:1": (1080, 1080), "4:5": (1080, 1350), "16:9": (1920, 1080)}.get(req.target_aspect, (1080, 1920))
    if not req.create_child_projects:
        _ensure_pre_edit_revision(db, proj, "long_to_shorts.pre_apply")
        tl = build_short_clip_timeline(proj.id, src_asset.id, clips[0], fps=fps, target_aspect=req.target_aspect)
        proj.timeline_data = tl
        proj.settings = {**(proj.settings or {}), "aspect": req.target_aspect, "width": dims[0], "height": dims[1]}
        flag_modified(proj, "timeline_data")
        flag_modified(proj, "settings")
        rev = record_revision(db, proj, "long_to_shorts.apply", {"clip": clips[0], "target_aspect": req.target_aspect})
        proj.timeline_data = {**proj.timeline_data, "revision_id": rev.id}
        flag_modified(proj, "timeline_data")
        db.commit()
        return {"project_id": proj.id, "applied_to_project": True, "revision_id": rev.id, "undo_revision_id": rev.parent_id, "timeline_data": proj.timeline_data, "score_label": "参考评分（仅供参考）", "disclaimer": disclaimer, "editable": True}

    created_projects: list[dict[str, Any]] = []
    for idx, clip in enumerate(clips, start=1):
        rev_id = str(uuid.uuid4())
        child = ProjectModel(
            title=str(clip.get("title") or f"{proj.title} · 竖屏切片 #{idx}")[:120],
            prompt=str(clip.get("transcript_preview") or proj.prompt or ""),
            active_mode="manual",
            status="draft",
            current_revision=rev_id,
            settings={
                "fps": {"num": fps, "den": 1},
                "aspect": req.target_aspect,
                "width": dims[0],
                "height": dims[1],
                "audio_sample_rate": 48000,
                "parent_project_id": proj.id,
                "short_clip_index": idx,
                "score_label": str(clip.get("score_label") or "参考评分（仅供参考）"),
                "score_disclaimer": disclaimer,
            },
            script_data={"source_project_id": proj.id, "clip": clip},
        )
        db.add(child)
        db.flush()

        clip_for_tl = dict(clip)
        reframed_meta = None
        if req.render_reframed and src_path.is_file():
            raw_bytes, reframed_meta = _trim_and_reframe(src_path, float(clip.get("start_s", 0.0)), float(clip.get("end_s", 1.0)), req.target_aspect)
            p_ref, sz_ref, sha_ref = vault.store_bytes(raw_bytes)
            child_asset = AssetModel(
                project_id=child.id, sha256=sha_ref, size=sz_ref, mime="video/mp4",
                media_info=probe_media(p_ref), source={"kind": "long_to_shorts.reframed", "parent_asset_id": src_asset.id},
                original_name=f"short_{idx:02d}_{req.target_aspect.replace(':', 'x')}.mp4",
            )
            orig_start = float(clip.get("start_s", 0.0))
            dur_clip = max(0.5, float(clip.get("end_s", 1.0)) - orig_start)
            clip_for_tl["start_s"], clip_for_tl["end_s"] = 0.0, dur_clip
            shifted_subs = []
            for sub in clip_for_tl.get("subtitles") or []:
                if not isinstance(sub, dict):
                    continue
                s0 = max(0.0, float(sub.get("start_s", orig_start)) - orig_start)
                s1 = min(dur_clip, float(sub.get("end_s", orig_start + dur_clip)) - orig_start)
                if s1 > s0:
                    shifted_subs.append({**sub, "start_s": round(s0, 3), "end_s": round(s1, 3)})
            clip_for_tl["subtitles"] = shifted_subs
        else:
            child_asset = AssetModel(
                project_id=child.id, sha256=src_asset.sha256, size=src_asset.size, mime=src_asset.mime,
                media_info=dict(src_asset.media_info or {}), source={"kind": "long_to_shorts.linked", "parent_asset_id": src_asset.id},
                original_name=src_asset.original_name or f"source_{idx:02d}.mp4",
            )
        db.add(child_asset)
        db.flush()

        child_tl = build_short_clip_timeline(child.id, child_asset.id, clip_for_tl, fps=fps, target_aspect=req.target_aspect)
        child_tl["revision_id"] = rev_id
        child.timeline_data = child_tl
        db.add(
            RevisionModel(
                id=rev_id, project_id=child.id, parent_id=None, command="long_to_shorts.create",
                delta={"parent_project_id": proj.id, "clip_index": idx},
                snapshot={"title": child.title, "prompt": child.prompt, "settings": child.settings, "script_data": child.script_data, "timeline_data": child.timeline_data, "shots": []},
                digest=canonical_sha256({"child_id": child.id, "clip_index": idx}),
            )
        )
        emit_event(db, "long_to_shorts.child_created", {"parent_project_id": proj.id, "child_project_id": child.id, "aspect": req.target_aspect}, project_id=child.id)
        created_projects.append({
            "id": child.id,
            "project_id": child.id,
            "title": child.title,
            "route": f"/projects/{child.id}/manual",
            "aspect": req.target_aspect,
            "asset_id": child_asset.id,
            "reframed_asset_id": child_asset.id if reframed_meta is not None else None,
            "timeline_data": child.timeline_data,
            "reframed": reframed_meta is not None,
            "reframe_meta": reframed_meta,
            "sentence_boundary_aligned": bool(clip.get("sentence_boundary_aligned", True)),
            "reference_score": clip.get("reference_score") if clip.get("reference_score") is not None else clip.get("score"),
            "score_label": str(clip.get("score_label") or "参考评分（仅供参考）"),
        })

    db.commit()
    return {
        "project_id": proj.id,
        "count": len(created_projects),
        "clips_count": len(created_projects),
        "created_projects": created_projects,
        "score_label": "参考评分（仅供参考）",
        "disclaimer": disclaimer,
        "editable": True,
    }
