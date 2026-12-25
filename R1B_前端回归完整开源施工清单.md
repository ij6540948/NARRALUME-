# R1-B 前端回归完整开源施工清单（NARRALUME 叙光）

> 分支：`build/reinforced` ｜ 执行范围：纯前端与剪辑桥接层（严禁触碰 `vendor/`、`services/`、`config/`、`packaging/`、`spec/`、`tests/`、`.claude/`）

## 一、自检错误/自研盘点

通过逐文件全仓审计 `apps/editor/src/` 与 `apps/web/src/`，确认存在以下 6 大类“自研半成品壳 / 阉割上游 / 裸原生控件 / 重复轮子”违规项：

1. **OpenReel 上游被物理屏蔽与能力阉割（4 处）**：
   - `apps/editor/src/theme.css:66-72` 使用 `display: none` 强行隐藏了 `.workspace-topbar .workspace-mode`（模式切换）与 `.workspace-topbar [data-editor-export-control]`（原生导出入口）。
   - `apps/editor/src/main.tsx` 遗漏了上游 `vendor/openreel-video/apps/web/src/main.tsx:26` 的 `startRawThumbnailSync()`、遗漏了上游 `App.tsx:224-243` 的全局 `keydown`（`keyboardShortcuts.isSearchPaletteEvent(e)` 唤起 `<SearchModal>`）、未挂载上游崩溃恢复弹窗 `RecoveryDialog`（`useProjectRecovery`）。
   - `apps/editor/src/project.ts:87` 将 `MediaItem.originalUrl` 直接篡改为代理 URL（`mediaFetchUrl(a, preferProxy)`），破坏了 OpenReel 原生 `previewProxyCache` 代理与原片分离机制，导致原生代理开关失灵及导出风险；且 `toClip()` 返回空 `effects: []`、`audioEffects: []`，合并逻辑未明确保障已有特效与音频效果绝不丢失。
   - `apps/web/src/pages/ManualEditorPage.tsx` 重复造轮子：在 OpenReel 外部套了 200+ 行的 `editor-asset-tray` 左侧双层素材抽屉（与 OpenReel 原生 1649 行 `AssetsPanel` 功能重叠）以及写死参数的 `reframe` Popover（阉割 OpenReel 原生 `AutoReframeSection` 能力）。

2. **`wavesurfer.js@7.9.5` 被阉割成静态画图板 + 多处手写 `<audio>` 播放器**：
   - `apps/web/src/components/WaveformTrack.tsx:9` 写死 `interact: false, cursorWidth: 0`，彻底禁用了 WaveSurfer 原生点击跳转、播放头光标、内置播放控制与 `RegionsPlugin` / `TimelinePlugin`。
   - 因 Waveform 被阉割，下游被迫手写隐藏/裸露 `<audio>` + 自研 `Ear` 上下文：`SoundDesk.tsx`、`pages/media/Library.tsx`（`Sound`）、`pages/media/CastStudio.tsx`、`pages/StudioPage.tsx`、`components/Touchup.tsx`。
   - `Touchup.tsx` 与 `ShotClips.tsx` 的 `usePart` 依赖 250ms 粒度的 `timeupdate` 监听实现区间停播，存在显著截断漂移。

3. **视频播放器与悬浮视频预览重复手写**：
   - `ShotPlayer.tsx` 与 `PreviewWindowPage.tsx` 均裸用浏览器默认 `<video controls>`，缺少统一倍速、音量、进度、快捷键与主题皮肤。
   - `pages/media/ui.tsx` 的 `HoverVideo` 与 `pages/media/Library.tsx` 的 `ProxyHoverVideo` 重复实现且均缺少 hover 防抖、代理优先策略和错误兜底。

4. **废弃 DOM API 违规**：
   - `apps/web/src/components/Voice.tsx:65` 使用已废弃的 `document.execCommand('insertText', false, text)`，无法保证 React 受控组件与 TipTap 编辑器的状态同步。

5. **11 处阻塞式 `window.confirm` + 6 处裸原生 `<select>` / `<input type="range">`**:
   - `window.confirm` 共计 **11 处**（分布于 9 个文件）：`StageKit.tsx:338`、`ModelShelf.tsx:136,141`、`SettingsComputePage.tsx:236`、`ModelCachePanel.tsx:130`、`OpsStoragePanel.tsx:156,212`、`ProjectsPage.tsx:328`、`StudioPage.tsx:268`、`Library.tsx:247`、`CastStudio.tsx:166`。
   - 裸 `<select>` 共 3 处：`BatchShots.tsx:137,145`、`Recipe.tsx:44`。
   - 裸 `<input type="range">` 共 3 处：`ExportModal.tsx:302`、`LoraKit.tsx:170`、`CastRoom.tsx:100`。

6. **8 处重复硬编码中文时间/时长格式化函数**：
   - `store/useStudioStore.ts:46`（`editedAgo`）、`lib/useActivity.ts:56`（`spell`）、`components/ExportModal.tsx:44`（`clock`）、`pages/media/ui.tsx:10`（`clock`）、`pages/media/Radar.tsx:29`（`ago`）、`pages/FloorPage.tsx:26`（`long`）、`pages/media/Script.tsx:15`（`where`）及 `lib/time.ts`，均各自手写中文字符串拼接，无法随 `i18next` 语言切换自动本地化。

---

## 二、修复/替换清单

| 批次 | 目标文件 | 改动内容 |
| :--- | :--- | :--- |
| 批次 1 | `apps/web/package.json`、`pnpm-lock.yaml` | 锁精确版本安装 `media-chrome@4.19.5`、`@radix-ui/react-alert-dialog@1.2.6`、`dayjs@1.11.23`，完整保留全部既有 `REQUIRED_WEB_DEPS` |
| 批次 1 | `apps/editor/src/theme.css` | 删除对 `.workspace-mode` 与 `[data-editor-export-control]` 的 `display: none` 屏蔽，仅保留 `.workspace-brand`、`.workspace-project > input`、`.workspace-collab` 防双头重复 |
| 批次 1 | `apps/editor/src/project.ts` | 保持 `MediaItem.originalUrl` 永远为原片 URL；新增 `proxyUrlOf()` 供原生 `previewProxyCache` 注入；修复 `open()`/`toClip()` 合并，100% 保留已有 `effects` 与 `audioEffects` |
| 批次 1 | `apps/editor/src/main.tsx` | 补回 `startRawThumbnailSync()`、全局 `keydown`（`isSearchPaletteEvent` 唤起 `<SearchModal>`）、挂载原生 `RecoveryDialog`（`useProjectRecovery`）；接入 `previewProxyCache.hydrate()` 挂载后端代理；支持 `open-media` 消息切换到 OpenReel 原生 `AssetsPanel` |
| 批次 1 | `apps/web/src/pages/ManualEditorPage.tsx` | 拆除重复外挂 `editor-asset-tray` 抽屉与写死参数的 `reframe` Popover；保留顶栏极简切换按钮直达 OpenReel 原生媒体库、代理状态标签、`SoundMaker`、`editor-frame` 及全部双向消息同步 |
| 批次 2 | `apps/web/src/components/WaveformTrack.tsx` | 移除 `interact: false, cursorWidth: 0`，释放完整交互波形（点击跳转、实时光标、内置播/停、时间显示、多实例互斥播放），并集成 `RegionsPlugin` + `TimelinePlugin` 支持音频选区 |
| 批次 2 | `SoundDesk.tsx`、`Library.tsx`、`CastStudio.tsx`、`StudioPage.tsx` | 删除全部手写 `<audio>` 与 `Ear` 播放器，统一改用完整交互式 `Waveform` |
| 批次 2 | `Touchup.tsx`、`ShotClips.tsx` | 升级 `usePart` 为 `requestAnimationFrame` 帧级精停（消除 250ms 漂移），视频接入统一 `MediaVideoPlayer`，音频接入 WaveSurfer `RegionsPlugin` 交互选区并保持 `data-testid="part-picker"` 及原有 `aria-label` |
| 批次 2 | `ShotPlayer.tsx`、`PreviewWindowPage.tsx` | 基于 `media-chrome@4.19.5` 打造统一成熟视频播放器（倍速、音量、进度条、全屏、快捷键、主题变量皮肤），保留 `shot-video` 与 `preview-video` testid 及广播同步 |
| 批次 2 | `HoverMedia.tsx`、`pages/media/ui.tsx`、`Library.tsx` | 新增统一防抖（150ms）代理优先悬浮预览组件 `HoverMedia`，替代两处重复 `HoverVideo` / `ProxyHoverVideo` |
| 批次 2 | `apps/web/src/components/Voice.tsx` | 彻底删除 `document.execCommand('insertText')`，改用原生 `setRangeText` + 受控值同步 + `InputEvent` 以及 TipTap/Selection 安全插字 |
| 批次 3 | `ConfirmDialog.tsx` + 9 个调用文件 | 新增基于 `@radix-ui/react-alert-dialog` 的统一 `ConfirmDialog` 与 `useConfirm()`，替换全仓全部 11 处 `window.confirm` |
| 批次 3 | `StudioControls.tsx`、`BatchShots.tsx`、`Recipe.tsx`、`LoraKit.tsx`、`CastRoom.tsx`、`ExportModal.tsx` | 用 `StudioSelect` 替换 3 处裸 `<select>`；封装 `@radix-ui/react-slider` 为 `StudioSlider` 替换 3 处裸 `<input type="range">` |
| 批次 3 | `lib/time.ts` + 7 个调用文件 | 基于 `dayjs`（`relativeTime` + `duration` + `zh-cn`/`en`）统一导出 `formatDuration`、`formatRelativeTime`、`formatClock`，全仓 8 处统一复用并随 `i18next` 自动切换中英文 |

---

## 三、成熟开源替换调研（经 `discover.js` + npm 实查锁版）

| 能力领域 | 候选对比（GitHub 星标 / 活跃度 / React 19 兼容性） | 选定库与锁死版本 |
| :--- | :--- | :--- |
| **视频播放器控制栏** | ① `muxinc/media-chrome`（2,776★，9天前更新，高星主流，纯 Web Components + `media-chrome/react`，React 19 零冲突、CSS 变量完全换肤、完整倍速/音量/进度/全屏/快捷键）；② `vidstack`（官方示例仓库已归档，已被 Video.js 10 替代）；③ `sampotts/plyr`（29,954★，已标注 Deprecated in favour of Video.js 10）；④ `videojs/video.js`（40,345★，体积较重且与受控 React `<video ref>` 协同复杂） | **`media-chrome@4.19.5`** |
| **非阻塞确认弹窗** | ① `radix-ui/primitives`（19,872★，今日更新，万星旗舰，`@radix-ui/react-alert-dialog` 明确声明 `react: ^19.0`，与本仓已装 10 个 Radix 原语 100% 同源）；② `unovue/reka-ui`（Vue 专用） | **`@radix-ui/react-alert-dialog@1.2.6`** |
| **时间与时长本地化** | ① `iamkun/dayjs`（48,609★，1天前更新，万星旗舰，2kB 不可变，内置 `relativeTime`/`duration` 与 `zh-cn`/`en` 语言包）；② `date-fns/date-fns`（36,671★，60天前更新，包体与插件导入较重） | **`dayjs@1.11.23`** |
| **音频波形与区间选择** | 仓库已锁 `katspaugh/wavesurfer.js`（10,518★，0天前更新，万星头部旗舰，`wavesurfer.js@7.9.5`），完整包含 `regions.esm.js`、`timeline.esm.js`、`hover.esm.js`、`record.esm.js`，直接解放完整能力；对比 `wavesurfer-react`（133★）与 `react-hover-video-player`（99★，882天未更新）均不满足高星活跃标准 | **`wavesurfer.js@7.9.5`（已装复用）** |
| **下拉选择与滑块** | 仓库已锁 `@radix-ui/react-select@2.2.5`、`@radix-ui/react-slider@1.3.5`，直接封装复用 | **现有 Radix 原语（已装复用）** |

---

## 四、定稿施工清单

1. **批次 1（安装锁版库 + 完整释放 OpenReel）**：
   - [x] `pnpm --filter "@narralume/web" add -E media-chrome@4.19.5 @radix-ui/react-alert-dialog@1.2.6 dayjs@1.11.23`
   - [x] 修复 `apps/editor/src/theme.css`、`apps/editor/src/project.ts`、`apps/editor/src/main.tsx`、`apps/web/src/pages/ManualEditorPage.tsx`
   - [x] 批次 1 构建验证（`tsc --noEmit` + web build + editor build + `ego-browser` 验图通过）
2. **批次 2（完整 WaveSurfer + media-chrome 视频播放器 + HoverMedia + Voice 修复）**：
   - [x] 升级 `WaveformTrack.tsx`，替换 `SoundDesk.tsx`、`Library.tsx`、`CastStudio.tsx`、`StudioPage.tsx`、`Touchup.tsx` 手写 `<audio>`
   - [x] 升级 `ShotPlayer.tsx`、`PreviewWindowPage.tsx`、`ShotClips.tsx`、`Touchup.tsx`、`Library.tsx` 接入 `media-chrome@4.19.5`
   - [x] 升级 `Touchup.tsx` 与 `ShotClips.tsx`（rAF 帧级精停 + WaveSurfer `RegionsPlugin`/`TimelinePlugin` + 统一播放器）
   - [x] 新增 `HoverMedia.tsx` 替换 `media/ui.tsx` 与 `Library.tsx` 重复悬浮预览
   - [x] 修复 `Voice.tsx` 彻底消灭 `document.execCommand`
   - [x] 批次 2 构建验证（`tsc --noEmit` + web build + 验图通过）
3. **批次 3（ConfirmDialog 消灭 11 处 `window.confirm` + Radix 控件 + dayjs 时间统一）**：
   - [x] 新增 `ConfirmDialog.tsx`，替换 9 文件共 11 处 `window.confirm`
   - [x] 用 `StudioSelect` / `StudioSlider` 替换 3 处裸 `<select>` 与 3 处裸 `<input type="range">`
   - [x] 升级 `lib/time.ts`（`dayjs@1.11.23` + `i18next`），统一 8 处时间/时长格式化
   - [x] 全量最终验收：`tsc --noEmit` 0 错误、web + editor 双构建通过、`gates/anti_reinvent_gate.py --mode full` GATE PASS、全仓 0 处 `window.confirm` / `execCommand` / 裸 `<select>` / 裸 `range`、真浏览器加载 `apps/web/dist` 与 `dist/editor` 并看图确认 0 `pageerror` 与 0 视觉破损。
