"""Wave 4 Lineage, Revision Save-As/Compare, Historical Job Re-Run, Smart Reframe, Batch Multi-Format Export,
Freely Customizable Model Registry CRUD & Rollback, Queue Priority & Benchmark Analytics APIs (A15–A18, A25-11, A28-13).
"""
from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.orm import Session

from adapters.asset_vault import AssetVault
from adapters.auto_pipeline import sync_shots_to_timeline
from adapters.media_engine import render_timeline_headless
from adapters.route_admission import default_commercial_models
from adapters.smart_reframe import extract_audio_only, smart_reframe_video
from adapters.timeline_compositor import build_subtitle_text
from adapters.timeline_exchange import export_otio_file

from ..config import settings
from ..db import get_db
from ..helpers import canonical_sha256, emit_event, record_revision, safe_filename_part
from ..models import (
    AssetModel,
    BenchmarkRecordModel,
    JobModel,
    ProjectModel,
    RevisionModel,
    ShotModel,
    TakeModel,
    WorkerModel,
)

router = APIRouter(prefix="/api/v1", tags=["v3-lineage-export-ops"])


def _vault() -> AssetVault:
    return AssetVault(settings.resolved_data_dir() / "vault")


def _custom_models_file() -> Path:
    p = settings.resolved_data_dir() / "custom_models.json"
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


# 1. Historical Revision Save-As New Project & Structured Revision Compare (A15-08, A15-09)
@router.post("/projects/{project_id}/revisions/{revision_id}/save-as")
def save_revision_as_new_project(project_id: str, revision_id: str, title: str | None = None, db: Session = Depends(get_db)):
    orig = db.get(ProjectModel, project_id)
    rev = db.get(RevisionModel, revision_id)
    if not orig or not rev or rev.project_id != project_id:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目或历史版本不存在"})
    snap = rev.snapshot or {}
    new_proj = ProjectModel(
        title=(title or f"{snap.get('title', orig.title)}（历史分支 {rev.id[:6]}）").strip(),
        prompt=str(snap.get("prompt") or orig.prompt),
        active_mode=orig.active_mode,
        series_id=orig.series_id,
        episode_number=orig.episode_number,
        settings=dict(snap.get("settings") or orig.settings or {}),
        script_data=dict(snap.get("script_data") or orig.script_data or {}),
        timeline_data=dict(snap.get("timeline_data") or orig.timeline_data or {}),
        cover_url=orig.cover_url,
    )
    db.add(new_proj)
    db.flush()
    new_shots: list[ShotModel] = []
    for idx, sh in enumerate(snap.get("shots") or [], start=1):
        ns = ShotModel(
            project_id=new_proj.id,
            scene_id=str(sh.get("scene_id") or "scene-01"),
            order_index=int(sh.get("order") or idx),
            title=str(sh.get("title") or f"镜头 {idx}"),
            duration_frames=int(sh.get("duration_frames") or 144),
            prompt=str(sh.get("prompt") or ""),
            camera=dict(sh.get("camera") or {}),
            locked=bool(sh.get("locked", False)),
            preview_url=sh.get("preview_url"),
            status=str(sh.get("status") or "storyboard_ready"),
        )
        db.add(ns)
        new_shots.append(ns)
    db.flush()
    if new_shots and not (new_proj.timeline_data or {}).get("tracks"):
        sync_shots_to_timeline(new_proj, new_shots)
    record_revision(db, new_proj, "project.save_as_revision", {"source_project_id": project_id, "source_revision_id": revision_id})
    db.commit()
    from .core_v1 import _serialize_project

    return _serialize_project(new_proj, new_shots)


@router.get("/projects/{project_id}/revisions/compare")
def compare_revisions(project_id: str, rev_a: str, rev_b: str, db: Session = Depends(get_db)):
    ra = db.get(RevisionModel, rev_a)
    rb = db.get(RevisionModel, rev_b)
    if not ra or not rb or ra.project_id != project_id or rb.project_id != project_id:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "待对比的版本记录不存在"})
    sa = ra.snapshot or {}
    sb = rb.snapshot or {}
    shots_a = {str(s.get("id") or i): s for i, s in enumerate(sa.get("shots") or [])}
    shots_b = {str(s.get("id") or i): s for i, s in enumerate(sb.get("shots") or [])}
    added = [s for k, s in shots_b.items() if k not in shots_a]
    removed = [s for k, s in shots_a.items() if k not in shots_b]
    changed = [
        {"id": k, "before": shots_a[k], "after": shots_b[k]}
        for k in shots_a.keys() & shots_b.keys()
        if shots_a[k] != shots_b[k]
    ]
    return {
        "project_id": project_id,
        "rev_a": {"id": ra.id, "command": ra.command, "created_at": ra.created_at.isoformat()},
        "rev_b": {"id": rb.id, "command": rb.command, "created_at": rb.created_at.isoformat()},
        "title_changed": sa.get("title") != sb.get("title"),
        "shot_diff": {"added_count": len(added), "removed_count": len(removed), "changed_count": len(changed), "added": added, "removed": removed, "changed": changed},
        "settings_changed": sa.get("settings") != sb.get("settings"),
    }


# 2. Historical Job Re-Execution & Priority Reordering (A15-10, A18-02)
class JobRerunReq(BaseModel):
    override_seed: int | None = None
    override_params: dict[str, Any] = Field(default_factory=dict)


@router.post("/jobs/{job_id}/rerun")
def rerun_historical_job(job_id: str, req: JobRerunReq, db: Session = Depends(get_db)):
    orig = db.get(JobModel, job_id)
    if not orig:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "历史任务不存在"})
    from adapters.route_admission import allowed_pools_for_task

    pools = allowed_pools_for_task(orig.kind) or ["video"]
    workers = db.scalars(select(WorkerModel).where(WorkerModel.pool.in_(pools), WorkerModel.health == "online")).all()
    new_params = {**(orig.params or {}), **req.override_params, "rerun_of_job_id": orig.id}
    new_seed = int(req.override_seed) if req.override_seed is not None else orig.seed
    new_job = JobModel(
        project_id=orig.project_id,
        kind=orig.kind,
        input_digest=canonical_sha256(new_params),
        input_assets=list(orig.input_assets or []),
        workflow_sha=orig.workflow_sha,
        model_ids=list(orig.model_ids or []),
        seed=new_seed,
        params=new_params,
        budget=dict(orig.budget or {"retries": 2}),
        priority=orig.priority,
        state="queued" if workers else "WAITING_DEVICE",
        wait_reason=None if workers else "等待算力节点上线重跑历史任务",
        idempotency_key=f"rerun-{orig.id}-{uuid.uuid4().hex[:8]}",
    )
    db.add(new_job)
    db.flush()
    emit_event(db, "job.rerun", {"original_job_id": orig.id, "new_job_id": new_job.id}, project_id=orig.project_id)
    db.commit()
    from .core_v1 import _serialize_job

    return _serialize_job(new_job)


class JobPriorityReq(BaseModel):
    priority: int = Field(ge=-10, le=100)


@router.patch("/jobs/{job_id}/priority")
def update_job_priority(job_id: str, req: JobPriorityReq, db: Session = Depends(get_db)):
    job = db.get(JobModel, job_id)
    if not job:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "任务不存在"})
    job.priority = int(req.priority)
    emit_event(db, "job.priority_updated", {"job_id": job.id, "priority": job.priority}, project_id=job.project_id)
    db.commit()
    return {"job_id": job.id, "priority": job.priority, "state": job.state}


# 3. Project Asset -> Shot -> Take -> Timeline Dependency Lineage Graph (A15-11)
@router.get("/projects/{project_id}/lineage")
def get_project_lineage(project_id: str, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    assets = db.scalars(select(AssetModel).where(AssetModel.project_id == project_id)).all()
    shots = db.scalars(select(ShotModel).where(ShotModel.project_id == project_id).order_by(ShotModel.order_index)).all()
    shot_ids = [s.id for s in shots]
    takes = db.scalars(select(TakeModel).where(TakeModel.shot_id.in_(shot_ids))).all() if shot_ids else []

    nodes: list[dict[str, Any]] = []
    edges: list[dict[str, Any]] = []
    for a in assets:
        nodes.append({"id": f"asset:{a.id}", "kind": "asset", "label": a.original_name or a.id[:8], "mime": a.mime, "origin": (a.source or {}).get("origin", "upload")})
        parent_aid = (a.source or {}).get("parent_asset_id") or (a.source or {}).get("source_asset_id")
        if parent_aid:
            edges.append({"source": f"asset:{parent_aid}", "target": f"asset:{a.id}", "relation": "derived_from"})
    for s in shots:
        nodes.append({"id": f"shot:{s.id}", "kind": "shot", "label": s.title or f"镜 {s.order_index}", "status": s.status})
        for aid in s.ref_asset_ids or []:
            edges.append({"source": f"asset:{aid}", "target": f"shot:{s.id}", "relation": "references"})
    for tk in takes:
        nodes.append({"id": f"take:{tk.id}", "kind": "take", "label": f"Take {tk.id[:6]}", "seed": tk.actual_seed})
        edges.append({"source": f"shot:{tk.shot_id}", "target": f"take:{tk.id}", "relation": "produced_take"})
        for out_aid in tk.output_asset_ids or []:
            edges.append({"source": f"take:{tk.id}", "target": f"asset:{out_aid}", "relation": "rendered_asset"})
    return {"project_id": project_id, "nodes": nodes, "edges": edges, "counts": {"assets": len(assets), "shots": len(shots), "takes": len(takes)}}


# 4. Smart Face-Centered Reframing (16:9->9:16/1:1/4:3), Audio-Only Export & Batch Multi-Format Delivery (A16-08/09/12/14, A25-11, A28-13, X06-06)
class SmartReframeReq(BaseModel):
    asset_id: str
    target_aspect: str = "9:16"  # 9:16 | 1:1 | 4:3 | 16:9
    smart_track: bool = True


@router.post("/projects/{project_id}/exports/reframe")
def export_smart_reframe(project_id: str, req: SmartReframeReq, db: Session = Depends(get_db)):
    asset = db.get(AssetModel, req.asset_id)
    if not asset:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "源视频资产不存在"})
    vault = _vault()
    src = vault.object_path(asset.sha256)
    if not src.is_file():
        raise HTTPException(status_code=422, detail={"code": "missing_file", "message": "源视频尚未落盘"})
    tag = req.target_aspect.replace(":", "x")
    out_file = vault.exports_dir / f"{project_id}_{asset.id[:8]}_reframe_{tag}.mp4"
    res = smart_reframe_video(src, out_file, target_aspect=req.target_aspect, smart_track=req.smart_track)
    _, sz, sha = vault.store_bytes(out_file.read_bytes())
    vault.generate_thumbnail(sha, "video/mp4")
    out_asset = AssetModel(
        project_id=project_id,
        sha256=sha,
        size=sz,
        mime="video/mp4",
        original_name=out_file.name,
        media_info=res.get("probe") or {},
        source={"origin": "smart_reframe", "parent_asset_id": asset.id, "target_aspect": req.target_aspect, "framing_method": res["framing_method"], "tags": ["智能重构", req.target_aspect], "collection": "成片导出"},
    )
    db.add(out_asset)
    db.flush()
    out_asset.media_info = {**(out_asset.media_info or {}), "thumb_url": f"/api/v1/assets/{out_asset.id}/thumbnail"}
    db.commit()
    return {**res, "asset_id": out_asset.id, "download_url": f"/api/v1/assets/{out_asset.id}/content", "filename": out_file.name}


class AudioOnlyExportReq(BaseModel):
    asset_id: str | None = None
    format: str = "wav"  # wav | wav_48k | mp3 | mp3_320k
    loudness_lufs: float = -14.0
    mix_timeline: bool = True


def _media_has_audio_stream(path: Path) -> bool:
    try:
        import av  # type: ignore

        with av.open(str(path)) as c:
            return any(s.type == "audio" for s in c.streams)
    except Exception:
        return True


def _mix_timeline_audio_tracks(
    entries: list[dict[str, Any] | tuple[Path, int, float]],
    out_audio: Path,
    *,
    fmt: str,
    loudness_lufs: float = -14.0,
) -> dict[str, Any]:
    import subprocess
    from adapters.media_engine import find_ffmpeg_binary

    ffmpeg = find_ffmpeg_binary("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("FFmpeg 未就绪，无法多轨混音导出纯音频母版")
    out_audio.parent.mkdir(parents=True, exist_ok=True)
    cmd: list[str] = [ffmpeg, "-y"]
    filter_parts: list[str] = []
    labels: list[str] = []
    for idx, raw_entry in enumerate(entries):
        if isinstance(raw_entry, dict):
            src_p = Path(raw_entry["path"])
            delay_ms = int(raw_entry.get("delay_ms", 0))
            gain = float(raw_entry.get("gain", 1.0))
            src_start_s = max(0.0, float(raw_entry.get("src_start_s", 0.0)))
            dur_s = float(raw_entry.get("dur_s") or 0.0)
            fade_in_s = max(0.0, float(raw_entry.get("fade_in_s", 0.0)))
            fade_out_s = max(0.0, float(raw_entry.get("fade_out_s", 0.0)))
            loop = bool(raw_entry.get("loop", False))
        else:
            src_p, delay_ms, gain = raw_entry
            src_start_s, dur_s, fade_in_s, fade_out_s, loop = 0.0, 0.0, 0.0, 0.0, False
        if loop and dur_s > 0.0:
            cmd.extend(["-stream_loop", "-1"])
        cmd.extend(["-i", str(src_p)])
        chain = ["aresample=48000", "aformat=sample_fmts=fltp:channel_layouts=stereo"]
        if src_start_s > 0.001 or dur_s > 0.01:
            trim_parts = [f"start={src_start_s:.3f}"] if src_start_s > 0.001 else []
            if dur_s > 0.01:
                trim_parts.append(f"duration={dur_s:.3f}")
            chain.append("atrim=" + ":".join(trim_parts))
            chain.append("asetpts=PTS-STARTPTS")
        if fade_in_s > 0.01:
            eff_in = min(fade_in_s, dur_s * 0.5) if dur_s > 0.02 else fade_in_s
            chain.append(f"afade=t=in:st=0:d={eff_in:.3f}")
        if fade_out_s > 0.01 and dur_s > 0.02:
            eff_out = min(fade_out_s, dur_s * 0.5)
            chain.append(f"afade=t=out:st={max(0.0, dur_s - eff_out):.3f}:d={eff_out:.3f}")
        if abs(gain - 1.0) > 0.01:
            chain.append(f"volume={max(0.0, min(4.0, gain)):.3f}")
        if delay_ms > 0:
            chain.append(f"adelay={delay_ms}|{delay_ms}")
        lbl = f"a{idx}"
        filter_parts.append(f"[{idx}:a]{','.join(chain)}[{lbl}]")
        labels.append(f"[{lbl}]")
    lufs = max(-36.0, min(-5.0, float(loudness_lufs)))
    if len(labels) == 1:
        filter_parts.append(f"{labels[0]}loudnorm=I={lufs:.1f}:TP=-1.5:LRA=11[aout]")
    else:
        filter_parts.append(
            f"{''.join(labels)}amix=inputs={len(labels)}:duration=longest:dropout_transition=0:normalize=0,"
            f"loudnorm=I={lufs:.1f}:TP=-1.5:LRA=11[aout]"
        )
    codec = ["-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2"] if fmt == "wav" else ["-c:a", "libmp3lame", "-b:a", "320k", "-ar", "48000", "-ac", "2"]
    cmd.extend(["-filter_complex", ";".join(filter_parts), "-map", "[aout]", "-vn", *codec, str(out_audio)])
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0 or not out_audio.is_file() or out_audio.stat().st_size == 0:
        raise RuntimeError(f"多轨独立音频混音导出失败：{res.stderr[-300:]}")
    return {"status": "succeeded", "format": fmt, "bytes": out_audio.stat().st_size, "loudness_lufs": lufs, "mixed_clips": len(entries)}


@router.post("/projects/{project_id}/exports/audio-only")
def export_standalone_audio(project_id: str, req: AudioOnlyExportReq, db: Session = Depends(get_db)):
    from adapters.mlt_exporter import flatten_compound_clips
    from adapters.series_continuity import authorized_asset_ids_for_project

    proj = db.get(ProjectModel, project_id)
    vault = _vault()
    raw_fmt = (req.format or "wav").lower().strip()
    fmt = "mp3" if "mp3" in raw_fmt else "wav"

    resolver: dict[str, Path] = {}
    if proj is not None:
        auth_ids = list(authorized_asset_ids_for_project(db, proj))
        for i in range(0, len(auth_ids), 500):
            for a in db.scalars(select(AssetModel).where(AssetModel.id.in_(auth_ids[i : i + 500]))).all():
                p = vault.object_path(a.sha256)
                if p.is_file():
                    resolver[a.id] = p

    mixed_entries: list[dict[str, Any]] = []
    mixed_tracks: list[str] = []
    mixed_asset_ids: list[str] = []
    if proj is not None and req.mix_timeline and isinstance(proj.timeline_data, dict):
        tl = proj.timeline_data
        fps_obj = tl.get("fps") or {"num": 24, "den": 1}
        tl_fps = max(1.0, float(fps_obj.get("num", 24)) / max(1.0, float(fps_obj.get("den", 1)))) if isinstance(fps_obj, dict) else 24.0
        for trk in tl.get("tracks") or []:
            if trk.get("muted") or str(trk.get("kind") or "").lower() != "audio":
                continue
            tid = str(trk.get("id") or "A1")
            trk_gain = float(trk.get("gain", 1.0) or 1.0)
            for clip in flatten_compound_clips(tl, list(trk.get("clips") or [])):
                aid = str(clip.get("asset_id") or "")
                p = resolver.get(aid)
                if not p or not p.is_file() or not _media_has_audio_stream(p):
                    continue
                start_f = max(0, int(clip.get("timeline_start_frame", 0)))
                dur_f = int(clip.get("timeline_duration_frames") or 0)
                src_pts = max(0, int(clip.get("source_pts", 0)))
                delay_ms = int(round((start_f / tl_fps) * 1000.0))
                gain = float(clip.get("gain", 1.0) or 1.0) * trk_gain
                mixed_entries.append({
                    "path": p,
                    "delay_ms": delay_ms,
                    "gain": gain,
                    "src_start_s": src_pts / tl_fps,
                    "dur_s": (dur_f / tl_fps) if dur_f > 0 else 0.0,
                    "fade_in_s": float(clip.get("fade_in_s", 0.0) or 0.0),
                    "fade_out_s": float(clip.get("fade_out_s", 0.0) or 0.0),
                    "loop": bool(clip.get("loop", False)),
                })
                mixed_asset_ids.append(aid)
                if tid not in mixed_tracks:
                    mixed_tracks.append(tid)

    if mixed_entries:
        out_file = vault.exports_dir / f"{project_id}_multitrack_audio.{fmt}"
        res = _mix_timeline_audio_tracks(mixed_entries, out_file, fmt=fmt, loudness_lufs=req.loudness_lufs)
        res["mixed_tracks"] = mixed_tracks
        parent_aid = mixed_asset_ids[0]
    else:
        asset = db.get(AssetModel, req.asset_id) if req.asset_id else None
        if not asset and proj is not None and isinstance(proj.timeline_data, dict):
            for trk in proj.timeline_data.get("tracks") or []:
                if trk.get("muted"):
                    continue
                for clip in trk.get("clips") or []:
                    aid = str(clip.get("asset_id") or "")
                    if aid in resolver:
                        asset = db.get(AssetModel, aid)
                        break
                if asset:
                    break
        if not asset:
            raise HTTPException(status_code=404, detail={"code": "not_found", "message": "源媒体资产不存在且时间线无可用音轨"})
        src = vault.object_path(asset.sha256)
        if not src.is_file():
            raise HTTPException(status_code=422, detail={"code": "missing_file", "message": "源媒体文件尚未落盘"})
        out_file = vault.exports_dir / f"{project_id}_{asset.id[:8]}_audio.{fmt}"
        res = extract_audio_only(src, out_file, fmt=fmt, loudness_lufs=req.loudness_lufs)
        parent_aid = asset.id

    _, sz, sha = vault.store_bytes(out_file.read_bytes())
    out_asset = AssetModel(
        project_id=project_id,
        sha256=sha,
        size=sz,
        mime="audio/mpeg" if fmt == "mp3" else "audio/wav",
        original_name=out_file.name,
        source={"origin": "audio_export", "parent_asset_id": parent_aid, "mixed_tracks": mixed_tracks, "loudness_lufs": req.loudness_lufs, "tags": ["独立音频导出"], "collection": "配音与音乐"},
    )
    db.add(out_asset)
    db.commit()
    return {**res, "asset_id": out_asset.id, "download_url": f"/api/v1/assets/{out_asset.id}/content", "filename": out_file.name}


class BatchExportReq(BaseModel):
    targets: list[dict[str, Any]] = Field(
        default_factory=lambda: [
            {"format": "mp4", "preset": "1080p_rec709", "label": "横屏1080p母版"},
            {"format": "mp4", "preset": "9x16_short_drama", "label": "竖屏9:16短剧版"},
            {"format": "srt", "preset": "subtitles", "label": "双语字幕文件"},
            {"format": "otio", "preset": "nle_exchange", "label": "专业剪辑工程"},
        ]
    )
    delivery_prefix: str | None = None
    version_tag: str = "v1"


@router.post("/projects/{project_id}/exports/batch")
def export_batch_multi_format(project_id: str, req: BatchExportReq, db: Session = Depends(get_db)):
    """Batch multi-format commercial delivery export with standardized versioned naming (A16-14, A25-11, X06-06)."""
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    vault = _vault()
    prefix = safe_filename_part(req.delivery_prefix or proj.title or project_id, fallback=f"proj_{project_id[:8]}", max_len=32)
    safe_ver = safe_filename_part(req.version_tag, fallback="v1", max_len=16)
    all_assets = db.scalars(select(AssetModel)).all()
    resolver = {a.id: vault.object_path(a.sha256) for a in all_assets if vault.object_path(a.sha256).is_file()}
    deliverables: list[dict[str, Any]] = []
    for idx, tgt in enumerate(req.targets, start=1):
        fmt = safe_filename_part(str(tgt.get("format") or "mp4").lower(), fallback="mp4", max_len=10)
        preset = str(tgt.get("preset") or "1080p_rec709")
        safe_preset = safe_filename_part(preset, fallback="1080p_rec709", max_len=32)
        fname = f"{prefix}_{safe_ver}_{idx:02d}_{safe_preset}.{fmt}"
        if fmt == "srt":
            srt_raw = build_subtitle_text(proj.timeline_data or {}, fmt="srt")
            srt_txt = srt_raw[0] if isinstance(srt_raw, tuple) else str(srt_raw)
            _, sz, sha = vault.store_bytes(srt_txt.encode("utf-8"))
            a = AssetModel(project_id=project_id, sha256=sha, size=sz, mime="text/plain; charset=utf-8", original_name=fname, source={"origin": "batch_export", "preset": preset})
            db.add(a)
            db.flush()
            deliverables.append({"label": tgt.get("label", fmt), "format": fmt, "filename": fname, "status": "succeeded", "asset_id": a.id, "download_url": f"/api/v1/assets/{a.id}/content"})
        elif fmt == "otio":
            out_otio = vault.exports_dir / fname
            export_otio_file(proj.title, proj.timeline_data or {}, out_otio)
            raw = out_otio.read_bytes()
            _, sz, sha = vault.store_bytes(raw)
            a = AssetModel(project_id=project_id, sha256=sha, size=sz, mime="application/json", original_name=fname, source={"origin": "batch_export", "preset": preset})
            db.add(a)
            db.flush()
            deliverables.append({"label": tgt.get("label", fmt), "format": fmt, "filename": fname, "status": "succeeded", "asset_id": a.id, "download_url": f"/api/v1/assets/{a.id}/content"})
        else:
            out_f = vault.exports_dir / fname
            r = render_timeline_headless(proj.timeline_data or {}, out_f, resolver, preset=preset)
            is_degraded = (r.get("status") == "DEGRADED_PREVIEW") or bool(r.get("degraded"))
            if r.get("status") in {"SUCCEEDED", "DEGRADED_PREVIEW"} and out_f.is_file():
                _, sz, sha = vault.store_bytes(out_f.read_bytes())
                a = AssetModel(
                    project_id=project_id,
                    sha256=sha,
                    size=sz,
                    mime=f"video/{fmt}" if fmt != "mov" else "video/quicktime",
                    original_name=fname,
                    media_info=r.get("probe") or {},
                    source={
                        "origin": "batch_export_degraded_preview" if is_degraded else "batch_export",
                        "preset": preset,
                        "degraded": is_degraded,
                        "degraded_reason": r.get("degraded_reason"),
                    },
                )
                db.add(a)
                db.flush()
                deliverables.append({
                    "label": tgt.get("label", fmt),
                    "format": fmt,
                    "filename": fname,
                    "status": "degraded_preview" if is_degraded else "succeeded",
                    "degraded": is_degraded,
                    "deliverable": not is_degraded,
                    **({"degraded_reason": r.get("degraded_reason")} if is_degraded else {}),
                    "asset_id": a.id,
                    "download_url": f"/api/v1/assets/{a.id}/content",
                })
            else:
                deliverables.append({"label": tgt.get("label", fmt), "format": fmt, "filename": fname, "status": r.get("status", "waiting"), "degraded": is_degraded, "deliverable": False, "detail": r.get("detail")})
    emit_event(db, "exports.batch_completed", {"count": len(deliverables), "version_tag": req.version_tag}, project_id=project_id)
    db.commit()
    return {"project_id": project_id, "version_tag": req.version_tag, "deliverables": deliverables}


# 5. Freely Customizable Model Registry CRUD, Hardware Auto-Match & Rollback (A17-14..20)
class CustomModelReq(BaseModel):
    id: str
    family: str = "custom"
    device_pool: str = "video"  # video | aux_cuda | cpu
    quant: str = "fp8"
    vram_gb: float = 12.0
    local_path: str = ""
    cpu_offload: bool = False
    block_swap: int = 0
    attention_mode: str = "auto"  # auto | sageattn | flash | sdpa
    version: str = "1.0.0"
    notes: str = ""


@router.post("/models/custom")
def add_or_update_custom_model(req: CustomModelReq, db: Session = Depends(get_db)):
    fp = _custom_models_file()
    items: list[dict[str, Any]] = json.loads(fp.read_text(encoding="utf-8")) if fp.is_file() else []
    prev = next((m for m in items if m.get("id") == req.id), None)
    history = list((prev or {}).get("version_history") or [])
    if prev:
        history.insert(0, {k: v for k, v in prev.items() if k != "version_history"})
    entry = {
        **req.model_dump(),
        "custom": True,
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "version_history": history[:8],
    }
    items = [m for m in items if m.get("id") != req.id]
    items.insert(0, entry)
    fp.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")
    emit_event(db, "model.custom_saved", {"id": req.id, "family": req.family, "quant": req.quant})
    db.commit()
    return entry


@router.get("/models/custom")
def list_custom_models():
    fp = _custom_models_file()
    items = json.loads(fp.read_text(encoding="utf-8")) if fp.is_file() else []
    return {"items": items, "total": len(items)}


@router.delete("/models/custom/{model_id}")
def delete_custom_model(model_id: str, db: Session = Depends(get_db)):
    fp = _custom_models_file()
    items = json.loads(fp.read_text(encoding="utf-8")) if fp.is_file() else []
    nxt = [m for m in items if m.get("id") != model_id]
    fp.write_text(json.dumps(nxt, ensure_ascii=False, indent=2), encoding="utf-8")
    emit_event(db, "model.custom_deleted", {"id": model_id})
    db.commit()
    return {"deleted": len(nxt) != len(items), "id": model_id}


@router.post("/models/custom/{model_id}/rollback")
def rollback_custom_model(model_id: str, db: Session = Depends(get_db)):
    fp = _custom_models_file()
    items = json.loads(fp.read_text(encoding="utf-8")) if fp.is_file() else []
    target = next((m for m in items if m.get("id") == model_id), None)
    if not target or not target.get("version_history"):
        raise HTTPException(status_code=404, detail={"code": "no_previous_version", "message": "该模型暂无可回退的历史版本"})
    restored = dict(target["version_history"][0])
    restored["version_history"] = target["version_history"][1:]
    restored["rolled_back_at"] = datetime.now(timezone.utc).isoformat()
    items = [restored if m.get("id") == model_id else m for m in items]
    fp.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")
    emit_event(db, "model.rolled_back", {"id": model_id, "version": restored.get("version")})
    db.commit()
    return restored


@router.get("/models/hardware-match")
def match_models_to_hardware(db: Session = Depends(get_db)):
    """Auto-match connected GPU VRAM to recommended quantization, CPU offload, block swap & attention (A17-14..17)."""
    workers = db.scalars(select(WorkerModel)).all()
    recs: list[dict[str, Any]] = []
    for w in workers:
        vram_gb = round((w.vram_bytes or 0) / (1024**3), 1)
        if w.pool == "video":
            recs.append({
                "worker_id": w.id,
                "gpu_name": w.gpu_name,
                "vram_gb": vram_gb,
                "recommended_quant": "nvfp4_or_fp8" if vram_gb >= 15.0 else "gguf_q4_k_m",
                "cpu_offload": vram_gb < 16.0,
                "block_swap": 0 if vram_gb >= 16.0 else 12,
                "attention_mode": "sageattn_qk_int8_pv_fp16_cuda" if vram_gb >= 15.0 else "sdpa",
                "max_concurrent_jobs": 1,
            })
        else:
            recs.append({
                "worker_id": w.id,
                "gpu_name": w.gpu_name,
                "vram_gb": vram_gb,
                "recommended_quant": "int8_or_fp16_aux",
                "cpu_offload": vram_gb < 8.0,
                "block_swap": 0,
                "attention_mode": "sdpa",
                "allowed_roles": ["TTS", "ASR", "OCR", "Audio-Mix", "FFmpeg-Render"],
            })
    return {"workers_matched": len(recs), "recommendations": recs, "catalog_count": len(default_commercial_models())}


# 5b. Dynamic Zero-Hardcoding Capability-Engine Registry & Composable Pipeline Presets (A17-18..20, A20-13)
class CapabilityEngineUpsertReq(BaseModel):
    capability: str
    id: str
    name: str = ""
    pool: str = ""
    runner_kind: str = "cli_template"  # builtin_runner | cli_template | http_api | comfyui_workflow
    builtin_adapter: str | None = None
    command_template: list[str] | str = Field(default_factory=list)
    working_dir: str = ""
    endpoint_url: str = ""
    http_method: str = "POST"
    headers_template: dict[str, Any] = Field(default_factory=dict)
    payload_template: dict[str, Any] = Field(default_factory=dict)
    response_mode: str = "binary"
    workflow_json: dict[str, Any] = Field(default_factory=dict)
    output_mime: str = ""
    default_params: dict[str, Any] = Field(default_factory=dict)
    enabled: bool = True
    set_as_default: bool = True


class CapabilityDefaultReq(BaseModel):
    engine_id: str


class PipelinePresetSaveReq(BaseModel):
    id: str
    name: str
    description: str = ""
    slots: dict[str, str] = Field(default_factory=dict)
    activate_now: bool = True


@router.get("/capabilities/engines")
def get_capability_engines_registry():
    from adapters.capability_registry import CAPABILITY_SLOT_META, load_capability_registry

    state = load_capability_registry()
    return {**state, "slot_meta": CAPABILITY_SLOT_META}


@router.post("/capabilities/engines")
def upsert_capability_engine_route(req: CapabilityEngineUpsertReq, db: Session = Depends(get_db)):
    from adapters.capability_registry import upsert_capability_engine

    try:
        res = upsert_capability_engine(req.model_dump(exclude={"set_as_default"}), set_as_default=req.set_as_default)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"code": "invalid_engine", "message": str(exc)}) from exc
    emit_event(db, "capability.engine_saved", {"capability": req.capability, "engine_id": req.id, "runner_kind": req.runner_kind})
    db.commit()
    return res


@router.patch("/capabilities/engines/{capability}/default")
def switch_capability_default_route(capability: str, req: CapabilityDefaultReq, db: Session = Depends(get_db)):
    from adapters.capability_registry import set_capability_default

    try:
        res = set_capability_default(capability, req.engine_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail={"code": "engine_not_found", "message": str(exc)}) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"code": "engine_disabled", "message": str(exc)}) from exc
    emit_event(db, "capability.default_switched", {"capability": capability, "engine_id": req.engine_id})
    db.commit()
    return res


class CapabilityEnableReq(BaseModel):
    enabled: bool


@router.patch("/capabilities/engines/{capability}/{engine_id}/enabled")
def toggle_capability_engine_enabled_route(capability: str, engine_id: str, req: CapabilityEnableReq, db: Session = Depends(get_db)):
    from adapters.capability_registry import set_capability_enabled

    try:
        res = set_capability_enabled(capability, engine_id, req.enabled)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail={"code": "engine_not_found", "message": str(exc)}) from exc
    emit_event(db, "capability.engine_toggled", {"capability": capability, "engine_id": engine_id, "enabled": req.enabled})
    db.commit()
    return res


@router.delete("/capabilities/engines/{capability}/{engine_id}")
def delete_capability_engine_route(capability: str, engine_id: str, db: Session = Depends(get_db)):
    from adapters.capability_registry import delete_capability_engine

    res = delete_capability_engine(capability, engine_id)
    emit_event(db, "capability.engine_deleted", {"capability": capability, "engine_id": engine_id})
    db.commit()
    return res


@router.post("/capabilities/presets")
def save_pipeline_preset_route(req: PipelinePresetSaveReq, db: Session = Depends(get_db)):
    from adapters.capability_registry import save_pipeline_preset

    res = save_pipeline_preset(req.model_dump(exclude={"activate_now"}), activate_now=req.activate_now)
    emit_event(db, "capability.preset_saved", {"preset_id": req.id, "activate_now": req.activate_now})
    db.commit()
    return res


@router.post("/capabilities/presets/{preset_id}/apply")
def apply_pipeline_preset_route(preset_id: str, db: Session = Depends(get_db)):
    from adapters.capability_registry import apply_pipeline_preset

    try:
        res = apply_pipeline_preset(preset_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail={"code": "preset_not_found", "message": str(exc)}) from exc
    emit_event(db, "capability.preset_applied", {"preset_id": preset_id})
    db.commit()
    return res


class ResetCapabilityReq(BaseModel):
    capability: str | None = None


@router.post("/capabilities/engines/reset")
def reset_capability_engines_route(
    capability: str | None = None,
    body: ResetCapabilityReq | None = Body(default=None),
    db: Session = Depends(get_db),
):
    from adapters.capability_registry import reset_capability_registry

    target_cap = capability or (body.capability if body else None)
    res = reset_capability_registry(capability=target_cap)
    emit_event(db, "capability.registry_reset", {"capability": target_cap or "ALL"})
    db.commit()
    return res


# 6. Generation Duration & GPU Benchmark History Analytics (A18-15, A18-16, A24-02)
class BenchmarkPostReq(BaseModel):
    worker_id: str = "local"
    gpu_name: str = "RTX 5070 Ti 16GB"
    task_type: str
    model_id: str = "default"
    width: int = 832
    height: int = 480
    frames: int = 1
    duration_s: float
    vram_peak_mb: float = 0.0
    status: str = "succeeded"
    metrics: dict[str, Any] = Field(default_factory=dict)


@router.post("/analytics/benchmarks")
def record_benchmark(req: BenchmarkPostReq, db: Session = Depends(get_db)):
    row = BenchmarkRecordModel(**req.model_dump())
    db.add(row)
    db.commit()
    return {"id": row.id, **req.model_dump(), "created_at": row.created_at.isoformat()}


@router.get("/analytics/benchmarks")
def list_benchmarks(limit: int = 50, db: Session = Depends(get_db)):
    rows = db.scalars(select(BenchmarkRecordModel).order_by(desc(BenchmarkRecordModel.created_at)).limit(max(1, min(200, limit)))).all()
    jobs = db.scalars(select(JobModel).order_by(desc(JobModel.updated_at)).limit(200)).all()
    by_kind: dict[str, list[float]] = {}
    for j in jobs:
        if j.state == "succeeded" and j.created_at and j.updated_at:
            dt = max(0.0, (j.updated_at - j.created_at).total_seconds())
            if dt > 0.05:
                by_kind.setdefault(j.kind, []).append(dt)
    job_stats = {
        k: {"count": len(vs), "avg_s": round(sum(vs) / len(vs), 2), "min_s": round(min(vs), 2), "max_s": round(max(vs), 2)}
        for k, vs in by_kind.items()
    }
    valid_bench = [r for r in rows if r.status == "succeeded" and float(r.duration_s or 0.0) > 0.05]
    return {
        "benchmarks": [
            {
                "id": r.id,
                "worker_id": r.worker_id,
                "gpu_name": r.gpu_name,
                "task_type": r.task_type,
                "model_id": r.model_id,
                "width": r.width,
                "height": r.height,
                "frames": r.frames,
                "duration_s": r.duration_s,
                "vram_peak_mb": r.vram_peak_mb,
                "status": r.status,
                "metrics": r.metrics,
                "created_at": r.created_at.isoformat(),
            }
            for r in rows
        ],
        "valid_benchmark_count": len(valid_bench),
        "avg_valid_benchmark_s": round(sum(float(r.duration_s) for r in valid_bench) / len(valid_bench), 2) if valid_bench else None,
        "job_duration_summary": job_stats,
    }


# 7. Editable External Studio Settings & Workflow Templates CRUD (ZERO hardcoding)
class StudioSettingsPatchReq(BaseModel):
    patch: dict[str, Any] = Field(default_factory=dict)


class WorkflowTemplateUpsertReq(BaseModel):
    content: dict[str, Any]


@router.get("/studio/settings")
def get_studio_settings_api():
    from adapters.studio_config import load_studio_settings

    return {"settings": load_studio_settings()}


@router.patch("/studio/settings")
def patch_studio_settings_api(req: StudioSettingsPatchReq, db: Session = Depends(get_db)):
    from adapters.studio_config import update_studio_settings

    updated = update_studio_settings(req.patch)
    emit_event(db, "studio.settings_updated", {"keys": sorted(req.patch.keys())})
    db.commit()
    return {"settings": updated}


@router.post("/studio/settings/reset")
def reset_studio_settings_api(db: Session = Depends(get_db)):
    from adapters.studio_config import reset_studio_settings

    fresh = reset_studio_settings()
    emit_event(db, "studio.settings_reset", {})
    db.commit()
    return {"settings": fresh}


@router.get("/studio/workflow-templates")
def list_workflow_templates_api():
    from adapters.studio_config import list_workflow_templates

    return {"items": list_workflow_templates()}


@router.post("/studio/workflow-templates/reset")
def reset_workflow_templates_api(db: Session = Depends(get_db)):
    from adapters.studio_config import reset_workflow_templates

    items = reset_workflow_templates()
    emit_event(db, "workflow.templates_reset", {"count": len(items)})
    db.commit()
    return {"items": items}


@router.get("/studio/workflow-templates/{template_id}")
def get_workflow_template_api(template_id: str):
    from adapters.studio_config import get_workflow_template

    tpl = get_workflow_template(template_id)
    if not tpl:
        raise HTTPException(status_code=404, detail=f"未找到工作流模板：{template_id}")
    return {"template_id": template_id, "content": tpl}


@router.put("/studio/workflow-templates/{template_id}")
def upsert_workflow_template_api(template_id: str, req: WorkflowTemplateUpsertReq, db: Session = Depends(get_db)):
    from adapters.studio_config import upsert_workflow_template

    payload = {**(req.content or {}), "id": template_id}
    saved = upsert_workflow_template(payload)
    emit_event(db, "workflow.template_saved", {"template_id": template_id})
    db.commit()
    return {"template_id": template_id, "content": saved}


@router.delete("/studio/workflow-templates/{template_id}")
def delete_workflow_template_api(template_id: str, db: Session = Depends(get_db)):
    from adapters.studio_config import delete_workflow_template

    res = delete_workflow_template(template_id)
    deleted = bool(res.get("deleted")) if isinstance(res, dict) else bool(res)
    emit_event(db, "workflow.template_deleted", {"template_id": template_id, "deleted": deleted})
    db.commit()
    return {"template_id": template_id, "deleted": deleted}
