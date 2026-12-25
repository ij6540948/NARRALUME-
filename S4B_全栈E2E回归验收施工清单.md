# S4B 全栈真浏览器 Playwright E2E 回归与 S1-S3 商业闭环验收施工清单（NARRALUME · 叙光）

> 分支：`build/reinforced` ｜ 基线提交：`d607146` ｜ 严格文件边界：仅新建/修改 `tests/e2e/s4_unified_viral_series_gate.spec.ts` 与 `S4B_全栈E2E回归验收施工清单.md`；零修改 `services/`、`config/`、`apps/web/src/`、`packaging/`、`spec/`、`vendor/`、`.claude/`、`.codex/`、`.serena/`；未触碰 `8765` 端口；未执行 `git commit`/`git push`。

---

## 一、自检与实测发现的问题盘点（零绕过、零弱化断言）

### 1. 运行环境实测说明
- `services/controller/adapters/local_database.py:80` 在 `initdb` 时传入了 PostgreSQL 17+ 专用参数 `--locale-provider=builtin --builtin-locale=C.UTF-8`，而 `G:\FilmForge\engines\postgres-16\bin\initdb.exe` 为 PostgreSQL `16.16`；使用仓库 `G:\FilmForge\toolcache\env.sh` 指定的 `NARRALUME_POSTGRES_BIN=G:\FilmForge\toolcache\pg\pgsql\bin`（PostgreSQL `18.7`）+ `TEMPORAL_SERVER_EXE=G:\FilmForge\NARRALUME-\runtime\temporal\temporal-server.exe` + `NARRALUME_TEMPORAL_SQL_TOOL` + `NARRALUME_RESTIC` + `NARRALUME_DISABLE_MDNS=1` 后，隔离端口 PG(`17496`) + Temporal(`17233`) + FastAPI(`18102`) 全部正常启动并自动清理。

### 2. 全栈实测暴露的 2 个真实 P0 生产代码回归 Bug（按规严禁越界修改，如实上报主控）

#### **[P0-BUG-1] S1 本地上传默认 `unverified_local` 权属导致既有全链路与生产 UI 阻塞**
- **复现路径**：运行既有全量回归 `tests/e2e/commercial_ui_gate.spec.ts` → 在 `test.beforeAll` 第 65 行立即失败（1 failed / 48 did not run）：
  ```
  Error: expect(received).toBeTruthy()  Received: false
  at tests/e2e/commercial_ui_gate.spec.ts:65:130
  POST /api/v1/projects/{projectId}/shots/{shotId}/media  { asset_id }
  ```
- **精确根因**：
  1. S1 (`45ca04a`) 在 `services/controller/src/narralume_controller/routers/core_v1.py:775-785` (`commit_upload`) 中将所有未显式传 `rights_basis` 的本地用户上传素材默认标记为 `unverified_local`，仅授予 `rights_scope: ["analyze", "play"]`。
  2. 前端 `apps/web/src/lib/api.ts:506-509` (`uploadAssetFile`) 与 `apps/web/src/lib/tusUpload.ts` 及素材库/分镜板/发布弹窗均未提供或透传 `rights_basis`，导致真实用户在界面上传自己的视频/图片后：
     - 拖入分镜或调 `POST /projects/{id}/shots/{sid}/media`（需 `pixel_reuse`）→ **403 `no_rights`**；
     - 在素材库点「发布到平台」调 `POST /api/v1/publish`（需 `commercial_publish`）→ **403 `no_rights`**；
     - 在「处理素材」调用 `follow`/`dub`/`reframe` 等工具 → **403 `no_rights`**；
     - 在造型室上传参考图生图 → **403 `no_rights`**。
  3. 同步核查 `tests/e2e/wave2_ui_gate.spec.ts:183`：该处同样调用了 `POST /shots/{id}/media` 且未校验 `.ok()`，实际亦被 403 静默拒收（其余 13 项未依赖该单镜画面故全部 13/13 通过）。
- **建议修复方向（供主控统筹）**：在前端上传/素材权属声明交互中补齐创作者自有素材权属确认（如上传区「自有原创/已获授权」默认勾选或一键补登接口），或在素材库提供显式权属声明入口，并同步对齐 `commercial_ui_gate.spec.ts` / `wave2_ui_gate.spec.ts`。

#### **[P0-BUG-2] `/viral?tab=compare` 原片对照台在任意真实 `<video>` 加载元数据后直接触发 React ErrorBoundary 整页崩溃**
- **复现路径**：运行 `tests/e2e/s4_unified_viral_series_gate.spec.ts` 用例 7 → 打开 `/viral?tab=compare` 选中有真实视频（授权原片或生成成片）的工程 → 约 100ms 视频触发 `loadedmetadata` 后整页崩溃进入 ErrorBoundary：
  ```
  heading "这一页出了问题"
  paragraph: 你的作品都还在主控里。Cannot read properties of null (reading 'duration')
  ```
- **精确根因**：`apps/web/src/components/ReferenceComparePanel.tsx` 第 **176 行**（参考原片 `<video>`）与第 **183 行**（生成成片 `<video>`）：
  ```tsx
  onLoadedMetadata={(e) => setDuration((d) => Math.max(d, e.currentTarget.duration || 0))}
  ```
  在 React 18/19 中，`SyntheticEvent.currentTarget` 在事件派发结束后即被置空（`null`），而在 `setDuration((d) => ...)` 异步函数式更新器内延迟读取 `e.currentTarget.duration` 必然抛出 `TypeError: Cannot read properties of null (reading 'duration')`，直接击穿整个 `/viral?tab=compare` 页面！
- **精确修复方案（2 行即可根治）**：
  在调用 `setDuration` 前同步取出数值：
  ```tsx
  onLoadedMetadata={(e) => { const dur = e.currentTarget.duration || 0; setDuration((d) => Math.max(d, dur)); }}
  ```

### 3. 逐张看图发现的 2 处轻微 P2 视觉/文案打磨点（非阻塞）
1. `apps/web/src/components/viral/OverseasDubbingPanel.tsx:224`（见 `05-overseas-blind-test-dark.png`）：跳过分集列表直接渲染了后端错误码 `第 2 集：missing_film_asset`，建议映射为中文「尚未生成成片」。
2. `apps/web/src/components/viral/OverseasDubbingPanel.tsx:160`（见 `05-overseas-blind-test-dark.png`）：「口型同步方案」下拉触发器在选中含长注释的 `实时唇形同步 (MuseTalk) — 默认 16GB 显卡对口型主力引擎` 时在 `h-8` 内折行略显紧凑，建议加 `truncate` 或在触发器仅展示短标题。

---

## 二、实测结果总览

| 套件 | 实测结果 | 耗时 | 说明 |
| :--- | :--- | :--- | :--- |
| `tests/e2e/wave2_ui_gate.spec.ts` | **13 / 13 通过（0 fail）** | `1.5m` | OpenReel 拖动实测 `p50=33ms / p95=58ms / 14 distinct timecodes`；125+ 真实素材虚拟滚动、双主题 Axe、治理审计 6 子页、交接包、GC、外发授权、批量导出全部通过 |
| `tests/e2e/commercial_ui_gate.spec.ts` | **0 / 49 通过（1 failed in `beforeAll`, 48 did not run）** | `30s` | 触发 **[P0-BUG-1]**（`beforeAll` L65 `POST /shots/{id}/media` 遭 S1 `unverified_local` 403 拦截） |
| `tests/e2e/s4_unified_viral_series_gate.spec.ts` | **6 / 7 通过（用例 1–6 全绿，用例 7 暴露真实前端崩溃）** | `1.0m` | 用例 1–6 全部真全栈通过（零 `TECH_WORDS`、零溢出、零 console/pageerror、真实 PG 落库）；用例 7 验证完 Hypit 权威识别 + `POST /hypit/materialize` 200 后触发 **[P0-BUG-2]** |

---

## 三、成熟开源测试工具选型（复用仓库锁版）

| 测试能力 | 选定方案与依据 |
| :--- | :--- |
| **真浏览器全栈 E2E 框架** | 复用仓库已锁版 `@playwright/test@1.66.1` + 真 Chrome 通道（零 `page.route` 假数据，直连真 PG + 真 Temporal + 真 FastAPI） |
| **真实音视频素材构造** | 复用同捆 `ffmpeg` 现场合成真 H.264/AAC MP4（不同色相保证独立 SHA-256，真通过 `ffprobe` 与 `/normalize`） |

---

## 四、定稿施工与验收进度清单

- [x] **步骤 0**：读取 `ecc-senior-builder/SKILL.md`、摸清前后端 S1–S3 全部路由与 `data-testid`、落盘本四段式施工清单
- [x] **步骤 1**：实跑既有全量 E2E：`wave2_ui_gate.spec.ts` **13/13 通过**；`commercial_ui_gate.spec.ts` 精确暴露 **[P0-BUG-1]**（S1 `commit_upload` 默认 `unverified_local` 拦截 `POST /shots/{id}/media`）
- [x] **步骤 2**：新建 `tests/e2e/s4_unified_viral_series_gate.spec.ts`，完整覆盖 V4 S1–S3 全部 7 大真实商业闭环与深浅双皮肤截图
- [x] **步骤 3**：全栈真跑 `s4_unified_viral_series_gate.spec.ts`：**6/7 通过**（用例 1–6 全部实测落库通过），用例 7 精确暴露 **[P0-BUG-2]**（`ReferenceComparePanel.tsx:176,183` `onLoadedMetadata` 异步读 `e.currentTarget.duration` 导致 React 整页崩溃），严格不弱化断言、不越界改生产代码
- [x] **步骤 4**：已用 `read_file` 逐张审查 `test-results/visual-audit/s4/` 全部 **15 张** Dark/Light 截图（`01-viral-radar-dark.png`、`01-viral-launch-dark.png`、`01-viral-launch-light.png`、`01-viral-overseas-light.png`、`01-viral-recipes-light.png`、`01-viral-monitor-light.png`、`01-viral-compare-light.png`、`02-workbench-9x10x11-dark.png`、`03-series-monitor-dark.png`、`03-series-bible-dialog-dark.png`、`04-series-ref-4states-dark.png`、`05-overseas-blind-test-dark.png`、`06-recipes-f09-dark.png`、`07-flows-portable-export-dark.png`、`08-library-normalize-cfr-dark.png`），确认深浅双主题背景、排版布局、无溢出、零技术黑话达标，并顺带记录 2 处 P2 轻微文案/折行优化建议
- [x] **步骤 5**：核验隔离端口 `17496`（PG）、`17233`（Temporal）、`18102`（Uvicorn）均已彻底退出无残留，未触碰 `8765`，严格遵守文件边界且未执行 `git commit`/`push`，准备向主控提交验收汇报
