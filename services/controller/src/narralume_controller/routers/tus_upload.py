"""Standard tus 1.0.0 resumable upload protocol router (tus-js-client & tusd compatible)."""
from __future__ import annotations

import base64
import hashlib
import json
import mimetypes
import shutil
import threading
from pathlib import Path
from typing import Any

from adapters.media_engine import probe_media
from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import rights, storage_gc
from ..db import get_db
from ..helpers import emit_event
from ..models import AssetModel, UploadSessionModel

router = APIRouter(prefix="/api/v1/assets/tus", tags=["tus-upload"])
TUS_VERSION = "1.0.0"
TUS_EXTENSIONS = "creation,creation-with-upload,termination"
TUS_MAX_SIZE = 50 * 1024**3
_LOCKS_GUARD = threading.Lock()
_UPLOAD_LOCKS: dict[str, threading.Lock] = {}


def _lock(upload_id: str) -> threading.Lock:
    with _LOCKS_GUARD:
        return _UPLOAD_LOCKS.setdefault(upload_id, threading.Lock())


def _vault():
    return storage_gc.configured_vault()


def _tus_dir(upload_id: str) -> Path:
    return _vault().uploads_dir / f"tus_{upload_id}"


def _check_ver(ver: str | None) -> None:
    if ver is not None and ver.strip() != TUS_VERSION:
        raise HTTPException(status_code=412, detail={"code": "unsupported_tus_version", "message": f"仅支持 tus {TUS_VERSION}"}, headers={"Tus-Version": TUS_VERSION})


def _parse_meta(raw: str | None) -> dict[str, str]:
    out: dict[str, str] = {}
    for pair in (raw or "").split(","):
        if not (item := pair.strip()):
            continue
        parts = item.split(" ", 1)
        key = parts[0].strip()
        if not key:
            continue
        if len(parts) == 1 or not parts[1].strip():
            out[key] = ""
            continue
        try:
            out[key] = base64.b64decode(parts[1].strip(), validate=True).decode("utf-8")
        except Exception as exc:
            raise HTTPException(status_code=400, detail={"code": "invalid_upload_metadata", "message": f"Upload-Metadata `{key}` Base64 无效"}) from exc
    return out


def _check_checksum(header_val: str | None, chunk: bytes) -> None:
    if not (header_val and header_val.strip()):
        return
    parts = header_val.strip().split(" ", 1)
    if len(parts) != 2 or parts[0].lower() != "sha256":
        raise HTTPException(status_code=400, detail={"code": "invalid_checksum_header", "message": "Upload-Checksum 需为 sha256 <base64>"})
    if base64.b64encode(hashlib.sha256(chunk).digest()).decode("ascii") != parts[1].strip():
        raise HTTPException(status_code=460, detail={"code": "checksum_mismatch", "message": "分片 SHA-256 校验不匹配"})


def _finalize(db: Session, sess: UploadSessionModel, upload_dir: Path, meta: dict[str, Any]) -> AssetModel:
    try:
        final_path, total, digest = _vault().commit_file(upload_dir / "upload.bin", expected_sha256=str(meta.get("sha256") or sess.sha256 or ""))
    except (FileNotFoundError, ValueError) as exc:
        raise HTTPException(status_code=400, detail={"code": "tus_commit_failed", "message": str(exc)}) from exc
    if total != sess.size:
        raise HTTPException(status_code=400, detail={"code": "size_mismatch", "message": f"上传大小不符：申报 {sess.size}，实收 {total}"})
    media_info = probe_media(final_path) if sess.media_type.startswith(("video/", "audio/")) else {"bytes": total}
    project_id = str(meta.get("project_id") or "").strip() or None
    rights_basis = str(meta.get("rights_basis") or "unverified_local").strip()
    raw_scopes = [s.strip() for s in str(meta.get("rights_scope") or "").split(",") if s.strip()] or None
    rights_rec = rights.build_rights_record(
        db,
        permission=rights_basis,
        rights_scope=raw_scopes,
        proof_asset_id=meta.get("proof_asset_id"),
        proof_hash=meta.get("proof_hash"),
        expires_at=meta.get("expires_at"),
    )
    asset = AssetModel(
        project_id=project_id,
        sha256=digest,
        size=total,
        mime=sess.media_type,
        media_info=media_info,
        source={"origin": "tus_upload", "tus_upload_id": sess.id, "tus_metadata": meta, "rights_record": rights_rec},
        immutable=True,
        original_name=sess.filename,
    )
    sess.sha256, sess.committed, sess.received_ranges = digest, True, [total]
    db.add(asset)
    db.flush()
    emit_event(db, "asset.tus_uploaded", {"asset_id": asset.id, "upload_id": sess.id, "size": total, "sha256": digest}, project_id=project_id)
    db.commit()
    shutil.rmtree(upload_dir, ignore_errors=True)
    with _LOCKS_GUARD:
        _UPLOAD_LOCKS.pop(sess.id, None)
    return asset


def _opt_headers() -> dict[str, str]:
    return {
        "Tus-Resumable": TUS_VERSION,
        "Tus-Version": TUS_VERSION,
        "Tus-Extension": TUS_EXTENSIONS,
        "Tus-Max-Size": str(TUS_MAX_SIZE),
        "Tus-Checksum-Algorithm": "sha256",
        "Access-Control-Expose-Headers": "Location, Upload-Offset, Upload-Length, Tus-Resumable, Tus-Version, Tus-Extension, X-Asset-Id, X-Asset-SHA256",
    }


@router.options("", include_in_schema=False)
@router.options("/", include_in_schema=False)
@router.options("/{upload_id}", include_in_schema=False)
def tus_options(upload_id: str | None = None):
    return Response(status_code=204, headers=_opt_headers())


@router.post("")
async def tus_create(
    request: Request,
    upload_length: str | None = Header(default=None, alias="Upload-Length"),
    upload_metadata: str | None = Header(default=None, alias="Upload-Metadata"),
    tus_resumable: str | None = Header(default=None, alias="Tus-Resumable"),
    content_type: str | None = Header(default=None, alias="Content-Type"),
    upload_checksum: str | None = Header(default=None, alias="Upload-Checksum"),
    db: Session = Depends(get_db),
):
    _check_ver(tus_resumable)
    if upload_length is None or not upload_length.strip().isdigit():
        raise HTTPException(status_code=400, detail={"code": "invalid_upload_length", "message": "缺少或无效的 Upload-Length 请求头"})
    total_size = int(upload_length.strip())
    if total_size > TUS_MAX_SIZE:
        raise HTTPException(status_code=413, detail={"code": "upload_too_large", "message": "上传大小超出上限"})
    meta = _parse_meta(upload_metadata)
    filename = Path(meta.get("filename") or "upload.bin").name or "upload.bin"
    filetype = (meta.get("filetype") or meta.get("mime") or mimetypes.guess_type(filename)[0] or "application/octet-stream").strip()
    sess = UploadSessionModel(sha256=str(meta.get("sha256") or "").strip().lower(), size=total_size, media_type=filetype, filename=filename, received_ranges=[0], committed=False)
    db.add(sess)
    db.flush()
    upload_dir = _tus_dir(sess.id)
    upload_dir.mkdir(parents=True, exist_ok=True)
    bin_path = upload_dir / "upload.bin"
    bin_path.write_bytes(b"")
    (upload_dir / "tus_meta.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    headers = {"Location": f"/api/v1/assets/tus/{sess.id}", "Tus-Resumable": TUS_VERSION, "Upload-Offset": "0"}
    if content_type and content_type.lower().startswith("application/offset+octet-stream"):
        body = await request.body()
        if len(body) > total_size:
            shutil.rmtree(upload_dir, ignore_errors=True)
            db.rollback()
            raise HTTPException(status_code=413, detail={"code": "upload_overflow", "message": "上传数据超出申报大小"})
        _check_checksum(upload_checksum, body)
        bin_path.write_bytes(body)
        sess.received_ranges = [len(body)]
        headers["Upload-Offset"] = str(len(body))
        if len(body) == total_size:
            asset = _finalize(db, sess, upload_dir, meta)
            return Response(status_code=201, headers={**headers, "X-Asset-Id": asset.id, "X-Asset-SHA256": asset.sha256})
    db.commit()
    return Response(status_code=201, headers=headers)


@router.head("/{upload_id}", include_in_schema=False)
def tus_head(upload_id: str, tus_resumable: str | None = Header(default=None, alias="Tus-Resumable"), db: Session = Depends(get_db)):
    _check_ver(tus_resumable)
    sess = db.get(UploadSessionModel, upload_id)
    if sess is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "tus 上传会话不存在"})
    bin_path = _tus_dir(upload_id) / "upload.bin"
    offset = sess.size if sess.committed else (bin_path.stat().st_size if bin_path.is_file() else int((sess.received_ranges or [0])[-1]))
    headers = {"Tus-Resumable": TUS_VERSION, "Upload-Offset": str(offset), "Upload-Length": str(sess.size), "Cache-Control": "no-store"}
    if sess.committed and sess.sha256:
        if asset := db.scalar(select(AssetModel).where(AssetModel.sha256 == sess.sha256).order_by(AssetModel.created_at.desc()).limit(1)):
            headers.update({"X-Asset-Id": asset.id, "X-Asset-SHA256": asset.sha256})
    return Response(status_code=200, headers=headers)


@router.patch("/{upload_id}", include_in_schema=False)
async def tus_patch(
    upload_id: str,
    request: Request,
    upload_offset: str | None = Header(default=None, alias="Upload-Offset"),
    content_type: str | None = Header(default=None, alias="Content-Type"),
    tus_resumable: str | None = Header(default=None, alias="Tus-Resumable"),
    upload_checksum: str | None = Header(default=None, alias="Upload-Checksum"),
    db: Session = Depends(get_db),
):
    _check_ver(tus_resumable)
    if not (content_type and content_type.lower().startswith("application/offset+octet-stream")):
        raise HTTPException(status_code=415, detail={"code": "invalid_content_type", "message": "PATCH 须使用 application/offset+octet-stream"})
    if upload_offset is None or not upload_offset.strip().isdigit():
        raise HTTPException(status_code=400, detail={"code": "invalid_upload_offset", "message": "缺少或无效的 Upload-Offset 请求头"})
    req_offset = int(upload_offset.strip())
    body = await request.body()
    _check_checksum(upload_checksum, body)
    with _lock(upload_id):
        sess = db.scalar(select(UploadSessionModel).where(UploadSessionModel.id == upload_id).with_for_update())
        if sess is None:
            raise HTTPException(status_code=404, detail={"code": "not_found", "message": "tus 上传会话不存在"})
        if sess.committed:
            raise HTTPException(status_code=409, detail={"code": "already_committed", "message": "该上传已完成提交"})
        upload_dir = _tus_dir(upload_id)
        bin_path = upload_dir / "upload.bin"
        if not bin_path.is_file():
            raise HTTPException(status_code=404, detail={"code": "upload_missing", "message": "临时上传文件不存在"})
        actual_offset = bin_path.stat().st_size
        if req_offset != actual_offset:
            raise HTTPException(status_code=409, detail={"code": "offset_mismatch", "message": f"Upload-Offset 冲突：期望 {actual_offset}，实收 {req_offset}"}, headers={"Tus-Resumable": TUS_VERSION, "Upload-Offset": str(actual_offset)})
        new_offset = actual_offset + len(body)
        if new_offset > sess.size:
            raise HTTPException(status_code=413, detail={"code": "upload_overflow", "message": f"写入超出申报总大小 {sess.size}"})
        with bin_path.open("r+b") as fh:
            fh.seek(actual_offset)
            fh.write(body)
            fh.flush()
        sess.received_ranges = [new_offset]
        headers = {"Tus-Resumable": TUS_VERSION, "Upload-Offset": str(new_offset)}
        if new_offset == sess.size:
            meta_file = upload_dir / "tus_meta.json"
            meta = json.loads(meta_file.read_text(encoding="utf-8")) if meta_file.is_file() else {}
            asset = _finalize(db, sess, upload_dir, meta)
            return Response(status_code=204, headers={**headers, "X-Asset-Id": asset.id, "X-Asset-SHA256": asset.sha256})
        db.commit()
        return Response(status_code=204, headers=headers)


@router.delete("/{upload_id}", include_in_schema=False)
def tus_terminate(upload_id: str, tus_resumable: str | None = Header(default=None, alias="Tus-Resumable"), db: Session = Depends(get_db)):
    _check_ver(tus_resumable)
    with _lock(upload_id):
        sess = db.get(UploadSessionModel, upload_id)
        if sess is None:
            raise HTTPException(status_code=404, detail={"code": "not_found", "message": "tus 上传会话不存在"})
        if sess.committed:
            raise HTTPException(status_code=409, detail={"code": "already_committed", "message": "已入库的不可变素材不可终止"})
        shutil.rmtree(_tus_dir(upload_id), ignore_errors=True)
        db.delete(sess)
        db.commit()
    with _LOCKS_GUARD:
        _UPLOAD_LOCKS.pop(upload_id, None)
    return Response(status_code=204, headers={"Tus-Resumable": TUS_VERSION})
