# S3B 爆款全矩阵、海外译制与黄金配方前端施工清单

> 对应阶段：V4 Stage S3B（Frontend，仅修改 `apps/web/` 与本施工清单，与 S3A 后端物理隔离，不触碰 `services/`、`config/`、`vendor/`、`.claude/`、`.codex/`、`.serena/`、`spec/` 及 8765 端口）
> 基准分支：`build/reinforced` @ `272f64f`

---

## 1. 自检错误/自研盘点

对现有 `apps/web/` 代码基线逐文件排查，发现以下待补齐缺口、潜在缺陷与未闭环 UI 表面：

1. **后端 S3A 新增 7 条路由（6 新端点 + `POST /api/v1/publish` 扩展）尚未在前端登记**：
   - `apps/web/src/lib/api.ts` 与 `apps/web/src/lib/types.ts` 缺少 `importSeriesReferences`、`getSeriesReferences`、`listLocalizationEngines`、`localizeSeries`、`importProductionFeedback`、`listRecipes`、`recipeLifecycle` 7 个契约方法与强类型定义；如不登记，S3A 合入后 `scripts/verify_release.py` 将报 `orphan_user > 0`。
   - `narralumeApi.publish` 参数类型仍为宽松 `Record<string, unknown>`，`Publishing` 状态未携带 `runId` / `variantId`，提交时未生成跨重试稳定的 `idempotency_key`。
2. **统一渐进开工台组合矩阵不完整（目前仅 7×8×6）**：
   - `apps/web/src/components/viral/workbenchPresets.ts` 与 `apps/web/src/components/UnifiedProductionWorkbench.tsx` 缺少 2 项生产范围（单项专业任务、单片段）、2 项创作来源（未完成剧本续写、已有工程与黄金配方）与 5 项生产策略（渐进式创作、低成本方向验证、部分试稿、滚动编剧、滚动制作、已验证配方直拍 — 需由原 6 项升级为 V4 完整 11 项）。
   - 未支持从黄金配方库一键带入开工台直拍，也未在默认视图做紧凑折叠/展开以防 9×10×11 选项堆砌过载。
3. **`/viral` 缺少 S3 三大商业操作面板**：
   - 缺少 **整部参考剧批量解析与跨集基准台**（`SeriesRefImportPanel.tsx`），无法按 `full_deep`（全量深度逐镜拆解）/ `standard` / `keyframe_summary` 批量录入参考剧分集并查看融合后的跨集参考圣经（角色/场景/道具/风格基准）。
   - 缺少 **海外批量译制与双工具盲测台**（`OverseasDubbingPanel.tsx`），无法按全剧批量选语种、注入全剧术语表、从真实 `listLocalizationEngines()` 选择配音与口型引擎、并开启典型场景双工具盲测对比。
   - 缺少 **黄金配方库 & F09 经营数据批量回流台**（`GoldenRecipeFeedbackPanel.tsx`），无法检索/晋升/回滚/弃用黄金配方，也无法批量导入经营数据表格并精确核对回执匹配与未匹配行。
4. **发布归因与防重提交尚未贯穿批量/对照/分集入口**：
   - `Production.tsx`（批量版本卡片与并排对比弹窗）、`ReferenceComparePanel.tsx`（原片对照成片）与 `SeriesEpisodesList.tsx`（整剧已完成分集）缺少一键打开 `PublishModal` 并携带 `runId`/`variantId` 归因的入口。
   - `PublishModal.tsx` 缺少按次提交稳定保持的 `idempotency_key`，网络抖动重试存在重复提交风险。
5. **总控交办的 4 处已有 `api.ts` 未闭合 UI 表面 + 1 处既有隐性字段缺陷**：
   - `updateSeries` 仅在启动连拍时静默附带参考片 ID，缺少供用户在 `SeriesLiveMonitor.tsx` 内编辑静态圣经（世界观规则、全剧术语表、风格锁定、主题）的界面。
   - `exportPortableWorkflow` 与 `importPortableWorkflow` 已定义在 `api.ts`，但 `FlowsPage.tsx` 仅接了 `exportPortableFlow`/`importPortableFlow`，未提供主流程便携包导出/导入按钮。
   - `createAssetProxy` 已定义在 `api.ts`，但 `apps/web/src/pages/media/Library.tsx` 视频素材操作菜单与底部工具栏缺少「生成轻量化代理」入口。
   - `confirmAfterRestore` 已定义在 `api.ts`，但 `apps/web/src/components/Backup.tsx` 未接入「恢复后二次确认」操作；且排查发现 `Backup.tsx` 读取 `pendingConfirmJobs` 时仅取 `j.id`，而后端 `backup.py` 返回 `job_id`，存在渲染键与传参为空的隐性 bug（需同时兼容 `job_id ?? id`）。
6. **严禁自研排查确认**：
   - 不得手写 CSV/TSV 解析器、原生 `<select>`、原生 `<input type="range">`、原生 `<audio controls>`、`window.confirm`、手搓 Tab 栏或假进度条。
   - 严禁在可见 UI 字符串中泄露 `TECH_WORDS`（`CFG`、`Sampler`、`Denoise`、`LoRA`、`ComfyUI`、`WanGP`、`JSON`、`CSV`、`Temporal`、`SVML`、`Workflow`、`HTTP 409`、`PostgreSQL`、`SQLite`、`localhost`、`undefined`、`NaN`）。

---

## 2. 修复/替换清单

| 编号 | 目标文件 | 修复/补齐内容 | 对应硬门禁 |
|---|---|---|---|
| S3B-01 | `apps/web/src/lib/types.ts`, `apps/web/src/lib/api.ts` | 新增 7 条 S3A 接口类型与 `narralumeApi` 方法；扩展 `PublishRequest` 与 `Publishing` 支持 `run_id`/`variant_id`/`idempotency_key` | `verify_release.py` (`orphan_user=0`)、`tsc --noEmit` |
| S3B-02 | `apps/web/src/components/viral/workbenchPresets.ts`, `UnifiedProductionWorkbench.tsx`, `WorkbenchSourceCard.tsx`, `WorkbenchGuardCard.tsx` | 扩展至完整 9 范围 × 10 来源 × 11 策略，采用紧凑主选 + 一键展开全矩阵抽屉，支持未完成剧本续写、已有工程与黄金配方直拍及跨页快捷跳转 | 商业无拥挤排版、无横向溢出 |
| S3B-03 | `apps/web/src/components/viral/SeriesRefImportPanel.tsx` | 整部参考剧批量解析与跨集基准：剧集选择、授权级别与可选证明哈希、拆解深度（默认 `full_deep` 全量深度逐镜拆解）、多分集链接/素材/剧本录入、实时列表与跨集参考圣经展示 | Hallmark 双皮肤令牌、Radix 组件、零 `TECH_WORDS` |
| S3B-04 | `apps/web/src/components/viral/OverseasDubbingPanel.tsx` | 海外批量译制与双工具盲测台：剧集与多语种切换、全剧术语表注入开关、真实 `listLocalizationEngines()` 动态填充配音/口型引擎、双工具盲测对比开关 + 典型场景选择、任务队列表 | 零硬编码模型/引擎清单、Radix `StudioSelect`/`StudioSwitch` |
| S3B-05 | `apps/web/src/components/viral/GoldenRecipeFeedbackPanel.tsx` | 黄金配方库（搜索、状态筛选、晋升/回滚/弃用 + `ConfirmDialog`、一键「用此配方开工」）与 F09 经营数据批量回流（`react-dropzone` 文件拖入或粘贴原文直交后端解析，展示导入/命中回执/未匹配与明细错误） | 零自研解析器、使用 `ConfirmDialog` 替代 `window.confirm` |
| S3B-06 | `apps/web/src/pages/ViralStudioPage.tsx` | 保留既有 4 页签并扩展接入 3 个 S3 商业面板页签，支持黄金配方跨页签带入开工台、开工台快捷跳转参考剧解析/海外译制 | Radix `Tabs`、1366px~4K 零溢出 |
| S3B-07 | `apps/web/src/components/PublishModal.tsx`, `Production.tsx`, `ReferenceComparePanel.tsx`, `SeriesEpisodesList.tsx` | 批量版本、对比弹窗、原片对照及整剧完成分集接入一键发布并传递 `runId`/`variantId`；`PublishModal` 生成跨重试稳定的 `idempotency_key` 与归因徽标 | 防重发布、完整回流归因 |
| S3B-08 | `SeriesLiveMonitor.tsx`, `SeriesDevicesLedger.tsx`, `SeriesBibleDialog.tsx`, `FlowsPage.tsx`, `Library.tsx`, `Backup.tsx` | 闭环 4 项遗留未接线 UI：`updateSeries` 静态圣经编辑器、`exportPortableWorkflow`/`importPortableWorkflow` 主流程便携包、`createAssetProxy` 轻量化代理按钮、`confirmAfterRestore` 恢复后二次确认（顺修 `job_id` 兼容） | 100% 既有 `api.ts` 表面闭环 |
| S3B-09 | `apps/web/src/i18n/zh-CN.json`, `apps/web/src/i18n/en.json` | 100% 同步新增中英文文案键，严禁任何技术黑话与未译键 | i18n 键 100% 对齐、零 `TECH_WORDS` |

---

## 3. 成熟开源替换调研

本阶段严格遵循「零自研」原则，所有交互控件、状态同步、拖放上传、图标、通知与视觉令牌全部采用仓库已锁版本的高星成熟开源库，零引入额外冗余重型包：

| 能力域 | 候选开源比选 | 最终选定与锁版本 | 选型理由 |
|---|---|---|---|
| 标签页 / 对话框 / 确认框 / 下拉 / 开关 / 滑块 | Headless UI vs Ark UI vs **Radix UI** | `@radix-ui/react-tabs@1.1.12`、`@radix-ui/react-dialog@1.1.14`、`@radix-ui/react-alert-dialog@1.2.6`、`@radix-ui/react-select@2.2.5`、`@radix-ui/react-switch@1.2.5`、`@radix-ui/react-slider@1.3.5`（经 `StudioControls` / `ConfirmDialog` 统一封装） | 仓库已锁版本，完整 WAI-ARIA 键盘无障碍与焦点管理，100% 通过 `verify_release.py` 静态门禁（杜绝裸 `<select>` / `<input type="range">` / `window.confirm` / 手搓 tab） |
| 异步数据缓存、轮询与失效联动 | SWR vs Redux Toolkit Query vs **TanStack Query** | `@tanstack/react-query@^5.76.0` | 仓库已锁版本，天然支持 `queryKey` 精细刷新、加载/错误态与离线保护 |
| 经营数据文件拖放选取 | 原生 `<input>` 手写拖拽 vs **react-dropzone** | `react-dropzone@^20.2.3` | 仓库已锁版本，开箱支持点击与拖拽读文件，不自研文件解析器，原文直传后端 F09 导入接口 |
| 图标系统 | Heroicons vs Tabler vs **Lucide React** | `lucide-react@^0.511.0` | 仓库统一图标库，线性风格贴合叙光双皮肤，杜绝 Emoji 充当图标 |
| 全局状态与轻量通知 | Context vs **Zustand + Sonner** | `zustand@^5.0.5`、`sonner@^2.0.8` | 仓库已锁版本，保持 `useStudioStore` 发布状态与非阻塞操作回执一致 |
| 国际化 | react-intl vs **i18next + react-i18next** | `i18next@27.2.16`、`react-i18next@18.0.4` | 仓库已锁版本，双语字典 100% 键对齐 |

---

## 4. 定稿施工清单

按依赖顺序分步施工并逐项验证：

1. **契约与类型层**：
   - 更新 `apps/web/src/lib/types.ts`（扩展 `Publishing`、新增 S3 整剧参考导入、海外译制引擎与任务、黄金配方库与生命周期、F09 批量回流、发布归因与幂等请求类型）。
   - 更新 `apps/web/src/lib/api.ts`（登记全部 7 条 S3A 接口及 `publish` 强类型签名）。
2. **统一开工台 9×10×11 矩阵**：
   - 更新 `apps/web/src/components/viral/workbenchPresets.ts`（完整 9 范围 × 10 来源 × 11 策略 + 场景预设）。
   - 更新 `apps/web/src/components/UnifiedProductionWorkbench.tsx`、`WorkbenchSourceCard.tsx`、`WorkbenchGuardCard.tsx`（紧凑展示 + 展开完整矩阵抽屉、支持黄金配方直拍、未完成剧本续写、单片段/单项任务分流与跨面板联动）。
3. **S3 三大商业面板与 `/viral` 集成**：
   - 新建 `apps/web/src/components/viral/SeriesRefImportPanel.tsx`（默认 `full_deep` 全量深度逐镜拆解）。
   - 新建 `apps/web/src/components/viral/OverseasDubbingPanel.tsx`（真实动态加载 `listLocalizationEngines()` + 全剧术语表 + 双工具盲测对比）。
   - 新建 `apps/web/src/components/viral/GoldenRecipeFeedbackPanel.tsx`（黄金配方库生命周期操作 + F09 `react-dropzone` 批量经营数据导入）。
   - 更新 `apps/web/src/pages/ViralStudioPage.tsx`（接入全部 7 页签及跨页签配方直通）。
4. **发布归因与幂等闭环**：
   - 更新 `apps/web/src/components/PublishModal.tsx`（归因展示 + 跨重试稳定 `idempotency_key` + 同时传递顶层与逐帖 `run_id`/`variant_id`）。
   - 更新 `apps/web/src/pages/media/Production.tsx`、`apps/web/src/components/ReferenceComparePanel.tsx`、`apps/web/src/components/viral/SeriesEpisodesList.tsx`（接入一键发布并传递归因字段）。
5. **总控遗留 4 处未接线 UI 闭环**：
   - 新建 `apps/web/src/components/viral/SeriesBibleDialog.tsx` 并接入 `SeriesLiveMonitor.tsx` 与 `SeriesDevicesLedger.tsx`（`updateSeries` 静态圣经可视化编辑）。
   - 更新 `apps/web/src/pages/FlowsPage.tsx`（接入 `exportPortableWorkflow` / `importPortableWorkflow` 主流程便携包按钮）。
   - 更新 `apps/web/src/pages/media/Library.tsx`（视频素材右键菜单与底部栏接入 `createAssetProxy`「生成轻量化代理」）。
   - 更新 `apps/web/src/components/Backup.tsx`（接入 `confirmAfterRestore`「恢复后二次确认」+ `ConfirmDialog` 并修复 `job_id ?? id` 兼容）。
6. **双语国际化与构建验收**：
   - 同步更新 `apps/web/src/i18n/zh-CN.json` 与 `apps/web/src/i18n/en.json` 并脚本校验 100% 键一致、0 `TECH_WORDS`。
   - 依次执行 `npx tsc --noEmit`、`npx vite build --emptyOutDir false`（核验 `dist/editor/index.html` 完好）、`python scripts/verify_release.py`、`python gates/anti_reinvent_gate.py --mode full`。
   - 启动独立临时前端预览端口（严禁占用 8765），使用 `ego-browser` 真实 Chromium 逐一点击 `/viral` 全部新页签，核验 Dark (`#17181B`) + Light (`#F2F4F8`) 主题、`1366px` + `1920px` 视口零横向溢出、零控制台/页面报错，用 `read_file` 逐张审查截图后清理临时进程与浏览器空间。
