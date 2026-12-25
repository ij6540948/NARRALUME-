# NARRALUME · 叙光 C1-A 底座去债与核心上游后端补齐施工清单

> 分支：`build/reinforced`（基线 HEAD=`a5d4414`）｜范围：`services/**`、`config/**`、`locks/runtime-binaries.json`

## 1. 自检错误/自研盘点

对现有主控与配置全量逐文件盘点，定位以下 3 项历史架构遗留债与 5 大缺失上游主选开源能力：

1. **上传协议遗留债（非标准分片 + 缺 `tusd` 锁版）**：
   - `routers/core_v1.py` 仅有私有 `/api/v1/assets/uploads` + `/chunks/{index}` + `/commit`，缺少标准 **tus 1.0 协议**端点（`OPTIONS/POST/HEAD/PATCH/DELETE /api/v1/assets/tus`），无法直接与前端 `tus-js-client` 断点续传互通。
   - `locks/runtime-binaries.json` 未锁定 `源码锁定表.csv` 行 97 的 `tus/tusd@v2.10.4` 官方二进制与 64 位 SHA-256。
2. **`flows.py` n8n 私有内部接口债与 `A20-08/11/25/26` 缺失**：
   - `routers/flows.py` 仅通过未公开的 `/rest/login` Cookie + `/rest/workflows` 调用 n8n，未优先走官方 Public REST API (`/api/v1/workflows` & `/api/v1/executions` + `X-N8N-API-KEY`)。
   - 缺少工作流质量闸门 (`A20-08` `GET /api/v1/flows/projects/{project_id}/quality-gate`)、有界并发批处理落库与逐项重试 (`A20-11` `POST/GET /api/v1/flows/batches`)、基于 `networkx` 血缘图的不变哈希复用失效计算 (`A20-25` `POST /api/v1/flows/invalidate`)、以及带时区/冲突策略的 cron 定时排程 (`A20-26` `POST/GET/DELETE /api/v1/flows/schedules`)。
3. **`desk.py` `/api/v1/search` 全表拉内存过滤瓶颈**：
   - `routers/desk.py` 第 506-527 行先将 `ProjectModel` 和 `AssetModel` 全表拉进 Python 内存再 `for` 循环过滤，随着项目与素材规模增长会产生明显内存与延迟瓶颈，须下推至 SQLAlchemy `where` / `ilike` / `or_` / `join` / `limit` SQL 级执行。
4. **5 大核心缺失主选上游开源能力**：
   - 缺 `AcademySoftwareFoundation/OpenColorIO`（源 066）真库接入与 MLT 色彩管线透传。
   - 缺 `heygen-com/hyperframes`（源 004 / 补 22）结构化动效片头/下三分之一花字/数据图表工程生成、渲染入库与自动插轨。
   - 缺 `modelscope/FunClip`（源 043）与 `modelscope/FunASR`（源 025）锁版配置及 `/api/v1/touchup/funclip` 派发接口。
   - 缺 `WordPress/openverse`（源 071）CC 开放许可检索/入库、`DIYgod/RSSHub`（源 011）RSS/Atom XML 解析入库、`last30days-skill`（源 008 / 补 26）结构化讨论候选入库接口。
   - 缺剩余 9 项锁版主选节点/工具在 `config/custom_nodes_lock.json` 与 `config/tools.json` 中的全量提交号登记。

---

## 2. 修复/替换清单

| 编号 | 类别 | 问题位置 | 修复/替换方案 | 共享契约 / 验收点 |
|---|---|---|---|---|
| D1 | 底座去债 | `locks/runtime-binaries.json` + `routers/tus_upload.py` + `adapters/asset_vault.py` | 锁版 `tus/tusd@v2.10.4` Win/Linux 官方 SHA-256；实现标准 tus 1.0 (`OPTIONS/POST/HEAD/PATCH/DELETE /api/v1/assets/tus`)，流式校验 `Upload-Offset` 与 SHA-256 并原子写入 `AssetVault` + `AssetModel`；保留 `/api/v1/assets/uploads` 向后兼容 | `X-Asset-Id`、`Tus-Resumable: 1.0.0`、`409` 乱序拦截、`_audit_locks` 通过 |
| D2 | 底座去债 | `routers/flows.py` + `config.py` + `models.py` + `alembic/versions/0006_flow_batches_schedules.py` | 支持 `NARRALUME_N8N_API_KEY`（及 preferences）走官方 `X-N8N-API-KEY` + `/api/v1/*`，无 Key 时回退本地 Cookie；补齐 `quality-gate`、`batches`（`FlowBatchModel`）、`invalidate`（`networkx`）、`schedules`（`FlowScheduleModel` + `croniter`） | A20-08/11/25/26 全部 4 组接口落库实测通过 |
| D3 | 底座去债 | `routers/desk.py` | 将 `/api/v1/search` 的 `ProjectModel`、`ShotModel`、`AssetModel` 全部改造为 SQLAlchemy `where` / `ilike` / `or_` / `join` / `limit` 查询，兼容 PostgreSQL 与 SQLite 中英文标签 | 消除全表拉内存 `for` 循环，SQL 下推过滤通过单测 |
| U1 | 上游补齐 | `pyproject.toml` + `adapters/color_ocio.py` + `adapters/mlt_project.py` + `production.py` + `routers/color_motion.py` | 精确锁版安装 `opencolorio==2.6.0`（官方 PyPI `cp312-win_amd64` wheel）；通过 `PyOpenColorIO` 构建/校验 `Rec.709`/`ACEScg`/`sRGB`/`Rec.2020` 配置，提供 `GET/PUT /api/v1/projects/{project_id}/color-pipeline` 并真实透传到 MLT 导出 | 真实 OCIO 2.6.0 校验 + MLT `<profile colorspace>`/`avfilter.colorspace`/`avfilter.lut3d` 透传 |
| U2 | 上游补齐 | `config/tools.json` + `config/device_pools.json` + `adapters/hyperframes_bridge.py` + `routers/color_motion.py` | 登记锁版 `motion.hyperframes`；生成标准 Hyperframes HTML/CSS/JSON 工程包，优先调用 `hyperframes` CLI，本机无 CLI 时通过 Pillow + Shotcut FFmpeg 渲染真实 H.264 MP4/PNG 入库并支持 `insert_at_frame` 自动插轨 | `POST /api/v1/projects/{project_id}/motion-graphics` 真实产出可解码 MP4 与工程目录 |
| U3 | 上游补齐 | `config/tools.json` + `config/device_pools.json` + `routers/touchup.py` | 补齐锁版 `asr.funasr` 与 `media.funclip`；新增 `POST /api/v1/touchup/funclip` 支持 `text`/`speaker` 模式与 `use_funasr` 开关 | 真实派发 `media.funclip` 任务并返回 `{job, engine: "funclip"}` |
| U4 | 上游补齐 | `config/viral.json` + `routers/stock.py` + `routers/v3_viral_factory.py` | 新增 `GET /api/v1/stock/openverse/search`、`POST /api/v1/stock/openverse/import`（离线拦截 + CC 署名完整入库）；新增 `POST /api/v3/trends/rsshub`（XML 解析入库 + 离线 503）与 `POST /api/v3/trends/last30days/ingest` | 离线 503 阻断、CC 署名入库、RSS/Atom 解析与 last30days 候选入库实测通过 |
| U5 | 全量锁版 | `config/custom_nodes_lock.json` + `config/tools.json` | 按 `spec/规范/源码锁定表.csv` 精确 40 位提交号登记 9 项剩余主选节点与工具，代码零硬编码模型/节点名 | 全部 9 项提交号与 `源码锁定表.csv` 100% 对齐 |

---

## 3. 成熟开源替换调研（经 `discover.js` + PyPI/GitHub 实测比选）

1. **断点续传协议与服务端**：
   - 候选 A：`tus/tusd`（3,942★，活跃 0 天前，MIT，官方 Go 参考实现，v2.10.4 提供官方 Win/Linux 二进制与 `.sha256`）— **选定锁版**。
   - 候选 B：`tusdotnet/tusdotnet`（773★，活跃，.NET 生态）— 淘汰（需 .NET 运行时，不如单二进制 Go 版轻量）。
2. **影视色彩空间管理**：
   - 候选 A：`AcademySoftwareFoundation/OpenColorIO`（2,175★，活跃 2 天前，BSD-3，`opencolorio==2.6.0` 提供官方 PyPI `cp312-win_amd64` wheel 且内置 ACES 2.1 / OCIO v2.6 配置）— **选定锁版**。
   - 候选 B：`colour-science/colour`（2,727★，活跃 3 天前，BSD-3）— 淘汰（面向科研色度计算，非 VFX/NLE 工业 OCIO 配置标准）。
3. **Cron 表达式解析与排程时间计算**：
   - 候选 A：`pallets-eco/croniter`（571★，活跃 4 天前，MIT，`croniter==8.0.1` 纯 Python 标准 5 段 cron 校验与迭代）— **选定锁版**。
   - 候选 B：`agronholm/apscheduler`（7,799★，活跃 0 天前，MIT）— 淘汰（内置进程内调度器与本系统 Temporal/n8n 耐久调度重叠，只需轻量 cron 校验器）。
4. **动效花字 / 片头 / 数据图表**：
   - 候选 A：`heygen-com/hyperframes`（113,617★，活跃 0 天前，Apache-2.0，commit `018e93a9156955fb7d081748b811a2be6ee30016`，`源码锁定表.csv` 补 22 首选）— **选定锁版**。
   - 候选 B：`nexu-io/html-video`（5,066★）/ `remotion-dev/remotion`（80,984★，补 22 备选）— 备选不替换首选。
5. **按字/按说话人智能剪辑与中文 ASR**：
   - 候选 A：`modelscope/FunClip`（6,734★，活跃 4 天前，MIT，`8079970de3b951fab0219e6eaf9666aa1418c83a`）+ `modelscope/FunASR`（21,370★，MIT，`6f7d83a843b409f09bc08f3cbe2ea4992e82dc07`）— **选定锁版**。
   - 候选 B：`0xsline/OpenChatCut`（3,737★，补 18 备选）— 备选不替换首选。
6. **开放许可素材与热点信号**：
   - `WordPress/openverse`（1,379★，活跃 2 天前，MIT，官方 `https://api.openverse.org/v1/`）、`DIYgod/RSSHub`（47,760★，AGPL-3.0）、`mvanhorn/last30days-skill`（86,815★，MIT）— 全部为 `源码锁定表.csv` 既定主选。

---

## 4. 定稿施工清单

### 阶段 1：锁版配置与数据库迁移
- [x] `services/controller/pyproject.toml` 锁版 `opencolorio==2.6.0` 与 `croniter==8.0.1` 并装入 `.venv`
- [x] `locks/runtime-binaries.json` 锁版 `tusd@2.10.4`（Win/Linux 官方 SHA-256）
- [x] `config/viral.json`、`config/custom_nodes_lock.json`、`config/tools.json`、`config/device_pools.json` 全量锁版登记
- [x] `config.py` 新增 `n8n_api_key`；`models.py` 新增 `FlowBatchModel` 与 `FlowScheduleModel`；新增 `alembic/versions/0006_flow_batches_schedules.py`

### 阶段 2：适配层编写（严格 ≤ 280 有效代码行/文件）
- [x] `services/controller/adapters/asset_vault.py` 新增 `commit_file()` 原子提交方法
- [x] `services/controller/adapters/color_ocio.py`（≤ 250 行）：`PyOpenColorIO` 工作空间配置、验证与 FFmpeg/MLT 滤镜生成
- [x] `services/controller/adapters/mlt_project.py`（≤ 280 行）+ `production.py`：MLT 导出透传色彩空间与 LUT3D 参数
- [x] `services/controller/adapters/hyperframes_bridge.py`（≤ 250 行）：Hyperframes HTML/CSS 工程包生成 + CLI / Pillow+FFmpeg 真实 MP4/PNG 渲染

### 阶段 3：路由实现与挂载
- [x] `routers/tus_upload.py`：tus 1.0 全套端点（`OPTIONS/POST/HEAD/PATCH/DELETE`）
- [x] `routers/flows.py` + `flow_ops.py`：官方 n8n `/api/v1/*` + `X-N8N-API-KEY`（无 Key 回退 Cookie）+ `quality-gate`、`batches`、`invalidate`、`schedules`
- [x] `routers/desk.py`：`/api/v1/search` SQLAlchemy SQL 级查询改造
- [x] `routers/color_motion.py`：`GET/PUT /api/v1/projects/{project_id}/color-pipeline` + `POST /api/v1/projects/{project_id}/motion-graphics`
- [x] `routers/touchup.py`：`POST /api/v1/touchup/funclip`
- [x] `routers/stock.py`：`GET /api/v1/stock/openverse/search` + `POST /api/v1/stock/openverse/import`
- [x] `routers/v3_viral_factory.py` + `adapters/viral_breakdown.py`：`POST /api/v3/trends/rsshub` + `POST /api/v3/trends/last30days/ingest`
- [x] `main.py` 注册 `tus_upload`、`color_motion`、`stock` 路由

### 阶段 4：实证测试与 5 项强制门禁全跑
- [x] 编写 `services/controller/tests/test_c1a_closure.py`（常量全读 `config/tests.json`，零硬编码）
- [x] 全量通过 `anti_reinvent_gate.py --mode full`、`ruff`、`ast-grep`、controller pytest 与 worker pytest
