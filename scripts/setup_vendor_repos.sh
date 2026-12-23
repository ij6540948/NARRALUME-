#!/usr/bin/env bash
# 按 locks/vendor-commits.json 的提交号取上游源码（只读锁定，不改上游，不自动升级）
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
python3 -c "
import json
for n, r in json.load(open('locks/vendor-commits.json', encoding='utf-8')).items():
    print(n, r['url'], r['commit'], *r.get('paths', []))
" | tr -d '\r' | while read -r name url sha paths; do
  dest="vendor/${name}"
  [ -d "${dest}/.git" ] || git init -q "${dest}"
  git -C "${dest}" config remote.origin.url "${url}"
  if [ -n "${paths}" ]; then  # 大仓库只取用到的目录
    git -C "${dest}" sparse-checkout set ${paths}
    git -C "${dest}" fetch -q --depth 1 --filter=blob:none origin "${sha}"
  else
    git -C "${dest}" fetch -q --depth 1 origin "${sha}"
  fi
  git -C "${dest}" checkout -q --detach FETCH_HEAD
  echo "[VENDOR] ${name} @ $(git -C "${dest}" rev-parse HEAD)"
done
