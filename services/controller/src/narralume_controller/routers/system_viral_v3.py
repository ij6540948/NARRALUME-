"""Waves 5-7 System Diagnostics, Portable Library Backup, NL Incremental DAG Edit, Workflow Portable Bundle
and Viral Adaptation Incremental Edit APIs (A19-05/11/12/14/16, A20-34, A26-12/16, A27-14, X05-05/06/07).
"""
from __future__ import annotations

import json
import os
import platform
import socket
import sys
import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from adapters.dag_engine import validate_and_toposort_dag
from adapters.media_engine import find_ffmpeg_binary

from .. import config as ctrl_config
from ..db import get_db
from ..helpers import canonical_sha256, emit_event
from ..models import (
    AdaptationModel,
    BrandKitModel,
    ProjectModel,
    ReferencePackModel,
    SeriesModel,
    WorkerModel,
    WorkflowDefModel,
)

router = APIRouter(prefix="/api/v1", tags=["v3-system-dag-viral"])


def _port_open(host: str, port: int) -> bool:
    try:
        with socket.create_connection((host, port), timeout=0.6):
            return True
    except OSError:
        return False


# 1. System Dependency, Port Conflict, Custom Paths & Worker Compatibility Diagnostics (A19-05/11/12/14, A26-12)
@router.get("/system/diagnostics")
def get_system_diagnostics(db: Session = Depends(get_db)):
    ffmpeg_bin = find_ffmpeg_binary("ffmpeg")
    ffprobe_bin = find_ffmpeg_binary("ffprobe")
    melt_bin = find_ffmpeg_binary("melt")
    workers = db.scalars(select(WorkerModel)).all()
    comfy_ports = {p: _port_open("127.0.0.1", p) for p in (8188, 8189, 8190)}
    conflicts: list[str] = []
    if not ffmpeg_bin:
        conflicts.append("未检测到系统 FFmpeg（将无法使用原生多轨合成，建议在系统 PATH 安装 ffmpeg）")
    if not melt_bin:
        conflicts.append("未检测到 Shotcut melt（可选；当前使用 FFmpeg 专业滤镜管线作为主力合成引擎）")
    compat_matrix = [
        {
            "worker_id": w.id,
            "pool": w.pool,
            "gpu_name": w.gpu_name,
            "worker_version": w.version,
            "controller_version": "3.3.1",
            "compatible": bool(w.version and int(str(w.version).split(".")[0]) >= 1),
            "health": w.health,
        }
        for w in workers
    ]
    return {
        "os": platform.platform(),
        "python": sys.version.split()[0],
        "data_dir": str(ctrl_config.settings.resolved_data_dir()),
        "models_dir": os.getenv("NARRALUME_MODELS_DIR", "C:\\AI-Engines\\Shared-Models"),
        "offline_mode": ctrl_config.settings.offline_mode,
        "binaries": {"ffmpeg": ffmpeg_bin, "ffprobe": ffprobe_bin, "melt": melt_bin},
        "local_comfyui_ports": comfy_ports,
        "worker_compatibility_matrix": compat_matrix,
        "conflicts": conflicts,
        "healthy": len(conflicts) == 0,
    }


# 2. Full-Library Portable Backup & Checksum Verification (A19-16, A26-16)
@router.post("/system/portable-backup")
def create_portable_library_backup(db: Session = Depends(get_db)):
    series = db.scalars(select(SeriesModel)).all()
    projects = db.scalars(select(ProjectModel)).all()
    packs = db.scalars(select(ReferencePackModel)).all()
    kits = db.scalars(select(BrandKitModel)).all()
    wfs = db.scalars(select(WorkflowDefModel)).all()

    payload = {
        "bundle_format": "narralume_portable_library.v1",
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "counts": {
            "series": len(series),
            "projects": len(projects),
            "reference_packs": len(packs),
            "brand_kits": len(kits),
            "workflows": len(wfs),
        },
        "series": [{"id": s.id, "title": s.title, "logline": s.logline, "genre": s.genre} for s in series],
        "projects": [{"id": p.id, "title": p.title, "prompt": p.prompt, "active_mode": p.active_mode, "settings": p.settings} for p in projects],
        "reference_packs": [{"id": r.id, "pack_type": r.pack_type, "name": r.name, "ref_asset_ids": r.ref_asset_ids} for r in packs],
        "brand_kits": [{"id": b.id, "name": b.name, "primary_color": b.primary_color, "logo_asset_id": b.logo_asset_id} for b in kits],
        "workflows": [{"id": w.id, "version": w.version, "digest": w.digest, "schema": w.schema_data} for w in wfs],
    }
    checksum = canonical_sha256(payload)
    out_file = ctrl_config.settings.resolved_data_dir() / "backups" / f"portable_backup_{datetime.now(timezone.utc).strftime('%Y%m%d_%H%M%S')}.json"
    out_file.parent.mkdir(parents=True, exist_ok=True)
    import json

    full_doc = {**payload, "checksum_sha256": checksum}
    out_file.write_text(json.dumps(full_doc, ensure_ascii=False, indent=2), encoding="utf-8")
    # Verify round-trip read & checksum match immediately (A26-16)
    reloaded = json.loads(out_file.read_text(encoding="utf-8"))
    verified = canonical_sha256({k: v for k, v in reloaded.items() if k != "checksum_sha256"}) == reloaded.get("checksum_sha256")
    emit_event(db, "system.portable_backup", {"path": str(out_file), "checksum": checksum, "verified": verified})
    db.commit()
    return {"backup_path": str(out_file), "checksum_sha256": checksum, "roundtrip_verified": verified, "counts": payload["counts"]}


# 3. Natural-Language Incremental Modification of Existing Workflow DAG (A20-34)
class ModifyDagNlReq(BaseModel):
    instruction: str


@router.post("/workflows/{workflow_id}/modify-nl")
def modify_workflow_with_nl(workflow_id: str, req: ModifyDagNlReq, db: Session = Depends(get_db)):
    wf = db.get(WorkflowDefModel, workflow_id)
    if not wf:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "工作流不存在"})
    schema = dict(wf.schema_data or {})
    nodes = list(schema.get("nodes") or [])
    edges = list(schema.get("edges") or [])
    ins = req.instruction.strip()
    low = ins.lower()
    changes: list[str] = []
    ai_route_source = "local_deterministic_dag_edit"

    # Try External AI Workflow Architect FIRST when connected & online; fall back cleanly if offline/invalid
    from adapters.cognition_router import invoke_cognition_json
    from ..helpers import resolve_active_cognition_provider

    ai_prov = resolve_active_cognition_provider(db, role="workflow_architect")
    if ai_prov and not ctrl_config.settings.offline_mode:
        ai_res = invoke_cognition_json(
            "你是叙光 NARRALUME 外接AI工作流架构师。根据用户的自然语言增量修改指令更新现有 DAG 的 nodes 和 edges。"
            "允许的节点 kind 仅限：idea, script, storyboard, video_gen, audio_tts, audio_music, enhance, cognition, ai_review, ai_adapt, qc, approval, condition, loop, transform, plugin, export。"
            '输出严格JSON：{"nodes":[...],"edges":[...],"changes":["变更说明"]}',
            f"当前DAG：{json.dumps({'nodes': nodes, 'edges': edges}, ensure_ascii=False)}\n修改指令：{ins}",
            active_provider=ai_prov,
            timeout_s=25.0,
        )
        if ai_res.get("ok") and isinstance(ai_res.get("data"), dict):
            cand_nodes = ai_res["data"].get("nodes")
            cand_edges = ai_res["data"].get("edges")
            allowed_kinds = {"idea", "script", "storyboard", "video_gen", "audio_tts", "audio_music", "enhance", "cognition", "ai_review", "ai_adapt", "qc", "approval", "condition", "loop", "transform", "plugin", "export"}
            if isinstance(cand_nodes, list) and isinstance(cand_edges, list) and cand_nodes and all(str(n.get("kind") or n.get("type")) in allowed_kinds for n in cand_nodes if isinstance(n, dict)):
                try:
                    validate_and_toposort_dag({"nodes": cand_nodes, "edges": cand_edges})
                    nodes = cand_nodes
                    edges = cand_edges
                    changes = [str(c) for c in (ai_res["data"].get("changes") or [f"外接AI已增量重构工作流：{ins[:30]}"])]
                    ai_route_source = str(ai_res.get("route_source") or "external_ai")
                except Exception:
                    pass

    def _insert_before_last(new_id: str, new_kind: str, title: str, cfg: dict[str, Any] | None = None) -> None:
        if any(n.get("id") == new_id for n in nodes):
            return
        new_node = {"id": new_id, "kind": new_kind, "title": title, "config": cfg or {}}
        if len(nodes) >= 2:
            last_id = str(nodes[-1]["id"])
            prev_id = str(nodes[-2]["id"])
            nodes.insert(len(nodes) - 1, new_node)
            edges[:] = [e for e in edges if not (str(e.get("from", e.get("source"))) == prev_id and str(e.get("to", e.get("target"))) == last_id)]
            edges.append({"from": prev_id, "to": new_id})
            edges.append({"from": new_id, "to": last_id})
        else:
            if nodes:
                edges.append({"from": str(nodes[-1]["id"]), "to": new_id})
            nodes.append(new_node)
        changes.append(f"新增节点 {title} ({new_kind})")

    if not changes and any(k in low for k in ("删除", "去掉", "移除", "remove", "delete")):
        removed = False
        for kw, ntype in (("超分", "enhance"), ("审核", "approval"), ("审批", "approval"), ("音频", "audio_tts"), ("质检", "qc")):
            if kw in low:
                drop_ids = {str(n["id"]) for n in nodes if n.get("kind", n.get("type")) == ntype}
                if drop_ids:
                    nodes[:] = [n for n in nodes if str(n["id"]) not in drop_ids]
                    edges[:] = [e for e in edges if str(e.get("from", e.get("source"))) not in drop_ids and str(e.get("to", e.get("target"))) not in drop_ids]
                    changes.append(f"移除节点类型 {ntype}")
                    removed = True
        if not removed and len(nodes) > 2:
            dropped = nodes.pop(-2)
            edges[:] = [e for e in edges if str(e.get("from", e.get("source"))) != dropped["id"] and str(e.get("to", e.get("target"))) != dropped["id"]]
            changes.append(f"移除节点 {dropped.get('title', dropped['id'])}")
    elif not changes:
        if any(k in low for k in ("审核", "审批", "人工", "approval")):
            _insert_before_last(f"approval_{uuid.uuid4().hex[:4]}", "approval", "人工审核门禁", {"require_approval": True})
        if any(k in low for k in ("超分", "增强", "补帧", "enhance", "upscale")):
            _insert_before_last(f"enhance_{uuid.uuid4().hex[:4]}", "qc", "高清超分与画质核验", {"mode": "upscale_2x"})
        if any(k in low for k in ("一致", "人脸", "consistency")):
            _insert_before_last(f"consistency_{uuid.uuid4().hex[:4]}", "qc", "跨镜头人脸一致性检查", {"threshold": 0.55})
        if not changes:
            _insert_before_last(f"custom_{uuid.uuid4().hex[:4]}", "qc", f"自定义阶段：{ins[:14]}", {"note": ins})

    new_schema = {**schema, "nodes": nodes, "edges": edges, "last_nl_modification": ins, "ai_route_source": ai_route_source}
    validate_and_toposort_dag(new_schema)
    wf.schema_data = new_schema
    wf.digest = canonical_sha256(new_schema)
    wf.version = f"{wf.version.split('-')[0]}-r{uuid.uuid4().hex[:4]}"
    db.commit()
    return {"id": wf.id, "version": wf.version, "digest": wf.digest, "changes": changes, "ai_route_source": ai_route_source, "schema": wf.schema_data}


# 4. Portable Workflow Package Export (A27-14)
@router.get("/workflows/{workflow_id}/export-bundle")
def export_portable_workflow_bundle(workflow_id: str, db: Session = Depends(get_db)):
    wf = db.get(WorkflowDefModel, workflow_id)
    if not wf:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "工作流不存在"})
    bundle = {
        "bundle_version": "narralume_workflow_pkg.v1",
        "workflow_id": wf.id,
        "version": wf.version,
        "schema_digest": wf.digest,
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "required_node_types": sorted({str(n.get("type")) for n in (wf.schema_data or {}).get("nodes") or []}),
        "schema": wf.schema_data,
    }
    bundle["bundle_sha256"] = canonical_sha256(bundle)
    return bundle


# 5. Viral Adaptation Incremental Edit (Single-Scene / Brief Update without rewriting whole adaptation) (X05-06)
class AdaptationPatchReq(BaseModel):
    scene_index: int | None = None
    scene_patch: dict[str, Any] = Field(default_factory=dict)
    logline: str | None = None
    cta: str | None = None


@router.patch("/adaptations/{adaptation_id}")
def patch_adaptation_incremental(adaptation_id: str, req: AdaptationPatchReq, db: Session = Depends(get_db)):
    adp = db.get(AdaptationModel, adaptation_id)
    if not adp:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "原创改编记录不存在"})
    script = dict(adp.script or {})
    if req.logline is not None:
        script["logline"] = req.logline
    if req.cta is not None:
        script["cta"] = req.cta
    scenes = list(script.get("scenes") or [])
    if req.scene_index is not None and 0 <= req.scene_index < len(scenes):
        scenes[req.scene_index] = {**(scenes[req.scene_index] or {}), **req.scene_patch}
        script["scenes"] = scenes
    adp.script = script
    adp.revision = int(adp.revision or 1) + 1
    db.commit()
    return {"adaptation_id": adp.id, "revision": adp.revision, "script": adp.script, "qa_state": adp.qa_state}
