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

from adapters.cognition_router import is_live_cognition_available
from adapters.dag_engine import validate_and_toposort_dag
from adapters.media_engine import find_ffmpeg_binary
from adapters.viral_deep_adapt import resolve_adaptation_qa_state

from .. import config as ctrl_config
from ..db import get_db
from ..helpers import canonical_sha256, emit_event
from ..models import (
    AdaptationModel,
    AssetModel,
    BrandKitModel,
    CharacterBibleModel,
    ProjectModel,
    RecipeModel,
    ReferenceModel,
    ReferencePackModel,
    SeriesModel,
    ShotModel,
    WorkerModel,
    WorkflowDefModel,
)

router = APIRouter(prefix="/api/v1", tags=["v3-system-dag-viral"])


def _is_worker_version_compatible(ver: Any) -> bool:
    s = str(ver or "").strip().lstrip("vV")
    head = s.split(".", 1)[0]
    return head.isdigit() and int(head) >= 1


def _port_open(host: str, port: int) -> bool:
    try:
        with socket.create_connection((host, port), timeout=0.6):
            return True
    except OSError:
        return False


# 1. System Dependency, Port Conflict, Custom Paths & Worker Compatibility Diagnostics (A19-05/11/12/14, A26-12)
@router.get("/system/diagnostics")
def get_system_diagnostics(db: Session = Depends(get_db)):
    from adapters.openreel_bridge import _find_node_and_tsx
    from ..paths import find_openreel_static_dir

    ffmpeg_bin = find_ffmpeg_binary("ffmpeg")
    ffprobe_bin = find_ffmpeg_binary("ffprobe")
    melt_bin = find_ffmpeg_binary("melt")
    node_bin, _ = _find_node_and_tsx()
    openreel_web_dir = find_openreel_static_dir()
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
            "controller_version": "3.8.0",
            "compatible": _is_worker_version_compatible(w.version),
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
        "binaries": {"ffmpeg": ffmpeg_bin, "ffprobe": ffprobe_bin, "melt": melt_bin, "node": node_bin},
        "openreel_studio_available": bool(openreel_web_dir),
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
    characters = db.scalars(select(CharacterBibleModel)).all()
    shots = db.scalars(select(ShotModel)).all()
    assets = db.scalars(select(AssetModel)).all()
    packs = db.scalars(select(ReferencePackModel)).all()
    kits = db.scalars(select(BrandKitModel)).all()
    wfs = db.scalars(select(WorkflowDefModel)).all()

    payload = {
        "bundle_format": "narralume_portable_library.v1",
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "counts": {
            "series": len(series),
            "projects": len(projects),
            "characters": len(characters),
            "shots": len(shots),
            "assets": len(assets),
            "reference_packs": len(packs),
            "brand_kits": len(kits),
            "workflows": len(wfs),
        },
        "series": [{"id": s.id, "title": s.title, "logline": s.logline, "genre": s.genre} for s in series],
        "projects": [{"id": p.id, "series_id": p.series_id, "title": p.title, "prompt": p.prompt, "active_mode": p.active_mode, "settings": p.settings, "script_data": p.script_data, "timeline_data": p.timeline_data} for p in projects],
        "characters": [{"id": c.id, "project_id": c.project_id, "series_id": c.series_id, "name": c.name, "appearance": c.appearance, "costume": c.costume, "voice_profile": c.voice_profile, "ref_asset_ids": c.ref_asset_ids} for c in characters],
        "shots": [{"id": sh.id, "project_id": sh.project_id, "order_index": sh.order_index, "title": sh.title, "prompt": sh.prompt, "duration_frames": sh.duration_frames, "camera": sh.camera, "ref_asset_ids": sh.ref_asset_ids} for sh in shots],
        "assets": [{"id": a.id, "project_id": a.project_id, "sha256": a.sha256, "mime": a.mime, "original_name": a.original_name, "size": a.size} for a in assets],
        "reference_packs": [{"id": r.id, "project_id": r.project_id, "pack_type": r.pack_type, "name": r.name, "ref_asset_ids": r.ref_asset_ids} for r in packs],
        "brand_kits": [{"id": b.id, "project_id": b.project_id, "name": b.name, "primary_color": b.primary_color, "logo_asset_id": b.logo_asset_id} for b in kits],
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

    # Try External AI Workflow Architect Agent (SKILL.md + LangGraph self-correcting validator) FIRST when connected & online
    from adapters.agent_registry import run_specialist_agent
    from ..helpers import resolve_active_cognition_provider

    ai_prov = resolve_active_cognition_provider(db, role="workflow_architect")
    if is_live_cognition_available(ai_prov, db=db):
        allowed_kinds = {"idea", "script", "storyboard", "video_gen", "audio_tts", "audio_music", "enhance", "cognition", "ai_review", "ai_adapt", "qc", "approval", "condition", "loop", "transform", "plugin", "export"}

        def _validate_dag_candidate(d: dict[str, Any]) -> list[str]:
            cn, ce = d.get("nodes"), d.get("edges")
            if not isinstance(cn, list) or not isinstance(ce, list) or not cn:
                return ["nodes 与 edges 必须为非空数组"]
            bad = [str(n.get("kind") or n.get("type")) for n in cn if isinstance(n, dict) and str(n.get("kind") or n.get("type")) not in allowed_kinds]
            if bad:
                return [f"包含非法节点类型：{bad}"]
            validate_and_toposort_dag({"nodes": cn, "edges": ce})
            return []

        ai_res = run_specialist_agent(
            "workflow_architect",
            f"当前DAG：{json.dumps({'nodes': nodes, 'edges': edges}, ensure_ascii=False)}\n修改指令：{ins}",
            db=db,
            active_provider=ai_prov,
            required_keys=["nodes", "edges"],
            validator=_validate_dag_candidate,
            timeout_s=25.0,
        )
        if ai_res.get("ok") and isinstance(ai_res.get("data"), dict):
            nodes = ai_res["data"]["nodes"]
            edges = ai_res["data"]["edges"]
            changes = [str(c) for c in (ai_res["data"].get("changes") or [f"外接AI已增量重构工作流：{ins[:30]}"])]
            ai_route_source = str(ai_res.get("route_source") or "external_ai")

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
            _insert_before_last(f"enhance_{uuid.uuid4().hex[:4]}", "enhance", "高清超分与画质增强", {"mode": "upscale_2x"})
        if any(k in low for k in ("一致", "人脸", "consistency")):
            _insert_before_last(f"consistency_{uuid.uuid4().hex[:4]}", "qc", "跨镜头人脸一致性检查", {"threshold": 0.55})
        if not changes:
            _insert_before_last(f"custom_{uuid.uuid4().hex[:4]}", "qc", f"自定义阶段：{ins[:14]}", {"note": ins})

    new_schema = {**schema, "nodes": nodes, "edges": edges, "last_nl_modification": ins, "ai_route_source": ai_route_source}
    try:
        validate_and_toposort_dag(new_schema)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"code": "dag_invalid", "message": f"修改后的工作流 DAG 无效：{exc}"}) from exc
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
        "required_node_types": sorted({str(n.get("kind") or n.get("type")) for n in (wf.schema_data or {}).get("nodes") or []}),
        "schema": wf.schema_data,
    }
    bundle["bundle_sha256"] = canonical_sha256(bundle)
    return bundle


# 5. Viral Adaptation Incremental Edit (Single-Scene / Brief Update without rewriting whole adaptation) (X05-06)
class AdaptationPatchReq(BaseModel):
    scene_index: int | None = None
    scene_patch: dict[str, Any] = Field(default_factory=dict)
    scenes: list[dict[str, Any]] | None = None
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
    scenes = list(req.scenes) if req.scenes is not None else list(script.get("scenes") or [])
    if req.scene_index is not None and 0 <= req.scene_index < len(scenes):
        scenes[req.scene_index] = {**(scenes[req.scene_index] or {}), **req.scene_patch}
    script["scenes"] = scenes
    adp.script = script

    # Re-run 4D originality audit immediately after user incremental edits (X05-05 / X05-06)
    from adapters.originality_audit import check_multimodal_originality

    rec = db.get(RecipeModel, adp.recipe_id)
    src_texts: list[str] = []
    src_dhashes: list[str] = []
    src_audio: dict[str, Any] | None = None
    for ref_id in (rec.analysis_revision_ids or []) if rec else []:
        r_obj = db.get(ReferenceModel, ref_id)
        if r_obj and isinstance(r_obj.analysis_data, dict):
            src_texts.extend(str(e.get("text", "")) for e in (r_obj.analysis_data.get("evidence") or []) if isinstance(e, dict) and e.get("kind") != "unknown")
            for sh_item in (r_obj.analysis_data.get("shots") or []):
                if isinstance(sh_item, dict):
                    src_texts.extend(str(ln.get("text") if isinstance(ln, dict) else ln) for ln in (sh_item.get("asr_lines") or []) if ln)
                    src_texts.extend(str(ln.get("text") if isinstance(ln, dict) else ln) for ln in (sh_item.get("ocr_lines") or []) if ln)
            src_dhashes.extend(r_obj.analysis_data.get("keyframe_dhashes") or [])
            if not src_audio and r_obj.analysis_data.get("audio_features"):
                src_audio = r_obj.analysis_data["audio_features"]
    adapted_core = (
        [str(line) for sc in scenes for line in (sc.get("dialogue") or []) if str(line or "").strip()]
        + [str(sc.get("new_story_beat") or "") for sc in scenes if sc.get("new_story_beat") and not sc.get("needs_localization_handoff")]
    )
    adapted_lines = adapted_core + ([str(script.get("logline") or "")] if (adapted_core and script.get("logline")) else [])
    sim = check_multimodal_originality(
        src_texts,
        adapted_lines,
        source_beats=[" ".join(str(t.get(k) or "").strip() for k in ("beat_role", "trait") if str(t.get(k) or "").strip()) for t in (rec.traits or []) if isinstance(t, dict)] if rec else [],
        adapted_beats=[" ".join(str(s.get(k) or "").strip() for k in ("beat_role", "purpose", "new_story_beat") if str(s.get(k) or "").strip()) for s in scenes if isinstance(s, dict)],
        source_dhashes=src_dhashes,
        source_audio=src_audio,
        required_dimensions=("text_tfidf", "plot_structure"),
        reconstruction_matrix=script.get("reconstruction_matrix"),
    )
    adp.qa_state = resolve_adaptation_qa_state(sim, script)
    anti_reskin = (sim.get("dimensions") or {}).get("anti_reskin")
    adp.brief = {**(adp.brief or {}), "originality_similarity": sim, "anti_reskin_audit": anti_reskin}
    adp.revision = int(adp.revision or 1) + 1
    db.commit()
    return {"adaptation_id": adp.id, "revision": adp.revision, "script": adp.script, "qa_state": adp.qa_state, "originality_similarity": sim, "anti_reskin_audit": anti_reskin}
