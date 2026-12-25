# C2-B 工作台全能力、导演方法库、岗位纯配置与 AI 能力边界前端施工清单（NARRALUME · 叙光）

> 遵循技能：`ecc-senior-builder` + `hallmark`（The Floor 反 AI 塑料感硬底线）  
> 仓库基线：`G:\FilmForge\NARRALUME-`（分支 `build/reinforced`，HEAD `c7895a6`）  
> 严格文件边界：仅修改 `apps/web/**` 与 `C2B_工作台导演与AI边界前端施工清单.md`（严禁触碰 `services/`、`apps/editor/`、`config/`、`locks/`、`vendor/`、`spec/`、`tests/`、`.claude/`；不执行 `git commit`/`push`）。

---

## 一、自检错误/自研盘点

对当前前端 `apps/web/src/` 与 `spec/施工清单.csv` 中本批次 24 项业务目标逐项核对，模块 1–3 已落盘，续做盘点模块 4–6 与双语词典仍存在以下前端接入缺口：

1. **已完成模块 1–3（已核对落盘）**：
   - `apps/web/src/lib/studioExtTypes.ts`、`apps/web/src/lib/types.ts`、`apps/web/src/lib/jobNames.ts`、`apps/web/src/lib/api.ts` 已封装全部 22 个 C2-A 后端路由与界面可见文本 `TECH_WORDS` 净译器；
   - `apps/web/src/styles/index.css`、`apps/web/src/components/cameraStylePresets.ts`、`apps/web/src/components/CameraStylePicker.tsx`、`apps/web/src/pages/StudioPage.tsx` 已落地工作台新增 4 类生成入口、可视化运镜轨迹与色卡选单及无阻塞实时预览轮询；
   - `apps/web/src/components/ProductionSetupWizard.tsx`、`apps/web/src/pages/HomePage.tsx` 已落地首页 4 步成片向导并直连 `oneClickProject`。
2. **模块 4 缺口 — 多镜头勾选重拍、导演方法库与岗位纯配置（`补04` + `补05` + `提11`）**：
   - `apps/web/src/pages/AssistedPage.tsx` 尚未挂载多镜头勾选重拍条（调用 `batchReshootShots`，保持前后连续衔接并安全跳过锁定镜头）与导演/编剧方法库管理（调用 `listDirectorMethods` / `saveDirectorMethod` / `deleteDirectorMethod`）；
   - `apps/web/src/pages/SettingsComputePage.tsx` 尚未挂载「岗位与职责配置」子页（调用 `listDirectorRoles` / `createDirectorRole` / `updateDirectorRole`），且后端 `config/roles.json` 中 `input_docs` 含 `.json` 文件名，前端展示必须转译为自然中文标签并过滤 `TECH_WORDS`。
3. **模块 5 缺口 — 数字分身授权与体态/多人同场核查（`A09-04` / `A09-07` / `A09-11`）**：
   - `apps/web/src/pages/media/CastRoom.tsx` 与 `apps/web/src/pages/media/CastStudio.tsx` 尚未挂载「数字分身授权与样片审查」卡片（调用 `getAvatarConsent` / `updateAvatarConsent`，前置核验授权证明、样片列表与人工审看确认）；
   - `apps/web/src/components/Continuity.tsx` 尚未挂载「体态与多人同场核查」一键按钮与角色体态覆盖/多人同场/不确定项结构化结果展示（调用 `checkMultiCharContinuity`）。
4. **模块 6 缺口 — AI 能力边界与智能优选控制中心（`A14-03/05/21/22/23` + `A20-14/15` + `X02-05/06`）**：
   - `apps/web/src/pages/SettingsComputePage.tsx` 尚未挂载「智能调度与安全边界」子页，缺少：
     - 素材事实理解与场景参考登记（`understandAsset` + `addSceneReference`）；
     - 智能选模与画质红线内可审计调参（`autoSelectModel` + `autoTuneModel`，且调参结果需把 `cfg` / `NVFP4` / `GGUF` / `ComfyUI` 等后台字眼全部净译为创作者中文表达）；
     - 默认关闭的可选联网检索与白名单受限只读命令沙箱（`getWebSearchConfig` / `updateWebSearchConfig` / `runWebSearch` + `execAgentSandbox` 配 Radix `ConfirmDialog` 二次确认）；
     - 单订阅角色路由与会话额度管控（`getCognitionQuota` + `routeCognitionSession`，明确标示“绝不自动切换付费渠道”“不占用主力视频池”）。
5. **双语词典缺口**：
   - `apps/web/src/i18n/zh-CN.json` 与 `apps/web/src/i18n/en.json` 尚未补齐模块 2–6 新增键（`cameraStyle`、`wizard`、`directorConsole`、`directorRoles`、`avatarConsent`、`continuity` 新增键、`agentCaps`、`settings` 新增导航键等），需严格 1:1 对齐且零 `TECH_WORDS`。

---

## 二、修复/替换清单

| 模块 | 目标文件 | 改动内容 |
| :--- | :--- | :--- |
| 模块 4：导演台与方法库 | `apps/web/src/components/DirectorConsolePanel.tsx`（新建）、`apps/web/src/pages/AssistedPage.tsx` | 新建 Radix Dialog 导演控制台（多镜头勾选重拍条 `batchReshootShots` + 导演编剧方法库增查删 `listDirectorMethods`/`saveDirectorMethod`/`deleteDirectorMethod`，删除经 Radix `ConfirmDialog`）；安全挂载至 `AssistedPage` 顶部动作条，零改动三栏宽度与 `ai-right-tab-*` 选择器 |
| 模块 4：岗位纯配置 | `apps/web/src/components/settings/DirectorRolesPanel.tsx`（新建）、`apps/web/src/pages/SettingsComputePage.tsx` | 新建纯配置岗位中心（`listDirectorRoles` / `createDirectorRole` / `updateDirectorRole`），展示芯片自动转译 `.json` 文件名防止 `TECH_WORDS` 泄露；作为 `roles` 导航项挂载至设置页 |
| 模块 5：分身授权与体态核查 | `apps/web/src/components/AvatarConsentCard.tsx`（新建）、`apps/web/src/pages/media/CastRoom.tsx`、`apps/web/src/pages/media/CastStudio.tsx`、`apps/web/src/components/Continuity.tsx` | 新建数字分身授权与样片审查卡片（`getAvatarConsent` / `updateAvatarConsent`），挂载至 `CastRoom` 角色视图与 `CastStudio` 角色详情侧栏；在 `Continuity` 新增「体态与多人同场核查」按钮与角色体态/多人同场/不确定项结构化结果区（`checkMultiCharContinuity`） |
| 模块 6：AI 边界控制中心 | `apps/web/src/components/settings/AgentCapabilitiesPanel.tsx`（新建）、`apps/web/src/components/settings/AgentBoundaryTabs.tsx`（新建）、`apps/web/src/pages/SettingsComputePage.tsx` | 基于统一 `.studio-tabs-list` Radix `Tabs` 落地 4 分区控制中心（素材理解与场景参考、智能选模与可审计调参、默认关闭的可选联网检索与白名单沙箱+Radix 二次确认、角色路由与会话额度管控标明绝不自动切换付费渠道）；作为 `agent-tools` 导航项挂载至设置页 |
| 中英文双语词典 | `apps/web/src/i18n/zh-CN.json`、`apps/web/src/i18n/en.json` | 补齐模块 2–6 全部新增词条，保持键集合 1:1 完全对齐且 0 `TECH_WORDS` |

---

## 三、成熟开源替换调研（零新增自研组件，100% 复用已锁高星依赖）

本批次续做 100% 复用 `apps/web/package.json` 已锁定高星开源组件，零新增自研底层控件，既有锁定依赖零删减：

| 交互场景 | 复用仓内已锁高星开源库 | 用途说明 |
| :--- | :--- | :--- |
| 弹窗与危险二次确认 | `@radix-ui/react-dialog@1.1.14`、`@radix-ui/react-alert-dialog@1.2.6`（`ConfirmDialog` / `useConfirm`） | 导演控制台弹窗、删除自定义导演风格与沙箱高风险参数二次确认 |
| 分组页签与表单控件 | `@radix-ui/react-tabs@1.1.12`、`@radix-ui/react-select@2.2.5`、`@radix-ui/react-slider@1.3.5`、`@radix-ui/react-switch@1.2.5`（`StudioSelect` / `StudioSlider` / `StudioSwitch`） | 替代所有裸 `<select>` / `range` / `role="tab"`，统一 `.studio-tabs-list` 样式与键盘焦点无障碍 |
| 异步轮询与状态缓存 | `@tanstack/react-query@^5.76.0`、`zustand@^5.0.5` | 导演方法、岗位配置、分身授权、联网配置与认知会话额度实时读写同步 |
| 图标、提示与国际化 | `lucide-react@^0.511.0`、`sonner@^2.0.8`、`react-i18next@18.0.4` | 零 emoji 图标、统一 toast 回执与中英双语即时切换 |

---

## 四、定稿施工清单

### 执行步骤
1. **续做模块 4**：创建 `DirectorConsolePanel.tsx` 并挂载到 `AssistedPage.tsx`；创建 `settings/DirectorRolesPanel.tsx` 并挂载到 `SettingsComputePage.tsx`。
2. **续做模块 5**：创建 `AvatarConsentCard.tsx` 并挂载到 `CastRoom.tsx` 与 `CastStudio.tsx`；更新 `Continuity.tsx` 挂载一键「体态与多人同场核查」与结构化结果展示。
3. **续做模块 6**：创建 `settings/AgentBoundaryTabs.tsx` 与 `settings/AgentCapabilitiesPanel.tsx` 并挂载到 `SettingsComputePage.tsx`。
4. **双语对齐**：同步更新 `zh-CN.json` 与 `en.json`，脚本校验证明 1:1 键完全对齐且 0 `TECH_WORDS`。
5. **全量构建与门禁实测验收（全部 PASS）**：
   - `cd G:\FilmForge\NARRALUME-\apps\web; npx tsc --noEmit` → **0 错误**
   - `cd G:\FilmForge\NARRALUME-\apps\web; npx vite build --emptyOutDir false` → **构建成功**，`dist/editor/index.html` 完好保留（`True`）
   - `services/controller/.venv/Scripts/python.exe gates/anti_reinvent_gate.py --mode full` → **`GATE PASS`**（12 项前端高星依赖、9 项后端依赖、33 适配器 ≤300 行、禁假实现与禁土豪金全部通过）
   - `services/controller/.venv/Scripts/python.exe scripts/verify_release.py` → **`VERDICT: PASS`**
     - `Route Wiring`: `ok=True`（总计 **377 路由**，schema 369，已接入 355，非 UI 白名单 14，**0 孤儿用户路由**）
     - `Web Static Scan`: `ok=True`（扫描 119 文件，fake=0 / todos=0 / window.confirm=0 / execCommand=0 / bare select=0 / bare range=0 / bare audio=0 / bare tab=0）
     - `Runtime Wiring`: `ok=True`
   - **双语词典与静态红线核查**：`zh-CN.json` 与 `en.json` 各 **657 键 1:1 完全对齐**（0 缺失、0 `TECH_WORDS`），全仓 `apps/web/src` 0 `transition-all`、0 土豪金色值。
   - **真浏览器交互与双主题看图验收（`ego-browser` + `read_file` 逐张核验）**：
     - 首页「分步配好再自动做」4 步成片向导（中/英文双语均验证）
     - 工作台 12 项能力入口与「运镜与风格选单」动态轨迹 + 色卡预览
     - AI 辅助页「多镜重拍与方法库」弹窗（勾选重拍 + 锁定跳过标示 + 内置/自定义方法库）与场记「体态与多人同场核查」实时结果
     - 造型室「数字分身授权与样片审查」卡片（CastRoom + CastStudio 双挂接）
     - 设置页「岗位与职责配置」（暗色 `#17181B` 与浅色 `#F2F4F8` 双主题核验）及「智能调度与安全边界」全部 4 分区（调参审计回执、沙箱 Radix 二次确认执行、单订阅限额与“绝不自动切换付费渠道”横幅与路由回执），全部页面 0 控制台报错、0 横向溢出、0 `TECH_WORDS`。
