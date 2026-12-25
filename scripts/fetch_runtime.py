"""按 locks/runtime-binaries.json 下载官方原版程序，核对校验值后放进 runtime/。"""
from __future__ import annotations

import argparse
import bz2
import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def _file_sha256(path: Path) -> str:
    with path.open("rb") as fh:
        return hashlib.file_digest(fh, "sha256").hexdigest()


def _unpack(archive: Path, dest: Path, name: str) -> None:
    suffixes = archive.suffixes
    if suffixes[-2:] == [".tar", ".gz"] or archive.suffix == ".tgz":
        shutil.unpack_archive(archive, dest, format="gztar")
        archive.unlink()
    elif suffixes[-2:] == [".tar", ".bz2"]:
        shutil.unpack_archive(archive, dest, format="bztar")
        archive.unlink()
    elif archive.suffix == ".bz2":
        target = dest / name
        target.write_bytes(bz2.decompress(archive.read_bytes()))
        target.chmod(0o755)
        archive.unlink()
    elif archive.suffix == ".txz":
        shutil.unpack_archive(archive, dest, format="xztar")
        archive.unlink()
    elif archive.suffix not in {".exe", ".isl", ".onnx"}:
        shutil.unpack_archive(archive, dest)
        archive.unlink()


def main() -> None:
    ap = argparse.ArgumentParser(description="Fetch locked upstream runtime binaries with SHA-256 verification.")
    ap.add_argument("--only", nargs="*", help="Only fetch/verify listed runtime names.")
    ap.add_argument("--verify-only", action="store_true", help="Only verify already-fetched runtime/.sha256 files.")
    args = ap.parse_args()

    system = "windows" if sys.platform == "win32" else "linux"
    catalog = json.loads((ROOT / "locks/runtime-binaries.json").read_text(encoding="utf-8"))
    selected = set(args.only) if args.only else None

    for name, spec in catalog.items():
        if selected is not None and name not in selected:
            continue
        if system not in spec:
            continue
        entry = spec[system]
        expected_sha = str(entry.get("sha256") or "").strip().lower()
        if not expected_sha or len(expected_sha) != 64:
            sys.exit(f"{name} 缺少有效的 64 位 SHA-256 锁定值，拒绝下载")
        url, dest = entry["url"], ROOT / "runtime" / name
        done = dest / ".sha256"
        if done.is_file() and done.read_text(encoding="ascii").strip().lower() == expected_sha:
            print(f"{name} {spec['version']} 已经有了")
            continue
        if args.verify_only:
            sys.exit(f"{name} {spec['version']} 尚未就绪或校验值不匹配")
        dest.mkdir(parents=True, exist_ok=True)
        archive = dest / url.rsplit("/", 1)[1]
        subprocess.run(
            ["curl", "-fsSL", "--retry", "6", "--retry-all-errors", "--connect-timeout", "20", "-o", str(archive), url],
            check=True,
        )
        digest = _file_sha256(archive)
        if digest != expected_sha:
            archive.unlink(missing_ok=True)
            sys.exit(f"{name} 校验值不符：期望 {expected_sha}，实际 {digest}")
        _unpack(archive, dest, name)
        done.write_text(digest, encoding="ascii")
        print(f"{name} {spec['version']} 校验通过")


if __name__ == "__main__":
    main()
