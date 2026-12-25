# C1-B 3D 预演画布与核心上游前端全量接线施工清单（NARRALUME · 叙光）

> 遵循技能：`ecc-senior-builder` + `hallmark`（The Floor 反 AI 塑料感硬底线）  
> 仓库基线：`G:\FilmForge\NARRALUME-`（分支 `build/reinforced`，HEAD `a5d4414`）  
> 严格文件边界：仅修改 `apps/web/**`、`pnpm-lock.yaml`、`C1B_3D预演与核心上游前端施工清单.md`（严禁触碰 `services/`、`apps/editor/`、`config/`、`locks/`、`vendor/`、`spec/`、`tests/`、`.claude/`；不执行 `git commit`/`push`）。

---

## 一、自检错误/自研盘点

对当前前端 `apps/web/` 及 `spec/施工清单.csv` 核查，发现以下核心上游能力缺口与前端待接通项：

1. **真实交互式 3D 预演舞台缺失（`源018` + `源036`）**：
   - `apps/web/package.json` 虽声明了 `"@react-three/fiber": "^9.1.2"` 与 `"three": "^0.176.0"`，但未精确锁版且全仓 0 处使用 `@react-three/fiber` / `@react-three/drei` 渲染真实 3D 舞台；
   - `apps/web/src/pages/BoardPage.tsx` 仅嵌套外部 Toonflow `iframe`，缺少本地交互式 3D 空间机位预演舞台（镜头焦段、推拉摇移环绕俯仰预设、色温与方向布光、`.glb`/`.splat`/`.ply` 高斯泼溅与 3D 网格导入、以及“拍一张当前机位作关键帧”直入项目素材库）。
2. **断点续传前端客户端缺失（`源056 tus` / `A17-03`）**：
   - `apps/web/src/lib/api.ts:uploadAssetFile` 目前仅一次性整包读取 `ArrayBuffer` 走 `/chunks/0` 直传，不支持大文件标准 tus 1.0 协议断点续传（`OPTIONS`/`POST`/`HEAD`/`PATCH`/`DELETE /api/v1/assets/tus`），`Library.tsx` 也缺少上传进度条与实时取消续传按钮。
3. **C1-A 核心上游新接口前端 0 入口（防孤儿路由红灯）**：
   - **色彩管理（`OpenColorIO`，`源066` / `A25-08` / `A16-07`）**：缺少 `GET/PUT /api/v1/projects/{id}/color-pipeline` 封装与界面配置入口；
   - **动态花字/片头/图表（`Hyperframes`，`源004` / `补22`）**：缺少 `POST /api/v1/projects/{id}/motion-graphics` 封装与可视化生成器（片头卡 / 下三分之一字幕条 / 动态柱状图）；
   - **文字/说话人精剪（`FunClip` + `FunASR`，`源043`）**：`Touchup.tsx` / `WordsCut.tsx` 尚未接入 `POST /api/v1/touchup/funclip`，也未在界面给出直达 OpenReel 原生转写剪辑面板的清晰跳转入口；
   - **公共版权参考素材库（`Openverse`，`源071`）**：`Library.tsx` 尚未接入 `GET /api/v1/stock/openverse/search` 与 `POST /api/v1/stock/openverse/import` 检索与署名入库；
   - **热度扩展（`RSSHub` `源011` + `last30days` `源008`/`补26`）**：`Radar.tsx` 尚未接入 `POST /api/v3/trends/rsshub` 与 `POST /api/v3/trends/last30days/ingest`；
   - **工作流高阶控制（`A20-08` / `A20-11` / `A20-25` / `A20-26`）**：`FlowsPage.tsx` 尚未接入质量门槛（`GET /api/v1/flows/projects/{project_id}/quality-gate`）、批量并发任务（`POST /api/v1/flows/batches` & `GET /api/v1/flows/batches/{batch_id}`）、局部失效范围计算（`POST /api/v1/flows/invalidate`）与定时执行/冲突策略（`GET/POST/DELETE /api/v1/flows/schedules`）。
4. **合规红线核验**：
   - 保持深色 `#17181B`、浅色 `#F2F4F8` 与 Step 8 Hallmark Token 体系（零字面色、零土豪金、零 `transition-all`、零 `TECH_WORDS`）；
   - 保持 `Web Static Scan` 全 0 违纪（0 `window.confirm`、0 `execCommand`、0 裸 `<select>`、0 裸 `<input type="range">`、0 裸 `<audio controls>`、0 裸 `<button role="tab">`、0 空 `onClick`、0 `TODO`）；
   - 完整保留 `apps/web/package.json` 既有 12 项门禁必锁依赖，全部新增接口真挂界面保持 `orphan_user=0`。

---

## 二、修复/替换清单

| 模块 | 目标文件 | 改动内容 |
| :--- | :--- | :--- |
| 依赖锁版 | `apps/web/package.json`、`pnpm-lock.yaml`、`apps/web/vite.config.ts` | 精确锁版安装 `@react-three/fiber@9.8.2`、`@react-three/drei@10.7.9`、`tus-js-client@4.3.1`；将 `@react-three/drei` 归入 `three` 独立分包并懒加载 `StagePreviz3D`，不撑大主包 |
| API 与类型 | `apps/web/src/lib/types.ts`、`apps/web/src/lib/api.ts` | 升级 `uploadAssetFile` 接入 `tus-js-client`（大文件 >2MB 或开启断点续传走 `/api/v1/assets/tus`，失败自动降级既有直传），导出 `probeTusCapabilities`、`appendTusChunk`、`cancelTusUpload`；补齐色彩管线、动效片头、FunClip、Openverse、RSSHub、last30days 入库及工作流高阶控制全部 16+ 接口封装与强类型定义 |
| 3D 预演舞台 | `apps/web/src/components/StagePreviz3D.tsx`（新建）、`apps/web/src/pages/BoardPage.tsx` | 基于 `@react-three/fiber` + `@react-three/drei` 落地交互 3D 预演舞台（焦段/运镜预设、色温方向布光、`.glb`/`.splat`/`.ply` 导入预演与 `SuperSplat` 兼容入口、“拍一张当前机位作关键帧”上传至素材库）；在 `BoardPage.tsx` 以 Radix `Tabs` 切换「二维故事板画布」与「三维机位预演舞台」，完整保留原有 Toonflow 入口 |
| 色彩与动效面板 | `apps/web/src/components/ColorAndMotionPanel.tsx`（新建）、`apps/web/src/pages/GuidedPage.tsx`、`apps/web/src/pages/AssistedPage.tsx`、`apps/web/src/pages/ManualEditorPage.tsx`、`apps/web/src/components/ExportModal.tsx` | 新建色彩管线（`Rec.709`/`ACEScg`/`sRGB`/`Rec.2020`、开关、LUT 关联）与动效片头/下三分之一字幕条/动态柱状图生成器（支持一键生成并关联时间线），以 Popover/Dialog 优雅挂载到创作页与剪辑工具条/导出面板 |
| 素材库与续传 | `apps/web/src/pages/media/Library.tsx` | 新增「公共版权参考库（Openverse）」弹窗（图片/音频检索、版权署名预览与一键入库），以及大文件断点续传开关、能力探测状态、实时百分比进度与取消按钮（`cancelTusUpload`） |
| 文字与说话人精剪 | `apps/web/src/components/WordsCut.tsx`、`apps/web/src/components/Touchup.tsx` | 接入 `FunClip` 一键按选定台词或说话人精剪视频（可选启用中文语音识别），并提供直达 OpenReel 原生转写剪辑面板（`/projects/:id/manual?cut=transcript`）的明确入口 |
| 热点雷达扩展 | `apps/web/src/pages/media/Radar.tsx` | 新增「订阅源采集（RSSHub 路由）」与「近 30 天讨论整理入库（last30days）」入口并联动刷新趋势列表 |
| 工作流高阶控制 | `apps/web/src/pages/FlowsPage.tsx`、`apps/web/src/components/FlowAdvancedPanel.tsx`（新建） | 新增基于 Radix `Tabs` 的「自动化高级控制」面板：① 质量门槛检查；② 批量并发任务（并发上限、提交、逐项状态）；③ 局部修改失效范围计算（重跑 vs 哈希不变跳过）；④ 定时执行与冲突策略（cron、时区、跳过/排队/停旧启新、取消定时） |
| 中英文 i18n | `apps/web/src/i18n/zh-CN.json`、`apps/web/src/i18n/en.json` | 补齐所有新增模块的 1:1 双语翻译键，确保 0 `TECH_WORDS`、0 缺失键 |

---

## 三、成熟开源替换调研（经 `discover.js` + npm React 19 兼容性实查）

| 能力领域 | 候选开源对比（`discover.js` 实测星标 / 维护活跃度 / React 19 兼容） | 选定与锁死精确版本 |
| :--- | :--- | :--- |
| **React 3D 渲染内核（`源018`）** | ① `pmndrs/react-three-fiber`（**34,652★**，16 天前更新，万星头部旗舰；npm `9.8.2` 明确声明 `peerDependencies: react >=19 <19.4, three >=0.156`）；② `brianzinn/react-babylonjs`（890★，205 天前更新，半年未更新且与仓内已锁 `three@0.176.0` 生态割裂）；③ `MengTo/threeui`（7,904★，组件集目录而非 React 渲染器） | **`@react-three/fiber@9.8.2`** |
| **3D 机位/灯光/高斯泼溅助手套件（`源018` + `源036` 兼容预览）** | ① `pmndrs/drei`（**10,339★**，16 天前更新，万星头部旗舰；npm `10.7.9` 明确声明 `peerDependencies: react ^19, three >=0.159, @react-three/fiber ^9.0.0`，原生内置 `OrbitControls`、`Grid`、`Environment`、`PerspectiveCamera`、`ContactShadows`、`Splat` 高斯泼溅组件、`GizmoHelper`）；② `mkkellogg/GaussianSplats3D`（3,007★，431 天前更新，超一年未更新）；③ `WilliamLiu-1997/Gaussian-Splat-Lite`（1,158★，仅限单一泼溅渲染，缺机位/环境光/网格辅助工具） | **`@react-three/drei@10.7.9`** |
| **标准断点续传前端客户端（`源056` 对接）** | ① `tus/tus-js-client`（**2,646★**，0 天前更新，tus 1.0 协议官方标准 JS/TS 客户端，零 React peer 冲突，原生支持 `POST`/`HEAD`/`PATCH`/`DELETE` 与分片断点恢复）；② `23/resumable.js`（4,724★，1,053 天前更新，超一年停更且非 tus 协议）；③ `rpldy/react-uploady`（1,256★，通用 React 上传包装层，仍需额外挂接 tus 适配器） | **`tus-js-client@4.3.1`** |

---

## 四、定稿施工清单

### 执行步骤
1. **阶段 1 — 精确锁版安装依赖**：执行 `pnpm --filter "@narralume/web" add -E @react-three/fiber@9.8.2 @react-three/drei@10.7.9 tus-js-client@4.3.1`，并核验既有 12 项必锁依赖零删减。
2. **阶段 2 — API 全量封装与类型定义**：升级 `apps/web/src/lib/types.ts` 与 `apps/web/src/lib/api.ts`，落地 tus 断点续传（含降级直传、能力探测、分片续传与取消）及 C1-A 全部 16+ 新增后端路由接口。
3. **阶段 3 — 3D 预演舞台与 `BoardPage` 接线**：新建 `apps/web/src/components/StagePreviz3D.tsx`（含机位焦段、运镜预设、色温方向布光、`.glb`/`.splat`/`.ply` 预演、关键帧抓拍入库），以 `React.lazy` + Radix `Tabs` 接入 `BoardPage.tsx`。
4. **阶段 4 — 核心上游功能界面全量挂载**：
   - 新建 `ColorAndMotionPanel.tsx`（色彩管线 + 动态花字/片头/图表）并挂载到 `GuidedPage.tsx` / `AssistedPage.tsx` / `ManualEditorPage.tsx` / `ExportModal.tsx`；
   - 升级 `Library.tsx`（Openverse 公共版权参考库检索入库 + tus 断点续传进度与取消）；
   - 升级 `WordsCut.tsx` / `Touchup.tsx`（FunClip 按台词/说话人精剪 + 直达 OpenReel 原生转写剪辑面板）；
   - 升级 `Radar.tsx`（RSSHub 订阅源采集 + last30days 整理入库）；
   - 新建 `FlowAdvancedPanel.tsx` 并挂载到 `FlowsPage.tsx`（Radix Tabs：质量门槛 / 批量并发 / 局部失效范围 / 定时与冲突策略）；
   - 同步补齐 `zh-CN.json` 与 `en.json` 双语键。
5. **阶段 5 — 全量静态与真浏览器验收**：
   - `npx tsc --noEmit` → 0 错误
   - `npx vite build --emptyOutDir false` → 成功且 `apps/web/dist/editor/index.html` 完好
   - `gates/anti_reinvent_gate.py --mode full` → `GATE PASS`
   - `scripts/verify_release.py` → `VERDICT: PASS`（`Web Static Scan` 0 违纪、`orphan_user=0`）
   - 全仓可见 `TECH_WORDS` 清零核查
   - 真浏览器打开 3D 预演舞台、工作流高级控制、色彩与动效片头面板、公共版权素材搜索并 `read_file` 逐张核验深浅双主题、零白屏、零 JS 报错。
