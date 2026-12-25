"""V2 Multi-Account Subscription Switcher + Google Veo/Flow Cloud Studio & Colab/GCP GPU Bridge."""
from __future__ import annotations

import copy
import hashlib
import json
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from adapters.account_vault import (
    SUPPORTED_VENDORS,
    decrypt_api_key,
    effective_quota_status,
    encrypt_api_key,
    select_next_healthy_account,
    serialize_account,
)
from adapters.asset_vault import AssetVault
from adapters.google_cloud_bridge import (
    QuotaExhaustedError,
    build_cloud_gpu_join_bundle,
    build_google_flow_handoff,
    generate_google_imagen_image,
    generate_google_veo_video,
)
from adapters.media_engine import probe_media

from ..config import settings
from ..db import get_db
from ..helpers import emit_event, record_revision
from ..models import (
    AccountProfileModel,
    AssetModel,
    CharacterBibleModel,
    PairingTokenModel,
    ProjectModel,
    ShotModel,
    TakeModel,
)

router = APIRouter(prefix="/api/v2", tags=["v2-accounts-cloud"])


def _cloud_policy_path() -> Path:
    p = settings.resolved_data_dir() / "cloud_execution_policy.json"
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


def get_cloud_execution_policy() -> str:
    fp = _cloud_policy_path()
    if fp.is_file():
        try:
            mode = str(json.loads(fp.read_text(encoding="utf-8")).get("mode") or "local_first")
            if mode in {"local_first", "cloud_first", "hybrid"}:
                return mode
        except Exception:
            pass
    return "local_first"


def _save_cloud_execution_policy(mode: str) -> str:
    _cloud_policy_path().write_text(
        json.dumps({"mode": mode, "updated_at": datetime.now(timezone.utc).isoformat()}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return mode


def _vault() -> AssetVault:
    return AssetVault(settings.resolved_data_dir() / "vault")


def _store_local_asset(db: Session, project_id: str, file_path: Path, mime: str, source: dict[str, Any]) -> AssetModel:
    raw = file_path.read_bytes()
    dest, size, sha = _vault().store_bytes(raw)
    asset = AssetModel(
        project_id=project_id,
        sha256=sha,
        size=size,
        mime=mime,
        media_info=probe_media(dest),
        source=source,
        original_name=file_path.name,
    )
    db.add(asset)
    db.flush()
    return asset


def _attach_cloud_asset_to_shot(
    db: Session,
    project: ProjectModel,
    shot: ShotModel,
    asset: AssetModel,
    *,
    engine: str,
    model: str,
    account_label: str,
    params: dict[str, Any],
) -> TakeModel:
    take = TakeModel(
        shot_id=shot.id,
        job_id=f"cloud-{uuid.uuid4().hex[:12]}",
        output_asset_ids=[asset.id],
        input_digest=asset.sha256[:32],
        params={**params, "engine": engine, "account_label": account_label},
        model_lock_ids=[model],
        approved=True,
    )
    db.add(take)
    db.flush()
    shot.selected_take_id = take.id
    shot.preview_url = f"/api/v1/assets/{asset.id}/content"
    shot.status = "ready"
    shot.ref_asset_ids = [asset.id, *(a for a in (shot.ref_asset_ids or []) if a != asset.id)]
    if not project.cover_url:
        project.cover_url = shot.preview_url

    tl = copy.deepcopy(project.timeline_data or {})
    tracks = list(tl.get("tracks") or [])
    for trk in tracks:
        if trk.get("id") == "V1":
            for clip in trk.get("clips") or []:
                if clip.get("shot_id") == shot.id or clip.get("label") == shot.title:
                    clip["asset_id"] = asset.id
                    clip["preview_url"] = shot.preview_url
    tl["tracks"] = tracks
    project.timeline_data = tl
    flag_modified(project, "timeline_data")
    record_revision(db, project, f"cloud_attach:{engine}", {"shot_id": shot.id, "asset_id": asset.id, "account": account_label})
    return take


# ── 1. Multi-Account Subscription Vault (Google / Claude / OpenAI / Cloud GPU) ──

@router.get("/accounts")
def list_accounts(db: Session = Depends(get_db)):
    rows = db.scalars(select(AccountProfileModel).order_by(AccountProfileModel.vendor.asc(), AccountProfileModel.created_at.asc())).all()
    items = [serialize_account(r) for r in rows]
    by_vendor: dict[str, list[dict[str, Any]]] = {v: [] for v in SUPPORTED_VENDORS}
    active_by_vendor: dict[str, dict[str, Any] | None] = {v: None for v in SUPPORTED_VENDORS}
    for it in items:
        by_vendor.setdefault(it["vendor"], []).append(it)
        if it["is_active"]:
            active_by_vendor[it["vendor"]] = it
    return {
        "vendors": SUPPORTED_VENDORS,
        "items": items,
        "by_vendor": by_vendor,
        "active_by_vendor": active_by_vendor,
        "execution_policy": get_cloud_execution_policy(),
    }


class AccountCreateReq(BaseModel):
    vendor: str
    label: str
    account_email: str = ""
    tier: str = "pro"
    auth_mode: str = "official_cli"  # primary: official_cli | browser_profile; backup: api_key
    api_key: str = ""
    cli_config_dir: str = ""
    browser_profile: str = ""
    gcp_project_id: str = ""
    default_model: str = ""
    veo_model: str = ""
    auto_failover: bool = True
    notes: str = ""
    activate_now: bool = True


@router.post("/accounts")
def create_account(req: AccountCreateReq, db: Session = Depends(get_db)):
    if req.vendor not in SUPPORTED_VENDORS:
        raise HTTPException(status_code=422, detail={"code": "invalid_vendor", "message": f"不支持的厂商类型：{req.vendor}"})
    meta = SUPPORTED_VENDORS[req.vendor]
    siblings = db.scalars(select(AccountProfileModel).where(AccountProfileModel.vendor == req.vendor)).all()
    should_activate = req.activate_now or len(siblings) == 0
    if should_activate:
        for s in siblings:
            s.is_active = False

    acct = AccountProfileModel(
        vendor=req.vendor,
        label=req.label.strip() or f"{meta['name']} 账号 {len(siblings) + 1}",
        account_email=req.account_email.strip(),
        tier=req.tier.strip() or "pro",
        auth_mode=req.auth_mode.strip() or "api_key",
        api_key=encrypt_api_key(req.api_key.strip()),
        cli_config_dir=req.cli_config_dir.strip(),
        browser_profile=req.browser_profile.strip(),
        gcp_project_id=req.gcp_project_id.strip(),
        default_model=req.default_model.strip() or meta["default_model"],
        veo_model=req.veo_model.strip() or meta["default_veo_model"],
        is_active=should_activate,
        quota_status="active",
        auto_failover=req.auto_failover,
        notes=req.notes.strip(),
    )
    db.add(acct)
    db.flush()
    emit_event(db, "account.created", {"account_id": acct.id, "vendor": acct.vendor, "label": acct.label, "is_active": acct.is_active})
    db.commit()
    return serialize_account(acct)


class AccountUpdateReq(BaseModel):
    label: str | None = None
    account_email: str | None = None
    tier: str | None = None
    auth_mode: str | None = None
    api_key: str | None = None
    cli_config_dir: str | None = None
    browser_profile: str | None = None
    gcp_project_id: str | None = None
    default_model: str | None = None
    veo_model: str | None = None
    quota_status: str | None = None
    auto_failover: bool | None = None
    notes: str | None = None


@router.patch("/accounts/{account_id}")
def update_account(account_id: str, req: AccountUpdateReq, db: Session = Depends(get_db)):
    acct = db.get(AccountProfileModel, account_id)
    if not acct:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "账号不存在"})
    for field in ("label", "account_email", "tier", "auth_mode", "cli_config_dir", "browser_profile", "gcp_project_id", "default_model", "veo_model", "quota_status", "notes"):
        val = getattr(req, field)
        if val is not None:
            setattr(acct, field, val.strip())
    if req.api_key is not None and req.api_key.strip():
        acct.api_key = encrypt_api_key(req.api_key.strip())
    if req.auto_failover is not None:
        acct.auto_failover = req.auto_failover
    if req.quota_status == "active":
        acct.cooldown_until = None
    db.commit()
    return serialize_account(acct)


@router.delete("/accounts/{account_id}")
def delete_account(account_id: str, db: Session = Depends(get_db)):
    acct = db.get(AccountProfileModel, account_id)
    if not acct:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "账号不存在"})
    was_active = acct.is_active
    vendor = acct.vendor
    db.delete(acct)
    db.flush()
    promoted = None
    if was_active:
        remaining = db.scalars(select(AccountProfileModel).where(AccountProfileModel.vendor == vendor)).all()
        nxt = select_next_healthy_account(remaining)
        if nxt:
            nxt.is_active = True
            promoted = serialize_account(nxt)
    db.commit()
    return {"deleted": True, "account_id": account_id, "promoted_account": promoted}


@router.post("/accounts/{account_id}/activate")
def activate_account(account_id: str, db: Session = Depends(get_db)):
    """1-click instant account switch for a vendor (zero restart, immediate runtime effect)."""
    acct = db.get(AccountProfileModel, account_id)
    if not acct:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "账号不存在"})
    siblings = db.scalars(select(AccountProfileModel).where(AccountProfileModel.vendor == acct.vendor)).all()
    for s in siblings:
        s.is_active = s.id == acct.id
    if effective_quota_status(acct.quota_status, acct.cooldown_until) == "active":
        acct.quota_status = "active"
        acct.cooldown_until = None
    emit_event(db, "account.switched", {"vendor": acct.vendor, "account_id": acct.id, "label": acct.label})
    db.commit()
    return {"switched": True, "active_account": serialize_account(acct)}


class MarkExhaustedReq(BaseModel):
    cooldown_hours: float = 10.0
    auto_switch_next: bool = True


@router.post("/accounts/{account_id}/mark-exhausted")
def mark_account_exhausted(account_id: str, req: MarkExhaustedReq, db: Session = Depends(get_db)):
    """Mark an account as quota-exhausted (with reset countdown) and immediately rotate to next healthy sibling."""
    acct = db.get(AccountProfileModel, account_id)
    if not acct:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "账号不存在"})
    acct.quota_status = "cooldown"
    acct.cooldown_until = datetime.now(timezone.utc) + timedelta(hours=max(0.25, req.cooldown_hours))
    siblings = db.scalars(select(AccountProfileModel).where(AccountProfileModel.vendor == acct.vendor)).all()
    switched_to = None
    if req.auto_switch_next:
        nxt = select_next_healthy_account(siblings, exclude_id=acct.id)
        if nxt:
            for s in siblings:
                s.is_active = s.id == nxt.id
            switched_to = serialize_account(nxt)
            emit_event(db, "account.failover", {"vendor": acct.vendor, "from_id": acct.id, "to_id": nxt.id, "to_label": nxt.label})
    db.commit()
    return {
        "marked_account": serialize_account(acct),
        "switched_to": switched_to,
        "message": f"已将「{acct.label}」标为额度冷却，并切换至「{switched_to['label']}」" if switched_to else f"已将「{acct.label}」标为额度冷却（同厂商暂无其他可用备用账号）",
    }


@router.post("/accounts/{account_id}/reset-quota")
def reset_account_quota(account_id: str, db: Session = Depends(get_db)):
    acct = db.get(AccountProfileModel, account_id)
    if not acct:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "账号不存在"})
    acct.quota_status = "active"
    acct.cooldown_until = None
    db.commit()
    return serialize_account(acct)


# ── 2. Google Cloud Video (Official Veo / Imagen) + Google Flow Handoff & Import ──

class GoogleVeoGenerateReq(BaseModel):
    project_id: str
    shot_id: str
    prompt: str | None = None
    account_id: str | None = None
    mode: str = "veo"  # veo | imagen
    aspect_ratio: str = "16:9"
    resolution: str = "720p"
    duration_seconds: int = 6
    start_asset_id: str | None = None
    use_api_fallback: bool = False
    auto_failover: bool = True


@router.post("/cloud/google/veo-generate")
def cloud_google_veo_generate(req: GoogleVeoGenerateReq, db: Session = Depends(get_db)):
    """Subscription-first Google Flow & backup official Veo/Imagen API with automatic multi-account failover."""
    project = db.get(ProjectModel, req.project_id)
    shot = db.get(ShotModel, req.shot_id)
    if not project or not shot or shot.project_id != project.id:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目或镜头不存在"})

    google_accounts = db.scalars(
        select(AccountProfileModel).where(AccountProfileModel.vendor.in_(["google_gemini", "google_cloud_gpu"])).order_by(AccountProfileModel.is_active.desc(), AccountProfileModel.requests_used.asc())
    ).all()
    if req.account_id:
        google_accounts.sort(key=lambda a: 0 if a.id == req.account_id else 1)

    chars = db.scalars(select(CharacterBibleModel).where(CharacterBibleModel.project_id == project.id)).all()
    char_dicts = [{"name": c.name, "appearance": c.appearance, "costume": c.costume} for c in chars]
    prompt_text = (req.prompt or shot.prompt or project.prompt or shot.title).strip()
    primary_acct = google_accounts[0] if google_accounts else None

    # Subscription-first policy: unless user explicitly picks backup API mode or account auth_mode == 'api_key',
    # prioritize Google Flow subscription credits handoff (never silently spend paid API keys!).
    eligible_api = [
        a for a in google_accounts
        if decrypt_api_key(a.api_key) and effective_quota_status(a.quota_status, a.cooldown_until) not in {"exhausted", "cooldown"}
    ]
    subscription_primary = (primary_acct is None or primary_acct.auth_mode != "api_key") and not req.use_api_fallback
    if subscription_primary or not eligible_api:
        handoff = build_google_flow_handoff(
            project.title,
            shot.title,
            prompt_text,
            shot_id=shot.id,
            camera=shot.camera,
            aspect_ratio=req.aspect_ratio,
            characters=char_dicts,
            active_account=serialize_account(primary_acct) if primary_acct else None,
        )
        return {
            "status": "SUBSCRIPTION_FLOW_PRIMARY",
            "backup_api_available": len(eligible_api) > 0,
            "message": "按「订阅为主、API 为备」策略，优先使用您 Google Pro/Ultra 订阅自带的 Google Flow 积分；如需改走备用 API 直连可随时点「启用备用 API 直连」。",
            "flow_handoff": handoff,
        }

    eligible = eligible_api

    start_path: Path | None = None
    if req.start_asset_id:
        sa = db.get(AssetModel, req.start_asset_id)
        if sa:
            cand = _vault().object_path(sa.sha256)
            if cand.is_file():
                start_path = cand

    failover_log: list[dict[str, Any]] = []
    out_dir = settings.resolved_data_dir() / "cloud_outputs" / project.id
    out_dir.mkdir(parents=True, exist_ok=True)

    for acct in eligible:
        acct_key = decrypt_api_key(acct.api_key)
        try:
            if req.mode == "imagen":
                out_file = out_dir / f"imagen_{shot.id[:8]}_{uuid.uuid4().hex[:6]}.png"
                res = generate_google_imagen_image(prompt_text, acct_key, out_file, aspect_ratio=req.aspect_ratio)
                mime = "image/png"
            else:
                out_file = out_dir / f"veo_{shot.id[:8]}_{uuid.uuid4().hex[:6]}.mp4"
                res = generate_google_veo_video(
                    prompt_text,
                    acct_key,
                    out_file,
                    model=acct.veo_model or "veo-3.1-fast-generate-preview",
                    aspect_ratio=req.aspect_ratio,
                    resolution=req.resolution,
                    duration_seconds=req.duration_seconds,
                    start_image_path=start_path,
                )
                mime = "video/mp4"

            acct.requests_used = int(acct.requests_used or 0) + 1
            asset = _store_local_asset(
                db,
                project.id,
                out_file,
                mime,
                {"origin": res["engine"], "model": res["model"], "account_id": acct.id, "account_label": acct.label},
            )
            take = _attach_cloud_asset_to_shot(
                db,
                project,
                shot,
                asset,
                engine=res["engine"],
                model=res["model"],
                account_label=acct.label,
                params={"prompt": prompt_text, "aspect_ratio": req.aspect_ratio, "resolution": req.resolution},
            )
            emit_event(db, "cloud.google.generated", {"shot_id": shot.id, "asset_id": asset.id, "account": acct.label, "model": res["model"]}, project_id=project.id)
            db.commit()
            return {
                "status": "SUCCEEDED",
                "account_used": serialize_account(acct),
                "asset_id": asset.id,
                "take_id": take.id,
                "preview_url": shot.preview_url,
                "engine": res["engine"],
                "model": res["model"],
                "native_audio": res.get("native_audio", False),
                "failover_log": failover_log,
            }
        except QuotaExhaustedError as exc:
            acct.quota_status = "cooldown"
            acct.cooldown_until = datetime.now(timezone.utc) + timedelta(hours=10)
            acct.is_active = False
            failover_log.append({"account_id": acct.id, "label": acct.label, "reason": str(exc)})
            db.flush()
            if not req.auto_failover or not acct.auto_failover:
                db.commit()
                raise HTTPException(status_code=429, detail={"code": "quota_exhausted", "message": str(exc), "failover_log": failover_log}) from exc
            continue
        except Exception as exc:
            db.commit()
            raise HTTPException(status_code=502, detail={"code": "google_cloud_error", "message": str(exc), "account": acct.label}) from exc

    db.commit()
    raise HTTPException(status_code=429, detail={"code": "all_accounts_exhausted", "message": "所有已配置 Google 账号额度均已触达上限，已全部标为冷却", "failover_log": failover_log})


class GoogleFlowHandoffReq(BaseModel):
    project_id: str
    shot_id: str
    aspect_ratio: str = "16:9"


@router.post("/cloud/google/flow-handoff")
def create_google_flow_handoff(req: GoogleFlowHandoffReq, db: Session = Depends(get_db)):
    """Create a Google Flow (`labs.google/fx/tools/flow`) creative handoff package for any shot."""
    project = db.get(ProjectModel, req.project_id)
    shot = db.get(ShotModel, req.shot_id)
    if not project or not shot or shot.project_id != project.id:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目或镜头不存在"})
    active_google = db.scalar(
        select(AccountProfileModel).where(AccountProfileModel.vendor == "google_gemini", AccountProfileModel.is_active.is_(True))
    )
    chars = db.scalars(select(CharacterBibleModel).where(CharacterBibleModel.project_id == project.id)).all()
    return build_google_flow_handoff(
        project.title,
        shot.title,
        shot.prompt or project.prompt,
        shot_id=shot.id,
        camera=shot.camera,
        aspect_ratio=req.aspect_ratio,
        characters=[{"name": c.name, "appearance": c.appearance, "costume": c.costume} for c in chars],
        active_account=serialize_account(active_google) if active_google else None,
    )


class GoogleFlowImportReq(BaseModel):
    project_id: str
    shot_id: str
    asset_id: str
    account_label: str = "Google Flow"


@router.post("/cloud/google/flow-import")
def import_google_flow_asset(req: GoogleFlowImportReq, db: Session = Depends(get_db)):
    """Attach an uploaded Google Flow rendered MP4/PNG directly onto the target Shot & Timeline V1."""
    project = db.get(ProjectModel, req.project_id)
    shot = db.get(ShotModel, req.shot_id)
    asset = db.get(AssetModel, req.asset_id)
    if not project or not shot or not asset:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目、镜头或素材不存在"})
    if shot.project_id != project.id:
        raise HTTPException(status_code=422, detail={"code": "shot_project_mismatch", "message": "目标镜头不属于当前项目"})
    take = _attach_cloud_asset_to_shot(
        db,
        project,
        shot,
        asset,
        engine="google_flow_web",
        model="veo-3.1-flow",
        account_label=req.account_label,
        params={"source": "google_flow_import"},
    )
    emit_event(db, "cloud.flow.imported", {"shot_id": shot.id, "asset_id": asset.id, "account": req.account_label}, project_id=project.id)
    db.commit()
    return {"attached": True, "take_id": take.id, "shot_id": shot.id, "preview_url": shot.preview_url}


# ── 3. Google Colab / Cloud GPU Benefit Worker Bridge ──

class CloudGpuPolicyReq(BaseModel):
    execution_policy: str = Field(pattern="^(local_first|cloud_first|hybrid)$")


@router.post("/cloud/gpu-bridge/policy")
def set_cloud_gpu_policy(req: CloudGpuPolicyReq):
    mode = _save_cloud_execution_policy(req.execution_policy)
    return {"execution_policy": mode}


class CloudGpuTokenReq(BaseModel):
    controller_url: str | None = None
    account_id: str | None = None


@router.post("/cloud/gpu-bridge/token")
def issue_cloud_gpu_bridge_token(req: CloudGpuTokenReq, request: Request, db: Session = Depends(get_db)):
    """Issue a signed pairing code + 1-click Google Colab / Cloud GPU Worker join command."""
    acct = db.get(AccountProfileModel, req.account_id) if req.account_id else None
    if acct is None:
        acct = db.scalar(
            select(AccountProfileModel).where(AccountProfileModel.vendor.in_(["google_cloud_gpu", "google_gemini"]), AccountProfileModel.is_active.is_(True))
        )
    pair_code = f"NARRALUME-CLOUD-{secrets.token_hex(4).upper()}"
    db.add(
        PairingTokenModel(
            worker_public_id=f"cloud-gpu-{acct.label if acct else 'default'}",
            token_sha256=hashlib.sha256(pair_code.encode("utf-8")).hexdigest(),
        )
    )
    db.commit()
    base_url = (req.controller_url or str(request.base_url)).rstrip("/")
    return build_cloud_gpu_join_bundle(
        base_url,
        pair_code,
        account_label=acct.label if acct else "Google-Ultra-Colab",
        account_email=acct.account_email if acct else "",
        gcp_project_id=acct.gcp_project_id if acct else "",
        execution_policy=get_cloud_execution_policy(),
    )
