# Wave 2 素材生产与设置运维施工清单（W2-C2）

## 一、自检错误/自研盘点

对本次负责的 9 个页面/组件及其既有代码进行了全面盘点，识别出以下缺口与问题：
1. **制作现场（`FloorPage.tsx`）**：缺少单任务“暂停 / 继续”控制按钮，未读取或展示节点限流/降频原因（`throttle_reason`）与任务等待原因（`wait_reason`），未支持运行详情展开，也未接入 `useTranslation()`。
2. **设置与算力运维（`SettingsComputePage.tsx`）**：
   - 缺少外观与语言切换（`中文` / `English`）、自定义快捷键弹窗（`ShortcutsDialog`）入口与“恢复默认布局”（`triggerResetLayout`）。
   - 新项目默认设置缺少默认帧率 `fps` 选择与 `<PlainHint />` 平常话解释。
   - 缺少后端真实能力状态面板（`getCapabilities()` + 在线节点实况），无法明确告知能力就绪或离线原因。
   - 缺少 Wave 1 已就绪的运维耐久与存储管理面板（服务健康、版本与迁移状态、分级存储配额、垃圾回收试运行/执行/恢复、缓存一键回收、诊断与修复、版本快照与回滚、插件校验与登记）。
   - 缺少集群资源池、策略预览与应用、节点网络测速、节点模型目录迁移、单订阅连接管理与人工交接入口。
   - 缺少模型缓存配额概览与手动/试运行 LRU 淘汰入口。
3. **画风与人物模型（`LoraKit.tsx`、`CastStudio.tsx`）**：仅支持导入与调参，缺少人物专属模型训练入口（底模族、步数/维度/显存门槛、强制肖像与权利授权确认、训练任务状态与检查点追踪、取消/清理），以及 `LoraKit.tsx` 内独立的历史版本与一键回滚入口。
4. **盲测与模型货架（`Blind.tsx`、`ModelShelf.tsx`）**：
   - `Blind.tsx` 尚未呈现动态官方库工作流候选标识、显式指定覆盖提示以及投票揭晓后的画面评测分数（`vbench`），且停用模型需自动过滤。
   - `ModelShelf.tsx` 缺少环节已显式指定引擎/模型时的“不静默替换、不兼容直接提示”说明，以及动态来源/校验/评测状态标签。
5. **素材墙（`Library.tsx`）**：
   - 卡片尚未绑定 `@atlaskit/pragmatic-drag-and-drop` 拖拽源，也缺少“拖到这里预览”落区。
   - 视频悬停预览直接播放原片 `/content`，未优先使用 `proxy_url` / `proxy_ids[0]`（大分辨率原片易卡顿）。
   - 未渲染 `stale` 过期微标与“标为已处理”确认按钮。
   - 筛选空态缺少显式的“清空筛选条件”和“上传新素材”双按钮。
   - 工具条缺少“导入外部产出”入口（`importProviderOutput`）。
6. **生产进度与逐镜检查（`Production.tsx`、`BatchShots.tsx`）**：
   - `Production.tsx` 并排对比弹窗缺少每个版本下方的“选定此版并锁定”与“进入同一时间线”直链（`/projects/${project_id}/manual`）。
   - 效果数据回流（F09）未拉取并展示 `listFeedback` 历史观测、对照样本门禁结论，表单未区分观测时间窗（24h/72h/7d）与数据权限来源（自有授权 vs 公开可见）。
   - `BatchShots.tsx` 缺少候选/多版本展开对比（复用既有 `Compare.tsx`）及“在时间线打开此镜头”直链（`/projects/${shot.project_id}/manual?shot=${shot.shot_id}`）。
7. **同款工作室（`MakeStudio.tsx`）**：核心参数缺少 `<PlainHint />` 平常话说明与推荐标识，未接入 `useTranslation()`。
8. **严禁技术黑话门禁**：`tests/e2e/commercial_ui_gate.spec.ts` 会对核心页面可见文本扫描 `CFG`、`Sampler`、`Denoise`、`LoRA`、`ComfyUI`、`JSON`、`localhost`、`sageattn`、`NVFP4`、`GGUF`、`undefined`、`NaN`、`[object`，所有新增与修改文案必须全部采用平常话并杜绝上述词出现。

## 二、修复/替换清单

严格限定在 W2-C2 文件边界内，全部对接 W2-A / W2-B 已完成的真实后端接口与前端基础设施，不做自研壳、不写死模型名、不吞错：

| 序号 | 文件路径 | 操作 | 核心改造内容 |
| --- | --- | --- | --- |
| 1 | `apps/web/src/pages/FloorPage.tsx` | 修改 | 接入单任务暂停/继续（`pauseJob`/`resumeJob`）、节点 `throttle_reason` 与任务 `wait_reason` 真实展示、运行详情展开、`useTranslation()` |
| 2 | `apps/web/src/pages/SettingsComputePage.tsx` | 修改 | 外观与语言切换（`中文`/`English`）、快捷键弹窗入口、恢复默认布局、默认 `fps` + `<PlainHint />`、真实能力状态页签，挂载 3 个拆分后的设置子面板 |
| 3 | `apps/web/src/components/settings/OpsStoragePanel.tsx` | 新增（<=250 行） | 5 项服务健康、版本与迁移状态、分级存储路径与配额、GC 试运行/执行/恢复、缓存回收、自检诊断与安全修复、版本快照与回滚、插件校验与登记 |
| 4 | `apps/web/src/components/settings/ClusterProvidersPanel.tsx` | 新增（<=250 行） | 集群资源池、策略预览与应用、节点网络测速、节点模型目录切换、单订阅连接/切换/断开、认知任务创建与人工交接导出/回传 |
| 5 | `apps/web/src/components/settings/ModelCachePanel.tsx` | 新增（<=250 行） | 模型缓存占用概览（各节点已用/剩余/命中率/淘汰历史）、配额更新表单、手动与试运行 LRU 淘汰 |
| 6 | `apps/web/src/components/LoraKit.tsx` | 修改 | 新增可复用人物专属模型训练弹窗（底模族、超参、显存提示、强制授权勾选与依据、检查点与取消/清理），在 `LoraTune` 中增加历史版本与一键回滚（`restoreKitItem`） |
| 7 | `apps/web/src/pages/media/CastStudio.tsx` | 修改 | 角色造型工坊接入人物专属模型训练弹窗入口，预选角色已有造型图并展示训练状态 |
| 8 | `apps/web/src/components/Blind.tsx` | 修改 | 动态候选（含官方库工作流 `workflow:*`，过滤停用模型）、显式覆盖说明、投票揭晓后展示评测分数 |
| 9 | `apps/web/src/components/ModelShelf.tsx` | 修改 | 展示环节显式指定不静默替换提示，补充动态来源、校验与评测状态标签 |
| 10 | `apps/web/src/pages/media/Library.tsx` | 修改 | `@atlaskit/pragmatic-drag-and-drop` 拖拽源 + 顶部预览落区、代理优先悬停预览、`stale` 过期微标与确认、空态清空筛选与上传双按钮、工具条“导入外部产出” |
| 11 | `apps/web/src/pages/media/Production.tsx` | 修改 | 对比弹窗增加“选定此版并锁定”与“进入同一时间线”直链；效果数据回流接入 `listFeedback` + `postFeedback`（含时间窗、权限来源与样本对照状态） |
| 12 | `apps/web/src/pages/media/BatchShots.tsx` | 修改 | 支持展开用既有 `Compare.tsx` 并排/滑杆对比同镜多候选/多版本、保留锁镜并增加“在时间线打开此镜头”直链 |
| 13 | `apps/web/src/pages/media/MakeStudio.tsx` | 修改 | 主要选项补充 `<PlainHint />` 与推荐微标，核心文案接入 `useTranslation()` |

## 三、成熟开源替换调研

全部前端交互、状态管理、图表、拖拽、弹窗与国际化能力均直接复用仓库 `apps/web/package.json` 已锁定安装的头部成熟开源依赖，零自研底层能力：
1. **拖拽能力**：`@atlaskit/pragmatic-drag-and-drop` (`^1.7.7`) — Atlassian 官方生产级拖拽内核，用于 `Library.tsx` 卡片拖拽与“拖到这里预览”落区，并辅以浏览器原生 `dataTransfer` 兼容外部落区。
2. **数据请求与缓存**：`@tanstack/react-query` (`^5.76.0`) + `@tanstack/react-virtual` (`^3.15.4`) — 负责增量拉取、轮询与虚拟化渲染，杜绝 N+1 请求。
3. **无障碍弹窗/控件/提示**：`@radix-ui/react-dialog` (`^1.1.14`)、`@radix-ui/react-popover` (`^1.1.14`)、`@radix-ui/react-select` (`^2.2.5`)、`@radix-ui/react-switch` (`^1.2.5`)、`@radix-ui/react-tooltip` (`^1.1.14`，经既有 `PlainHint.tsx` 封装)。
4. **对比与图表**：`@img-comparison-slider/react` (`^8.0.2`，经既有 `Compare.tsx` 封装)、`recharts` (`^3.11.3`)。
5. **国际化与快捷键**：`react-i18next` (`18.0.4`) + `i18next` (`27.2.16`)、`react-hotkeys-hook` (`5.4.0`，经既有 `ShortcutsDialog.tsx` 封装)、`sonner` (`^2.0.8`)。
6. **多轨时间线**：严格通过路由直链 `/projects/${projectId}/manual` 进入既有 OpenReel 统一时间线，零自研剪辑器。

## 四、定稿施工清单

按模块依赖顺序分批落地，全部完成后执行 `npx tsc --noEmit`、行数检查、黑话词扫描与空 `catch` 扫描：
- [x] 第 1 批：新建 `OpsStoragePanel.tsx`、`ClusterProvidersPanel.tsx`、`ModelCachePanel.tsx`（严格各 <= 250 行），随后改造 `SettingsComputePage.tsx`。
- [x] 第 2 批：改造 `FloorPage.tsx`、`Blind.tsx`、`ModelShelf.tsx`。
- [x] 第 3 批：改造 `LoraKit.tsx`、`CastStudio.tsx`、`Library.tsx`。
- [x] 第 4 批：改造 `Production.tsx`、`BatchShots.tsx`、`MakeStudio.tsx`。
- [x] 最终验证：在 `G:\FilmForge\NARRALUME-\apps\web` 执行 `npx tsc --noEmit` 达到 0 错误；校验 3 个新建设置子组件行数均 <= 250 行；校验无可见 `TECH_WORDS`、无硬编码模型名、无空 `catch`；整理并汇报新增 i18n 键清单。
