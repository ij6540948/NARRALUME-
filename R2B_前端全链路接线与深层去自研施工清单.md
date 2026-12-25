# R2-B 前端全链路接线、孤儿路由收口与深层零自研施工清单（NARRALUME · 叙光）

> 分支：`build/reinforced` ｜ 基准提交：`a27c4c6` ｜ 改动范围：仅限 `apps/web/`、`pnpm-lock.yaml` 与本施工清单（严禁触碰 `services/`、`apps/editor/`、`config/`、`packaging/`、`scripts/`、`vendor/`、`spec/`、`tests/`、`.claude/`）。

---

## 一、自检错误/自研盘点

通过静态扫描、AST 路由交叉核验与逐文件审计，确认前端存在以下 4 大类必须彻底收口的问题：

### 1. 9 处前后端参数/字段错配与缩水面板
1. **`ExportModal.tsx`**：自定义交付命名模板 `namingTemplate` 仅用于前端预览，未传 `naming_template` 给 `POST /api/v1/projects/{project_id}/exports`；调用 `narralumeApi.subtitled` 时未提供自动重构图开关（`reframe: boolean`）。
2. **`ClusterProvidersPanel.tsx`**：
   - `switchProvider` 漏传界面已勾选的 `consent_scope` 与 `drain_or_cancel`，导致切换单订阅时静默丢弃用户授权范围；
   - `createCognitionTask` 未按认知角色传入匹配的 `schema_id`（`director.plan -> ShotList`、`script.adapt -> Script`、`vision.deep -> SceneAnalysis`、`market.interpret -> MarketBrief`、`quality.semantic -> QualityReport`）；
   - `handoff(action="export")` 后吞掉了 `handoffExport.envelope` 正文，仅打印编号，缺少正文预览、复制交接包与下载交接文件入口；
   - 节点测速卡片引用不存在的 `tx_mbps`/`rx_mbps`，遗漏后端返回的 `send_mbps`/`send_MBps`、`recv_mbps`/`recv_MBps`、`rtt_ms`、`retransmits`、`theoretical_max_MBps` 与 `unit_note` 双单位对照。
3. **`LoraKit.tsx`**：训练表单缺少 `learning_rate` 数值输入；检查点渲染仅读取 `cp.step`，丢失后端实际返回的 `cp.filename` 与截断 `cp.sha256` 校验码。
4. **`pages/media/Production.tsx`（F09 效果回流 + 锁定持久化）**：
   - 效果回流表单缺失 `platform`、`language`、`account_id`、`window_start`/`window_end`、`unavailable` 数据不可用状态与 `unavailable_reason`、`idempotency_key`，以及完整公域/自有指标（`saves`/`impressions`/`clicks`/`ctr`/`retention`/`avg_watch_seconds`/`revenue`）；
   - 未完整渲染后端 `GET /feedback` 返回的 `variant_comparison` 同条件对照表与 `promotion_eligible` 晋升门禁徽章；
   - `Compare` 选定版本锁定后写入 `proj.settings.selected_variant_locked`，但页面刷新从未回读该设置，导致锁定状态丢失。
5. **`SettingsComputePage.tsx`**：能力状态页只判断在线池 `onlinePools.has(p)` 而忽略后端 `cap.ready` / `cap.ready_reason`；`Machine` 节点卡片吞掉了后端返回的 `compat_status`、`incompatible_reason` 与 `throttle_reason` 告警。
6. **`ProjectsPage.tsx`**：点击“批量导出”直接裸发 `{ project_id }`，缺少清晰度预设、多画幅、响度、快速模式与逐项目覆写的批量导出配置弹窗。
7. **`PublishModal.tsx`**：无法为每个勾选平台独立微调标题/正文/话题与语种；已发列表缺少“回填平台回执”（`PATCH /api/v1/publish/posts/{job_id}/receipt`）。
8. **`Backup.tsx`**：未接入 `GET /api/v1/platform/backup/verify-log`；缺少每日自动备份钟点 `hour` 配置；缺少恢复后挂起的 `WAITING_HUMAN_VERIFY` 任务列表及确认继续/跳过入口（`POST /api/v1/jobs/{id}/confirm-after-restore`）。
9. **`OpsStoragePanel.tsx` & `ModelCachePanel.tsx`**：`OpsStoragePanel` 漏掉 `hot_cache`、`prefetch`、`gc` 与 `storage_host_backpressure` 配置入口；`ModelCachePanel` 未展示每台算力机 `w.sources` 占空间模型明细，也未提供自定义 `quota_gb` 定向瘦身清理。

### 2. 29 条用户级孤儿后端路由（前端 0 入口）
- Wave 3 全部 11 条（`routers/wave3_ops.py`）：`GET/POST /api/v1/agent/logs(/audit)`、`GET /api/v1/platform/metrics/timings`、`GET/POST /api/v1/platform/benchmarks`、`POST /api/v1/models/validate-quant`、`POST /api/v1/models/offline-bundle/plan`、`GET/PUT /api/v1/projects/{id}/egress-consent`、`POST /api/v3/providers/{id}/probe`、`GET /api/v1/platform/release-verify`。
- 其余 18 条用户路由：`GET /api/v1/assets/{id}/dependencies`、`POST /api/v1/jobs/{id}/confirm-after-restore`、`GET /api/v1/platform/backup/verify-log`、`POST /api/v1/platform/backup/confirm-job/{id}`、`PATCH /api/v1/publish/posts/{id}/receipt`、`GET /api/v1/toolbox/items/{id}/versions/{ver}`、`POST /api/v1/flows/portable/export|import`、`POST /api/v1/workflows/regression-check`、`POST /api/v1/flows/trigger-event`、`POST /api/v1/projects/{id}/director/import`、`POST /api/v3/trends/snapshots`、`POST /api/v1/agent/plans/{id}/preview`、`POST /api/v1/projects/{id}/renders`、`POST /api/v1/workflows`、`POST /api/v1/workflows/{id}/runs`、`GET /api/v1/runs/{run_id}`、`POST /api/v1/workflows/portable/export|import`（别名收敛）。

### 3. 前端深层零自研与界面红线违规
- **`useStudioStore.ts`**：453 行包含手写 `watchRun` `for (;;)` + `window.setTimeout` 轮询循环与独立服务端数据拉取，与 `@tanstack/react-query` 双轨分裂。
- **8 处裸 `<button role="tab">`**（已装 `@radix-ui/react-tabs` 0 引用）：`AppShell.tsx:185`、`ClusterProvidersPanel.tsx:110`、`OpsStoragePanel.tsx:122`、`StageKit.tsx:258`、`AssistedPage.tsx:534`、`Breakdown.tsx:236`、`MediaPage.tsx:35`、`StudioPage.tsx:133`。
- **1 处裸 `<audio controls>`**：`pages/media/Breakdown.tsx:303`。
- **`Voice.tsx`**：`VoiceLayer` 手写 `getBoundingClientRect` + `ResizeObserver` + `scroll`/`resize` 浮层坐标定位。
- **TipTap Mention 降级正则反查**：`MentionField` 把 Mention 节点降级为纯文本，`ShotWords.tsx` 与 `Director.tsx` 手写 `new RegExp` 反查 `@角色`。
- **可见界面 `TECH_WORDS` 泄漏**：`StageKit.tsx:371` 存在可见文本 `ComfyUI`。
- **0-import 非门禁依赖**：`@radix-ui/react-scroll-area` 全仓 0 引用且不在 `REQUIRED_WEB_DEPS` 或 R1-B 新增 3 项中。

---

## 二、修复/替换清单

| 批次 | 目标文件 | 改动内容 |
| :--- | :--- | :--- |
| 批次 1 | `apps/web/package.json`、`pnpm-lock.yaml` | 锁精确版本安装 `@floating-ui/react@0.27.20`；清理非必锁 0-import 包 `@radix-ui/react-scroll-area`；完整保留全部 12 项 `REQUIRED_WEB_DEPS` 与 R1-B 新增 3 项 |
| 批次 1 | `apps/web/src/lib/types.ts`、`apps/web/src/lib/api.ts` | 补齐全部 29 条孤儿路由封装函数、全部请求/响应类型与 9 处错配字段（`naming_template`、`reframe`、`consent_scope`、`drain_or_cancel`、`ready`/`ready_reason`、`compat_status`/`incompatible_reason`/`throttle_reason`、`verify-log`、`receipt` 等） |
| 批次 1 | `apps/web/src/lib/queryClient.ts`、`apps/web/src/lib/studioQueries.ts`、`apps/web/src/store/useStudioStore.ts`、`apps/web/src/App.tsx` | 共用单一 `queryClient`；提供 `useProjectsQuery`/`useCapabilitiesQuery`/`useProjectJobsQuery`/`useWorkflowRunQuery({ refetchInterval })`；用 React Query `QueryObserver` + `refetchInterval` 彻底取代 `useStudioStore.ts` 手写 `for (;;)` `watchRun` 轮询循环 |
| 批次 2 | `apps/web/src/components/settings/GovernanceAuditPanel.tsx`、`apps/web/src/components/EgressConsentDialog.tsx`、`apps/web/src/pages/SettingsComputePage.tsx` | 新建“审计与基准”面板接通全部 Wave 3 路由（助手日志与脱敏自检、阶段耗时 P50/P95、视觉模型/人工盲评分离台账、精度与显卡预检、离线分发计划、服务商能力探测、发行前自检）；新建项目级“外发数据授权”弹窗挂载至创作顶栏与审计页；修复能力状态 `cap.ready`/`cap.ready_reason` 与节点 `compat_status`/`throttle_reason` 展示 |
| 批次 2 | `ExportModal.tsx`、`ClusterProvidersPanel.tsx`、`LoraKit.tsx`、`Production.tsx`、`ProjectsPage.tsx`、`PublishModal.tsx`、`Backup.tsx`、`OpsStoragePanel.tsx`、`ModelCachePanel.tsx` | 逐一完成全部 9 处参数错配修复与 5 大运维/交付缩水面板还原（含 `handoff` 正文预览与复制/下载、测速双单位对照、学习率与校验码检查点、完整 F09 回流+对照表+刷新保留锁定、批量导出配置弹窗、分平台文案与回填回执、备份验证日志+备份钟点+恢复挂起核实、热缓存/预取/GC/背压配置、缓存模型明细与自定义上限瘦身） |
| 批次 3 | `Library.tsx`、`StageKit.tsx`、`FlowsPage.tsx`、`GuidedPage.tsx`、`Radar.tsx`、`Director.tsx`、`AutoProducePage.tsx` | 接通剩余全部孤儿路由：素材血缘引用弹窗+外部导入高亮、工具箱历史版内容预览（同时清除 `ComfyUI` 字样）、可移植工作流去密导出/导入+回归检查+事件触发+登记运行与运行状态查看、导演工程文件导入、趋势快照保存、助手方案执行预览、快速渲染提交 |
| 批次 3 | `Voice.tsx`、`MentionBox.tsx`、`ShotWords.tsx`、`Director.tsx`、`AppShell.tsx`、`AssistedPage.tsx`、`Breakdown.tsx`、`MediaPage.tsx`、`StudioPage.tsx`、`i18n/zh-CN.json`、`i18n/en.json` | `Voice.tsx` 迁移至 `@floating-ui/react`；保留 TipTap `Mention` 结构化节点替代正则反查；全仓 8 处裸 `<button role="tab">` 全部切换为 `@radix-ui/react-tabs`；消除 `Breakdown.tsx` 最后 1 处裸 `<audio controls>` 换 `Waveform`；补齐全部中英文 i18n 键 |

---

## 三、成熟开源替换调研（经 `discover.js` + npm 实查锁版）

| 能力领域 | 候选对比（GitHub 星标 / 活跃度 / React 19 兼容性） | 选定库与锁死版本 |
| :--- | :--- | :--- |
| **浮层/锚点定位引擎（替代 `Voice.tsx` 手写 `getBoundingClientRect`）** | ① `floating-ui/floating-ui`（**33,071★**，7 天前更新，万星头部旗舰，`@floating-ui/react@0.27.20` 声明 `peerDependencies: react >= 17.0.0`，原生提供 `useFloating` + `autoUpdate` + `offset`/`flip`/`shift` + `FloatingPortal`，完美兼容 React 19）；② `popperjs/popper-core`（`@popperjs/core@2.11.8`，已停止功能演进并由官方迁移指引至 Floating UI，无 React Hooks 封装） | **`@floating-ui/react@0.27.20`** |
| **无障碍标签页（替代全仓 8 处裸 `<button role="tab">`）** | 仓库已装 `radix-ui/primitives`（19,872★，今日更新）`@radix-ui/react-tabs@1.1.12`，直接全仓启用，消除 0-import | **`@radix-ui/react-tabs@1.1.12`（已装复用）** |
| **服务端状态与声明式轮询（替代 `useStudioStore` 手写 `watchRun` 循环）** | 仓库已锁 `TanStack/query`（45k+★）`@tanstack/react-query@5.76.0`，全面归位服务端状态与 `refetchInterval` | **`@tanstack/react-query@5.76.0`（已装复用）** |
| **结构化 `@` 提及编辑（替代正则反查）** | 仓库已锁 `ueberdosis/tiptap`（30k+★）`@tiptap/extension-mention@3.35.3`，保留真实 `mention` 节点属性 | **`@tiptap/extension-mention@3.35.3`（已装复用）** |
| **交互音频波形（替代 `Breakdown.tsx` 最后 1 处裸 `<audio controls>`）** | 仓库已锁 `katspaugh/wavesurfer.js@7.9.5` 与 R1-B 交互式 `WaveformTrack` | **`wavesurfer.js@7.9.5`（已装复用）** |

---

## 四、定稿施工清单

1. **阶段 1（依赖锁版 + API/类型全补齐 + TanStack Query 归位）**：
   - [x] `discover.js` 比选并锁版安装 `@floating-ui/react@0.27.20`，清理非必锁 0-import 依赖 `@radix-ui/react-scroll-area`
   - [x] 更新 `apps/web/src/lib/types.ts`、`governanceTypes.ts` 与 `apps/web/src/lib/api.ts`（补齐 29 条孤儿路由与 9 处参数/字段错配）
   - [x] 创建 `queryClient.ts` + `studioQueries.ts`，改造 `useStudioStore.ts` 与 `App.tsx` 彻底消除手写 `watchRun` `for (;;)` 循环
2. **阶段 2（9 处错配修复 + 5 大缩水面板还原 + Wave 3 治理审计与出境授权）**：
   - [x] 新建 `GovernanceAuditPanel.tsx`、`GovernanceExtraTabs.tsx`（接通 Wave 3 路由）与 `EgressConsentDialog.tsx`（项目级外发数据授权）
   - [x] 改造 `SettingsComputePage.tsx`、`ExportModal.tsx`、`ClusterProvidersPanel.tsx`、`LoraKit.tsx`、`Production.tsx`、`ProjectsPage.tsx`、`PublishModal.tsx`、`Backup.tsx`、`OpsStoragePanel.tsx`、`ModelCachePanel.tsx`
3. **阶段 3（剩余孤儿路由接线 + 深层去自研 + 全仓 Radix Tabs & i18n）**：
   - [x] 接通 `Library.tsx`、`StageKit.tsx`、`FlowsPage.tsx`、`GuidedPage.tsx` 孤儿路由，并清除 `StageKit.tsx` 可见 `ComfyUI` 字样与 `Breakdown.tsx` 最后 1 处裸 `<audio controls>`
   - [x] `AppShell.tsx`、`AssistedPage.tsx`、`Breakdown.tsx`、`MediaPage.tsx`、`ClusterProvidersPanel.tsx`、`OpsStoragePanel.tsx`、`StageKit.tsx` 完成 Radix Tabs 迁移
   - [x] `StudioPage.tsx` 最后 1 处 Radix Tabs 迁移 + `Voice.tsx` 替换手写定位为 `@floating-ui/react` + `Radar.tsx` 趋势快照保存
   - [x] `MentionBox.tsx` / `ShotWords.tsx` / `Director.tsx` 保留结构化 TipTap Mention 节点并接入助手方案预览
   - [x] 补齐 `apps/web/src/i18n/zh-CN.json` 与 `en.json` 双语键（464/464 键 1:1 对齐，0 `TECH_WORDS`）
4. **阶段 4（硬门禁与真浏览器实测验收）**：
   - [x] `npx tsc --noEmit` 0 错误
   - [x] `npx vite build --emptyOutDir false` 构建通过，且 `apps/web/dist/editor/index.html`（905 B）完整保留
   - [x] `python gates/anti_reinvent_gate.py --mode full` GATE PASS
   - [x] 全仓静态核查：0 `window.confirm`、0 `execCommand`、0 裸 `<select>`、0 裸 `range`、0 裸 `<audio controls>`、0 裸 `<button role="tab">`、0 可见界面 `TECH_WORDS`、0 孤儿路由缺失、0 非必锁僵尸依赖
   - [x] 真浏览器逐页验证 6 组页面/双主题/双语（审计与基准暗黑/浅色英文、算力与集群、存储与运维、备份与恢复、项目、工作台、素材），已用 `read_file` 逐张核验无白屏、无 JS 报错、暗色 `#17181B` / 浅色 `#F2F4F8` 完整无退化
