"""Automatic progression hook for WorkflowRun & ProductionRun upon worker job commits."""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from adapters.asset_vault import AssetVault
from adapters.media_engine import render_timeline_headless, technical_qc
from narralume_controller.config import settings
from narralume_controller.helpers import canonical_sha256, default_timeline, emit_event
from narralume_controller.models import (
    AssetModel,
    JobModel,
    ProductionRunModel,
    ProjectModel,
    ShotModel,
    WorkflowRunModel,
)


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def sync_shots_to_timeline(proj: ProjectModel, shots: list[ShotModel]) -> dict[str, Any]:
    """Keep ProjectModel.timeline_data V1 & T1 tracks synchronized with current shots."""
    base = default_timeline(proj.id, proj.current_revision, proj.title, shots)
    existing = proj.timeline_data if isinstance(proj.timeline_data, dict) else {}
    if existing.get("color_config"):
        base["color_config"] = existing["color_config"]
    old_audio = {t["id"]: t for t in existing.get("tracks", []) if t.get("kind") == "audio"}
    for trk in base["tracks"]:
        if trk["kind"] == "audio" and trk["id"] in old_audio and old_audio[trk["id"]].get("clips"):
            trk["clips"] = old_audio[trk["id"]]["clips"]
        elif trk["kind"] == "subtitle":
            cursor = 0
            sub_clips: list[dict[str, Any]] = []
            for idx, s in enumerate(shots, start=1):
                dlg = next((c.get("text") for c in (s.sound_cues or []) if isinstance(c, dict) and c.get("text")), None)
                if dlg:
                    sub_clips.append({"id": f"sub-{idx:02d}", "shot_id": s.id, "asset_id": f"sub-{idx:02d}", "label": str(dlg), "text": str(dlg), "timeline_start_frame": cursor, "timeline_duration_frames": s.duration_frames, "source_pts": 0, "effects": [], "transitions": [], "keyframes": []})
                cursor += s.duration_frames
            if sub_clips:
                trk["clips"] = sub_clips
    base["render_hash"] = canonical_sha256(base)
    proj.timeline_data = base
    return base


def control_run_child_jobs(db: Session, job_ids: list[str], action: str) -> int:
    """Propagate pause / resume / cancel to uncompleted child jobs (P05, P30, X06)."""
    touched = 0
    for jid in job_ids:
        j = db.get(JobModel, jid)
        if not j or j.state in {"succeeded", "cancelled"}:
            continue
        if action == "pause" and j.state in {"queued", "WAITING_DEVICE"}:
            j.state = "paused"
            j.wait_reason = "流水线已人工暂停"
            touched += 1
        elif action == "resume" and j.state == "paused":
            j.state = "queued"
            j.wait_reason = None
            touched += 1
        elif action == "cancel":
            j.state = "cancelled"
            j.wait_reason = "流水线已取消"
            touched += 1
    return touched


def advance_runs_on_job_complete(db: Session, job: JobModel) -> None:
    """Automatically progress WorkflowRun & ProductionRun when any child job finishes."""
    vault = AssetVault(settings.resolved_data_dir() / "vault")

    wf_run_id = (job.params or {}).get("workflow_run_id")
    if wf_run_id:
        run = db.get(WorkflowRunModel, wf_run_id)
        if run and run.state not in {"CANCELED", "SUCCEEDED"}:
            jids = list((run.outputs or {}).get("dispatched_job_ids") or [])
            jobs = [j for jid in jids if (j := db.get(JobModel, jid)) is not None]
            done_cnt = sum(1 for j in jobs if j.state == "succeeded")
            fail_cnt = sum(1 for j in jobs if j.state == "failed")
            total = max(1, len(jobs))
            if done_cnt < total:
                run.steps = [{**st, "state": "RUNNING" if fail_cnt == 0 else "FAILED", "subtitle": f"{done_cnt}/{total} 镜已完成"} if st.get("step_id") == "video_gen" else st for st in (run.steps or [])]
            else:
                proj = db.get(ProjectModel, run.project_id)
                qc_findings: list[dict[str, Any]] = []
                for j in jobs:
                    for aid in j.outputs or []:
                        asset = db.get(AssetModel, aid)
                        if asset and (p := vault.object_path(asset.sha256)).is_file():
                            qc_findings.extend(technical_qc(p))
                qc_ok = all(f.get("status") == "PASS" for f in qc_findings) if qc_findings else True
                export_state, master_asset_id = "SUCCEEDED", None
                if proj:
                    assets = db.scalars(select(AssetModel).where(AssetModel.project_id == proj.id)).all()
                    resolver = {a.id: vault.object_path(a.sha256) for a in assets}
                    out_mp4 = vault.exports_dir / f"auto_{run.id[:8]}.mp4"
                    preset = f"{(proj.settings or {}).get('aspect', '16:9').replace(':', 'x')}_1080p"
                    res = render_timeline_headless(proj.timeline_data or {}, out_mp4, resolver, preset=preset)
                    if res.get("status") == "SUCCEEDED" and out_mp4.is_file():
                        _, fsize, fsha = vault.store_bytes(out_mp4.read_bytes())
                        m_asset = AssetModel(project_id=proj.id, sha256=fsha, size=fsize, mime="video/mp4", original_name=out_mp4.name, media_info=res.get("probe") or {}, source={"origin": "auto_film_master", "workflow_run_id": run.id})
                        db.add(m_asset)
                        db.flush()
                        master_asset_id = m_asset.id
                    else:
                        export_state = "WAITING_MEDIA"
                outs = dict(run.outputs or {})
                outs.update({"qc_findings": qc_findings, "master_asset_id": master_asset_id, "download_url": f"/api/v1/assets/{master_asset_id}/content" if master_asset_id else None})
                run.outputs = outs
                run.state = "SUCCEEDED" if master_asset_id else "PARTIAL_COMPLETED"
                run.steps = [
                    {**st, "state": "SUCCEEDED", "subtitle": f"{done_cnt}/{total} 全部完成"} if st.get("step_id") == "video_gen" else (
                        {**st, "state": "SUCCEEDED" if qc_ok else "WARNING", "subtitle": f"{len(qc_findings)} 项实测通过"} if st.get("step_id") == "qc" else (
                            {**st, "state": export_state, "subtitle": "母版 MP4 已生成" if master_asset_id else "等待媒体"} if st.get("step_id") == "export" else st
                        )
                    )
                    for st in (run.steps or [])
                ]
                run.logs = [*(run.logs or []), {"ts": _now_iso(), "level": "info", "step": "export", "message": f"自动制片闭环完成：QC {len(qc_findings)} 项，母版资产={master_asset_id}"}]
                emit_event(db, "workflow.run.completed", {"run_id": run.id, "master_asset_id": master_asset_id}, project_id=run.project_id)

    prod_run_id = (job.params or {}).get("production_run_id")
    if prod_run_id:
        prun = db.get(ProductionRunModel, prod_run_id)
        if prun:
            arts, findings = list(prun.artifacts or []), list(prun.quality_findings or [])
            for aid in job.outputs or []:
                asset = db.get(AssetModel, aid)
                if asset:
                    arts.append({"asset_id": asset.id, "sha256": asset.sha256, "mime": asset.mime, "variant_id": (job.params or {}).get("variant_id"), "download_url": f"/api/v1/assets/{asset.id}/content"})
                    if (p := vault.object_path(asset.sha256)).is_file():
                        for qc in technical_qc(p):
                            findings.append({"finding_id": f"qc-{uuid.uuid4().hex[:8]}", "revision_id": str(prun.revision), "artifact_sha256": asset.sha256, "shot_id": (job.params or {}).get("shot_id"), "check": qc["check"], "status": qc["status"], "detail": qc["detail"], "evidence_ids": [asset.id], "reviewer_kind": "technical", "engine_lock": qc.get("engine_lock")})
            prun.artifacts, prun.quality_findings = arts, findings
            all_jobs = [j for jid in (prun.job_ids or []) if (j := db.get(JobModel, jid)) is not None]
            prun.state = "SUCCEEDED" if (all_jobs and all(j.state == "succeeded" for j in all_jobs)) else ("PARTIAL_FAILED" if any(j.state == "failed" for j in all_jobs) else "RUNNING")
