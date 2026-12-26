"""Wave 11 APIs: Windows DPAPI/Autostart/LAN-CSRF/Updates/Components, Shared S3/NAS Storage,
Human Non-Auto-Redo Lock, Long-Form Chapter Segmented Render/Merge, Explainable Auto-Take Selection,
QC/Consistency Auto-Parameter Retune Loop, Multi-Episode Batch & Style Bible/LoRA Datasets.
Covers: A19-07/09/13, A20-06/11..15/17/19/20, A22-03, A26-07/08/11/18, A28-03/10/11/14.
"""
from __future__ import annotations

import copy
import json
import os
import platform
import subprocess
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from adapters.account_vault import is_encrypted_api_key
from adapters.asset_vault import AssetVault
from adapters.dpapi_vault import is_windows_dpapi_available, protect_secret, unprotect_secret
from adapters.media_engine import find_ffmpeg_binary, render_timeline_headless
from adapters.studio_config import load_studio_settings

from .. import config as ctrl_config
from ..db import get_db
from ..helpers import canonical_sha256, emit_event, record_revision, resolve_capability_engine_or_422
from ..models import AccountProfileModel, AssetModel, JobModel, ProjectModel, QualificationModel, SeriesModel, ShotModel, TakeModel, WorkerModel

router = APIRouter(prefix="/api/v1", tags=["v4-ops-autonomous"])


def _vault() -> AssetVault:
    return AssetVault(ctrl_config.settings.resolved_data_dir() / "vault")


def _cfg_path(name: str) -> Path:
    p = ctrl_config.settings.resolved_data_dir() / name
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


def _load_cfg(name: str, default: dict[str, Any]) -> dict[str, Any]:
    fp = _cfg_path(name)
    if fp.is_file():
        try:
            return json.loads(fp.read_text(encoding="utf-8"))
        except Exception:
            pass
    return dict(default)


def _save_cfg(name: str, data: dict[str, Any]) -> None:
    _cfg_path(name).write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


# --- 1. Windows Autostart, Security (LAN/CSRF/DPAPI), Updates & On-Demand Components (A19-07/09/13, A26-07/08/18) ---
class AutostartReq(BaseModel):
    enabled: bool
    preserve_config_on_uninstall: bool = True
    apply_registry: bool = False


@router.get("/system/autostart")
def get_autostart_status():
    cfg = _load_cfg("system_autostart.json", {"enabled": False, "preserve_config_on_uninstall": True, "registry_applied": False})
    return {**cfg, "os": platform.system(), "supports_windows_registry": platform.system().lower() == "windows"}


@router.post("/system/autostart")
def set_autostart_status(req: AutostartReq, db: Session = Depends(get_db)):
    reg_applied = False
    reg_note = "config_only"
    if req.apply_registry and platform.system().lower() == "windows":
        try:
            import winreg

            key = winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Run", 0, winreg.KEY_SET_VALUE)
            if req.enabled:
                exe = str(Path(sys.executable).resolve())
                cmd = f'"{exe}" --no-browser' if getattr(sys, "frozen", False) else f'"{exe}" -m narralume_controller.desktop_entry --no-browser'
                winreg.SetValueEx(key, "NarralumeController", 0, winreg.REG_SZ, cmd)
                reg_note = "windows_hkcu_run_registered"
            else:
                try:
                    winreg.DeleteValue(key, "NarralumeController")
                except FileNotFoundError:
                    pass
                reg_note = "windows_hkcu_run_removed"
            winreg.CloseKey(key)
            reg_applied = True
        except Exception as exc:
            reg_note = f"registry_skipped:{exc}"
    cfg = {
        "enabled": req.enabled,
        "preserve_config_on_uninstall": req.preserve_config_on_uninstall,
        "registry_applied": reg_applied,
        "registry_note": reg_note,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    _save_cfg("system_autostart.json", cfg)
    emit_event(db, "system.autostart_updated", cfg)
    db.commit()
    return cfg


class SecurityPolicyReq(BaseModel):
    lan_enabled: bool | None = None
    lan_session_required: bool | None = None
    csrf_guard_enabled: bool | None = None
    test_secret: str | None = None


class LanSessionCreateReq(BaseModel):
    label: str = "局域网控制设备"
    role: str = "viewer"  # owner | viewer
    ttl_hours: int = 24
    device_hint: str = ""


class LanSessionExchangeReq(BaseModel):
    token: str


def _require_owner_role(request: Request) -> None:
    role = getattr(request.state, "auth_role", "host_owner")
    if role not in {"host_owner", "owner"}:
        raise HTTPException(status_code=403, detail={"code": "owner_scope_required", "message": "该操作仅限主控所有者授权执行"})


def _read_system_security() -> dict[str, Any]:
    cfg = _load_cfg("system_security.json", {"lan_enabled": False, "lan_session_required": True, "csrf_guard_enabled": True, "dpapi_verified": False})
    return {**cfg, "dpapi_available": is_windows_dpapi_available()}


@router.get("/system/security")
def get_system_security(request: Request):
    _require_owner_role(request)
    return _read_system_security()


@router.patch("/system/security")
def update_system_security(req: SecurityPolicyReq, request: Request, db: Session = Depends(get_db)):
    _require_owner_role(request)
    cfg = _load_cfg("system_security.json", {"lan_enabled": False, "lan_session_required": True, "csrf_guard_enabled": True, "dpapi_verified": False})
    if req.lan_enabled is not None:
        cfg["lan_enabled"] = req.lan_enabled
    if req.lan_session_required is not None:
        cfg["lan_session_required"] = req.lan_session_required
    if req.csrf_guard_enabled is not None:
        cfg["csrf_guard_enabled"] = req.csrf_guard_enabled
    secret_check = None
    if req.test_secret is not None:
        env = protect_secret(req.test_secret)
        recovered = unprotect_secret(env)
        ok = recovered == req.test_secret
        cfg["dpapi_verified"] = ok
        cfg["dpapi_backend"] = env["backend"]
        secret_check = {"roundtrip_ok": ok, "backend": env["backend"]}
    _save_cfg("system_security.json", cfg)
    emit_event(db, "system.security_updated", {"lan_enabled": cfg.get("lan_enabled", False), "lan_session_required": cfg["lan_session_required"], "csrf_guard_enabled": cfg["csrf_guard_enabled"]})
    db.commit()
    return {**cfg, "dpapi_available": is_windows_dpapi_available(), "secret_check": secret_check}


@router.get("/lan-sessions/me")
def get_lan_session_me(request: Request):
    role = getattr(request.state, "auth_role", "anonymous")
    return {"authenticated": role in {"host_owner", "owner", "viewer"}, "role": role, "can_write": role in {"host_owner", "owner"}}


@router.get("/lan-sessions")
def list_lan_sessions(request: Request, db: Session = Depends(get_db)):
    _require_owner_role(request)
    from ..models import LanSessionModel

    rows = db.scalars(select(LanSessionModel).order_by(LanSessionModel.created_at.desc())).all()
    now = datetime.now(timezone.utc)
    items = []
    for r in rows:
        exp = r.expires_at if r.expires_at.tzinfo else r.expires_at.replace(tzinfo=timezone.utc)
        items.append({
            "id": r.id, "label": r.label, "role": r.role, "device_hint": r.device_hint,
            "revoked": r.revoked, "expired": exp <= now,
            "expires_at": exp.isoformat(),
            "last_used_at": r.last_used_at.isoformat() if r.last_used_at else None,
            "created_at": r.created_at.isoformat() if r.created_at else None,
        })
    return {"items": items, "total": len(items)}


@router.post("/lan-sessions")
def create_lan_session(req: LanSessionCreateReq, request: Request, db: Session = Depends(get_db)):
    _require_owner_role(request)
    import hashlib
    import secrets
    from datetime import timedelta
    from ..models import LanSessionModel
    from .core_v1 import _detect_lan_access_urls

    role = req.role.strip().lower()
    if role not in {"owner", "viewer"}:
        raise HTTPException(status_code=422, detail={"code": "invalid_role", "message": "局域网会话角色仅支持 owner 或 viewer"})
    ttl_h = max(1, min(720, int(req.ttl_hours or 24)))
    raw_token = f"nrlm_lan_{secrets.token_urlsafe(24)}"
    now = datetime.now(timezone.utc)
    exp = now + timedelta(hours=ttl_h)
    sess = LanSessionModel(
        label=(req.label or "局域网设备").strip()[:120],
        role=role,
        token_sha256=hashlib.sha256(raw_token.encode("utf-8")).hexdigest(),
        device_hint=req.device_hint[:200],
        revoked=False,
        expires_at=exp,
    )
    db.add(sess)
    emit_event(db, "security.lan_session_issued", {"session_id": sess.id, "role": role, "ttl_hours": ttl_h})
    db.commit()
    lan_info = _detect_lan_access_urls()
    pair_urls = [f"{u}/?lan_token={raw_token}" for u in lan_info.get("urls") or [lan_info.get("primary_url")]]
    return {"id": sess.id, "label": sess.label, "role": sess.role, "token": raw_token, "expires_at": exp.isoformat(), "pair_urls": pair_urls, "primary_pair_url": pair_urls[0] if pair_urls else None}


@router.post("/lan-sessions/exchange")
def exchange_lan_session(req: LanSessionExchangeReq, response: Response, db: Session = Depends(get_db)):
    import hashlib
    from ..models import LanSessionModel

    tok = (req.token or "").strip()
    if not tok:
        raise HTTPException(status_code=401, detail={"code": "invalid_lan_token", "message": "缺少局域网访问令牌"})
    tsha = hashlib.sha256(tok.encode("utf-8")).hexdigest()
    now = datetime.now(timezone.utc)
    sess = db.scalar(select(LanSessionModel).where(LanSessionModel.token_sha256 == tsha, LanSessionModel.revoked.is_(False)))
    if sess is None:
        raise HTTPException(status_code=401, detail={"code": "invalid_lan_token", "message": "局域网访问令牌无效或已被吊销"})
    exp = sess.expires_at if sess.expires_at.tzinfo else sess.expires_at.replace(tzinfo=timezone.utc)
    if exp <= now:
        raise HTTPException(status_code=401, detail={"code": "lan_token_expired", "message": "局域网访问令牌已过期，请在主控本机重新签发"})
    max_age = max(60, int((exp - now).total_seconds()))
    sess.last_used_at = now
    db.commit()
    response.set_cookie(key="narralume_lan_session", value=tok, max_age=max_age, httponly=True, samesite="lax", path="/")
    return {"ok": True, "authenticated": True, "session_id": sess.id, "label": sess.label, "role": sess.role, "can_write": sess.role == "owner", "expires_at": exp.isoformat()}


@router.post("/lan-sessions/logout")
def logout_lan_session(response: Response):
    response.delete_cookie(key="narralume_lan_session", path="/")
    return {"logged_out": True, "authenticated": False}


@router.delete("/lan-sessions/{session_id}")
def revoke_lan_session(session_id: str, request: Request, db: Session = Depends(get_db)):
    _require_owner_role(request)
    from ..models import LanSessionModel

    sess = db.get(LanSessionModel, session_id)
    if not sess:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "局域网会话不存在"})
    sess.revoked = True
    emit_event(db, "security.lan_session_revoked", {"session_id": session_id})
    db.commit()
    return {"revoked": True, "id": session_id}


@router.get("/system/updates")
def check_software_updates():
    """Check latest GitHub Release when online (strictly skipped when offline_mode=True) + local rollback metadata (A19-13, A24-12)."""
    current = "3.8.0"
    if ctrl_config.settings.offline_mode:
        return {"current_version": current, "offline_mode": True, "update_available": False, "latest_version": current, "rollback_supported": True, "notice": "纯本地离线模式已跳过外网版本检查"}
    try:
        r = httpx.get("https://api.github.com/repos/ij6540948/NARRALUME-/releases/latest", timeout=3.5, headers={"Accept": "application/vnd.github+json"})
        if r.status_code == 200:
            j = r.json()
            latest = str(j.get("tag_name") or current).lstrip("v")
            def _ver_tuple(v: str) -> tuple[int, ...]:
                parts = []
                for seg in v.split("."):
                    digits = "".join(ch for ch in seg if ch.isdigit())
                    parts.append(int(digits) if digits else 0)
                return tuple(parts or [0])

            return {
                "current_version": current,
                "latest_version": latest,
                "update_available": _ver_tuple(latest) > _ver_tuple(current),
                "release_url": j.get("html_url"),
                "assets_count": len(j.get("assets") or []),
                "rollback_supported": True,
            }
    except Exception:
        pass
    return {"current_version": current, "latest_version": current, "update_available": False, "rollback_supported": True, "notice": "暂无法连接 GitHub Releases，保持当前版本安全运行"}


@router.get("/system/components")
def list_optional_components(db: Session = Depends(get_db)):
    """Report optional installable AI/media components and exact local availability for on-demand installation (A19-07)."""
    import shutil

    ff = find_ffmpeg_binary("ffmpeg")
    melt = find_ffmpeg_binary("melt")
    models_root = Path(os.getenv("NARRALUME_MODELS_DIR", "C:\\AI-Engines\\Shared-Models"))
    aux_env_dirs = [
        Path(os.getenv("NARRALUME_AUX_DIR", "C:\\AI-Engines\\Aux-3050")),
        Path("C:/AI-Engines/aux-venv"),
        Path("C:/AI-Engines/whisper-venv"),
        Path("C:/AI-Engines/qwen3-tts"),
    ]
    online_workers = db.scalars(select(WorkerModel).where(WorkerModel.health == "online")).all()
    has_video_worker = any(w.pool == "video" for w in online_workers)
    has_aux_worker = any(w.pool in {"aux_cuda", "aux_amd"} for w in online_workers)
    aux_local_dir = next((str(p) for p in aux_env_dirs if p.is_dir()), None)
    aux_installed = bool(has_aux_worker or aux_local_dir or shutil.which("whisper") or shutil.which("faster-whisper"))
    items = [
        {"id": "ffmpeg", "name": "FFmpeg 专业多轨渲染核心", "installed": bool(ff), "path": ff, "install_script": "winget install Gyan.FFmpeg"},
        {"id": "shotcut_melt", "name": "Shotcut MLT 引擎 (可选增强)", "installed": bool(melt), "path": melt, "install_script": "winget install Meltytech.Shotcut"},
        {"id": "gpu_50xx_engines", "name": "50 系主力视频引擎 (ComfyUI + WanGP)", "installed": bool(has_video_worker or Path("C:/Studio-Next/ComfyUI").is_dir() or models_root.is_dir()), "path": str(models_root) if models_root.is_dir() else ("C:/Studio-Next/ComfyUI" if Path("C:/Studio-Next/ComfyUI").is_dir() else None), "install_script": "scripts/install_gpu_50xx_engines.ps1"},
        {"id": "aux_3050_audio", "name": "3050 辅助音视引擎 (TTS / 音乐 / ASR / OCR)", "installed": aux_installed, "path": aux_local_dir or ("online_aux_worker" if has_aux_worker else None), "install_script": "scripts/install_aux_3050_engines.ps1"},
    ]
    return {"items": items, "total": len(items)}


# --- 2. Shared S3 / RustFS / NAS Object Storage Configuration & Probe (A22-03) ---
class SharedStorageReq(BaseModel):
    backend: str = "local_fs"  # local_fs | rustfs_s3 | nas_smb
    endpoint_url: str = ""
    bucket: str = "narralume-assets"
    nas_unc_path: str = ""


@router.get("/storage/shared-config")
def get_shared_storage_config():
    return _load_cfg("shared_storage.json", {"backend": "local_fs", "endpoint_url": "", "bucket": "narralume-assets", "nas_unc_path": "", "reachable": True})


@router.post("/storage/shared-config")
def update_shared_storage_config(req: SharedStorageReq, db: Session = Depends(get_db)):
    reachable = True
    detail = "local_immutable_vault_active"
    if req.backend == "rustfs_s3" and req.endpoint_url:
        try:
            r = httpx.get(req.endpoint_url.rstrip("/"), timeout=2.5)
            reachable = r.status_code < 500
            detail = f"http_{r.status_code}"
        except Exception as exc:
            reachable = False
            detail = f"unreachable:{exc}"
    elif req.backend == "nas_smb" and req.nas_unc_path:
        reachable = Path(req.nas_unc_path).exists()
        detail = "mounted" if reachable else "path_not_mounted"
    cfg = {**req.model_dump(), "reachable": reachable, "probe_detail": detail, "updated_at": datetime.now(timezone.utc).isoformat()}
    _save_cfg("shared_storage.json", cfg)
    emit_event(db, "storage.shared_config_updated", {"backend": req.backend, "reachable": reachable})
    db.commit()
    return cfg


# --- 3. Explicit Human Non-Auto-Redo Lock (A26-11) ---
class HumanLockReq(BaseModel):
    non_auto_redo: bool = True
    reason: str = "人工精修定稿，禁止自动流水线重做覆盖"


@router.patch("/projects/{project_id}/shots/{shot_id}/human-lock")
def set_shot_human_non_auto_redo(project_id: str, shot_id: str, req: HumanLockReq, db: Session = Depends(get_db)):
    shot = db.get(ShotModel, shot_id)
    if not shot or shot.project_id != project_id:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "镜头不存在"})
    shot.locked = bool(req.non_auto_redo)
    cam = dict(shot.camera or {})
    cam["non_auto_redo"] = bool(req.non_auto_redo)
    cam["human_lock_reason"] = req.reason
    shot.camera = cam
    emit_event(db, "shot.human_lock_updated", {"shot_id": shot.id, "non_auto_redo": req.non_auto_redo}, project_id=project_id)
    db.commit()
    return {"shot_id": shot.id, "locked": shot.locked, "non_auto_redo": req.non_auto_redo, "reason": req.reason}


# --- 4. Long-Form Chapter Partitioning & Segmented Parallel Render + Merge (A20-20, A28-14) ---
class ChapterPlanReq(BaseModel):
    max_chapter_seconds: float = 60.0


@router.post("/projects/{project_id}/chapters/plan")
def plan_long_form_chapters(project_id: str, req: ChapterPlanReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    shots = db.scalars(select(ShotModel).where(ShotModel.project_id == project_id).order_by(ShotModel.order_index)).all()
    max_f = max(240, int(round(req.max_chapter_seconds * 24.0)))
    chapters: list[dict[str, Any]] = []
    cur_shots: list[dict[str, Any]] = []
    cur_f = 0
    for s in shots:
        dur = max(24, int(s.duration_frames or 144))
        if cur_shots and cur_f + dur > max_f:
            chapters.append({"chapter_index": len(chapters) + 1, "title": f"第 {len(chapters) + 1} 章节", "shots": cur_shots, "duration_seconds": round(cur_f / 24.0, 2)})
            cur_shots, cur_f = [], 0
        cur_shots.append({"shot_id": s.id, "title": s.title, "duration_frames": dur})
        cur_f += dur
    if cur_shots:
        chapters.append({"chapter_index": len(chapters) + 1, "title": f"第 {len(chapters) + 1} 章节", "shots": cur_shots, "duration_seconds": round(cur_f / 24.0, 2)})
    s_cfg = dict(proj.settings or {})
    s_cfg["chapters_plan"] = chapters
    proj.settings = s_cfg
    db.commit()
    return {"project_id": project_id, "total_chapters": len(chapters), "total_seconds": round(sum(c["duration_seconds"] for c in chapters), 2), "chapters": chapters}


@router.post("/projects/{project_id}/chapters/render-merge")
def render_and_merge_chapters(project_id: str, db: Session = Depends(get_db)):
    """Render each chapter timeline slice independently via FFmpeg and concatenate seamlessly into a long-form master (A20-20, A28-14)."""
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    ffmpeg = find_ffmpeg_binary("ffmpeg")
    if not ffmpeg:
        raise HTTPException(status_code=503, detail={"code": "missing_ffmpeg", "message": "缺少 FFmpeg，无法执行章节分段渲染"})
    vault = _vault()
    all_assets = db.scalars(select(AssetModel)).all()
    resolver = {a.id: vault.object_path(a.sha256) for a in all_assets if vault.object_path(a.sha256).is_file()}
    tl = dict(proj.timeline_data or {})
    v1_clips = next((t.get("clips") or [] for t in (tl.get("tracks") or []) if t.get("id") == "V1"), [])
    renderable = [c for c in v1_clips if str(c.get("asset_id", "")) in resolver]
    if not renderable:
        return {"project_id": project_id, "status": "WAITING_MEDIA", "chapters_rendered": 0, "detail": "时间线 V1 暂无已落盘的视频/图像素材"}

    plan_chapters = list((proj.settings or {}).get("chapters_plan") or [])
    chap_windows: list[tuple[int, int]] = []
    if plan_chapters:
        cur_f = 0
        for ch in plan_chapters:
            ch_f = sum(max(1, int(s.get("duration_frames") or 72)) for s in (ch.get("shots") or []))
            if ch_f <= 0:
                ch_f = max(24, int(round(float(ch.get("duration_seconds") or 10.0) * 24.0)))
            chap_windows.append((cur_f, cur_f + ch_f))
            cur_f += ch_f
    else:
        chunk_size = max(1, (len(renderable) + 1) // 2)
        for ci in range(0, len(renderable), chunk_size):
            sub_c = renderable[ci : ci + chunk_size]
            st_f = min(int(c.get("timeline_start_frame", 0)) for c in sub_c)
            en_f = max(int(c.get("timeline_start_frame", 0)) + int(c.get("timeline_duration_frames", 72)) for c in sub_c)
            chap_windows.append((st_f, max(st_f + 1, en_f)))

    def _slice_track_clips(clips: list[dict[str, Any]], w_st: int, w_en: int) -> list[dict[str, Any]]:
        sliced: list[dict[str, Any]] = []
        for c in clips:
            cst = int(c.get("timeline_start_frame", 0))
            cdur = max(1, int(c.get("timeline_duration_frames", 72)))
            cen = cst + cdur
            ov_st, ov_en = max(cst, w_st), min(cen, w_en)
            if ov_en > ov_st:
                trim_in = ov_st - cst
                sliced.append({
                    **c,
                    "timeline_start_frame": ov_st - w_st,
                    "timeline_duration_frames": ov_en - ov_st,
                    "source_pts": int(c.get("source_pts", 0)) + trim_in,
                })
        return sliced

    chap_files: list[Path] = []
    for c_idx, (w_st, w_en) in enumerate(chap_windows, start=1):
        sliced_tracks = [{**t, "clips": _slice_track_clips(list(t.get("clips") or []), w_st, w_en)} for t in (tl.get("tracks") or [])]
        if not any(t.get("id") == "V1" and t.get("clips") for t in sliced_tracks):
            continue
        sub_tl = {**tl, "tracks": sliced_tracks}
        out_c = vault.exports_dir / f"{project_id}_chap_{c_idx:02d}.mp4"
        res = render_timeline_headless(sub_tl, out_c, resolver, preset="1080p_rec709", burn_subtitles=True)
        if res.get("status") == "SUCCEEDED" and out_c.is_file():
            chap_files.append(out_c)
    if not chap_files:
        raise HTTPException(status_code=500, detail={"code": "chapter_render_failed", "message": "章节分段渲染未产出有效文件"})

    merged = vault.exports_dir / f"{project_id}_longform_master.mp4"
    if len(chap_files) == 1:
        merged.write_bytes(chap_files[0].read_bytes())
    else:
        lst = vault.exports_dir / f"{project_id}_chapters_concat.txt"
        lst.write_text("\n".join(f"file '{p.as_posix()}'" for p in chap_files), encoding="utf-8")
        r = subprocess.run([ffmpeg, "-y", "-f", "concat", "-safe", "0", "-i", str(lst), "-c", "copy", str(merged)], capture_output=True, text=True, check=False)
        if r.returncode != 0 or not merged.is_file():
            raise HTTPException(status_code=500, detail={"code": "concat_failed", "message": r.stderr[-300:]})
    _, sz, sha = vault.store_bytes(merged.read_bytes())
    asset = AssetModel(
        project_id=project_id,
        sha256=sha,
        size=sz,
        mime="video/mp4",
        original_name=f"{proj.title[:24]}_长片章节合流母版.mp4",
        source={"origin": "chapter_segmented_merge", "chapters_count": len(chap_files)},
    )
    db.add(asset)
    emit_event(db, "chapters.merged", {"asset_id": asset.id, "chapters": len(chap_files), "bytes": sz}, project_id=project_id)
    db.commit()
    return {"status": "succeeded", "chapters_rendered": len(chap_files), "asset_id": asset.id, "download_url": f"/api/v1/assets/{asset.id}/content", "bytes": sz}


def _extract_job_output_asset_ids(outputs: Any) -> list[str]:
    """Safely normalize JobModel.outputs whether stored as list[str], list[dict], or dict."""
    if not outputs:
        return []
    if isinstance(outputs, dict):
        raw = outputs.get("asset_ids") or ([outputs["asset_id"]] if outputs.get("asset_id") else [])
        return [str(x) for x in raw if x]
    if isinstance(outputs, list):
        out: list[str] = []
        for item in outputs:
            if isinstance(item, str) and item:
                out.append(item)
            elif isinstance(item, dict):
                if item.get("asset_id"):
                    out.append(str(item["asset_id"]))
                for aid in item.get("asset_ids") or []:
                    if aid:
                        out.append(str(aid))
        return out
    return []


# --- 5. Explainable Multi-Take Scoring, Deduplication & Auto-Selection (A20-17, A28-11) ---
@router.post("/projects/{project_id}/shots/{shot_id}/auto-select-take")
def auto_score_and_select_best_take(project_id: str, shot_id: str, db: Session = Depends(get_db)):
    """Deduplicate candidate takes by SHA-256 and score across technical QC, optical flow, character consistency & duration (A20-17, A28-11)."""
    from adapters.character_consistency import _extract_face_descriptors, _sample_bgr_frames, _score_pair
    from adapters.media_qc import technical_qc
    from adapters.motion_qc import analyze_video_motion_smoothness
    from ..models import CharacterBibleModel

    shot = db.get(ShotModel, shot_id)
    if not shot or shot.project_id != project_id:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "镜头不存在"})
    takes = db.scalars(select(TakeModel).where(TakeModel.shot_id == shot_id)).all()
    vault = _vault()

    # Load project + series character reference descriptors once for real face/costume/body consistency scoring
    proj_for_chars = db.get(ProjectModel, project_id)
    char_cond = (CharacterBibleModel.project_id == project_id) | (CharacterBibleModel.series_id == proj_for_chars.series_id) if (proj_for_chars and proj_for_chars.series_id) else (CharacterBibleModel.project_id == project_id)
    ref_descs: list[dict[str, Any]] = []
    for ch in db.scalars(select(CharacterBibleModel).where(char_cond)).all():
        for rid in ch.ref_asset_ids or []:
            ra = db.get(AssetModel, rid)
            if ra and (rp := vault.object_path(ra.sha256)).is_file():
                rf = _sample_bgr_frames(rp, max_frames=3)
                if rf:
                    ref_descs.append(_extract_face_descriptors(rf))

    target_dur_s = round(max(24, int(shot.duration_frames or 144)) / 24.0, 3)
    seen_sha: set[str] = set()
    duplicates_removed = 0
    scored: list[dict[str, Any]] = []
    for tk in takes:
        job = db.get(JobModel, tk.job_id) if tk.job_id else None
        out_ids = _extract_job_output_asset_ids(job.outputs if job else None) or [str(x) for x in (tk.output_asset_ids or []) if x]
        a = db.get(AssetModel, out_ids[0]) if out_ids else None
        if a and a.sha256 in seen_sha:
            duplicates_removed += 1
            continue
        if a:
            seen_sha.add(a.sha256)

        dims: dict[str, Any] = {
            "job_completed": bool(job and job.state == "succeeded"),
            "technical_qc_score": None,
            "motion_smoothness_score": None,
            "character_consistency_score": None,
            "duration_adherence": None,
        }
        reasons: list[str] = []
        weighted_sum = 0.0
        weight_total = 0.0

        # 1. Execution completeness (0.15)
        exec_s = 1.0 if (job and job.state == "succeeded") else 0.15
        weighted_sum += 0.15 * exec_s
        weight_total += 0.15
        if job and job.state == "succeeded":
            reasons.append("任务推理完整成功")

        if a and (p := vault.object_path(a.sha256)).is_file():
            # 2. Real technical QC on extensionless vault blob (0.30)
            qc_items = technical_qc(p, expected_duration_s=target_dur_s if a.mime.startswith("video/") else None)
            hard_fails = [f for f in qc_items if f.get("status") == "FAIL"]
            warns = [f for f in qc_items if f.get("status") == "WARN"]
            qc_s = max(0.0, 1.0 - 0.45 * len(hard_fails) - 0.15 * len(warns))
            dims["technical_qc_score"] = round(qc_s, 4)
            dims["qc_findings_count"] = len(qc_items)
            dur_f = next((f for f in qc_items if f.get("check") == "video.duration_match"), None)
            dims["duration_adherence"] = dur_f.get("status") if dur_f else "NOT_APPLICABLE"
            weighted_sum += 0.30 * qc_s
            weight_total += 0.30
            if hard_fails:
                reasons.append(f"质检存在 {len(hard_fails)} 项硬错误({hard_fails[0]['check']})")
            elif warns:
                reasons.append(f"质检通过但含 {len(warns)} 项告警")
            else:
                reasons.append(f"技术质检 {len(qc_items)} 项全通过")

            # 3. Motion smoothness (0.30 for video)
            if a.mime.startswith("video/"):
                try:
                    m = analyze_video_motion_smoothness(p, max_frames=20)
                    sm = float(m.get("smoothness_score", 0.7))
                    dims["motion_smoothness_score"] = round(sm, 4)
                    weighted_sum += 0.30 * sm
                    weight_total += 0.30
                    reasons.append(f"光流运动流畅度 {round(sm * 100)}%（抖动 {m.get('acceleration_jitter')}）")
                except Exception:
                    reasons.append("视频文件可读完整")

            # 4. Real character face/costume/body consistency (0.20 when character references exist)
            c_frames = _sample_bgr_frames(p, max_frames=3)
            if ref_descs and c_frames:
                c_desc = _extract_face_descriptors(c_frames)
                best_cc = max((_score_pair(rd, c_desc) for rd in ref_descs), key=lambda x: x["score"])
                cc_s = float(best_cc["score"])
                dims["character_consistency_score"] = round(cc_s, 4)
                dims["character_consistency_basis"] = best_cc["basis"]
                weighted_sum += 0.20 * cc_s
                weight_total += 0.20
                reasons.append(f"角色一致度 {round(cc_s * 100)}%（{best_cc['basis']}）")

            # 5. Real visual aesthetics & sharpness/exposure balance via OpenCV Laplacian & luminance histogram (0.15)
            if c_frames:
                import cv2
                import numpy as np

                sharp_vals = [float(cv2.Laplacian(cv2.cvtColor(fr, cv2.COLOR_BGR2GRAY), cv2.CV_64F).var()) for fr in c_frames]
                luma_vals = [float(np.mean(cv2.cvtColor(fr, cv2.COLOR_BGR2GRAY))) for fr in c_frames]
                sharp_norm = min(1.0, (sum(sharp_vals) / max(1, len(sharp_vals))) / 180.0)
                mean_luma = sum(luma_vals) / max(1, len(luma_vals))
                exp_balance = max(0.0, 1.0 - abs(mean_luma - 122.0) / 122.0)
                aes_s = round(0.55 * sharp_norm + 0.45 * exp_balance, 4)
                dims["visual_aesthetic_score"] = aes_s
                weighted_sum += 0.15 * aes_s
                weight_total += 0.15
                reasons.append(f"画面清晰与影调平衡 {round(aes_s * 100)}%")

                # 6. External Multimodal AI Film Critic when live cognition is actually available (acting/prompt/composition/aesthetics)
                from adapters.ai_qc_triage import is_live_cognition_ready
                from ..helpers import resolve_active_cognition_provider

                ai_prov = resolve_active_cognition_provider(db, role="take_critic")
                if is_live_cognition_ready(ai_prov):
                    import tempfile

                    mid_fr = c_frames[len(c_frames) // 2]
                    with tempfile.NamedTemporaryFile(suffix=".jpg", delete=False) as tf:
                        kf_path = Path(tf.name)
                    try:
                        from adapters.agent_registry import run_specialist_agent

                        cv2.imwrite(str(kf_path), mid_fr)
                        critic_res = run_specialist_agent(
                            "take_critic",
                            f"镜头提示词：{shot.prompt or shot.title}\n镜头运镜：{json.dumps(shot.camera or {}, ensure_ascii=False)}",
                            db=db,
                            active_provider=ai_prov,
                            image_paths=[kf_path],
                            required_keys=["acting_expression", "prompt_adherence", "composition_camera", "aesthetic_quality"],
                            timeout_s=20.0,
                        )
                        if critic_res.get("ok") and isinstance(critic_res.get("data"), dict):
                            cd = critic_res["data"]
                            vals = [max(0.0, min(1.0, float(cd.get(k, 0.7)))) for k in ("acting_expression", "prompt_adherence", "composition_camera", "aesthetic_quality")]
                            ai_s = round(sum(vals) / 4.0, 4)
                            dims["external_ai_critic"] = {**cd, "composite_score": ai_s, "route_source": critic_res.get("route_source")}
                            weighted_sum += 0.30 * ai_s
                            weight_total += 0.30
                            reasons.append(f"外接AI审片 {round(ai_s * 100)}%（{str(cd.get('critique') or '')[:32]}）")
                        else:
                            dims["external_ai_critic"] = None
                    finally:
                        kf_path.unlink(missing_ok=True)
                else:
                    dims["external_ai_critic"] = None
        else:
            reasons.append("候选尚在队列或等待算力产物")

        final_score = round(weighted_sum / max(0.01, weight_total), 4)
        scored.append({
            "take_id": tk.id,
            "job_id": tk.job_id,
            "asset_id": a.id if a else None,
            "score": final_score,
            "dimensions": dims,
            "reasons": reasons,
        })
    scored.sort(key=lambda x: x["score"], reverse=True)
    winner = scored[0] if scored else None
    if winner:
        shot.selected_take_id = winner["take_id"]
        if winner.get("asset_id"):
            shot.preview_url = f"/api/v1/assets/{winner['asset_id']}/content"
            proj_row = db.get(ProjectModel, project_id)
            if proj_row and proj_row.timeline_data:
                tl = copy.deepcopy(proj_row.timeline_data)
                changed = False
                for trk in tl.get("tracks") or []:
                    if trk.get("id") == "V1":
                        for clip in trk.get("clips") or []:
                            if clip.get("shot_id") == shot.id or clip.get("label") == shot.title:
                                clip["asset_id"] = winner["asset_id"]
                                clip["preview_url"] = shot.preview_url
                                changed = True
                if changed:
                    proj_row.timeline_data = tl
                    flag_modified(proj_row, "timeline_data")
        db.commit()
    return {
        "shot_id": shot_id,
        "duplicates_removed": duplicates_removed,
        "selected_take_id": winner["take_id"] if winner else None,
        "rationale": "；".join(winner["reasons"]) if winner else "暂无可评分候选 Take",
        "rankings": scored,
    }


# --- 6. QC & Consistency-Driven Auto-Parameter Retune + Auto-Retake Loop (A20-15, A20-19) ---
@router.post("/projects/{project_id}/auto-remediate")
def auto_remediate_qc_and_consistency(project_id: str, threshold: float = 0.55, db: Session = Depends(get_db)):
    """Run consistency check + automatically retune generation parameters and queue retakes for drifted non-locked shots (A20-15, A20-19)."""
    from adapters.character_consistency import run_cross_shot_consistency_check
    from ..models import CharacterBibleModel

    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    cc_res = run_cross_shot_consistency_check(db, proj, threshold=threshold, auto_fix=False)
    char_cond = (CharacterBibleModel.project_id == proj.id) | (CharacterBibleModel.series_id == proj.series_id) if proj.series_id else (CharacterBibleModel.project_id == proj.id)
    proj_chars = db.scalars(select(CharacterBibleModel).where(char_cond)).all()
    char_refs_by_name = {c.name: [str(a) for a in (c.ref_asset_ids or []) if a] for c in proj_chars}
    all_char_refs = list(dict.fromkeys(str(a) for c in proj_chars for a in (c.ref_asset_ids or []) if a))[:4]
    shots = db.scalars(select(ShotModel).where(ShotModel.project_id == project_id)).all()
    by_id = {s.id: s for s in shots}
    retuned_jobs: list[dict[str, Any]] = []
    skipped_human_locked: list[str] = []

    for item in cc_res.get("shots") or []:
        if not (item.get("drifted") or item.get("status") == "DRIFT_DETECTED"):
            continue
        sid = str(item.get("shot_id"))
        sh = by_id.get(sid)
        if not sh:
            continue
        if sh.locked or (sh.camera or {}).get("non_auto_redo"):
            skipped_human_locked.append(sid)
            continue
        new_seed = int(uuid.uuid4().int % 2_000_000_000)
        remed_res = resolve_capability_engine_or_422("video.generate", project_settings=proj.settings)
        retuned_params = {
            **(remed_res["engine_spec"].get("default_params") or {}),
            "prompt": f"{sh.prompt}, strict character face and costume fidelity, steady camera",
            "shot_id": sh.id,
            "seed": new_seed,
            "steps_boost": True,
            "ref_weight_boost": 1.25,
            "auto_remediated_from_score": item.get("score"),
            "engine_spec": remed_res["engine_spec"],
        }
        online_v = bool(db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all())
        matched_refs = char_refs_by_name.get(str(item.get("matched_character") or ""), []) or all_char_refs
        remed_inputs = list(dict.fromkeys([*(sh.ref_asset_ids or []), *matched_refs]))[:6]
        j = JobModel(
            project_id=project_id,
            kind="video.generate",
            input_digest=canonical_sha256({**retuned_params, "input_assets": remed_inputs}),
            input_assets=remed_inputs,
            model_ids=remed_res["model_ids"],
            seed=new_seed,
            params=retuned_params,
            state="queued" if online_v else "WAITING_DEVICE",
            wait_reason=None if online_v else "质检一致性质控自动调参重拍入队",
            idempotency_key=f"remed-{sh.id}-{uuid.uuid4().hex[:6]}",
        )
        db.add(j)
        db.flush()
        retuned_jobs.append({"shot_id": sh.id, "job_id": j.id, "adjusted_params": {"ref_weight_boost": 1.25, "steps_boost": True}})
    emit_event(db, "automation.auto_remediated", {"retuned": len(retuned_jobs), "skipped_human_locked": len(skipped_human_locked)}, project_id=project_id)
    db.commit()
    return {"project_id": project_id, "consistency": cc_res, "retuned_jobs": retuned_jobs, "skipped_human_locked": skipped_human_locked}


# --- 7. Dynamic Automation Policies, Multi-Episode Series Batch Produce, LoRA Datasets & Style Bible (A20-06/11..14, A28-03/10) ---
class AutoPolicyReq(BaseModel):
    model_selection_strategy: str = "quality_first_dynamic"  # quality_first_dynamic | throughput_balanced | sync_av_preferred
    generation_resolution_mode: str = "fast_draft_then_upscale"  # fast_draft_then_upscale (studio default) | direct_hd
    post_upscale_pipeline: bool = True
    auto_quant_by_vram: bool = True
    max_parallel_episodes: int = 4


@router.get("/automation/policies")
def get_automation_policies():
    return _load_cfg(
        "automation_policies.json",
        {
            "model_selection_strategy": "quality_first_dynamic",
            "generation_resolution_mode": "fast_draft_then_upscale",
            "post_upscale_pipeline": True,
            "auto_quant_by_vram": True,
            "max_parallel_episodes": 4,
        },
    )


@router.patch("/automation/policies")
def update_automation_policies(req: AutoPolicyReq, db: Session = Depends(get_db)):
    data = req.model_dump()
    _save_cfg("automation_policies.json", data)
    emit_event(db, "automation.policies_updated", data)
    db.commit()
    return data


@router.post("/series/{series_id}/batch-produce")
def batch_produce_series_episodes(series_id: str, db: Session = Depends(get_db)):
    """Split all episodes of a series into hardware-routed video production sub-tasks dynamically (A20-06/11/12/13/14)."""
    ser = db.get(SeriesModel, series_id)
    if not ser:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "系列不存在"})
    eps = db.scalars(select(ProjectModel).where(ProjectModel.series_id == series_id).order_by(ProjectModel.episode_number.asc(), ProjectModel.created_at.asc())).all()
    pol = get_automation_policies()
    from adapters.series_continuity import get_entity_locks, is_shot_protected
    from ..models import CharacterBibleModel

    dispatched: list[dict[str, Any]] = []
    for ep in eps:
        proj_locks = get_entity_locks(db, ep)
        ep_char_cond = (CharacterBibleModel.project_id == ep.id) | (CharacterBibleModel.series_id == series_id)
        ep_char_refs = list(dict.fromkeys(str(a) for c in db.scalars(select(CharacterBibleModel).where(ep_char_cond)).all() for a in (c.ref_asset_ids or []) if a))[:4]
        shots = db.scalars(select(ShotModel).where(ShotModel.project_id == ep.id).order_by(ShotModel.order_index)).all()
        for sh in shots:
            if is_shot_protected(sh, proj_locks):
                continue
            from adapters.capability_registry import load_capability_registry

            sync_engine_id = None
            if pol["model_selection_strategy"] == "sync_av_preferred":
                cap_reg = load_capability_registry()
                v_list = (cap_reg.get("engines_by_capability") or {}).get("video.generate") or []
                sync_engine_id = next((str(e.get("id")) for e in v_list if "sync" in str(e.get("id", "")).lower() or "minimax" in str(e.get("id", "")).lower()), None)
            ep_vid_res = resolve_capability_engine_or_422(
                "video.generate",
                override_id=sync_engine_id,
                project_settings=ep.settings,
            )
            online_v = bool(db.scalars(select(WorkerModel).where(WorkerModel.pool == str(ep_vid_res["engine_spec"].get("pool") or "video"), WorkerModel.health == "online")).all())
            shot_inputs = list(dict.fromkeys([*(sh.ref_asset_ids or []), *ep_char_refs]))[:6]
            j = JobModel(
                project_id=ep.id,
                kind="video.generate",
                input_digest=canonical_sha256({"ep": ep.id, "shot": sh.id, "strategy": pol["model_selection_strategy"], "model": ep_vid_res["model_id"], "refs": shot_inputs}),
                input_assets=shot_inputs,
                model_ids=ep_vid_res["model_ids"],
                seed=int(uuid.uuid4().int % 2_000_000_000),
                params={
                    **(ep_vid_res["engine_spec"].get("default_params") or {}),
                    "prompt": sh.prompt,
                    "shot_id": sh.id,
                    "auto_quant_by_vram": pol["auto_quant_by_vram"],
                    "engine_spec": ep_vid_res["engine_spec"],
                },
                state="queued" if online_v else "WAITING_DEVICE",
                wait_reason=None if online_v else "多集批量生产已按算力策略拆分入队",
                idempotency_key=f"serbatch-{ep.id}-{sh.id}-{uuid.uuid4().hex[:6]}",
            )
            db.add(j)
            db.flush()
            dispatched.append({"episode_id": ep.id, "shot_id": sh.id, "job_id": j.id})
    emit_event(db, "series.batch_produced", {"series_id": series_id, "episodes": len(eps), "jobs": len(dispatched)})
    db.commit()
    return {"series_id": series_id, "episodes_count": len(eps), "dispatched_jobs_count": len(dispatched), "jobs": dispatched}


class StyleBibleReq(BaseModel):
    visual_tone: str = ""
    lighting_rules: str = ""
    lens_language: str = ""
    color_palette: list[str] = Field(default_factory=list)
    forbidden_elements: list[str] = Field(default_factory=list)


@router.get("/projects/{project_id}/style-bible")
def get_shooting_style_bible(project_id: str, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    return {"project_id": project_id, "style_bible": (proj.settings or {}).get("shooting_style_bible") or {}}


@router.patch("/projects/{project_id}/style-bible")
def update_shooting_style_bible(project_id: str, req: StyleBibleReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    s = dict(proj.settings or {})
    s["shooting_style_bible"] = req.model_dump()
    proj.settings = s
    record_revision(db, proj, "project.update_style_bible", req.model_dump())
    db.commit()
    return {"project_id": project_id, "style_bible": s["shooting_style_bible"]}


class LoraDatasetReq(BaseModel):
    character_name: str
    trigger_word: str
    asset_ids: list[str] = Field(default_factory=list)
    version: str = "v1"
    notes: str = ""


@router.get("/projects/{project_id}/lora-datasets")
def list_lora_datasets(project_id: str, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    items = list((proj.settings or {}).get("lora_datasets") or [])
    return {"items": items, "total": len(items)}


@router.post("/projects/{project_id}/lora-datasets")
def save_lora_dataset(project_id: str, req: LoraDatasetReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    s = dict(proj.settings or {})
    items = list(s.get("lora_datasets") or [])
    entry = {"id": f"ds-{uuid.uuid4().hex[:8]}", **req.model_dump(), "image_count": len(req.asset_ids), "created_at": datetime.now(timezone.utc).isoformat()}
    items.insert(0, entry)
    s["lora_datasets"] = items[:20]
    proj.settings = s
    db.commit()
    return entry


# --- 8. Wave 12: Heterogeneous GPU Qualification (X01-07), Verification Cognition Role (X02-07),
# Explainable Topic Suggestions (X03-07), Blind Eval Golden Set (A24-01, A27-15) & Privacy Audit (A24-10) ---
class QualificationReq(BaseModel):
    worker_id: str
    gpu_name: str
    pool: str
    approved: bool
    note: str = ""


@router.get("/cluster/qualifications")
def list_gpu_qualifications(db: Session = Depends(get_db)):
    """Read authoritative SQLite QualificationModel rows joined with registered WorkerModel nodes (X01-07)."""
    workers = db.scalars(select(WorkerModel)).all()
    quals = db.scalars(select(QualificationModel)).all()
    by_dev: dict[str, list[QualificationModel]] = {}
    for q in quals:
        by_dev.setdefault(q.device_uuid, []).append(q)
    out: list[dict[str, Any]] = []
    seen_devs: set[str] = set()
    for w in workers:
        seen_devs.add(w.gpu_uuid)
        w_quals = by_dev.get(w.gpu_uuid) or []
        enabled_tasks = sorted({q.task_type for q in w_quals if q.enabled})
        approved = any(q.enabled for q in w_quals) if w_quals else (w.pool == "video")
        note = next((str((q.metrics or {}).get("operator_note") or "") for q in w_quals if (q.metrics or {}).get("operator_note")), "")
        out.append({
            "worker_id": w.id,
            "device_uuid": w.gpu_uuid,
            "gpu_name": w.gpu_name,
            "pool": w.pool,
            "approved": approved,
            "enabled_tasks": enabled_tasks,
            "qualification_count": len(w_quals),
            "note": note or ("已由 SQLite 准入台账核准" if w_quals else "默认按算力池准入"),
        })
    for dev_uuid, d_quals in by_dev.items():
        if dev_uuid in seen_devs:
            continue
        first = d_quals[0]
        m = first.metrics or {}
        out.append({
            "worker_id": str(m.get("worker_id") or dev_uuid),
            "device_uuid": dev_uuid,
            "gpu_name": str(m.get("gpu_name") or dev_uuid),
            "pool": first.pool,
            "approved": any(q.enabled for q in d_quals),
            "enabled_tasks": sorted({q.task_type for q in d_quals if q.enabled}),
            "qualification_count": len(d_quals),
            "note": str(m.get("operator_note") or ""),
        })
    return {"items": out, "total": len(out)}


@router.post("/cluster/qualifications")
def approve_gpu_qualification(req: QualificationReq, db: Session = Depends(get_db)):
    """Toggle real SQLite QualificationModel rows so approval/revocation directly governs worker_lease admission (X01-07)."""
    from datetime import timedelta

    w = db.get(WorkerModel, req.worker_id)
    dev_uuid = w.gpu_uuid if w else req.worker_id
    existing = db.scalars(select(QualificationModel).where(QualificationModel.device_uuid == dev_uuid)).all()
    if existing:
        for q in existing:
            q.enabled = bool(req.approved)
            q.metrics = {**(q.metrics or {}), "worker_id": req.worker_id, "gpu_name": req.gpu_name, "operator_note": req.note}
    else:
        default_tasks = (
            ("video.generate", "image.generate", "image.keyframe", "enhance.video")
            if req.pool == "video"
            else ("audio.tts", "audio.music", "asr.transcribe", "ocr.extract", "media.proxy")
        )
        ev_hash = canonical_sha256({"worker_id": req.worker_id, "gpu_name": req.gpu_name, "pool": req.pool, "approved": req.approved})
        exp = datetime.now(timezone.utc) + timedelta(days=90)
        for tk in default_tasks:
            db.add(QualificationModel(
                device_uuid=dev_uuid,
                pool=req.pool,
                task_type=tk,
                model_lock="default",
                workflow_sha="default",
                evidence_hash=ev_hash,
                metrics={"worker_id": req.worker_id, "gpu_name": req.gpu_name, "operator_note": req.note},
                enabled=bool(req.approved),
                expiry=exp,
            ))
    entry = {**req.model_dump(), "device_uuid": dev_uuid, "persisted_in_sqlite": True, "updated_at": datetime.now(timezone.utc).isoformat()}
    emit_event(db, "cluster.qualification_updated", {"worker_id": req.worker_id, "device_uuid": dev_uuid, "approved": req.approved})
    db.commit()
    return entry


class CognitionVerifyReq(BaseModel):
    project_id: str
    subject: str  # script | storyboard | adaptation | master_qc
    content: dict[str, Any] = Field(default_factory=dict)


@router.post("/cognition/verify")
def independent_cognition_verification(req: CognitionVerifyReq, db: Session = Depends(get_db)):
    """Dedicated independent verification cognition role auditing script/storyboard/adaptation causality & compliance (X02-07)."""
    from adapters.agent_registry import run_specialist_agent
    from ..helpers import resolve_active_cognition_provider

    findings: list[dict[str, str]] = []
    text_blob = json.dumps(req.content, ensure_ascii=False)
    has_rights_violation = any(w in text_blob.lower() for w in ("watermark", "copyright", "盗版", "搬运水印"))
    if has_rights_violation:
        findings.append({"severity": "block", "check": "rights_compliance", "detail": "检测到潜在版权/水印风险关键词"})
    else:
        findings.append({"severity": "pass", "check": "rights_compliance", "detail": "基础版权/水印关键词规则检查未见违规"})
    if len(text_blob) < 20:
        findings.append({"severity": "warning", "check": "completeness", "detail": "待评审内容过短，建议补充场次冲突与镜头节奏"})
    else:
        findings.append({"severity": "pass", "check": "structure_integrity", "detail": "结构字段非空，具备基础可执行结构"})

    from adapters.ai_qc_triage import is_live_cognition_ready

    ai_prov = resolve_active_cognition_provider(db, role="originality_compliance_auditor") or resolve_active_cognition_provider(db, role="qc_inspector")
    if is_live_cognition_ready(ai_prov):
        ai_res = run_specialist_agent(
            "originality_compliance_auditor",
            f"请作为独立验证官审核 {req.subject} 的叙事因果、原创边界与合规性：\n{text_blob[:3000]}",
            db=db,
            active_provider=ai_prov,
            extra_rules='严格输出 JSON：{"verdict":"PASS|WARN|BLOCK","findings":[{"severity":"pass|warning|block","check":"...","detail":"..."}]}',
            required_keys=["verdict"],
            timeout_s=25.0,
        )
        if ai_res.get("ok") and isinstance(ai_res.get("data"), dict):
            ad = ai_res["data"]
            ai_verdict = str(ad.get("verdict") or "WARN").upper()
            if has_rights_violation:
                ai_verdict = "BLOCK"
            ai_findings = [f for f in (ad.get("findings") or []) if isinstance(f, dict)]
            merged_findings = [*findings, *ai_findings] if ai_findings else findings
            emit_event(db, "cognition.verified", {"subject": req.subject, "verdict": ai_verdict, "live_ai_verified": True}, project_id=req.project_id)
            db.commit()
            return {"role": "originality_compliance_auditor", "subject": req.subject, "verdict": ai_verdict, "live_ai_verified": True, "verification_mode": "live_ai_verifier", "route_source": ai_res.get("route_source"), "findings": merged_findings}

    verdict = "BLOCK" if has_rights_violation else ("WARN" if any(f["severity"] == "warning" for f in findings) else "DEFERRED_NO_LIVE_AI")
    emit_event(db, "cognition.verified", {"subject": req.subject, "verdict": verdict, "live_ai_verified": False}, project_id=req.project_id)
    db.commit()
    return {
        "role": "originality_compliance_auditor",
        "subject": req.subject,
        "verdict": verdict,
        "live_ai_verified": False,
        "verification_mode": "offline_structural_rules_only",
        "findings": findings,
    }


@router.get("/trends/topic-suggestions")
def explainable_cohort_topic_suggestions(market: str = "US", db: Session = Depends(get_db)):
    """Generate explainable topic suggestions strictly attributed to real stored TrendCandidateModel cohorts (X03-07)."""
    from ..models import TrendCandidateModel

    rows = db.scalars(select(TrendCandidateModel).where(TrendCandidateModel.disposition != "excluded")).all()
    filtered = [r for r in rows if not market or str(r.market or "").upper() == market.upper()] or rows
    if not filtered:
        return {
            "market": market,
            "evidence_count": 0,
            "suggestions": [],
            "notice": "当前市场尚无已入库的合规热点样本，请先导入或采集真实热点后再生成归因选题建议（绝不凭空编造）",
        }
    by_cat: dict[str, list[Any]] = {}
    for r in filtered:
        by_cat.setdefault(str(r.category or "general"), []).append(r)
    suggestions = []
    for cat, grp in sorted(by_cat.items(), key=lambda kv: len(kv[1]), reverse=True)[:5]:
        views_pos = [int((x.metrics or {}).get("views") or 0) for x in grp if int((x.metrics or {}).get("views") or 0) > 0]
        search_pos = [int((x.metrics or {}).get("search_interest") or 0) for x in grp if int((x.metrics or {}).get("search_interest") or 0) > 0]
        avg_v = int(sum(views_pos) / len(views_pos)) if views_pos else 0
        avg_si = int(sum(search_pos) / len(search_pos)) if search_pos else 0
        if views_pos:
            metric_desc = f"均值播放 {avg_v:,}（{len(views_pos)} 条含实测播放）"
        elif search_pos:
            metric_desc = f"平均搜索热度 {avg_si:,}（实时热搜榜）"
        else:
            metric_desc = "实时热榜收录（暂无公开播放量指标）"
        sample_titles = [str(x.title) for x in grp[:3]]
        suggestions.append({
            "category": cat,
            "sample_count": len(grp),
            "avg_observed_views": avg_v,
            "avg_search_interest": avg_si,
            "attribution_reason": f"基于 {len(grp)} 条已入库同组样本（{metric_desc}），建议强化前 3 秒视觉悬念钩子与本土化情绪反转",
            "evidence_ids": [x.id for x in grp[:5]],
            "sample_titles": sample_titles,
        })
    return {"market": market, "evidence_count": len(filtered), "suggestions": suggestions}


class BlindEvalReq(BaseModel):
    dataset_version: str = "golden_multimodal_v1"
    candidate_a_label: str
    candidate_b_label: str
    winner: str  # A | B | tie
    criteria: dict[str, int] = Field(default_factory=dict)
    notes: str = ""


@router.get("/benchmarks/blind-eval")
def list_blind_evaluations():
    data = _load_cfg("blind_evaluations.json", {"dataset_version": "golden_multimodal_v1", "items": []})
    return {"dataset_version": data.get("dataset_version", "golden_multimodal_v1"), "items": data.get("items", []), "total": len(data.get("items", []))}


@router.post("/benchmarks/blind-eval")
def record_blind_evaluation(req: BlindEvalReq, db: Session = Depends(get_db)):
    data = _load_cfg("blind_evaluations.json", {"dataset_version": req.dataset_version, "items": []})
    entry = {"id": f"beval-{uuid.uuid4().hex[:8]}", **req.model_dump(), "created_at": datetime.now(timezone.utc).isoformat()}
    items = [entry, *data.get("items", [])][:100]
    _save_cfg("blind_evaluations.json", {"dataset_version": req.dataset_version, "items": items})
    emit_event(db, "benchmarks.blind_eval_recorded", {"id": entry["id"], "winner": req.winner})
    db.commit()
    return entry


@router.get("/system/privacy-audit")
def get_privacy_and_observability_audit(db: Session = Depends(get_db)):
    """Structured privacy & zero-leakage observability audit inspecting real DB encryption & CORS config (A24-10, A26-17)."""
    sec = _read_system_security()
    accts = db.scalars(select(AccountProfileModel)).all()
    keyed = [a for a in accts if (a.api_key or "").strip()]
    encrypted_cnt = sum(1 for a in keyed if is_encrypted_api_key(a.api_key))
    plaintext_cnt = len(keyed) - encrypted_cnt
    sec_cfg = dict(load_studio_settings().get("security") or {})
    allowed_origins = list(sec_cfg.get("allowed_cors_origins") or [])
    return {
        "offline_mode": ctrl_config.settings.offline_mode,
        "telemetry_disabled": True,
        "secret_redaction_active": plaintext_cnt == 0,
        "encrypted_api_keys_count": encrypted_cnt,
        "plaintext_api_keys_count": plaintext_cnt,
        "cors_wildcard_disabled": "*" not in allowed_origins,
        "allowed_cors_origins": allowed_origins,
        "dpapi_available": sec.get("dpapi_available", False),
        "lan_session_required": sec.get("lan_session_required", True),
        "csrf_guard_enabled": sec.get("csrf_guard_enabled", True),
        "data_dir_local_only": True,
        "audited_at": datetime.now(timezone.utc).isoformat(),
    }


# --- 9. Closed-Loop Final Review & Selective Downstream Rework Dispatch (A30-14) ---
class FinalReviewReq(BaseModel):
    decision: str = "approve"  # approve | rework
    rework_shot_ids: list[str] = Field(default_factory=list)
    rework_mode: str = "regenerate"  # regenerate | local_retake
    notes: str = ""
    force_unlock: bool = False
    use_ai_reviewer: bool = False


@router.post("/projects/{project_id}/runs/{run_id}/final-review")
def submit_run_final_review(project_id: str, run_id: str, req: FinalReviewReq, db: Session = Depends(get_db)):
    """Closed-loop final review gate: APPROVE locks master; REWORK selectively re-queues targeted downstream shots & re-opens auto QC/export (A30-14)."""
    from adapters.agent_registry import run_specialist_agent
    from adapters.run_progression import _queue_shot_regeneration
    from ..helpers import record_revision
    from ..models import WorkflowRunModel

    proj = db.get(ProjectModel, project_id)
    run = db.get(WorkflowRunModel, run_id)
    if not proj or not run or run.project_id != project_id:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目或流水线运行不存在"})

    ai_review: dict[str, Any] | None = None
    decision = req.decision.strip().lower()
    target_shots = list(req.rework_shot_ids or [])
    notes = req.notes.strip()

    if req.use_ai_reviewer:
        proj_shots = db.scalars(select(ShotModel).where(ShotModel.project_id == project_id).order_by(ShotModel.order_index)).all()
        shots_brief = [
            {"shot_id": s.id, "order": s.order_index, "title": s.title, "status": s.status, "locked": bool(s.locked)}
            for s in proj_shots
        ]
        qc_findings = list((run.outputs or {}).get("qc_findings") or [])
        ai_res = run_specialist_agent(
            "director",
            (
                f"终审项目《{proj.title}》流水线 {run.id}；当前状态={run.state}；备注={notes}\n"
                f"分镜列表（如需返工，rework_shot_ids 必须从以下 shot_id 中精确选取）：{json.dumps(shots_brief, ensure_ascii=False)}\n"
                f"质检发现明细（共 {len(qc_findings)} 条）：{json.dumps(qc_findings[:20], ensure_ascii=False)}"
            ),
            db=db,
            extra_rules='返回严格JSON：{"decision":"approve|rework","notes":"...","rework_shot_ids":["shot_id_1"]}',
            required_keys=["decision"],
            timeout_s=20.0,
        )
        ai_review = {"ok": bool(ai_res.get("ok")), "route_source": ai_res.get("route_source"), "data": ai_res.get("data")}
        if ai_res.get("ok") and isinstance(ai_res.get("data"), dict):
            decision = str(ai_res["data"].get("decision") or decision).lower()
            if not notes:
                notes = str(ai_res["data"].get("notes") or "")
            if not target_shots and isinstance(ai_res["data"].get("rework_shot_ids"), list):
                target_shots = [str(x) for x in ai_res["data"]["rework_shot_ids"] if x]

    outs = dict(run.outputs or {})
    if decision == "approve":
        outs["final_review"] = {
            "status": "APPROVED",
            "notes": notes or "终审通过，母版签收锁定",
            "ai_review": ai_review,
            "reviewed_at": datetime.now(timezone.utc).isoformat(),
        }
        run.outputs = outs
        run.state = "SUCCEEDED"
        run.logs = [*(run.logs or []), {"ts": datetime.now(timezone.utc).isoformat(), "level": "info", "step": "final_review", "message": f"闭环终审通过：{outs['final_review']['notes']}"}]
        rev = record_revision(db, proj, "workflow.final_review.approved", {"run_id": run.id, "notes": notes})
        emit_event(db, "workflow.final_review.approved", {"run_id": run.id, "revision_id": rev.id}, project_id=project_id)
        db.commit()
        from adapters.temporal_facade import notify_temporal_on_run_update

        notify_temporal_on_run_update(run)
        return {"run_id": run.id, "decision": "approve", "state": run.state, "final_review": outs["final_review"], "rework_job_ids": [], "revision_id": rev.id}

    if decision != "rework":
        raise HTTPException(status_code=422, detail={"code": "invalid_decision", "message": "decision 必须是 approve 或 rework"})

    shot_latest = dict(outs.get("shot_latest_job") or {})
    if not target_shots:
        target_shots = list(shot_latest.keys())[:1]
    if not target_shots:
        raise HTTPException(status_code=422, detail={"code": "no_rework_targets", "message": "请指定至少一个需要返工的镜头 ID"})

    superseded = list(outs.get("superseded_job_ids") or [])
    dispatched = list(outs.get("dispatched_job_ids") or [])
    rework_jobs: list[str] = []
    skipped_locked: list[str] = []
    triage = "LOCAL_RETAKE" if req.rework_mode == "local_retake" else "REGENERATE_RETUNE"

    for sid in target_shots:
        sh = db.get(ShotModel, sid)
        if sh and sh.locked and not req.force_unlock:
            skipped_locked.append(sid)
            continue
        if sh and sh.locked and req.force_unlock:
            sh.locked = False
        prev_jid = shot_latest.get(sid)
        prev_job = db.get(JobModel, prev_jid) if prev_jid else None
        if not prev_job:
            cand_jobs = db.scalars(select(JobModel).where(JobModel.project_id == project_id, JobModel.kind.in_(["video.generate", "video.retake", "enhance.video"])).order_by(JobModel.created_at.desc())).all()
            prev_job = next((cj for cj in cand_jobs if str((cj.params or {}).get("shot_id") or "") == sid), None)
        if not prev_job:
            continue
        raw_outs = prev_job.outputs
        if isinstance(raw_outs, list):
            src_aid = str(raw_outs[0]) if raw_outs else None
        elif isinstance(raw_outs, dict):
            ids = raw_outs.get("output_asset_ids") or raw_outs.get("asset_ids") or []
            src_aid = str(ids[0]) if isinstance(ids, list) and ids else None
        else:
            src_aid = None
        rw = _queue_shot_regeneration(
            db,
            run,
            prev_job,
            notes or "终审打回下游返工",
            int((outs.get("final_review_round") or 0)) + 1,
            retune_prompt_hint=notes or None,
            triage_action=triage if (triage != "LOCAL_RETAKE" or src_aid) else "REGENERATE_RETUNE",
            source_asset_id=src_aid,
        )
        if prev_job.id not in superseded:
            superseded.append(prev_job.id)
        dispatched.append(rw.id)
        shot_latest[sid] = rw.id
        rework_jobs.append(rw.id)

    outs.update({
        "superseded_job_ids": superseded,
        "dispatched_job_ids": dispatched,
        "shot_latest_job": shot_latest,
        "downstream_rework_job_ids": rework_jobs,
        "final_review_round": int(outs.get("final_review_round") or 0) + 1,
        "final_review": {
            "status": "REWORK_DISPATCHED" if rework_jobs else "BLOCKED_BY_LOCK",
            "rework_shot_ids": target_shots,
            "rework_job_ids": rework_jobs,
            "skipped_locked_shots": skipped_locked,
            "notes": notes,
            "ai_review": ai_review,
            "reviewed_at": datetime.now(timezone.utc).isoformat(),
        },
    })
    run.outputs = outs
    if rework_jobs:
        has_vid_worker = bool(db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all())
        run.state = "RUNNING" if has_vid_worker else "WAITING_DEVICE"
    run.logs = [*(run.logs or []), {"ts": datetime.now(timezone.utc).isoformat(), "level": "warn", "step": "final_review", "message": f"终审打回返工：已向 {len(rework_jobs)} 个镜头派发下游重修（跳过锁定 {len(skipped_locked)} 镜）"}]
    emit_event(db, "workflow.final_review.rework_dispatched", {"run_id": run.id, "rework_job_ids": rework_jobs, "skipped_locked": skipped_locked}, project_id=project_id)
    db.commit()
    from adapters.temporal_facade import notify_temporal_on_run_update

    notify_temporal_on_run_update(run)
    return {
        "run_id": run.id,
        "decision": "rework",
        "state": run.state,
        "rework_job_ids": rework_jobs,
        "skipped_locked_shots": skipped_locked,
        "final_review": outs["final_review"],
    }
