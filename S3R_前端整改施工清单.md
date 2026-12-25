# S3R 前端全链路整改施工清单

> 对应阶段：V4 Stage S3R（Frontend Remediation，严格仅修改 `apps/web/` 内文件，与 S3A 后端物理隔离，不触碰 `services/`、`config/`、`vendor/`、`.claude/`、`.codex/`、`.serena/`、`spec/` 及 8765 端口）
> 基准分支：`build/reinforced`

---

## 1. 自检错误/自研盘点

对照总监工（`e01bbb69`）Phase 3 审计发现与 `apps/web/src/` 当前源码实查，定位到以下 7 项前端断链、错位与文案缺陷（零自研业务功能，全部属于既有开源 UI 与请求层的数据映射与状态接线修复）：

1. **P0-2 统一开工台 9×10×11 矩阵与黄金配方透传 + 海外本土化路由断链**
   - `apps/web/src/lib/studioExtTypes.ts` 中 `OneClickProjectRequest` 缺少 `scope`、`source`、`strategy`、`recipe_id`、`reference_ids` 可选字段（及 `OneClickPayload` 类型别名）。
   - `apps/web/src/components/viral/workbenchPresets.ts` 中 `golden_direct` 预设 `scope` 为 `batch_variants`，且 `UnifiedProductionWorkbench.tsx` 的 `initialRecipe` effect 未同步 `scope` 与 `pilotGateAfter`，导致选中预设与实际提交范围错位。
   - `oneClickProject` 调用未显式透传 `scope`、`source`、`strategy`、`recipe_id`、`reference_ids`；`produceSeries` 仅在存在参考或配方时才下发 `policy`。
   - `source === 'overseas_localize'` 点击开工仍落入普通建剧/建片流程，未切至海外批量译制台。
2. **P0-3 `SeriesBibleDialog` 删除词条/清空风格锁刷新复活**
   - `apps/web/src/lib/types.ts` 中 `SeriesUpdateRequest` 缺少 `replace_glossary?: boolean; replace_style_lock?: boolean;`。
   - `apps/web/src/components/viral/SeriesBibleDialog.tsx` 保存时未显式传入 `replace_glossary: true, replace_style_lock: true`，后端合并旧值导致已删词条与清空风格锁刷新后复活。
3. **P0-4 + P2-1 `FlowsPage.tsx` 便携流程包空参导出 422 与裸 JSON 状态串泄漏**
   - `doPortableExport` 与 `doWorkflowPortableExport` 在 `exportWfId.trim()` 为空时发送 `{ workflow_id: undefined }`，触发 422。
   - `doPortableImport`、`doWorkflowPortableImport`、`doRegression` 状态提示直接拼接 `JSON.stringify(res)`，向可见界面暴露英文内部字段键。
4. **P0-5 `POST /api/v1/assets/{asset_id}/normalize` 孤儿路由缺前端入口**
   - `apps/web/src/lib/api.ts` 未封装 `normalizeAsset`，`apps/web/src/pages/media/Library.tsx` 视频右键菜单与底部工具栏缺少「帧率与时间轴规整」入口。
5. **P1-1 `OverseasDubbingPanel.tsx` 场景 ID 错位、缺盲测徽标、缺成片跳过与链式对口型提示**
   - `apps/web/src/lib/s3ViralTypes.ts` 中 `LocalizationJobItem` 缺 `blind_pair_id`，`SeriesLocalizeResponse` 缺 `skipped_episodes` 与 `lip_sync_pending_after_dub`。
   - `OverseasDubbingPanel.tsx` 的 `SCENARIO_LABELS`/`FALLBACK_SCENARIOS` 使用旧 ID，未与 `config/tools.json`（`single_speaker`、`multi_speaker`、`emotional_drama`、`fast_short_drama`）对齐，出现裸英文下划线标签；未展示 `blind_pair_id`、`lip_sync_pending_after_dub` 与 `skipped_episodes`。
6. **P1-2 + P2-3 `PublishModal.tsx` 封面/定时变更未清幂等键、重放无友好提示**
   - `api.ts` 中 `publish()` 返回类型缺 `idempotent_replay?: boolean`。
   - `PublishModal.tsx` 修改封面 `cover` 或定时 `when`（及 AI 写文案）时未调用 `clearSubmitKey()`；`idempotent_replay: true` 时缺少中文防重提示。
7. **P1-4 + P2-2 `SeriesRefImportPanel.tsx` 状态徽标失真、缺跳过提示与节奏说明**
   - `s3ViralTypes.ts` 中 `SeriesReferenceItem.status` 未收窄至 `'done' | 'analyzing' | 'restricted' | 'pending'`，`SeriesRefImportResponse` 缺 `skipped_analysis_count`/`skipped_analysis_reasons`，`SeriesReferenceBible` 缺 `episode_count`/`pacing_notes`。
   - `SeriesRefImportPanel.tsx` 将授权限制参考错误渲染为“解析排队中”，未在导入完成 Toast 中报告跳过集数，圣经卡片未展示 `episode_count` 与 `pacing_notes`。

---

## 2. 修复/替换清单

| 编号 | 目标文件 | 修复/补齐内容 | 对应硬门禁 |
|---|---|---|---|
| P0-2 | `apps/web/src/lib/studioExtTypes.ts`, `apps/web/src/components/viral/workbenchPresets.ts`, `apps/web/src/components/UnifiedProductionWorkbench.tsx`, `apps/web/src/components/viral/WorkbenchSourceCard.tsx`, `apps/web/src/components/viral/WorkbenchGuardCard.tsx`, `apps/web/src/pages/ViralStudioPage.tsx` | 扩展 `OneClickProjectRequest`（导出 `OneClickPayload`）；同步 `golden_direct` 与 `initialRecipe` 的 `scope='single_episode'`；`oneClickProject`/`produceSeries` 全量透传 `scope`/`source`/`strategy`/`recipe_id`/`reference_ids`/`policy`；`overseas_localize` 直接路由至海外批量译制台并带入剧集（支持 `onNavigateTab`/`onSwitchTab` 与 `/viral?tab=overseas` 兜底）。 | `tsc --noEmit`、端到端全矩阵透传 |
| P0-3 | `apps/web/src/lib/types.ts`, `apps/web/src/components/viral/SeriesBibleDialog.tsx` | `SeriesUpdateRequest` 增补 `replace_glossary?: boolean; replace_style_lock?: boolean;`；保存时显式传入 `replace_glossary: true, replace_style_lock: true`。 | 删除词条/清空风格锁刷新不复活 |
| P0-4 + P2-1 | `apps/web/src/pages/FlowsPage.tsx` | `exportWfId.trim()` 为空时统一传 `workflow: { name: 'sample_portable_flow', version: '1.0.0', nodes: [], edges: [] }`；状态提示全量改写为中文摘要，消除 `JSON.stringify(res)` 与英文内部键泄漏。 | 零 422、零 `TECH_WORDS` |
| P0-5 | `apps/web/src/lib/api.ts`, `apps/web/src/pages/media/Library.tsx` | 新增 `normalizeAsset(assetId, body)` 调用 `POST /api/v1/assets/${assetId}/normalize`；视频右键菜单与底部工具栏紧邻「生成轻量化代理」新增「帧率与时间轴规整」，依 `already_cfr`/`normalized` 弹中文 Toast 并刷新列表。 | `verify_release.py` 0 孤儿路由 |
| P1-1 | `apps/web/src/lib/s3ViralTypes.ts`, `apps/web/src/components/viral/OverseasDubbingPanel.tsx` | 补全 `blind_pair_id`/`blind_slot`/`skipped_episodes`/`lip_sync_pending_after_dub` 类型；场景 ID 100% 对齐 `config/tools.json`；展示盲测组、链式对口型提示与无成片跳过分集。 | 零裸英文标签 |
| P1-2 + P2-3 | `apps/web/src/lib/api.ts`, `apps/web/src/components/PublishModal.tsx` | `publish()` 返回补 `idempotent_replay?: boolean`；修改 `cover`/`when`/AI 写文案调用 `clearSubmitKey()`；重放时展示中文防重提示。 | 幂等键精确失效与友好防重提示 |
| P1-4 + P2-2 | `apps/web/src/lib/s3ViralTypes.ts`, `apps/web/src/components/viral/SeriesRefImportPanel.tsx` | 补全参考剧类型字段；按 `done`/`analyzing`/`restricted`/`pending` 四态渲染真实徽标；导入完成 Toast 汇报跳过集数；圣经卡片展示 `episode_count` 与 `pacing_notes`。 | 状态徽标真实准确、节奏说明完整 |

---

## 3. 成熟开源替换调研

本阶段严格遵循「零自研」原则，全部改造均在仓库已锁定版本的高星成熟开源栈之上完成参数映射与状态接线，零新增自研 UI 组件或业务引擎：

| 能力域 | 候选开源比选 | 最终选定与锁版本 | 选型理由 |
|---|---|---|---|
| 对话框 / 选项卡 / 选择器 / 开关 / 滑块 | Headless UI vs Ark UI vs **Radix UI** | `@radix-ui/react-dialog@^1.1.14`、`@radix-ui/react-tabs@^1.1.12`、`@radix-ui/react-select@^2.2.5`、`@radix-ui/react-switch@^1.2.5`、`@radix-ui/react-slider@^1.3.5`（`radix-ui/primitives`，~19.9k★） | 仓库已锁版本，经 `StudioControls` 统一封装，彻底杜绝裸 `<select>`/`<input type="range">`/`role="tab"`，100% 通过 Web Static Scan。 |
| 服务端状态查询与缓存刷新 | SWR vs Redux Toolkit Query vs **TanStack Query** | `@tanstack/react-query@^5.76.0`（`TanStack/query`，~50.8k★） | 仓库已锁版本，支持 `useMutation` 与 `invalidateQueries` 精确刷新素材墙、参考剧与发布列表。 |
| 轻量操作回执提示 | react-hot-toast vs **Sonner** | `sonner@^2.0.8`（`emilkowalski/sonner`，~13.5k★） | 仓库已锁版本，统一呈现规整完成、防重复用、跳过分集与译制跳转中文 Toast。 |
| 路由与图标国际化 | react-intl vs **react-router-dom + i18next + Lucide** | `react-router-dom@^7.6.0`、`i18next@27.2.16`、`react-i18next@18.0.4`、`lucide-react@^0.511.0` | 仓库已锁版本，支撑 `/viral?tab=overseas` 跳转、标准线性图标与双语键一致校验。 |

---

## 4. 定稿施工清单

1. **契约与类型层**：更新 `apps/web/src/lib/studioExtTypes.ts`、`apps/web/src/lib/s3ViralTypes.ts`、`apps/web/src/lib/types.ts`、`apps/web/src/lib/api.ts`。
2. **统一开工台与入口路由**：更新 `apps/web/src/components/viral/workbenchPresets.ts`、`apps/web/src/components/UnifiedProductionWorkbench.tsx`、`apps/web/src/components/viral/WorkbenchSourceCard.tsx`、`apps/web/src/components/viral/WorkbenchGuardCard.tsx`、`apps/web/src/pages/ViralStudioPage.tsx`。
3. **剧集圣经弹窗与工作流页**：更新 `apps/web/src/components/viral/SeriesBibleDialog.tsx`、`apps/web/src/pages/FlowsPage.tsx`。
4. **素材库、海外译制、发布弹窗与参考剧解析**：更新 `apps/web/src/pages/media/Library.tsx`、`apps/web/src/components/viral/OverseasDubbingPanel.tsx`、`apps/web/src/components/PublishModal.tsx`、`apps/web/src/components/viral/SeriesRefImportPanel.tsx`。
5. **全量实测门禁**：
   - `npx tsc --noEmit`（0 错误）
   - `npx vite build --emptyOutDir false` 并核验 `apps/web/dist/editor/index.html` 存在
   - `zh-CN.json` vs `en.json` 100% 键一致 + 0 `TECH_WORDS` 扫描
   - `python scripts/verify_release.py`（核验 Web Static Scan 与 Route Wiring）
   - 检查 `git status --short` 确认仅改动 `apps/web/` 内文件，不执行 commit/push，通过 `send_message` 汇报完整实测结果。
