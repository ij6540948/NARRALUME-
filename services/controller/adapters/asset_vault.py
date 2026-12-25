"""Immutable SHA-256 asset vault with optional tiered storage, diskcache LRU hot cache & rclone sync.

Default storage is content-addressed local filesystem. When `primary_root` points to a file server
share (e.g., SMB UNC / mounted volume), hot reads are served from a bounded local `diskcache` LRU
cache and misses are atomically staged from `primary_root` via `rclone` (with bandwidth limits) or
streaming file copy.
"""
from __future__ import annotations

import hashlib
import os
import shutil
import subprocess
import time
from pathlib import Path
from typing import Any

from diskcache import Cache

_CHUNK_BYTES = 4 * 1024 * 1024


def _file_sha256(path: Path) -> str:
    with path.open("rb") as fh:
        return hashlib.file_digest(fh, "sha256").hexdigest()


def _copy_atomic(src: Path, dst: Path, *, rclone_exe: str | None = None, bwlimit: str = "") -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    part = dst.with_name(f"{dst.name}.{os.getpid()}.part")
    if rclone_exe and bwlimit:
        cmd = [rclone_exe, "copyto", "--checksum", f"--bwlimit={bwlimit}", str(src), str(part)]
        res = subprocess.run(cmd, capture_output=True, text=True, check=False, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        if res.returncode == 0 and part.is_file():
            os.replace(part, dst)
            return
        part.unlink(missing_ok=True)
    with src.open("rb") as fin, part.open("wb") as fout:
        shutil.copyfileobj(fin, fout, _CHUNK_BYTES)
    os.replace(part, dst)


class AssetVault:
    def __init__(
        self,
        root_dir: Path,
        *,
        primary_root: Path | None = None,
        hot_cache_dir: Path | None = None,
        hot_cache_max_gb: float = 100.0,
        hot_cache_enabled: bool = False,
        bwlimit_rclone: str = "",
        rclone_exe: str | None = None,
    ) -> None:
        self.root = Path(root_dir)
        self.primary_root = Path(primary_root) if primary_root else self.root
        self.tiered = self.primary_root.resolve() != self.root.resolve()
        self.objects_dir = self.primary_root / "objects"
        self.uploads_dir = self.root / "uploads"
        self.proxies_dir = self.root / "proxies"
        self.exports_dir = self.root / "exports"
        self.quarantine_dir = self.primary_root / "quarantine"
        for d in (self.objects_dir, self.uploads_dir, self.proxies_dir, self.exports_dir, self.quarantine_dir):
            d.mkdir(parents=True, exist_ok=True)
        self.rustfs_endpoint = os.getenv("RUSTFS_ENDPOINT")
        self.bwlimit_rclone = bwlimit_rclone
        self.rclone_exe = rclone_exe or shutil.which("rclone")
        self.hot_cache_enabled = bool(hot_cache_enabled and self.tiered)
        self.hot_cache_max_bytes = max(1, int(hot_cache_max_gb * (1024**3)))
        self.hot_cache_dir = Path(hot_cache_dir) if hot_cache_dir else (self.root / "hot_cache")
        self._hot_objects = self.hot_cache_dir / "objects"
        self._index_dir = self.hot_cache_dir / "lru_index"
        self._stats = {"hits": 0, "misses": 0, "evictions": 0}
        if self.hot_cache_enabled:
            self._hot_objects.mkdir(parents=True, exist_ok=True)
            self._index_dir.mkdir(parents=True, exist_ok=True)

    @classmethod
    def from_storage_config(cls, local_root: Path, storage_cfg: dict[str, Any]) -> AssetVault:
        primary = str(storage_cfg.get("primary_vault_root") or "").strip()
        hot = storage_cfg.get("hot_cache") or {}
        prefetch = storage_cfg.get("prefetch") or {}
        hot_dir = str(hot.get("dir") or "").strip()
        return cls(
            local_root,
            primary_root=Path(primary) if primary else None,
            hot_cache_dir=Path(hot_dir) if hot_dir else None,
            hot_cache_max_gb=float(hot.get("max_gb", 100.0)),
            hot_cache_enabled=bool(hot.get("enabled", True)) and bool(primary),
            bwlimit_rclone=str(prefetch.get("bwlimit_rclone") or ""),
        )

    def _open_lru(self) -> Cache:
        return Cache(str(self._index_dir), eviction_policy="least-recently-used")

    def primary_object_path(self, sha256_hex: str) -> Path:
        return self.objects_dir / sha256_hex[:2] / sha256_hex

    def hot_object_path(self, sha256_hex: str) -> Path:
        return self._hot_objects / sha256_hex[:2] / sha256_hex

    def _touch_hot(self, sha256_hex: str, size: int) -> None:
        if not self.hot_cache_enabled:
            return
        with self._open_lru() as cache:
            cache.set(sha256_hex, {"size": size, "last_access": time.time()})

    def evict_hot_cache(self, protected_shas: set[str] | None = None) -> int:
        """Evict least-recently-used hot cache entries until within max_bytes; never drop unbacked files."""
        if not self.hot_cache_enabled:
            return 0
        protected = protected_shas or set()
        evicted = 0
        with self._open_lru() as cache:
            entries: list[tuple[float, str, int]] = []
            total = 0
            for key in list(cache.iterkeys()):
                meta = cache.get(key)
                if not isinstance(meta, dict):
                    continue
                hp = self.hot_object_path(str(key))
                if not hp.is_file():
                    cache.delete(key)
                    continue
                sz = hp.stat().st_size
                total += sz
                entries.append((float(meta.get("last_access", 0.0)), str(key), sz))
            entries.sort(key=lambda item: item[0])
            for _, sha, sz in entries:
                if total <= self.hot_cache_max_bytes:
                    break
                if sha in protected or not self.primary_object_path(sha).is_file():
                    continue
                self.hot_object_path(sha).unlink(missing_ok=True)
                cache.delete(sha)
                total -= sz
                evicted += 1
        self._stats["evictions"] += evicted
        return evicted

    def object_path(self, sha256_hex: str, *, protected_shas: set[str] | None = None) -> Path:
        primary = self.primary_object_path(sha256_hex)
        if not self.hot_cache_enabled:
            return primary
        hot = self.hot_object_path(sha256_hex)
        if hot.is_file():
            if _file_sha256(hot) == sha256_hex.lower():
                self._stats["hits"] += 1
                self._touch_hot(sha256_hex, hot.stat().st_size)
                return hot
            hot.unlink(missing_ok=True)
        if not primary.is_file():
            return primary
        self._stats["misses"] += 1
        _copy_atomic(primary, hot, rclone_exe=self.rclone_exe, bwlimit=self.bwlimit_rclone)
        self._touch_hot(sha256_hex, hot.stat().st_size)
        self.evict_hot_cache(protected_shas=(protected_shas or set()) | {sha256_hex})
        return hot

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
        final_path = self.primary_object_path(digest)
        final_path.parent.mkdir(parents=True, exist_ok=True)
        if not final_path.exists():
            _copy_atomic(tmp_path, final_path, rclone_exe=self.rclone_exe, bwlimit=self.bwlimit_rclone)
        tmp_path.unlink(missing_ok=True)
        shutil.rmtree(d)
        if self.hot_cache_enabled:
            hot = self.hot_object_path(digest)
            if not hot.exists():
                _copy_atomic(final_path, hot)
            self._touch_hot(digest, total)
            self.evict_hot_cache(protected_shas={digest})
            return hot, total, digest
        return final_path, total, digest

    def commit_file(self, src_path: Path, expected_sha256: str = "") -> tuple[Path, int, str]:
        """Atomically ingest a streamed local file (e.g. tus 1.0 upload) into immutable SHA-256 vault."""
        if not src_path.is_file():
            raise FileNotFoundError(f"source upload file missing: {src_path}")
        digest = _file_sha256(src_path)
        total = src_path.stat().st_size
        if expected_sha256 and digest != expected_sha256.lower():
            raise ValueError(f"file sha256 mismatch: expected {expected_sha256}, got {digest}")
        final_path = self.primary_object_path(digest)
        final_path.parent.mkdir(parents=True, exist_ok=True)
        if not final_path.exists():
            _copy_atomic(src_path, final_path, rclone_exe=self.rclone_exe, bwlimit=self.bwlimit_rclone)
        if self.hot_cache_enabled:
            hot = self.hot_object_path(digest)
            if not hot.exists():
                _copy_atomic(final_path, hot)
            self._touch_hot(digest, total)
            self.evict_hot_cache(protected_shas={digest})
            return hot, total, digest
        return final_path, total, digest

    def store_bytes(self, data: bytes) -> tuple[Path, int, str]:
        digest = hashlib.sha256(data).hexdigest()
        final_path = self.primary_object_path(digest)
        final_path.parent.mkdir(parents=True, exist_ok=True)
        if not final_path.exists():
            part = final_path.with_name(f"{final_path.name}.{os.getpid()}.part")
            part.write_bytes(data)
            os.replace(part, final_path)
        if self.hot_cache_enabled:
            hot = self.hot_object_path(digest)
            hot.parent.mkdir(parents=True, exist_ok=True)
            if not hot.exists():
                part = hot.with_name(f"{hot.name}.{os.getpid()}.part")
                part.write_bytes(data)
                os.replace(part, hot)
            self._touch_hot(digest, len(data))
            self.evict_hot_cache(protected_shas={digest})
            return hot, len(data), digest
        return final_path, len(data), digest

    def hot_cache_bytes_used(self) -> int:
        if not self.hot_cache_enabled or not self._hot_objects.is_dir():
            return 0
        return sum(p.stat().st_size for p in self._hot_objects.rglob("*") if p.is_file())

    def storage_info(self) -> dict[str, Any]:
        backend = "rustfs_s3" if self.rustfs_endpoint else ("tiered_sha256_vault" if self.tiered else "immutable_sha256_local_fs")
        return {
            "backend": backend,
            "rustfs_endpoint": self.rustfs_endpoint,
            "root_configured": True,
            "tiered": self.tiered,
            "primary_root": str(self.primary_root),
            "hot_cache": {
                "enabled": self.hot_cache_enabled,
                "dir": str(self.hot_cache_dir) if self.hot_cache_enabled else None,
                "max_bytes": self.hot_cache_max_bytes,
                "bytes_used": self.hot_cache_bytes_used(),
                **self._stats,
            },
        }
