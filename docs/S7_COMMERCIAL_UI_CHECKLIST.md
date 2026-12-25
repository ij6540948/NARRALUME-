# NARRALUME · 叙光 Stage S7 商业级前端视觉与交互重塑施工清单

## 1. 自检错误与自研盘点

1. **全站方盒子套方盒子（Border Soup / Card-in-Card）**：现有 `apps/web/src/styles/index.css` 以重边框 `.surface-card` 包裹所有模块，`HomePage`、`ViralStudioPage`、`UnifiedProductionWorkbench`、`MakeStudio`、`AutoProducePage`、`NextStepRail` 普遍存在圆角框内套圆角框，仍锁死在早期粗糙参考图的骨架上。
2. **红橙点缀 + 统一圆角卡的典型 AI 模板味**：上轮仅做色板替换（`#EB785B`），未按 `impeccable` / `frontend-design` / `ui-ux-pro-max` / `hallmark` 重构空间层次与排版张力，且多处保留尾随箭头与零散 `?` 图标。
3. **重复控件补丁堆叠**：
   - `AssistedPage.tsx` 舞台下方叠放 3 排重复灰色药丸（`ShotActionDock` 与上方旧条的 `处理画面`/`配声音`/`三维机位预演` 完全重叠），且左栏与底栏双镜头轨重复挤压视频舞台高度。
   - `GuidedPage.tsx` 进入分镜步前顶部堆叠 6 层横向条，右侧栏再堆 6 个重复按钮。
4. **后台表单墙与死灰空态**：
   - `UnifiedProductionWorkbench.tsx` 首屏同时裸露 45+ 个表单控件，顶部贴尴尬说明书横幅；
   - `AutoProducePage.tsx` 左侧是大面积空灰框，右侧平铺 12 行表单墙，中间强插未完工的下一步卡片；
   - `MakeStudio.tsx` 底部堆叠 12 颗零散灰药丸；
   - `StudioPage.tsx` 顶部 11 Tab 折行、中部 6 个“还没有xxx”死灰方框 + 3 张补丁卡把作品画廊挤到第二屏；
   - `Frame.tsx` 无片源时呈现死板 `ImageOff` 灰框；`FloorPage.tsx` 用纯文本与原生 `<progress>` 展示显卡指标；`SettingsComputePage.tsx` 右侧大面积空白失衡。
5. **自研盘点与开源闲置**：全站 **0 处自研重型前端引擎**（剪辑由 OpenReel、画布由 Konva、3D 由 R3F/Three、音频由 WaveSurfer、播放器由 media-chrome、拖拽由 pragmatic-drag-and-drop、命令面板由 cmdk 承载），但已安装的 `@radix-ui/react-dropdown-menu`、`@radix-ui/react-tooltip`、`media-chrome`、`recharts` 严重闲置，多处仍手写粗糙 Popover 菜单、原生 `title` 与纯文本数字。

## 2. 修复与替换清单

1. **设计系统与双皮肤基底**（`apps/web/src/styles/index.css`）：保留 E2E 锁定根背景（Dark `#17181B` / Light `#F2F4F8`），建立 4 阶微明度 Surface 体系（`--bg` / `--rail-bg` / `--stage-bg` / `--surface` / `--surface-raised` / `--surface-well`）+ 电影光学青钢色单主色（`#5BB5E5` / `#0F6FA8`，WCAG AA ≥ 5:1）+ 哑光白/墨炭主 CTA + `.studio-disclosure` / `.studio-floating-dock` / `.studio-underline-tabs`。
2. **影院取景器空镜**（`apps/web/src/components/Frame.tsx`）：替换 `ImageOff` 灰框为光学四角准星取景器空镜（保留 `role="img"` 与 `empty` 文案）。
3. **极简全局壳层**（`AppShell.tsx`、`TopBar.tsx`、`NextStepRail.tsx`、`StudioDrawer.tsx`、`StudioControls.tsx`、`pages/media/ui.tsx`）：对标可灵/Runway 升级 68px 图标优先左轨（可一键展开至 184px）、52px 清爽顶栏、用 Radix `DropdownMenu` 替换手写 Popover 菜单、去 `NextStepRail` 双层框与尾随箭头、基于 Radix Dialog 封装极薄 `StudioDrawer`。
4. **首页 / 单镜工作台 / 项目墙**（`HomePage.tsx`、`StudioPage.tsx`、`ProjectsPage.tsx`）：首页打造居中统一创作舱（内嵌 4 模式切换与清爽模板芯片）+ 复用 `public/media/*.jpg` 高清电影实景剧照的全出血 Bento 能力画廊（8 大能力全保留、零文字灰框）；工作台改为可灵式左紧凑控制舱 + 右沉浸作品流与实景工具带；项目墙收束为单排 Linear 顶栏 + 全出血剧照卡片。
5. **四大创作模式与声音台**（`AssistedPage.tsx`、`GuidedPage.tsx`、`AutoProducePage.tsx`、`SoundPage.tsx`、`SoundDesk.tsx`、`ShotActionDock.tsx`）：彻底合并 `AssistedPage` 舞台下 3 排重复按钮为单排影院悬浮动作条（保留全部 E2E testid 与 53 项精修直达）；合并 `GuidedPage` 顶部 6 层堆叠为冷静单主轴；重塑 `AutoProducePage` 全幅暗房监视器 + “核心决策直出 + 可折叠进阶设置”；统一 `SoundPage`/`SoundDesk` 顶栏。
6. **爆款商业专区、深度改编与运维台**（`ViralStudioPage.tsx`、`UnifiedProductionWorkbench.tsx`、`WorkbenchSourceCard.tsx`、`WorkbenchGuardCard.tsx`、`MakeStudio.tsx`、`Radar.tsx`、`Touchup.tsx`、`FloorPage.tsx`、`SettingsComputePage.tsx`）：去说明书横幅、改下划线 7 页签、去双层嵌套框、收敛 `MakeStudio` 12 颗零散底部灰药丸、升级 `Touchup` 53 项特效面板、`FloorPage` 可视化算力负载条与 `SettingsComputePage` 平衡版心。
7. **本地真实演示数据**（`%LOCALAPPDATA%\NarralumePreview\seed_demo.py`）：修复分片上传接口调用，利用 `public/media/*.jpg` 6 张高清电影剧照通过 FFmpeg 合成真实运镜短片灌入 `127.0.0.1:18090` 预览库。

## 3. 成熟开源替换调研

依据 `apps/web/package.json` 与 `gates/anti_reinvent_gate.py`（明确禁 `@dnd-kit/`、`prefect` 等旧库，锁定高星活跃栈）：
- **无头交互与抽屉/菜单原语**：直接 100% 复用已锁定的 `@radix-ui/react-dialog@1.1.14`、`@radix-ui/react-dropdown-menu@2.1.15`、`@radix-ui/react-popover@1.1.14`、`@radix-ui/react-context-menu@2.5.1`、`@radix-ui/react-select@2.2.5`、`@radix-ui/react-slider@1.3.5`、`@radix-ui/react-switch@1.2.5`、`@radix-ui/react-tabs@1.1.12`、`@radix-ui/react-tooltip@1.2.7`、`@radix-ui/react-alert-dialog@1.2.6`。
- **多栏布局与虚拟列表**：复用已锁定的 `react-resizable-panels@4.28.1`、`@tanstack/react-virtual@3.15.4`、`@atlaskit/pragmatic-drag-and-drop@1.7.7`。
- **命令检索与热键反馈**：复用已锁定的 `cmdk@1.1.1`、`react-hotkeys-hook@5.4.0`、`sonner@2.0.8`。
- **专业影画播控与图表**：复用已锁定的 `media-chrome@4.19.5`、`recharts@3.11.3`、`wavesurfer.js@7.9.5`、`@img-comparison-slider/react@8.0.2`、`yet-another-react-lightbox@3.33.2`、`lucide-react@0.511.0`。
- **开源比选裁决**：已有高星锁定栈已完备覆盖本轮全部视觉与交互改造需求，无需新增冗余 npm 依赖、零修改 `vendor/`、零自研任何重型 UI/剪辑/图表引擎。

## 4. 定稿施工清单

- **P7.1 底座施工（主控亲自落地）**：完成 `styles/index.css`、`Frame.tsx`、`StudioDrawer.tsx`、`NextStepRail.tsx`、`AppShell.tsx`、`TopBar.tsx`、`StudioControls.tsx`、`pages/media/ui.tsx` 并通过 `npx tsc --noEmit`。
- **P7.2 三路并行重塑（严格按文件域切分零冲突，全部携全套审美与 E2E 契约开工）**：
  - `S7A`：`HomePage.tsx`、`StudioPage.tsx`、`ProjectsPage.tsx`；
  - `S7B`：`AssistedPage.tsx`、`GuidedPage.tsx`、`AutoProducePage.tsx`、`SoundPage.tsx`、`SoundDesk.tsx`、`ShotActionDock.tsx`；
  - `S7C`：`ViralStudioPage.tsx`、`UnifiedProductionWorkbench.tsx`、`WorkbenchSourceCard.tsx`、`WorkbenchGuardCard.tsx`、`MakeStudio.tsx`、`Radar.tsx`、`Touchup.tsx`、`FloorPage.tsx`、`SettingsComputePage.tsx`。
- **P7.3 集成构建、静态体检与演示数据灌入**：`tsc --noEmit` + `vite build --emptyOutDir false` + `impeccable detect --json` + `verify_release.py` + `gates/anti_reinvent_gate.py --mode full` + 真实运镜电影演示数据灌入 `http://127.0.0.1:18090/`。
- **P7.4 全栈真测与逐页真图对标验收**：跑完 4 套 **72/72** 真实 PG 18.7 + Temporal + FFmpeg Playwright E2E（含 WCAG 2AA、深浅双皮肤、1366/1920/2560/3840 零溢出）；在真 Chrome 截取全部核心页面深浅双皮肤实图逐张 `read_file` 对标商业标杆复核；提交独立总监工（`e01bbb69`）签字并推送 **Checkpoint S7**。
