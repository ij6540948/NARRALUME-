"""Immutable SHA-256 local asset vault with chunked upload & Range streaming.

Default storage is content-addressed local filesystem (replacing archived MinIO).
Optional multi-node S3 scaling uses RustFS when `RUSTFS_ENDPOINT` is configured.
"""
from __future__ import annotations

import hashlib
import os
from pathlib import Path
from typing import Any


class AssetVault:
    def __init__(self, root_dir: Path) -> None:
        self.root = root_dir
        self.objects_dir = root_dir / "objects"
        self.uploads_dir = root_dir / "uploads"
        self.proxies_dir = root_dir / "proxies"
        self.exports_dir = root_dir / "exports"
        for d in (self.objects_dir, self.uploads_dir, self.proxies_dir, self.exports_dir):
            d.mkdir(parents=True, exist_ok=True)
        self.rustfs_endpoint = os.getenv("RUSTFS_ENDPOINT")
        self.rustfs_bucket = os.getenv("RUSTFS_BUCKET", "narralume")

    def _sync_to_rustfs(self, digest: str, data: bytes) -> bool:
        """Mirror immutable object to RustFS S3-compatible endpoint when RUSTFS_ENDPOINT is configured."""
        if not self.rustfs_endpoint:
            return False
        try:
            import httpx

            url = f"{self.rustfs_endpoint.rstrip('/')}/{self.rustfs_bucket}/{digest[:2]}/{digest}"
            r = httpx.put(url, content=data, timeout=30.0)
            return r.status_code in {200, 201, 204}
        except Exception:
            return False

    def object_path(self, sha256_hex: str) -> Path:
        prefix = sha256_hex[:2]
        return self.objects_dir / prefix / sha256_hex

    def chunk_path(self, upload_id: str, index: int) -> Path:
        d = self.uploads_dir / upload_id
        d.mkdir(parents=True, exist_ok=True)
        return d / f"{index:08d}.part"

    def write_chunk(self, upload_id: str, index: int, data: bytes, expected_sha256: str | None = None) -> dict[str, Any]:
        actual = hashlib.sha256(data).hexdigest()
        if expected_sha256 and actual != expected_sha256.lower():
            raise ValueError(f"chunk sha256 mismatch: expected {expected_sha256}, got {actual}")
        p = self.chunk_path(upload_id, index)
        p.write_bytes(data)
        return {"index": index, "bytes": len(data), "sha256": actual}

    def commit_upload(self, upload_id: str, expected_sha256: str) -> tuple[Path, int, str]:
        d = self.uploads_dir / upload_id
        if not d.is_dir():
            raise FileNotFoundError(f"upload session {upload_id} has no chunks")
        parts = sorted(d.glob("*.part"))
        hasher = hashlib.sha256()
        total = 0
        tmp_path = d / "assembled.tmp"
        with tmp_path.open("wb") as out:
            for part in parts:
                chunk = part.read_bytes()
                hasher.update(chunk)
                out.write(chunk)
                total += len(chunk)
        digest = hasher.hexdigest()
        if expected_sha256 and digest != expected_sha256.lower():
            tmp_path.unlink(missing_ok=True)
            raise ValueError(f"assembled sha256 mismatch: expected {expected_sha256}, got {digest}")
        final_path = self.object_path(digest)
        final_path.parent.mkdir(parents=True, exist_ok=True)
        if not final_path.exists():
            tmp_path.replace(final_path)
        else:
            tmp_path.unlink(missing_ok=True)
        return final_path, total, digest

    def store_bytes(self, data: bytes) -> tuple[Path, int, str]:
        digest = hashlib.sha256(data).hexdigest()
        final_path = self.object_path(digest)
        final_path.parent.mkdir(parents=True, exist_ok=True)
        if not final_path.exists():
            final_path.write_bytes(data)
        self._sync_to_rustfs(digest, data)
        return final_path, len(data), digest

    def storage_info(self) -> dict[str, Any]:
        return {
            "backend": "rustfs_s3" if self.rustfs_endpoint else "immutable_sha256_local_fs",
            "rustfs_endpoint": self.rustfs_endpoint,
            "root_configured": True,
        }
