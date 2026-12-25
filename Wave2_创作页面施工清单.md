# Wave 2 创作流程与剪辑页面施工清单（W2-C1）

## 一、自检错误/自研盘点

对照 Wave 2 商业化验收门禁（`A01-04`、`A01-09/10/11/12`、`A02-08`、`A06-16`、`A09-12`、`A16-14`、`A21-08/12/20/22`、`A25-11`、`A28-09/13/14`、`A29-07/14`、`接004/005`、`提12`），盘点 9 个创作流程与剪辑前端文件现存问题：

1. **`HomePage.tsx`**：
   - 未接入 `usePlatformOptions()` 的 `templates` 与 `recent_setup`，新手缺少模板快选与沿用上次设置入口（`A21-22`）。
   - 存在手写 `onKeyDown` 监听 `Ctrl/Cmd+Enter`（`A01-10` 需统一收口到 `react-hotkeys-hook`）。
   - 核心文案硬编码中文，未接 `react-i18next`（`A01-09`）。
2. **`ProjectsPage.tsx`**：
   - 缺少离线项目包导入入口（`A02-08`），缺少多选批量导出按钮（`A16-14`）。
   - 项目卡片全部直接渲染 DOM，无虚拟滚动，大量项目易卡顿（`A21-20`）。
   - 筛选无结果仅纯文本提示，缺少“清空筛选 / 新建项目”可执行空态（`A21-12`），未接 `useTranslation()`。
3. **`GuidedPage.tsx`**：
   - 顶层直接摊开 `guided-kits`（专业模型/提示词/工作流栏），新手初见认知负荷过高（`A21-08`）。
   - 分镜页右侧栏固定 `270px` 栅格，不可拖拽调宽与折叠（`A01-12`）。
   - 创意设置缺少清晰度、帧率与 `<PlainHint />` 白话推荐说明（`提12`、`A06-16`），未绑快捷键 `project.save` / `edit.undo`（`A01-10`）。
4. **`AssistedPage.tsx`**：
   - 三栏采用固定 CSS Grid（`136px_minmax(0,1fr)_386px`），不能拖拽调宽或折叠（`A01-12`）。
   - 主预览区拖放只有单一静默覆盖落区，无法区分“仅预览”和“替换当前镜头”（`A01-04`）。
   - `EditShot` 未将随机种子与专业模型配置收拢进折叠高级区（`A21-08`）。
   - 未接入 `openPreviewChannel` 向独立预览窗广播播放/镜头状态（`A01-11`），未接入 `useHotkeys`（`A01-10`），未接入 `projectAffectedAssets` 过期素材提醒与确认/重拍动作（`A09-12`）。
5. **`AutoProducePage.tsx`**：
   - 右侧制作设置栏固定宽，无法调宽/折叠（`A01-12`）。
   - 缺少帧率 `fps` 设置（`A06-16`）和关键开关的白话提示 `<PlainHint />`（`提12`）。
   - `TaskList` 只有取消与重试，未接通单任务暂停/继续（`接004/005`）。
6. **`ManualEditorPage.tsx`**：
   - 缺少左侧可折叠素材抽屉与右侧投放遮罩，无法从宿主直接拖入或一键插入素材到 OpenReel 时间线（`A01-04`）。
   - 仅同步 `theme` 与 `media`，未同步 `locale`、`shortcuts`、`reset-layout`（`A01-09/10/12`）。
   - 未监听并展示 OpenReel 的 `proxy-status`、`dropped`、`reframed`，顶栏缺少代理状态芯片、智能重构图切换与独立预览窗快捷入口（`A29-07`、`A28-13`、`A01-11`）。
7. **`StudioPage.tsx`**：
   - `Maker` 把 `StageKit`、反向提示词全部摊在主行，缺少随机种子与帧率高级参数（`A21-08`、`A06-16`），缺少 `<PlainHint />`。
   - “刚做的”历史列表无虚拟滚动，素材多时 DOM 节点膨胀（`A21-20`）。
8. **`Continuity.tsx`**：
   - `Length` 区域仅展示目标与时间线秒数，未展示后端计算的 `actual_film_frames`、`frame_diff` 与 `within_tolerance` 帧级容差达标/超差引导（`A28-09`）。
9. **`ExportModal.tsx`**：
   - `start()` 采用串行 `for ... await` 阻塞提交，并发多画幅导出响应慢（`A29-14`）。
   - 缺少版本化防覆盖命名预览与自定义模板、已交付版本历史列表（`A25-11`）、按章节导出选择（`A28-14`）、帧率提示与各规格/响度 `<PlainHint />`（`A06-16`、`提12`）。

## 二、修复/替换清单

严格遵循零自研原则，所有交互基础设施 100% 复用 W2-B 与仓库已有成熟开源依赖，不自造拖拽引擎、虚拟滚动、热键解析、拆分面板或提示气泡：

| 目标文件 | 核心修复与接线项 |
| --- | --- |
| `HomePage.tsx` | 接 `usePlatformOptions()` 模板芯片与沿用上次设置 + `<PlainHint>`；`useHotkeys` 替换手写 `Ctrl/Cmd+Enter`；接 `useTranslation()`。 |
| `ProjectsPage.tsx` | 导入项目包（`importProjectBundle`）+ 批量导出（`batchExport`）+ `@tanstack/react-virtual`（>40 项虚拟化）+ 可执行空态 + `useTranslation()`。 |
| `GuidedPage.tsx` | `guided-kits` 收拢进 `<details data-testid="advanced-settings">`；分镜页接入 `ResizableGroup/Panel/Handle`；画幅/清晰度/时长/帧率配 `<PlainHint>`；`useHotkeys` 接 `project.save` 与 `edit.undo`；`useTranslation()`。 |
| `AssistedPage.tsx` | 三栏改为 `ResizableGroup` + 折叠按钮；主预览区实现双落区（`drop-zone-preview` / `drop-zone-replace` 锁定防误覆盖）；`EditShot` 折叠 `<details data-testid="advanced-settings">` 含 `shot-seed-input` 与 `StageKit`；接 `openPreviewChannel`、`useHotkeys`、`projectAffectedAssets` + `acknowledgeAssetStale`；`useTranslation()`。 |
| `AutoProducePage.tsx` | 设置栏接入 `ResizableGroup/Panel(collapsible)`；补齐 `fps` 选择与全量 `<PlainHint>`；`TaskList` 接通 `pauseJob` / `resumeJob`；`useTranslation()`。 |
| `ManualEditorPage.tsx` | 左侧可折叠 `editor-asset-tray`（筛选 + 拖拽投放遮罩 + 一键插入时间线 + `linkAssets`）；同步 `locale`/`shortcuts`/`reset-layout`；监听 `proxy-status`/`dropped`/`reframed` 并展示代理芯片、智能重构图与独立预览窗按钮；`useTranslation()`。 |
| `StudioPage.tsx` | `Maker` 默认仅露核心项 + `<PlainHint>`，专业项（`StageKit`/反向词/`studio-seed-input`/`fps`）收拢进 `<details data-testid="advanced-settings">`；`made` 大列表接 `@tanstack/react-virtual`；`useTranslation()`。 |
| `Continuity.tsx` | `Length` 展示 `actual_film_frames`、`frame_diff`、`within_tolerance` 绿标或超差告警与引导；`useTranslation()`。 |
| `ExportModal.tsx` | `Promise.allSettled` 并发提交；版本化命名预览与模板；底部折叠已交付历史（`listDeliveries`）；按章节导出下拉（`chapter_shot_id`）；规格/响度 `<PlainHint>` 与帧率展示；`useTranslation()`。 |

## 三、成熟开源替换调研

本批改动全部基于 `apps/web/package.json` 已锁定且经 W2-B 集成的高星成熟开源库，零自研底层能力：

1. **面板拖拽与折叠持久化**：`react-resizable-panels` (`4.28.1`，仓库已锁，经 `ResizableShell.tsx` 封装 `ResizableGroup` / `ResizablePanel` / `ResizableHandle`）替代手写 CSS Grid 固定宽布局与拖拽逻辑。
2. **大列表虚拟滚动**：`@tanstack/react-virtual` (`^3.15.4`，仓库已锁) 替代手写窗口切片计算，覆盖 `ProjectsPage`（>40 项目）与 `StudioPage`（大量生成历史）。
3. **快捷键绑定**：`react-hotkeys-hook` (`5.4.0`，仓库已锁，配合 `lib/shortcuts.ts`）替代手写 `onKeyDown` 判断。
4. **白话推荐提示气泡**：`@radix-ui/react-tooltip` (`^1.2.7`，经 `PlainHint.tsx` 封装）替代手写定位悬浮层。
5. **跨窗口只读预览同步**：浏览器原生 `BroadcastChannel`（经 `lib/previewChannel.ts` 封装）实现零副本多屏同步。
6. **拖放交互**：`@atlaskit/pragmatic-drag-and-drop` (`^1.7.7`，仓库已锁）+ HTML5 跨 iframe 投放遮罩，零手写指针追踪。
7. **国际化**：`react-i18next` (`18.0.4`) + `i18next` (`27.2.16`)，只读复用 `zh-CN.json` 并以 `defaultValue` 申报新键。

## 四、定稿施工清单

严格遵守文件边界（仅操作 1 份清单 + 9 个指定前端文件，零触碰其他目录与 W2-C2 文件）及合规底线（零技术黑话 `TECH_WORDS`、零空 `catch`、零写死模型名、零破坏既有 `data-testid`）：

- [x] `apps/web/src/pages/HomePage.tsx`
- [x] `apps/web/src/pages/ProjectsPage.tsx`
- [x] `apps/web/src/pages/GuidedPage.tsx`
- [x] `apps/web/src/pages/AssistedPage.tsx`
- [x] `apps/web/src/pages/AutoProducePage.tsx`
- [x] `apps/web/src/pages/ManualEditorPage.tsx`
- [x] `apps/web/src/pages/StudioPage.tsx`
- [x] `apps/web/src/components/Continuity.tsx`
- [x] `apps/web/src/components/ExportModal.tsx`
- [x] 运行 `Set-Location G:\FilmForge\NARRALUME-\apps\web; npx tsc --noEmit` 验证 0 错误
- [x] 复查全改动文件无空 `catch`、无技术黑话、无写死模型名，并汇总新增 i18n 键清单汇报主控
