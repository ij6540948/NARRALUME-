# Step 8 视觉布局（提07）与双套高级皮肤（提08）施工清单

> 遵循技能：`ecc-senior-builder` + `hallmark`（The Floor 反 AI 塑料感硬底线）
> 仓库基线：`G:\FilmForge\NARRALUME-`（分支 `build/reinforced`，HEAD `9004c8c`）
> 允许修改边界：`apps/web/src/**`、`apps/editor/src/theme.css`、`Step8_视觉布局与双套皮肤施工清单.md`（绝不触碰 `vendor/`、`services/`、`config/`、`packaging/`、`tests/`、`spec/`、`.claude/`；不执行 `git commit`/`push`）。

---

## 一、自检错误/自研盘点

通过逐行检查前端源码与逐张核验基线截图（`01-首页.png`、`00-首页浅色.png`、`a21-08-guided-clean.png`、`a29-02-1920x1080-assisted.png`、`a29-07-manual-editor-openreel.png`、`settings-governance.png`、`settings-cluster-handoff.png`、`settings-ops.png`、`floor-page.png`、`06-项目.png`、`11-工作台.png`），盘点结果如下：

1. **零自研核查**：
   - 前端交互组件已全面使用成熟高星开源栈（Radix UI Primitives `@radix-ui/react-*`、`cmdk`、`react-resizable-panels`、`@tanstack/react-virtual`、`lucide-react`、`sonner`、`wavesurfer.js`、`media-chrome`、`@tailwindcss/vite` v4，以及 `vendor/openreel-video` 原生剪辑台）。
   - Step 8 仅做 CSS Token 皮肤配置、Tailwind 布局与开源组件集成美化，**不新增任何自研 UI 控件、自研弹窗、自研播放器或自研时间线**。
2. **实证视觉与布局错误清单**：
   - **浅色模式首屏闪黑与模式卡对比度崩溃（严重，`00-首页浅色.png`）**：`main.tsx` 未在挂载前同步应用本地持久化的主题，叠加 `HomePage.tsx:299` 违规使用的 `transition-all`，浅色重载首帧 4 张模式卡停在深炭黑过渡中段、文字呈深黑几乎不可读；`OpticalModeIcons.tsx` 光学图标硬编码深底浅色描边，浅色白卡上失真。
   - **OpenReel 浅色 Token 缺失**：`apps/editor/src/theme.css` 浅色块缺少 `--bg-1`、`--bg-elev`、`--control-bg`、`--text-button-bg`、`--track-bg`、`--tl-bg`、`--stage-bg`、`--screen-bg`、`--waveform`、`--accent-glow` 与 shadcn HSL 映射。
   - **深色高亮徽章/按钮 WCAG AA 对比度隐患**：多处使用 `bg-[var(--accent)] text-white`（`#8295E8` 配白字约 2.8:1），需区分文字/描边强调色 `--accent`（暗底 5.23:1）与白字填充强调色 `--accent-strong`（配白字 5.25:1）。
   - **硬编码色值与非 Token 样式**：`HomePage.tsx` 存在内联十六进制渐变与状态徽章硬编码色值；`ProjectsPage.tsx` 状态徽章使用硬编码 `#65A983`。
   - **设置页与制作现场排版缺陷**：设置子面板（`GovernanceAuditPanel` / `ClusterProvidersPanel` / `OpsStoragePanel`）的 Radix Tabs 为松散圆角按钮缺少分段容器；`FloorPage.tsx`（`floor-page.png`）节点状态文字（“不在线”“闲着”）发生竖向折行，数值缺少 `tabular-nums`；`AppShell.tsx` 左侧导航缺少当前态左侧细指示条、顶栏按钮高度与视觉层次有待收口。

---

## 二、修复/替换清单

1. **双套影视级皮肤 Token 体系（`apps/web/src/styles/index.css` + `apps/editor/src/theme.css`）**：
   - 深色「暗室精剪（Mineral Studio Dark）」：严格锁定 `--bg: #17181B`（`rgb(23, 24, 27)`），建立 4 阶精密矿物灰（`#17181B` → `#1E2025` → `#252830` → `#2C303A`）、克制细边框、冷白文字与理性电影靛蓝（`--accent: #8295E8`、`--accent-strong: #4F64C8`），严格零土豪金、零紫蓝渐变。
   - 浅色「建筑日光（Architectural Studio Light）」：严格锁定 `--bg: #F2F4F8`（`rgb(242, 244, 248)`），纯白卡片（`#FFFFFF`）、柔和抬升面（`#F8FAFC`）、精致中性微影、深岩墨字（`#12151C` / `#4E586B`）与深靛强调色（`--accent: #4458B8`、`--accent-strong: #3749A3`），全部通过 WCAG 2.1 AA（≥ 4.5:1）。
   - 同步升级 `apps/editor/src/theme.css` 完整覆盖深/浅双套 OpenReel 与 shadcn HSL Token，严守不隐藏 `.workspace-mode` 与 `[data-editor-export-control]`。
2. **消除浅色首屏闪黑与违规动效（`main.tsx` / `useStudioStore.ts` / `HomePage.tsx` / `OpticalModeIcons.tsx`）**：
   - `useStudioStore.ts` 导出 `loadInitialTheme()`，`main.tsx` 在 `ReactDOM.createRoot` 渲染前同步执行 `applyThemeToDom(loadInitialTheme())`。
   - `HomePage.tsx` 彻底移除 `transition-all`，改用精确属性过渡并全量替换硬编码颜色为 CSS Token；保留 `<article>` 卡片防 `nested-interactive` 结构，确保 1280×800 / 1366×768 首屏无需滚动完整可见。
   - `OpticalModeIcons.tsx` 全部改用双主题自适应 CSS Token（`--optical-*`）。
3. **核心壳层与工作区布局精修（`AppShell.tsx` / `TopBar.tsx` / `StudioControls.tsx` / `ProjectsPage.tsx` / `StudioPage.tsx` / `GuidedPage.tsx` / `AssistedPage.tsx` / `ManualEditorPage.tsx`）**：
   - `AppShell.tsx` & `TopBar.tsx`：升级左侧导航栏（当前态左细指示条、侧栏底色分层、紧凑折叠态）与顶栏高度/分组节奏；徽章数字使用 `bg-[var(--accent-strong)]` 与 `tabular-nums`。
   - `ProjectsPage.tsx` / `StudioPage.tsx`：统一居中定宽节奏与 `minmax(0, 1fr)` 网格轨道，优化顶部筛选工具条、工具卡片空态与徽章 Token。
   - `GuidedPage.tsx` / `AssistedPage.tsx` / `ManualEditorPage.tsx`：收紧步骤条与导演提示栏视觉密度、统一 AI 辅助页操作条与 5-Tab 分段条样式、衔接手动剪辑页顶栏与 OpenReel 原生工具栏。
4. **设置中心与制作现场精修（`SettingsComputePage.tsx` / `FloorPage.tsx` / `GovernanceAuditPanel.tsx` / `GovernanceExtraTabs.tsx` / `ClusterProvidersPanel.tsx` / `OpsStoragePanel.tsx`）**：
   - 左侧设置导航升级为粘性侧栏 + 右细分割线 + 当前态左指示条，右侧表单分组规整。
   - 三个设置子面板的 Radix `Tabs.List` / `Tabs.Trigger` 全部升级为统一 `.studio-tabs-list` / `.studio-tab-trigger` 分段切换器。
   - `FloorPage.tsx` 修复状态文字折行（`shrink-0 whitespace-nowrap`），全部监控指标应用 `tabular-nums`，补充空态容器。

---

## 三、成熟开源替换调研

本步骤遵循「零自研」原则，所有界面原语与视觉基座均基于已锁定并安装的头部高星开源项目，无需引入新依赖：

| 能力域 | 选定开源方案 | 锁版本与复用方式 | 备选比选结论 |
| :--- | :--- | :--- | :--- |
| 样式引擎与 Design Tokens | **Tailwind CSS v4** (`@tailwindcss/vite` `^4.1.7`) + 原生 CSS Custom Properties | 直接复用已锁版本，在 `apps/web/src/styles/index.css` 中定义双套 `:root` / `[data-theme]` 语义变量 | 无需叠加外部 CSS-in-JS 库，零运行时开销且与现有全站组件 100% 兼容 |
| 无障碍交互原语（Tabs/Select/Popover/Dialog/Tooltip/Switch/Slider） | **Radix UI Primitives** (`@radix-ui/react-tabs` `^1.1.12` 等全套) | 全部保留既有 Radix 组件，仅通过 CSS 类与 Token 升级分段切换器、菜单与弹层质感 | 相比 Headless UI / 自写标签，Radix 拥有完整 WAI-ARIA 键盘导航与聚焦管理，直接满足 `@axe-core/playwright` 0 违例 |
| 全局命令面板与快捷键 | **cmdk** (`^1.1.1`) + **react-hotkeys-hook** (`^5.4.0`) | 保留既有命令面板与热键接线，仅提升弹层层级与主题对比度 | 成熟稳定，无需替换 |
| 可拖拽分栏与大列表虚拟化 | **react-resizable-panels** (`4.28.1`) + **@tanstack/react-virtual** (`^3.15.4`) | 保留全部分栏 `storageId` 与虚拟滚动逻辑，仅精修拖拽分隔线视觉反馈 | 稳定达标 1000+ 素材零卡顿 |
| 专业多轨非线性剪辑器 | **OpenReel Video** (`vendor/openreel-video` 锁定源码) | 严格只通过 `apps/editor/src/theme.css` 覆写上游 CSS 变量实现深/浅双套无缝融合，不改动 `vendor/` 源码 | 严禁自研剪辑台或隐藏上游 `.workspace-mode` / `[data-editor-export-control]` |
| 图标体系 | **Lucide React** (`^0.511.0`) | 全站统一使用 Lucide 矢量线性图标，严禁 Emoji 当图标 | 与影视冷调克制视觉最契合 |

---

## 四、定稿施工清单

### 执行顺序
1. **Batch 1 — 双套皮肤 Token 与主题无闪启动**：更新 `apps/web/src/styles/index.css`、`apps/editor/src/theme.css`、`apps/web/src/store/useStudioStore.ts`、`apps/web/src/main.tsx`、`apps/web/src/components/OpticalModeIcons.tsx`。
2. **Batch 2 — 壳层与核心首页精修**：更新 `apps/web/src/components/AppShell.tsx`、`apps/web/src/components/TopBar.tsx`、`apps/web/src/components/StudioControls.tsx`、`apps/web/src/pages/HomePage.tsx`。
3. **Batch 3 — 项目、工作台与创作三工作区精修**：更新 `apps/web/src/pages/ProjectsPage.tsx`、`apps/web/src/pages/StudioPage.tsx`、`apps/web/src/pages/media/ui.tsx`、`apps/web/src/pages/GuidedPage.tsx`、`apps/web/src/pages/AssistedPage.tsx`、`apps/web/src/pages/ManualEditorPage.tsx`。
4. **Batch 4 — 设置中心与制作现场精修**：更新 `apps/web/src/pages/SettingsComputePage.tsx`、`apps/web/src/pages/FloorPage.tsx`、`apps/web/src/components/settings/GovernanceAuditPanel.tsx`、`apps/web/src/components/settings/GovernanceExtraTabs.tsx`、`apps/web/src/components/settings/ClusterProvidersPanel.tsx`、`apps/web/src/components/settings/OpsStoragePanel.tsx`。

### 全量闭环验收门禁（必跑全绿）
1. `cd G:\FilmForge\NARRALUME-\apps\web; npx tsc --noEmit` → **0 错误**
2. 双构建：`apps/web` (`npx vite build`) + `vendor/openreel-video/apps/web` (`$env:NODE_OPTIONS="--max-old-space-size=8192"; npx vite build --config ../../../../apps/editor/vite.config.ts`) → 核验 `apps/web/dist/index.html` 与 `apps/web/dist/editor/index.html` 均刷新落盘。
3. `services/controller/.venv/Scripts/python.exe gates/anti_reinvent_gate.py --mode full` → **GATE PASS**
4. `services/controller/.venv/Scripts/python.exe scripts/verify_release.py` → **VERDICT: PASS（0 孤儿路由、0 静态违纪）**
5. 真全栈 E2E（导入 `G:\FilmForge\toolcache\env.sh` 9 项 + `NARRALUME_DISABLE_MDNS=1` + `NARRALUME_TEST_NO_EXIT=1`）：
   - `wave2_ui_gate.spec.ts` → **13/13 全绿**
   - `commercial_ui_gate.spec.ts` → **49/49 全绿**
6. `read_file` 逐张亲眼核验深浅双主题关键截图：`00-首页浅色.png`、`a21-08-guided-clean.png`、`a29-02-1920x1080-assisted.png`、`a29-07-manual-editor-openreel.png`、`settings-governance.png`、`settings-cluster-handoff.png`（及 `01-首页.png`、`floor-page.png`）。
