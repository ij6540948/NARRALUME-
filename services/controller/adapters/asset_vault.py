"""Immutable SHA-256 local asset vault with chunked upload, Range streaming, auto-thumbnails & safe GC.

Default storage is content-addressed local filesystem (replacing archived MinIO).
Optional multi-node S3 scaling uses RustFS when `RUSTFS_ENDPOINT` is configured.
"""
from __future__ import annotations

import errno
import hashlib
import os
import shutil
import time
from pathlib import Path
from typing import Any

_HEX_CHARS = frozenset("0123456789abcdef")


def _validate_sha256(sha256_hex: str) -> str:
    raw = (sha256_hex or "").strip().lower()
    if len(raw) < 4 or any(ch not in _HEX_CHARS for ch in raw):
        raise ValueError(f"invalid sha256 digest: {sha256_hex!r}")
    return raw


def _is_sha256_name(name: str) -> bool:
    low = (name or "").strip().lower()
    return len(low) == 64 and all(ch in _HEX_CHARS for ch in low)


def _atomic_move(src: Path, dst: Path) -> None:
    """Windows/SMB-safe atomic move with WinError 5/32 retry, concurrent identical-SHA dedup & EXDEV fallback."""
    for attempt in range(5):
        if dst.is_file():
            src.unlink(missing_ok=True)
            return
        try:
            os.replace(src, dst)
            return
        except PermissionError:
            if dst.is_file():
                src.unlink(missing_ok=True)
                return
            if attempt == 4:
                raise
            time.sleep(0.05 * (attempt + 1))
        except OSError as exc:
            if dst.is_file():
                src.unlink(missing_ok=True)
                return
            if exc.errno == errno.EXDEV:
                staged = dst.parent / f".{dst.name}.{os.getpid()}.{time.time_ns()}.tmp"
                try:
                    shutil.copyfile(src, staged)
                    os.replace(staged, dst) if not dst.is_file() else staged.unlink(missing_ok=True)
                except Exception:
                    staged.unlink(missing_ok=True)
                    raise
                src.unlink(missing_ok=True)
                return
            if getattr(exc, "winerror", None) in {5, 32} and attempt < 4:
                time.sleep(0.05 * (attempt + 1))
                continue
            raise


class AssetVault:
    def __init__(self, root_dir: Path | None = None, *, thumbs_dir: Path | None = None) -> None:
        resolved_root, resolved_thumbs = self._resolve_effective_dirs(root_dir, thumbs_dir)
        self.root = resolved_root
        self.objects_dir = resolved_root / "objects"
        self.uploads_dir = resolved_root / "uploads"
        self.proxies_dir = resolved_root / "proxies"
        self.thumbs_dir = resolved_thumbs
        self.exports_dir = resolved_root / "exports"
        for d in (self.objects_dir, self.uploads_dir, self.proxies_dir, self.thumbs_dir, self.exports_dir):
            if not d.is_dir():
                d.mkdir(parents=True, exist_ok=True)
        self.rustfs_endpoint = os.getenv("RUSTFS_ENDPOINT")
        self.rustfs_bucket = os.getenv("RUSTFS_BUCKET", "narralume")

    @staticmethod
    def _resolve_effective_dirs(root_dir: Path | None, thumbs_dir: Path | None) -> tuple[Path, Path]:
        try:
            from narralume_controller.config import _norm_path_key, settings
        except ImportError:
            if root_dir is None:
                raise
            return root_dir, (thumbs_dir if thumbs_dir is not None else root_dir / "thumbs")
        default_local = settings.resolved_data_dir() / "vault"
        if root_dir is None or _norm_path_key(root_dir) == _norm_path_key(default_local):
            eff_root = settings.resolved_vault_dir()
            eff_thumbs = thumbs_dir if thumbs_dir is not None else settings.resolved_thumbs_dir()
            return eff_root, eff_thumbs
        return root_dir, (thumbs_dir if thumbs_dir is not None else root_dir / "thumbs")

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

    def write_object_path(self, sha256_hex: str) -> Path:
        raw = _validate_sha256(sha256_hex)
        return self.objects_dir / raw[:2] / raw

    def object_path(self, sha256_hex: str) -> Path:
        raw = _validate_sha256(sha256_hex)
        primary = self.objects_dir / raw[:2] / raw
        if primary.is_file():
            return primary
        try:
            from narralume_controller.config import _norm_path_key, settings

            local_vault = settings.resolved_data_dir() / "vault"
            if _norm_path_key(self.root) != _norm_path_key(local_vault):
                legacy = local_vault / "objects" / raw[:2] / raw
                if legacy.is_file():
                    return legacy
        except ImportError:
            pass
        return primary

    def thumb_path(self, sha256_hex: str) -> Path:
        raw = _validate_sha256(sha256_hex)
        return self.thumbs_dir / f"{raw}.jpg"

    def chunk_path(self, upload_id: str, index: int) -> Path:
        safe_id = Path(upload_id).name
        if safe_id != upload_id or ".." in safe_id or safe_id in {".", ""}:
            raise ValueError("invalid upload_id")
        d = self.uploads_dir / safe_id
        if not d.is_dir():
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
        safe_id = Path(upload_id).name
        if safe_id != upload_id or ".." in safe_id or safe_id in {".", ""}:
            raise ValueError("invalid upload_id")
        d = self.uploads_dir / safe_id
        if not d.is_dir():
            raise FileNotFoundError(f"upload session {upload_id} has no chunks")
        parts = sorted(d.glob("*.part"))
        hasher, total = hashlib.sha256(), 0
        tmp_path = d / "assembled.tmp"
        with tmp_path.open("wb") as out:
            for part in parts:
                chunk = part.read_bytes()
                hasher.update(chunk)
                out.write(chunk)
                total += len(chunk)
        actual = hasher.hexdigest()
        if expected_sha256 and actual != expected_sha256.lower():
            tmp_path.unlink(missing_ok=True)
            raise ValueError(f"assembled sha256 mismatch: expected {expected_sha256}, got {actual}")
        final_path = self.write_object_path(actual)
        if not final_path.parent.is_dir():
            final_path.parent.mkdir(parents=True, exist_ok=True)
        _atomic_move(tmp_path, final_path)
        shutil.rmtree(d, ignore_errors=True)
        if self.rustfs_endpoint and final_path.is_file():
            self._sync_to_rustfs(actual, final_path.read_bytes())
        return final_path, total, actual

    def store_bytes(self, data: bytes) -> tuple[Path, int, str]:
        digest = hashlib.sha256(data).hexdigest()
        final_path = self.write_object_path(digest)
        if not final_path.parent.is_dir():
            final_path.parent.mkdir(parents=True, exist_ok=True)
        if not final_path.exists():
            final_path.write_bytes(data)
        self._sync_to_rustfs(digest, data)
        return final_path, len(data), digest

    def generate_thumbnail(self, sha256_hex: str, mime: str, max_width: int = 360) -> Path | None:
        """Generate a real JPEG thumbnail for images (Pillow) or videos (PyAV first frame) (A03-04)."""
        src = self.object_path(sha256_hex)
        if not src.is_file():
            return None
        dst = self.thumb_path(sha256_hex)
        if dst.is_file() and dst.stat().st_size > 0:
            return dst
        try:
            from PIL import Image

            img: Image.Image | None = None
            if mime.startswith("image/"):
                img = Image.open(src).convert("RGB")
            elif mime.startswith("video/"):
                import av

                with av.open(str(src)) as container:
                    vstream = next((s for s in container.streams if s.type == "video"), None)
                    if vstream is not None:
                        for frame in container.decode(vstream):
                            img = frame.to_image().convert("RGB")
                            break
            if img is None:
                return None
            w, h = img.size
            if w > max_width and w > 0:
                new_h = max(1, int(h * max_width / w))
                img = img.resize((max_width, new_h), Image.Resampling.LANCZOS)
            dst.parent.mkdir(parents=True, exist_ok=True)
            img.save(dst, format="JPEG", quality=82, optimize=True)
            return dst
        except Exception:
            return None

    def _dir_stats(self, directory: Path) -> tuple[int, int]:
        count, total = 0, 0
        if directory.is_dir():
            for p in directory.rglob("*"):
                if p.is_file():
                    count += 1
                    try:
                        total += p.stat().st_size
                    except OSError:
                        pass
        return count, total

    def compute_storage_quota(self, referenced_sha256s: set[str], quota_gb: float = 200.0) -> dict[str, Any]:
        """Compute exact vault disk usage, ref counts, and orphan blobs (A26-05/06)."""
        obj_count, obj_bytes = self._dir_stats(self.objects_dir)
        proxy_count, proxy_bytes = self._dir_stats(self.proxies_dir)
        thumb_count, thumb_bytes = self._dir_stats(self.thumbs_dir)
        export_count, export_bytes = self._dir_stats(self.exports_dir)
        upload_count, upload_bytes = self._dir_stats(self.uploads_dir)

        orphan_blobs: list[str] = []
        orphan_bytes = 0
        for p in self.objects_dir.rglob("*"):
            if p.is_file() and _is_sha256_name(p.name) and p.name.lower() not in referenced_sha256s:
                orphan_blobs.append(p.name)
                try:
                    orphan_bytes += p.stat().st_size
                except OSError:
                    pass

        total_bytes = obj_bytes + proxy_bytes + thumb_bytes + export_bytes + upload_bytes
        quota_bytes = int(quota_gb * (1024**3))
        try:
            disk_free_gb: float | None = round(shutil.disk_usage(self.root).free / (1024**3), 2)
        except OSError:
            disk_free_gb = None
        return {
            "quota_gb": quota_gb,
            "used_bytes": total_bytes,
            "used_mb": round(total_bytes / (1024**2), 2),
            "usage_ratio": round(total_bytes / max(1, quota_bytes), 4),
            "disk_free_gb": disk_free_gb,
            "breakdown": {
                "objects": {"count": obj_count, "bytes": obj_bytes},
                "proxies": {"count": proxy_count, "bytes": proxy_bytes},
                "thumbs": {"count": thumb_count, "bytes": thumb_bytes},
                "exports": {"count": export_count, "bytes": export_bytes},
                "uploads_staging": {"count": upload_count, "bytes": upload_bytes},
            },
            "referenced_objects": len(referenced_sha256s),
            "orphan_objects_count": len(orphan_blobs),
            "orphan_bytes": orphan_bytes,
        }

    def run_safe_gc(self, referenced_sha256s: set[str], dry_run: bool = True, stale_upload_hours: float = 24.0) -> dict[str, Any]:
        """Reference-counted safe GC: NEVER removes any blob referenced by AssetModel (A26-06)."""
        reclaimed_blobs: list[str] = []
        reclaimed_bytes = 0
        for p in list(self.objects_dir.rglob("*")):
            if not (p.is_file() and _is_sha256_name(p.name) and p.name.lower() not in referenced_sha256s):
                continue
            try:
                sz = p.stat().st_size
            except OSError:
                continue
            reclaimed_blobs.append(p.name)
            reclaimed_bytes += sz
            if not dry_run:
                try:
                    p.unlink(missing_ok=True)
                    self.thumb_path(p.name).unlink(missing_ok=True)
                except OSError:
                    pass

        stale_uploads_removed: list[str] = []
        cutoff = time.time() - stale_upload_hours * 3600.0
        for d in list(self.uploads_dir.iterdir()):
            if not d.is_dir():
                continue
            try:
                if d.stat().st_mtime >= cutoff:
                    continue
            except OSError:
                continue
            stale_uploads_removed.append(d.name)
            if not dry_run:
                shutil.rmtree(d, ignore_errors=True)

        return {
            "dry_run": dry_run,
            "reclaimed_blobs_count": len(reclaimed_blobs),
            "reclaimed_bytes": reclaimed_bytes,
            "stale_uploads_removed": stale_uploads_removed,
            "protected_referenced_count": len(referenced_sha256s),
        }

    def storage_info(self) -> dict[str, Any]:
        return {
            "backend": "rustfs_s3" if self.rustfs_endpoint else "immutable_sha256_local_fs",
            "rustfs_endpoint": self.rustfs_endpoint,
            "root_configured": True,
        }


from adapters.temporal_dag_helpers import migrate_local_vault_objects  # noqa: E402,F401
