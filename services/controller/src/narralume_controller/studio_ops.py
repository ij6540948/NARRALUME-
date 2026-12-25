"""Modular helpers for pure-config roles, director methods, job previews, batch reshoot & multi-char continuity."""
from __future__ import annotations

import json
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from .config import settings
from .helpers import load_config
from .models import AssetModel, CastModel, CharacterBibleModel, JobModel, ProjectModel, ShotModel
from .paths import find_resource


def _pref_path(filename: str) -> Path:
    path = settings.resolved_data_dir() / "preferences" / filename
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


def _read_pref_json(filename: str) -> dict[str, Any]:
    path = _pref_path(filename)
    return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}


def _write_pref_json(filename: str, data: dict[str, Any]) -> None:
    _pref_path(filename).write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def studio_limits() -> dict[str, Any]:
    return dict(load_config("platform.json").get("studio_limits") or {})


def list_roles() -> list[dict[str, Any]]:
    base_cfg = json.loads(find_resource("config", "roles.json").read_text(encoding="utf-8"))
    base_list = list(base_cfg.get("roles") or [])
    overrides = _read_pref_json("roles.json").get("roles") or {}
    merged: dict[str, dict[str, Any]] = {str(r["id"]): {**r, "builtin": True} for r in base_list if isinstance(r, dict)}
    if isinstance(overrides, list):
        overrides = {str(r["id"]): r for r in overrides if isinstance(r, dict) and r.get("id")}
    for rid, item in overrides.items():
        if isinstance(item, dict):
            merged[rid] = {**merged.get(rid, {"builtin": False}), **item, "id": rid}
    return list(merged.values())


def save_role(role: dict[str, Any], *, create: bool) -> dict[str, Any]:
    existing = {r["id"]: r for r in list_roles()}
    rid = str(role["id"]).strip()
    if create and rid in existing:
        raise HTTPException(status_code=409, detail={"code": "role_exists", "message": f"岗位 `{rid}` 已存在"})
    if not create and rid not in existing:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": f"岗位 `{rid}` 不存在"})
    merged = {**existing.get(rid, {}), **role, "id": rid}
    pref = _read_pref_json("roles.json")
    stored = dict(pref.get("roles") or {}) if isinstance(pref.get("roles"), dict) else {}
    stored[rid] = {k: v for k, v in merged.items() if k != "builtin"}
    _write_pref_json("roles.json", {**pref, "roles": stored, "updated_at": datetime.now(UTC).isoformat()})
    return {**merged, "builtin": bool(existing.get(rid, {}).get("builtin", False))}


def list_director_methods() -> dict[str, Any]:
    base_cfg = json.loads(find_resource("config", "director_methods.json").read_text(encoding="utf-8"))
    builtins = [{**m, "builtin": True} for m in (base_cfg.get("methods") or [])]
    pref = _read_pref_json("director_methods.json")
    customs = [{**m, "builtin": False} for m in (pref.get("custom_methods") or []) if isinstance(m, dict)]
    return {"items": [*builtins, *customs], "builtin_count": len(builtins), "custom_count": len(customs)}


def create_director_method(payload: dict[str, Any]) -> dict[str, Any]:
    data = list_director_methods()
    builtin_ids = {m["id"] for m in data["items"] if m.get("builtin")}
    customs = [m for m in data["items"] if not m.get("builtin")]
    mid = (payload.get("id") or f"custom-{uuid.uuid4().hex[:8]}").strip()
    if mid in builtin_ids or any(m["id"] == mid for m in customs):
        raise HTTPException(status_code=409, detail={"code": "method_exists", "message": f"导演方法 `{mid}` 已存在"})
    item = {**payload, "id": mid, "builtin": False, "created_at": datetime.now(UTC).isoformat()}
    customs.append(item)
    _write_pref_json("director_methods.json", {"custom_methods": [{k: v for k, v in m.items() if k != "builtin"} for m in customs]})
    return item


def delete_director_method(method_id: str) -> dict[str, Any]:
    data = list_director_methods()
    if any(m["id"] == method_id and m.get("builtin") for m in data["items"]):
        raise HTTPException(status_code=409, detail={"code": "builtin_protected", "message": "内置导演方法不可删除"})
    customs = [m for m in data["items"] if not m.get("builtin")]
    kept = [m for m in customs if m["id"] != method_id]
    if len(kept) == len(customs):
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": f"自定义导演方法 `{method_id}` 不存在"})
    _write_pref_json("director_methods.json", {"custom_methods": [{k: v for k, v in m.items() if k != "builtin"} for m in kept]})
    return {"deleted": method_id}


def build_job_preview(db: Session, job: JobModel) -> dict[str, Any]:
    """Non-blocking preview descriptor for active or completed jobs (A18-06)."""
    base = {"job_id": job.id, "state": job.state, "progress": job.progress}
    for ev in reversed(job.events or []):
        if isinstance(ev, dict) and (pid := ev.get("preview_asset_id")) and db.get(AssetModel, str(pid)):
            return {**base, "has_preview": True, "preview_url": f"/api/v1/assets/{pid}/content", "frame_index": int(ev.get("frame_index") or 0), "note": "已返回最新中间预览帧"}
    if (pid := (job.params or {}).get("preview_asset_id")) and db.get(AssetModel, str(pid)):
        return {**base, "has_preview": True, "preview_url": f"/api/v1/assets/{pid}/content", "frame_index": 0, "note": "已返回任务关联预览资产"}
    for oid in job.outputs or []:
        if (asset := db.get(AssetModel, oid)) is not None:
            note = "已返回生成输出图像" if asset.mime.startswith("image/") else "已返回生成成片首帧/视频预览"
            return {**base, "has_preview": True, "preview_url": f"/api/v1/assets/{asset.id}/content", "frame_index": 0, "note": note}
    notes = {
        "WAITING_DEVICE": job.wait_reason or "等待兼容算力节点上线，暂无预览帧，不阻塞队列",
        "WAITING_DISK_QUOTA": job.wait_reason or "等待磁盘配额恢复，暂无预览帧",
        "queued": "任务排队中，尚未产出中间预览帧",
        "leased": "任务已分配至算力节点初始化，暂未产出中间预览帧",
        "running": "生成进行中，当前阶段暂未回传中间预览帧，为避免高成本阻塞不强制抽帧",
        "paused": "任务已暂停，当前无可用预览帧",
        "failed": job.wait_reason or "任务失败，未产出可用预览",
        "cancelled": job.wait_reason or "任务已取消，无预览",
    }
    return {**base, "has_preview": False, "preview_url": None, "frame_index": None, "note": notes.get(job.state, "当前阶段暂无兼容预览")}


def inherit_shot_continuity(shot: ShotModel, prev_shot: ShotModel | None, next_shot: ShotModel | None, project: ProjectModel) -> dict[str, Any]:
    """Build non-destructive neighbor continuity context when batch-reshooting selected shots (补04)."""
    mine = [s for s in (shot.character_states or []) if isinstance(s, dict)]
    mine_keys = {(s.get("who"), s.get("kind")) for s in mine}
    inherited: list[dict[str, Any]] = []
    if prev_shot is not None:
        for st in prev_shot.character_states or []:
            if isinstance(st, dict) and (st.get("who"), st.get("kind")) not in mine_keys:
                inherited.append({**st, "inherited_from_shot_id": prev_shot.id})
    if inherited:
        shot.character_states = [*mine, *inherited]
    locks = [lk["phrase"] for lk in ((project.settings or {}).get("continuity") or {}).get("locks", []) if shot.id in (lk.get("shot_ids") or [])]
    return {"prev_shot_id": prev_shot.id if prev_shot else None, "next_shot_id": next_shot.id if next_shot else None, "inherited_states": inherited, "active_locks": locks}


def run_multi_char_check(db: Session, project: ProjectModel) -> dict[str, Any]:
    """Audit character multi-angle body consistency (A09-04) and multi-character shot alignment (A09-07)."""
    shots = list(db.scalars(select(ShotModel).where(ShotModel.project_id == project.id).order_by(ShotModel.order_index)))
    bibles = list(db.scalars(select(CharacterBibleModel).where(CharacterBibleModel.project_id == project.id)))
    sheets = (project.script_data or {}).get("sheets") or {}
    chars: dict[str, dict[str, Any]] = {}
    for b in bibles:
        chars[b.name] = {"name": b.name, "appearance": b.appearance or "", "costume": b.costume or "", "ref_asset_ids": list(b.ref_asset_ids or []), "angles": [], "cast_id": None}
    for name, sh in sheets.items():
        if isinstance(sh, dict) and sh.get("kind") == "character":
            slot = chars.setdefault(name, {"name": name, "appearance": sh.get("prompt", ""), "costume": "", "ref_asset_ids": [], "angles": [], "cast_id": sh.get("cast_id")})
            if sh.get("asset_id") and sh["asset_id"] not in slot["ref_asset_ids"]:
                slot["ref_asset_ids"].append(sh["asset_id"])
            if sh.get("cast_id"):
                slot["cast_id"] = sh["cast_id"]
    for info in chars.values():
        if info["cast_id"] and (cm := db.get(CastModel, info["cast_id"])):
            info["angles"] = [v for v, p in (cm.pictures or {}).items() if isinstance(p, dict) and p.get("current")]
            build_text = (((cm.design or {}).get("intake") or {}).get("build") or {}).get("text", "")
            if build_text and build_text not in info["appearance"]:
                info["appearance"] = f"{info['appearance']}；体态：{build_text}".strip("；")
    body_checks, multi_char_shots, issues, uncertain = [], [], [], []
    for name, info in chars.items():
        angle_count = max(len(info["angles"]), len(info["ref_asset_ids"]))
        has_body_desc = bool(info["appearance"].strip() or info["costume"].strip())
        char_issues = []
        if not has_body_desc:
            char_issues.append("缺少角色体态/比例/外观设定描述")
        if angle_count < 2:
            char_issues.append(f"参考视角覆盖不足（当前 {angle_count} 个，建议至少正面+侧面/全身 2 个以上视角防止多角度比例漂移）")
            uncertain.append({"scope": "character", "name": name, "reason": "多角度参考图不足，无法完全确认侧/背视角体态比例一致"})
        body_checks.append({"character": name, "has_body_description": has_body_desc, "angle_count": angle_count, "angles": info["angles"], "ref_asset_ids": info["ref_asset_ids"], "ok": not char_issues, "issues": char_issues})
        for msg in char_issues:
            issues.append({"kind": "body_consistency", "character": name, "message": msg})
    known_names = list(chars.keys())
    vo_labels = {"旁白", "画外音", "narrator", "voiceover", "vo"}
    for shot in shots:
        cam = shot.camera or {}
        present = list(dict.fromkeys([
            *(str(p) for p in (cam.get("people") or []) if p),
            *(str(r) for r in (cam.get("references") or []) if r in chars),
            *(str(s.get("who")) for s in (shot.character_states or []) if isinstance(s, dict) and s.get("who")),
            *(n for n in known_names if n and n in (shot.prompt or "")),
        ]))
        if len(present) < 2:
            continue
        shot_issues: list[str] = []
        missing_refs = [p for p in present if p in chars and not chars[p]["ref_asset_ids"]]
        identity_ok = len(present) == len(set(present)) and not missing_refs
        if missing_refs:
            shot_issues.append(f"同场角色缺少形象参考绑定：{'、'.join(missing_refs)}")
        dialogue_ok = True
        for idx, cue in enumerate(shot.sound_cues or [], 1):
            if not isinstance(cue, dict):
                continue
            sp = str(cue.get("speaker") or "").strip()
            if not sp:
                dialogue_ok = False
                shot_issues.append(f"第 {idx} 句对白未标注说话人 speaker，多人物同场易混淆归属")
            elif sp not in present and sp.lower() not in vo_labels:
                dialogue_ok = False
                shot_issues.append(f"第 {idx} 句对白说话人 `{sp}` 不在当前镜头在场角色列表 {present} 中")
        blocking_ok = bool(cam.get("blocking") or cam.get("positions") or cam.get("spatial_layout"))
        framing_ok = bool(cam.get("framing") or cam.get("shot_size") or cam.get("camera_plan") or cam.get("cuts"))
        if not blocking_ok:
            shot_issues.append("多人物同场缺少站位/位置记录（blocking/positions）")
        if not framing_ok:
            shot_issues.append("多人物同场缺少景别/机位记录（framing/shot_size）")
        if not shot.selected_take_id:
            uncertain.append({"scope": "shot", "shot_id": shot.id, "order": shot.order_index, "reason": "镜头尚未选定成片版本，仅完成剧本与元数据级核查"})
        multi_char_shots.append({"shot_id": shot.id, "order": shot.order_index, "title": shot.title, "characters": present, "identity_ok": identity_ok, "dialogue_attribution_ok": dialogue_ok, "blocking_recorded": blocking_ok, "framing_recorded": framing_ok, "issues": shot_issues})
        for msg in shot_issues:
            issues.append({"kind": "multi_character", "shot_id": shot.id, "order": shot.order_index, "message": msg})
    return {"project_id": project.id, "shots_checked": len(shots), "multi_char_shots": multi_char_shots, "body_checks": body_checks, "issues": issues, "uncertain_items": uncertain}
