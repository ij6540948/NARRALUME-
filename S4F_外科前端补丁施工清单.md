# S4F 外科前端补丁施工清单

> 对应阶段：V4 Stage S4F（Surgical Frontend Patch，严格仅修改以下 4 个 `apps/web/src/` 文件并增量构建 `apps/web/dist`，不触碰任何其他业务文件，不执行 `git commit`）

---

## 1. 自检错误/自研盘点

对本次 S4F 指定的 4 个前端源码文件逐一核查，确认零自研业务模块，共定位 4 处精确待修补缺陷：

1. **`apps/web/src/lib/upstreamTypes.ts`**：`UploadAssetOptions` 接口缺少可选字段 `rightsBasis?: 'owned' | 'licensed' | 'authorized_analysis_only' | 'unverified_local'`，导致上传调用链路无法类型安全地传递素材版权依据。
2. **`apps/web/src/lib/tusUpload.ts`**：`runTusUpload` 构造 `tus.Upload` 时，`metadata` 未携带 `rights_basis`，断点续传上传分支默认缺失版权依据字段。
3. **`apps/web/src/lib/api.ts`**：`uploadAssetFile` 普通分块上传路径调用 `/api/v1/assets/uploads/${init.upload_id}/commit` 时，请求体仅传 `{ sha256, project_id: projectId }`，缺少 `rights_basis`。
4. **`apps/web/src/components/viral/OverseasDubbingPanel.tsx`**：
   - (a) 第 224 行渲染跳过分集原因 `ep.reason` 时，未将后端错误码 `missing_film_asset` 映射为中文 `'尚未生成成片'`，导致界面裸露英文错误码；
   - (b) `toOptions` 构造 `dubOptions`/`lipOptions` 下拉项标签时拼接超长 `— ${item.notes}` / `— ${item.description}`，导致 `StudioSelect` 的 `h-8` 触发器文本折成两行。

---

## 2. 修复/替换清单

| 编号 | 目标文件 | 精确修改内容 | 验收标准 |
|---|---|---|---|
| 1 | `apps/web/src/lib/upstreamTypes.ts` | 为 `UploadAssetOptions` 增加 `rightsBasis?: 'owned' | 'licensed' | 'authorized_analysis_only' | 'unverified_local';` | `tsc --noEmit` 0 错误 |
| 2 | `apps/web/src/lib/tusUpload.ts` | 在 `metadata` 对象中补充 `rights_basis: opts?.rightsBasis ?? 'owned',` | tus 元数据默认携带 `rights_basis` |
| 3 | `apps/web/src/lib/api.ts` | 在 `uploadAssetFile` 的 `/commit` 请求体补充 `rights_basis: opts?.rightsBasis ?? 'owned'`（与 `sha256, project_id: projectId` 并列） | 非 tus 提交体默认携带 `rights_basis` |
| 4 | `apps/web/src/components/viral/OverseasDubbingPanel.tsx` | (a) 将 `missing_film_asset` 映射为中文 `'尚未生成成片'`；(b) `toOptions` 仅保留精炼短名 `sanitizeVisibleText(base)`，长说明改为 `title` 提示 | 零英文错误码裸露、`h-8` 选择器单行不折行 |

---

## 3. 成熟开源替换调研

全部沿用仓库已锁定版本的高星主流开源依赖，零自研替代、零新增依赖：

| 能力域 | 候选开源比选 | 最终选定与锁版本 | 选型理由 |
|---|---|---|---|
| 断点续传协议客户端 | Uppy vs **tus-js-client** | `tus-js-client`（`tus/tus-js-client`，官方 tus v1.0 客户端，仓库已锁版本） | 官方文档 `docs/api.md` 明确 `metadata` 接收 string 键值对并经 `Upload-Metadata` 头发送，本次直接补齐 `rights_basis` 字段透传。 |
| 无障碍下拉选择器 | Headless UI vs Ark UI vs **Radix UI Select** | `@radix-ui/react-select`（`radix-ui/primitives`，~19.9k★，经 `StudioSelect` 封装，仓库已锁版本） | 保持既有 `StudioSelect` 不变，仅收敛 `SelectOption.label` 为精炼短名并将长说明挂载到容器 `title`，避免 `h-8` 触发器折行。 |
| 类型检查与前端构建 | esbuild / Rollup / **TypeScript + Vite** | 仓库已锁版本 `typescript` + `vite` | 通过 `npx tsc --noEmit` 与 `npx vite build --emptyOutDir false` 验证并保留 `dist/editor/index.html`。 |

---

## 4. 定稿施工清单

1. 修改 `G:\FilmForge\NARRALUME-\apps\web\src\lib\upstreamTypes.ts`。
2. 修改 `G:\FilmForge\NARRALUME-\apps\web\src\lib\tusUpload.ts`。
3. 修改 `G:\FilmForge\NARRALUME-\apps\web\src\lib\api.ts`。
4. 修改 `G:\FilmForge\NARRALUME-\apps\web\src\components\viral\OverseasDubbingPanel.tsx`。
5. 在 `G:\FilmForge\NARRALUME-\apps\web` 运行 `npx tsc --noEmit; npx vite build --emptyOutDir false`。
6. 验证 `Test-Path G:\FilmForge\NARRALUME-\apps\web\dist\editor\index.html` 为 `True` 并立即向主代理汇报结果。
