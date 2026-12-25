# NARRALUME · 叙光 V4 阶段 S2B：爆款独立专区与整剧可视化监控前端施工清单

> 遵循技能：`ecc-senior-builder` + `hallmark`（The Floor 反 AI 塑料感硬底线）  
> 仓库基线：`G:\FilmForge\NARRALUME-`（分支 `build/reinforced`，HEAD `45ca04a`）  
> 严格文件边界：仅改动 `apps/web/**` 与本清单文件 `S2B_爆款独立专区与整剧可视化监控前端施工清单.md`（严禁触碰 `services/`、`config/`、`vendor/`、`.claude/`、`.codex/`、`.serena/`、`spec/` 原件与端口 8765；不执行 `git commit` / `git push`）。  
> 100% 保护既有功能：保留 `/media` 路由及全部 4 页签（`radar` / `cast` / `library` / `production`）、`/` 首页、`/projects`、`/studio`、全部 4 种创作模式、单集 `AutoProducePage` 及所有独立工具。

---

## 1. 自检错误/自研盘点

对 `apps/web/src/` 现有路由、组件、API 封装、双语词典与 S1/S2A 后端契约进行逐项盘点，确认当前前端存在以下 6 类缺口与风险点：

1. **爆款复刻缺乏独立商业级一级入口（`/viral` 缺口）**：
   - 现有 `AppShell.tsx` 导航栏仅有首页、项目、素材（`/media`）、工作台与设置，爆款发现、改编、批量生产藏在 `/media` 子页签内，缺少独立的商业级「爆款专区」（`/viral`）一级入口与端到端业务闭环，且顶部全局搜索（`TopBar.tsx`）缺少 `/viral` 快捷跳转。
2. **缺少统一渐进开工台（多维可组合生产配置缺口）**：
   - 现有首页快速入口与 `MakeStudio` 仅覆盖单条原创或单批次同款改编，缺少可自由组合「生产范围（单镜头/单条视频/单集/指定多集/整部剧/多剧排队/批量变体）× 创作来源（原创/已有剧本/长篇小说拆集/单条参考/整部参考剧/爆款结构改编/多参考融合/海外译制）× 生产策略（完整剧本先行/渐进式滚动创作/样片确认后量产/效率优先/精品优先/多版本变体）× 试制确认门/预算帽/造型室角色绑定」的统一开工台；S1 已落盘的 `splitSeriesNovel`、`produceSeries`、`getSeriesLedger`、`controlSeries` 尚无前端可视化入口。
3. **缺少整剧与多集实时可视化监控及人工接管看板（非黑盒可见性缺口）**：
   - S1 后端 `GET /api/v1/series/{id}/production-status`、`GET /api/v1/series/{id}/ledger`、`POST /api/v1/series/{id}/control`、`POST /api/v1/series/{id}/ledger/commit` 尚未接到可视化界面；创作者无法在界面中实时查看当前在跑剧集、各集阶段与镜头就绪数、参战显卡与辅助机、背压等待原因（额度冷却/磁盘空间/算力队列/预算帽）、返工重试任务、已完成集预览、动态账本版本与待人工确认门，也无法在线暂停/恢复/停止、放行试制门、在线调整策略或执行 T1/T2 跨集变更影响联动确认。
   - `ProjectsPage.tsx` 仅有简单的系列筛选胶囊，`AutoProducePage.tsx` 尚未在分集属于某部剧时展示紧凑的整剧进度与接管条。
4. **缺少授权原片同步对照与原生脚本非破坏权威工作流界面（S2A 6 条新路由未接线）**：
   - S2A 并行落盘的 6 条后端用户路由（`GET /hypit-authority`、`POST /hypit/materialize`、`POST /hypit/fork-openreel`、`GET /hypit/svml`、`GET /reference-compare`、`PATCH /shots/{shotId}/element-action`）尚未注册进 `apps/web/src/lib/api.ts` 与 `types.ts`，若不接线将导致 `verify_release.py` 报 `orphan_user > 0`。
   - 缺少同步双播放器对照面板（按 `can_display_original_pixels` 严守权属边界、无权或撤权时绝不渲染原片像素）、逐镜头元素三态控制（保留/替换/锁定，锁定保护冲突平滑弹窗二次确认）以及非破坏权威条（原生脚本工程/派生时间线工程/标准时间线标识、只读物化预览、原生脚本只读查看弹窗、写时复制派生独立时间线并跳转 `/projects/{derived_project_id}/manual`）。
5. **技术黑话净译覆盖缺口（`TECH_WORDS` 防泄露检查）**：
   - 现有 `apps/web/src/lib/studioExtTypes.ts` 中的 `sanitizeVisibleText` 尚未覆盖 `Temporal`、`SVML`、`Workflow`、`HTTP 409`、`PostgreSQL`、`SQLite`、`WanGP` 等后台字眼，也缺少后端等待状态码（`WAITING_AI_QUOTA` / `WAITING_DISK_QUOTA` / `WAITING_DEVICE` / `WAITING_BUDGET_CAP` / `WAITING_SUPPLY_VIDEO_QUEUE` / `WAITING_AUX_BACKLOG` / `WAITING_CONCURRENCY_CAP`）的自然中文转译表。
6. **双语词典同步与静态门禁基线核对**：
   - 需确认本仓双语文件实际路径为 `apps/web/src/i18n/zh-CN.json` 与 `apps/web/src/i18n/en.json`，所有新增界面文案必须 100% 键对齐且零 `TECH_WORDS`，同时严守 `verify_release.py` 8 项 Web 静态扫描（零假按钮、零 TODO、零 `window.confirm`、零裸 `<select>` / `range` / `<audio controls>` / `role="tab"`）与双主题深色 `#17181B` / 浅色 `#F2F4F8` 视觉一致。

---

## 2. 修复/替换清单

| 模块 | 目标文件 | 改动与接入内容 |
| :--- | :--- | :--- |
| API 契约与黑话净译 | `apps/web/src/lib/studioExtTypes.ts`、`apps/web/src/lib/types.ts`、`apps/web/src/lib/api.ts` | 扩充 `sanitizeVisibleText` 并新增 `translateWaitReason` / `translateRunState`；补全 S2A 6 条路由 TypeScript 类型并在 `narralumeApi` 注册全部 6 个真实方法（确保 `verify_release.py` 维持 `orphan_user=0`）。 |
| 一级导航与路由 | `apps/web/src/App.tsx`、`apps/web/src/components/AppShell.tsx`、`apps/web/src/components/TopBar.tsx` | 懒加载 `/viral` 路由；在左侧主导航新增独立一级入口「爆款专区」（`nav-viral`，`Flame` 图标），完整保留 `/media` 与其余全部导航项；在全局搜索 `PLACE_DEFS` 加入 `/viral`。 |
| 统一渐进开工台 | `apps/web/src/components/UnifiedProductionWorkbench.tsx`（新建） | 6 组可组合场景预设 + 自由组合生产范围/创作来源/生产策略 + 试制确认门/预算帽/队列水位控制 + 造型室真实角色/音色读取与绑定 + 长篇小说确定性拆章（直调 `splitSeriesNovel`）+ 多剧排队与真实启动（`createSeries` / `produceSeries` / `oneClickProject` / 打开 `MakeStudio`）。 |
| 整剧实时监控与接管 | `apps/web/src/components/SeriesLiveMonitor.tsx`（新建） | 完整落地全部 11 项真实可见信息（全量对接 `listSeries` / `getSeriesProductionStatus` / `getSeriesLedger` / `getCluster` / `listProviders`，零假进度/零虚构数字）+ 全套真实接管控制（暂停/继续/经 `ConfirmDialog` 确认的停止、放行试制门、T1 自动执行与 T2 锁定/预算冲突二次确认跨集联动、在线调策略、动态账本查看与提交、跳转分集四种创作工作区）；支持 `full` 与 `compact` 双视图模式。 |
| 原片对照与非破坏权威 | `apps/web/src/components/ReferenceComparePanel.tsx`（新建） | 同步双播放器原片对照（Radix `StudioSlider` 同步进度轴 + 播放/暂停/声道切换；无权或撤权时严格隐藏原片像素并展示权属保护提示）+ 逐镜头「保留/替换/锁定」控制（对接 `setShotElementAction`，锁定冲突通过 Radix `ConfirmDialog` 询问解锁）+ 非破坏权威条（`getHypitAuthority` 徽标与共享镜头/原生动效提示、`materializeHypit` 只读预览、`getHypitSvml` 原生脚本只读弹窗、`forkHypitOpenreel` 写时复制派生并跳转 `/projects/{derived_project_id}/manual`）。 |
| 爆款独立专区页 | `apps/web/src/pages/ViralStudioPage.tsx`（新建） | 基于 Radix `@radix-ui/react-tabs` 组织 4 大业务分区（`radar` 直接复用 `Radar` + `MakeStudio`、`launch` 挂载统一渐进开工台、`monitor` 挂载 `SeriesLiveMonitor` + 既有 `Production`、`compare` 挂载 `ReferenceComparePanel`）+ 顶部快捷跳转共享造型室（`/media?at=cast`）与共享素材库（`/media?at=library`）。 |
| 既有页面无损集成 | `apps/web/src/pages/ProjectsPage.tsx`、`apps/web/src/pages/AutoProducePage.tsx` | `ProjectsPage` 系列条增加「整剧监控」折叠面板挂接 `SeriesLiveMonitor`；`AutoProducePage` 当项目归属 `series_id` 时顶部挂接 `SeriesLiveMonitor` 紧凑条，100% 不改单集行为与既有测试标识。 |
| 双语词典同步 | `apps/web/src/i18n/zh-CN.json`、`apps/web/src/i18n/en.json` | 补齐 `/viral` 导航、开工台、整剧监控、原片对照与非破坏权威全部双语词条，1:1 键同步且 0 `TECH_WORDS`。 |

---

## 3. 成熟开源替换调研（严格零自研，100% 复用已锁高星开源栈）

本项目严格遵守“零自研”铁律与仓内 `anti_reinvent_gate.py` 锁版清单。经比选，本阶段所有 UI 交互、状态同步、进度滑块、弹窗、页签与视频悬浮预览均 100% 复用 `apps/web/package.json` 已锁定且经生产验证的高星开源库及既有成熟组件，不引入低星库，不手写底层控件：

| 交互与工程能力 | 选定已锁高星开源方案 | 备选对比与评审结论 |
| :--- | :--- | :--- |
| 无障碍页签、弹窗、下拉与开关 | **`@radix-ui/react-tabs@1.1.12`**、**`@radix-ui/react-dialog@1.1.14`**、**`@radix-ui/react-alert-dialog@1.2.6`**、**`@radix-ui/react-select@2.2.5`**、**`@radix-ui/react-switch@1.2.5`**、**`@radix-ui/react-slider@1.3.5`**（通过仓内 `StudioSelect` / `StudioSwitch` / `StudioSlider` / `ConfirmDialog` 统一封装） | 对比手写 `role="tab"`、裸 `<select>`、裸 `<input type="range">`、`window.confirm`：手写控件缺乏键盘焦点陷阱与屏幕阅读器语义且直接触发 `verify_release.py` 静态拦截。全部使用 Radix 原语。 |
| 服务端实时轮询、缓存失效与乐观状态 | **`@tanstack/react-query@^5.76.0`** + **`zustand@^5.0.5`** | 对比手写 `setInterval` + `useEffect` 拉取：TanStack Query 原生支持按可见性节流、错误重试与跨组件缓存同步。整剧状态与算力集群监控统一使用 `useQuery`。 |
| 路由与懒加载分包 | **`react-router-dom@^7.6.0`**（`lazy` + `useSearchParams`） | 保持既有路由分包策略，避免主包膨胀。 |
| 悬浮视频代理预览与画框回退 | 仓内复用 **`HoverMedia` / `HoverVideo`**（防抖代理优先）与 **`Frame`** | 复用既有经真浏览器验证的媒体组件，零重复造轮子；双播放器原生 `<video>` 搭配 Radix `StudioSlider` 同步时间轴（零手写视频解码器）。 |
| 图标、轻量反馈与双语国际化 | **`lucide-react@^0.511.0`**、**`sonner@^2.0.8`**、**`i18next@27.2.16`** / **`react-i18next@18.0.4`** | 零 emoji 图标、统一无阻塞通知与 `zh-CN`/`en` 即时切换。 |

---

## 4. 定稿施工清单

### 执行步骤与实测验收结果
- [x] **Step 1**：扩充 `apps/web/src/lib/studioExtTypes.ts`（黑话净译与等待原因/运行态自然中文映射）、`apps/web/src/lib/types.ts`（S2A 6 条新接口类型与整剧控制返回类型）与 `apps/web/src/lib/api.ts`（注册全部 6 条 S2A 路由）。
- [x] **Step 2**：构建 `apps/web/src/components/UnifiedProductionWorkbench.tsx` 及 `viral/workbenchPresets.ts`、`viral/WorkbenchSourceCard.tsx`、`viral/WorkbenchGuardCard.tsx`（统一渐进开工台：6 组可组合场景预设 + 范围/来源/策略自由组合 + 长篇小说确定性拆章 `splitSeriesNovel` + 造型室角色绑定 + 试制确认门/预算帽/背压水位 + 多剧排队真实启动）。
- [x] **Step 3**：构建 `apps/web/src/components/SeriesLiveMonitor.tsx` 及 `viral/SeriesEpisodesList.tsx`、`viral/SeriesDevicesLedger.tsx`、`viral/SeriesMonitorDialogs.tsx`（整剧与多集实时监控及接管看板：全部 11 项真实可见性 + 暂停/继续/经 `ConfirmDialog` 确认的停止/试制门放行/T1&T2 跨集变更联动/在线调策略/动态账本提交/四模式直达 + `compact` 紧凑条模式）。
- [x] **Step 4**：构建 `apps/web/src/components/ReferenceComparePanel.tsx` 及 `viral/HypitAuthorityBar.tsx`（授权原片同步双播放器对照 + 无权/撤权像素严护横幅 + 经 `ConfirmDialog` 确认的「撤回参考授权」`revokeReference` 接线 + 逐镜头保留/替换/锁定与 409 解锁二次确认 + 非破坏权威条/只读预览/原生脚本只读弹窗/写时复制派生时间线）。
- [x] **Step 5**：构建 `apps/web/src/pages/ViralStudioPage.tsx` 并挂载到 `App.tsx`（`/viral` 懒加载）、左侧主导航 `AppShell.tsx`（`nav-viral`）、全局搜索 `TopBar.tsx`，以及无损集成到 `ProjectsPage.tsx`（系列条整剧实时监控折叠面板）与 `AutoProducePage.tsx`（归属 `series_id` 时顶部紧凑整剧条）；100% 保留 `/media` 全部 4 页签与单集工作区。
- [x] **Step 6**：同步更新 `apps/web/src/i18n/zh-CN.json` 与 `apps/web/src/i18n/en.json`（各 **690 键 1:1 完全对齐**，0 缺失，0 `TECH_WORDS`）。
- [x] **Step 7**：全套构建、静态门禁与真浏览器视觉实测全部 PASS：
  - `npx tsc --noEmit`：**0 错误**
  - `npx vite build --emptyOutDir false`：**构建成功**（`ViralStudioPage` 独立分包 `51.62 kB`），`apps/web/dist/editor/index.html` 完好存在（`True`）
  - `scripts/verify_release.py`：**`VERDICT: PASS`**
    - `Web Static Scan`: `ok=True`（扫描 130 文件，fake=0 / todos=0 / confirm=0 / execCmd=0 / select=0 / range=0 / audio=0 / tab=0）
    - `Route Wiring`: `ok=True`（总计 391 路由，schema 383，已接入 369，非 UI 白名单 14，**`orphan_user=0`**）
  - `gates/anti_reinvent_gate.py --mode full`：**`GATE PASS`**（12 项前端高星依赖、34 适配器 ≤300 行、零假实现、零禁用土豪金全部通过）
  - 真浏览器 `ego-browser` 视觉与交互验图（`1920px` + `1366px`，Mineral Dark `#17181B` + Porcelain Light `#F2F4F8`，`zh-CN` + `en`）：`/viral` 全部 4 页签与 `/media` 全部 4 页签零控制台错误、零横向溢出（`scrollWidth === clientWidth`）、零 `TECH_WORDS`。

