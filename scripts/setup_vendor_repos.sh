#!/usr/bin/env bash
set -euo pipefail

# NARRALUME · 叙光 — 拉取并锁定高星活跃上游开源源码仓（严禁修改上游源码）
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VENDOR_DIR="${ROOT_DIR}/vendor"
LOCK_FILE="${ROOT_DIR}/locks/vendor-commits.json"

mkdir -p "${VENDOR_DIR}" "$(dirname "${LOCK_FILE}")"

clone_or_update() {
  local name="$1"
  local url="$2"
  local dest="${VENDOR_DIR}/${name}"
  if [ ! -d "${dest}/.git" ]; then
    echo "[VENDOR] Cloning ${name} from ${url} ..."
    git clone --depth 1 "${url}" "${dest}"
  else
    echo "[VENDOR] Already present: ${name}"
  fi
}

# 全部来自 spec/规范/最终开源代码锁定清单.json 核定的高星活跃仓
clone_or_update "openreel-video"       "https://github.com/Augani/openreel-video.git"
clone_or_update "rea-video"            "https://github.com/JuneYaooo/rea-video.git"
clone_or_update "hypit"                "https://github.com/hypit-ai/hypit.git"
clone_or_update "screenwriting-skills" "https://github.com/jtydhr88/screenwriting-skills.git"

# 记录精确 immutable commit SHA 到 locks/vendor-commits.json
python3 - <<PY
import json, subprocess
from pathlib import Path

vendor = Path("${VENDOR_DIR}")
out = {}
for name in ["openreel-video", "rea-video", "hypit", "screenwriting-skills"]:
    d = vendor / name
    sha = subprocess.check_output(["git", "-C", str(d), "rev-parse", "HEAD"], text=True).strip()
    url = subprocess.check_output(["git", "-C", str(d), "remote", "get-url", "origin"], text=True).strip()
    out[name] = {"url": url, "commit": sha, "checkout": f"vendor/{name}"}

Path("${LOCK_FILE}").write_text(json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print("[VENDOR] Locked commits written to ${LOCK_FILE}")
PY
