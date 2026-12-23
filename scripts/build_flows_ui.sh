#!/usr/bin/env bash
# 工作流编辑器中文界面：n8n 官方源码原样构建，只换界面文字这个数据文件。用法：build_flows_ui.sh 输出文件夹
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"; out="$1"; work="$(mktemp -d)"
read -r commit words sha < <(python3 -c "import json;d=json.load(open('$root/locks/flows-ui.json',encoding='utf-8'));print(d['n8n_commit'],d['words'],d['words_commit'])")
git init -q "$work/n8n" && cd "$work/n8n"
git fetch -q --depth 1 https://github.com/n8n-io/n8n.git "$commit" && git checkout -q FETCH_HEAD
curl -sSfL "https://raw.githubusercontent.com/$words/$sha/languages/zh-CN.json" -o "$work/zh.json"
python3 - "packages/frontend/@n8n/i18n/src/locales/en.json" "$work/zh.json" <<'PY'
import json, sys
def over(en, zh):
    return {k: over(v, zh.get(k, {})) if isinstance(v, dict) else zh[k] if isinstance(zh.get(k), type(v)) else v for k, v in en.items()}
en, zh = (json.load(open(p, encoding="utf-8")) for p in sys.argv[1:])
json.dump(over(en, zh), open(sys.argv[1], "w", encoding="utf-8"), ensure_ascii=False)
PY
npx -y pnpm@12.4.2 install --frozen-lockfile --filter "n8n-editor-ui..."
npx -y pnpm@12.4.2 exec turbo run build --filter=n8n-editor-ui
mkdir -p "$out" && cp -r packages/frontend/editor-ui/dist/. "$out/"
