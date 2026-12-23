"""按 locks/runtime-binaries.json 下载官方原版程序，核对校验值后放进 runtime/。"""
import bz2
import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
system = "windows" if sys.platform == "win32" else "linux"
for name, spec in json.loads((ROOT / "locks/runtime-binaries.json").read_text(encoding="utf-8")).items():
    if system not in spec:
        continue
    url, dest = spec[system]["url"], ROOT / "runtime" / name
    done = dest / ".sha256"
    if done.is_file() and done.read_text(encoding="ascii") == spec[system]["sha256"]:
        print(f"{name} {spec['version']} 已经有了")
        continue
    dest.mkdir(parents=True, exist_ok=True)
    archive = dest / url.rsplit("/", 1)[1]
    subprocess.run(["curl", "-fsSL", "--retry", "6", "--retry-all-errors", "--connect-timeout", "20", "-o", str(archive), url], check=True)
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    if digest != spec[system]["sha256"]:
        sys.exit(f"{name} 校验值不符：{digest}")
    if archive.suffixes[-2:] != [".tar", ".bz2"] and archive.suffix == ".bz2":
        (dest / name).write_bytes(bz2.decompress(archive.read_bytes()))
        (dest / name).chmod(0o755)
    elif archive.suffix not in {".exe", ".isl", ".onnx"}:
        shutil.unpack_archive(archive, dest, format="xztar" if archive.suffix == ".txz" else None)
        archive.unlink()
    done.write_text(digest, encoding="ascii")
    print(f"{name} {spec['version']} 校验通过")
