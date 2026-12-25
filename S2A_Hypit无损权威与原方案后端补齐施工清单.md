# NARRALUME · 叙光 V4 Stage S2A：Hypit 无损权威与原方案后端补齐施工清单

> 分支：`build/reinforced`（基线 HEAD=`45ca04a`）
> 文件边界：仅改动 `services/controller/`、`services/worker/`、`config/` 与本施工清单；不触碰 `apps/web/`、`.claude/`、`.codex/`、`.serena/`、`spec/` 原件、`vendor/` 及端口 8765；不执行 `git commit` / `git push`。
> 工程硬红线：零自研（100% 复用已锁定高星开源组件，适配器 ≤ 280 行、新建 Python 文件 ≤ 250 行）、许可证仅事实登记不作筛选条件、零硬编码路径/机器名/盘符/内网 IP、零 `ruff F,E9,S110` 告警。

---

## 1. 自检错误/自研盘点

对主控后端（`services/controller/`）、算力节点（`services/worker/`）与配置（`config/`）逐项盘点后，确认以下 5 项缺口与隐性问题：

1. **Hypit 非破坏性编辑权威、只读物化与真 CoW OpenReel 派生缺失**：
   - `variants.py` 仅负责生成 `.svml`/`.svrun` 并触发 `variant.build`，未在 `ProjectModel.settings["hypit"]` 登记权威编辑模型（`hypit_program` / `openreel_timeline` / `native_timeline`），也缺少读取 `.svml` 原生特效（`@hypit/html-video`、`@hypit/caption-fine`、`@hypit/spatial`）、只读物化预览轨、回执关联（`operations[].receipt.id` → `JobModel.id` / `AssetModel.id`）以及独立 OpenReel 派生接口。
   - 若直接修改共用镜头或将 Hypit 项目覆盖转为时间线项目，会破坏原始 `.svml` 程序或污染同批其他已确认变体共用的底层资产；缺少真正的文件字节 + SHA-256 + `AssetModel` + `AssetDependencyModel` Copy-on-Write 隔离派生。
   - `variants.launch()` 仅支持单条/批量变体，未接收可选 `series_id` 与 `episode_number`，无法按需作为剧集分集子任务调用。
2. **原片 vs 生成片对照及逐镜元素保留/替换/锁定接口缺失**：
   - 缺少统一 `GET /api/v1/projects/{project_id}/reference-compare` 视图，未将 `rights.py` 细粒度权限（`play` / `remake` / `pixel_reuse` 且未撤权）绑定至 `can_display_original_pixels` 像素可见性守卫。
   - 缺少 `PATCH /api/v1/projects/{project_id}/shots/{shot_id}/element-action` 逐镜 `keep` / `swap` / `lock` 持久化及锁定态 `409 shot_locked` 防误改保护。
3. **`X01-03` 缺少交片截止期（deadline）优先级调度与输入素材预取计划**：
   - `scheduling.py` 的 `urgency()` 与 `next_queue()` 未感知 `job.budget["deadline_at"]` / `project.settings["deadline_at"]`，临近或逾期任务无法获得确定性提权。
   - `storage_gc.py` 未实现 `plan_input_prefetch(db, worker, limit=2)`，worker 心跳与租约响应未下发 `prefetch_asset_ids`（受 `config/storage.json` 的 `prefetch.concurrency` 与 `max_mbps` 约束），且 `core_v1.py` `get_asset_content` 尚未向已配对 worker 放行其预取清单内的待跑任务素材。
4. **`A18-07..09` AMD Windows 温控功耗遥测回退链不完整且节点遥测未完整暴露**：
   - `services/worker/adapters/gpu_discovery.py` 在检测到 AMD 显卡时仅探测 LibreHardwareMonitor HTTP JSON，未串联 `rocm-smi --json` 与 Windows CIM/WMI（`Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine` / `MSAcpi_ThermalZoneTemperature`）回退，也未对无传感器情况显式返回 `heat: None` / `watts: None` 诚实空值；`core_v1.py` 的心跳与 `/api/v1/cluster` 需同步刷新滞回温控状态并透出实时遥测指标。
5. **`审06` 配好 AI 客户端后部分路径仍可能不必要地停在人工交接**：
   - `production.py` 缺少统一的 `director_ready()` 就绪探测；`casting.py:86` 调用 `d._ask()` 未传 `role=ask`，绕过了多 AI 授权池岗位路由；`routers/v3_cluster_cognition.py` 的 `create_cognition_task` 与 `route_cognition_session` 在已安装且项目允许出境的官方 AI CLI 场景下若未另建 `ProviderConnectionModel` 行会一律卡在 `WAITING_MANUAL` / `manual_handoff`，且缺少显式 `manual_handoff` 开关区分“用户主动选人工交接”与“AI 未配置”。
6. **Phase 2 独立总督查审计补齐（7 项精准收口）**：
   - **P0-A**：`hypit_authority.py` `materialize_hypit_preview()` 缺少入口权威硬拦截，若对 `openreel_timeline` 或 `native_timeline` 项目误调只读物化可能覆盖其 `timeline_data` 并打上 `read_only=True`。
   - **P0-B**：`hypit_authority.py` `AUTHORITY_ALIAS` 将非派生普通 OpenReel 项目错误映射为 `"derived_openreel"`，应仅在 `derived_from_project_id` 非空时返回 `"derived_openreel"`，否则返回 `"openreel"`。
   - **P0-C**：`routers/hypit_ops.py` `GET /reference-compare` 未校验 `bool(ref.source_asset_id)` / 底层 `AssetModel` 存在性与 `rights_revoked` 标记，也未通过 `rights._linked_references(db, src_asset)` 检查同源兄弟参考撤权。
   - **P0-D.2**：`SeriesProductionWorkflow` 进入 `WAITING_GATE:pilot` / `PAUSED_BY_OPERATOR` / `WAITING_SUPPLY_*` 时仅停留在工作流内存字段，未落盘至 `series.story_bible["production_run"]`，导致 `GET /api/v1/series/{series_id}/production-status` 未立即触发 `SeriesLiveMonitor` 人工接管横幅。
   - **P1-1**：`X01-03` 预取两端未完全闭环：主控未持久化 `prefetch_allowlist`（当 lease 传 `exclude_asset_ids` 时第 3 个预取素材在 `get_asset_content` 仍会 403），且算力机 `worker_entry.py` 尚未消费 `prefetch_asset_ids` 做后台非阻塞预热。
   - **P1-2**：`production.director_ready()` 未接收 `asset_ids` 并透传至 `egress_allowed()`，且 `egress_allowed()` 对 `mode == "text_only"` 附带媒体 `asset_ids` 未显式拦截，导致 `v3_cluster_cognition.py` 存在媒体出境旁路风险。
   - **P1-3**：`services/worker/adapters/gpu_discovery.py` Windows WMI AMD 回退未将 `GPUEngine` 过滤到 `engtype_3D`（多引擎求和超 100% 导致丢弃 `gpu` 指标），且将主板/CPU `MSAcpi_ThermalZoneTemperature` 误标为 GPU 核心温度 `heat`。

---

## 2. 修复/替换清单

| 模块 | 改动/新增文件 | 实现方案 | 行数与验收门禁 |
|---|---|---|---|
| 模块 1（Hypit 权威 + 物化 + CoW + 对照） | `services/controller/src/narralume_controller/hypit_authority.py`（新）<br>`services/controller/src/narralume_controller/routers/hypit_ops.py`（新）<br>`services/controller/src/narralume_controller/main.py`<br>`services/controller/src/narralume_controller/variants.py` | 实装 `hypit-authority`、`hypit/materialize`（调用原生 `variants._hypit("inspect", ..., "--json")` 并兼容解析 `.hypit/runtimes/local` 回执，不降级 `editing_authority`、不触碰锁定镜）、`hypit/fork-openreel`（真 `vault.store_bytes` + SHA-256 + 独立 `AssetModel` + `AssetDependencyModel` CoW 派生并保留不可转原生特效渲染引用）、`hypit/svml`、`reference-compare`（联动 `rights.py` 撤权/范围校验隐藏无权原片像素）与 `shots/{shot_id}/element-action`（`keep`/`swap`/`lock` + 409 `shot_locked`）；`variants.launch()` 扩展可选 `series_id` / `episode_number` 并登记 `settings["hypit"]` | `hypit_authority.py` ≤ 240 行；`hypit_ops.py` ≤ 220 行；全部 6 条接口契约与 CoW 隔离实测通过 |
| 模块 2A（`X01-03` 截止期调度 + 预取） | `services/controller/src/narralume_controller/scheduling.py`<br>`services/controller/src/narralume_controller/storage_gc.py`<br>`services/controller/src/narralume_controller/routers/core_v1.py` | `scheduling.py` 新增 `job_deadline()`、`deadline_urgency_boost()`、`sort_jobs_by_priority()` 并在 `urgency()` / `next_queue()` 中按 deadline 确定性提权且不突破设备资格、`budget_cap` 与零静默降质红线；`storage_gc.py` 新增 `plan_input_prefetch(db, worker, limit=2)` 读取 `config/storage.json` `prefetch.concurrency` / `max_mbps`；`core_v1.py` 在 worker heartbeat/lease 返回 `prefetch_asset_ids` 并在 `get_asset_content` 向配对 worker 放行合法预取素材 | 临近/逾期任务优先排单、不违规绕过预算与资格门禁；heartbeat/lease 返回兼容队列待取素材 ID 列表 |
| 模块 2B（`A18-07..09` AMD 遥测 + 过热滞回） | `services/worker/adapters/gpu_discovery.py`<br>`services/controller/src/narralume_controller/routers/core_v1.py` | 在 `gpu_discovery.py` 保留 `query_amd_lhm_telemetry` 向后兼容基础上，新增多源 `query_amd_telemetry()` 回退链（`rocm-smi --json` → LibreHardwareMonitor → Windows CIM/WMI `GPUEngine` / `MSAcpi_ThermalZoneTemperature` → 诚实返回 `heat: None, watts: None` 绝不造假）；`core_v1.py` 心跳即时刷新 `throttle_reason` 并在 `/api/v1/cluster` 透出节点 `metrics` | `gpu_discovery.py` ≤ 280 非空行；过热停派 + 滞回降温恢复派发 + AMD 诚实空值单测全过 |
| 模块 2C（`审06` 配好 AI 不卡人工交接） | `services/controller/src/narralume_controller/production.py`<br>`services/controller/src/narralume_controller/casting.py`<br>`services/controller/src/narralume_controller/routers/v3_cluster_cognition.py`<br>`services/controller/src/narralume_controller/routers/core_v1.py` | `production.py` 新增 `director_ready()` 统一探测已安装且未冷却、已获出境许可的官方 CLI；`judged_by_ai()` 复用之；`casting.py` 传 `role=ask` 对齐多 AI 授权池；`v3_cluster_cognition.py` 在已装官方 CLI 且项目允许出境时直通 `official_cli` / `READY_FOR_CLI`，仅在未配置 AI、缺出境授权或显式 `manual_handoff=True` 时进人工交接 | 配好 AI 自动直通不卡人工交接；未配置 AI 或显式手动交接时正确进入 `WAITING_MANUAL`；既有 R2A/86 契约零回归 |
| 模块 3（真实验证与测试） | `services/controller/tests/test_s2_hypit_authority_and_ops.py`（新）<br>`services/worker/tests/test_ops_worker.py` | 全量实测：Hypit 权威周期 + 只读物化 + 真字节 CoW 隔离派生 + 原 `.svml` 完整可读、参考对比与撤权遮像素 + `element-action` 409 锁保护、`X01-03` deadline 排序与 prefetch、`A18-07..09` 滞回温控与 AMD 多源/空值遥测、`审06` 自动直通与未配交接 | `pytest`（controller S2 + S1 + worker 全套）全绿，`ruff check --select F,E9,S110` 0 告警 |
| Phase 2 审计收口（7 项） | `hypit_authority.py`<br>`routers/hypit_ops.py`<br>`series_activities.py`<br>`adapters/series_workflows.py`<br>`adapters/orchestrator_bridge.py`<br>`routers/series_ops.py`<br>`routers/core_v1.py`<br>`production.py`<br>`routers/v3_cluster_cognition.py`<br>`services/worker/src/narralume_worker/worker_entry.py`<br>`services/worker/adapters/gpu_discovery.py` | **P0-A**：`materialize_hypit_preview` 非 `hypit_program` 严拒 409 `not_hypit_authority`；**P0-B**：`authority_alias` 区分普通 `"openreel"` 与派生 `"derived_openreel"`；**P0-C**：`reference-compare` 强制校验 `source_asset_id` 存在、`AssetModel.source.rights_revoked` 及 `rights._linked_references` 兄弟撤权；**P0-D.2**：新增 `update_series_waiting_state` 并在 `SeriesProductionWorkflow` / `orchestrator_bridge.py` / `series_ops.py` 贯通 `WAITING_GATE:pilot` 实时接管；**P1-1**：主控持久化 `prefetch_allowlist` + `core_v1.py` 放行 + `worker_entry.py` `ThreadPoolExecutor` 复用 `diskcache` 非阻塞预取；**P1-2**：`director_ready` 透传 `asset_ids` 且 `egress_allowed` 严拦 `text_only` 媒体出境；**P1-3**：Windows WMI 过滤 `engtype_3D` 钳位 `0..100` 且 ACPI 温度改记 `acpi_temp_c` 保持 `heat=None` | 全部适配器 ≤ 280 非空行；新增 7 项真实断言测试；全量 controller + worker pytest 全绿；`ruff` 0 告警；`anti_reinvent_gate --mode full` `GATE PASS` |

---

## 3. 成熟开源替换调研

> 所有核心能力 100% 复用仓内已锁版或操作系统/硬件厂商成熟开源与标准接口，零自研引擎、零新增低星依赖、零改 `vendor/`。

| 能力领域 | 选定开源/标准方案与锁版 | 备选对比与评审结论 | 许可证（仅事实登记） |
|---|---|---|---|
| 批量变体程序化编排与检查 | **`@hypit/hypit@0.3.8`**（锁版于 `apps/hypit/package.json`，原生 `hypit check` / `plan` / `build` / `inspect --json`）+ `@narralume/hypit-provider` | 对比自写 SVML 解析器或重写渲染管线：直接调用原生 `hypit inspect --json` 并按官方 `BuildResultManifest`（`hypit.build-result@1`）协议读取 `.hypit/runtimes/local` 回执，零自研编译/执行器。**选定复用。** | 按包内 `LICENSE` 登记 |
| 资产不可变内容寻址与 Copy-on-Write | 仓内既有 **`AssetVault`**（SHA-256 + `diskcache` LRU + `rclone`）+ **`NetworkX`** 血缘图（`lineage.py`）+ **`SQLAlchemy`** | 对比自造文件管理或直接覆盖原资产：复用 `vault.store_bytes` 与 `lineage.record_edges` 创建独立派生 `AssetModel` + CoW 元数据，保证修改派生镜头不污染源 SVML 与共享变体。**选定复用。** | MIT / Apache-2.0 / BSD-3-Clause |
| 节点健康与 AMD Windows 遥测 | **`pynvml`**（NVIDIA）+ **`psutil`**（CPU/RAM/磁盘/IO）+ **`rocm-smi`**（AMD ROCm 官方工具）+ **`LibreHardwareMonitor`**（高星开源硬件监控 HTTP JSON）+ **Windows CIM/WMI 标准性能计数器** | 对比私有闭源 SDK 或编造假温度数值：按 `rocm-smi` → LibreHardwareMonitor → Windows CIM/WMI 逐级真实采集，无传感器时诚实返回 `None`。**选定复用。** | BSD-3-Clause / MPL-2.0 / OS 标准接口 |
| 作业优先级与耐久队列 | **`Temporal`**（`temporalio` Priority/Fairness）+ 仓内 `scheduling.py` / `storage_gc.py` | 在既有 `scheduling.py` 准入与防饥饿模型上叠加 ISO-8601 deadline 确定性提权与 `storage.json` 预取规划，零新引入队列框架。**选定复用。** | MIT |
| AI 官方客户端路由与配额保护 | 仓内 **`adapters/ai_client.py`**（`psutil` + `jmespath` + 信号量/局部冷却）+ **`tenacity`** | 统一复用 `resolve_provider_slot` 与官方 CLI（`claude` / `gemini` / `codex`），杜绝绕过授权池或无故退回人工交接。**选定复用。** | MIT / Apache-2.0 |
| Worker 后台输入预取与内容寻址缓存 | 标准库 **`concurrent.futures.ThreadPoolExecutor`** + 仓内 **`diskcache`**（LRU）+ **`httpx`** | 直接复用 `worker_entry.py` 既有 `blobs/` 内容寻址与 `diskcache.Cache` 索引，不做自研下载器或重复缓存层。**选定复用。** | Apache-2.0 / BSD-3-Clause |
| 剧集门控实时状态同步 | 仓内 **`temporalio`** Activity（`update_series_waiting_state`）+ **`SQLAlchemy`** | 复用既有 Temporal `SeriesProductionWorkflow` 与 `series.story_bible["production_run"]`，不另建外部状态机。**选定复用。** | MIT |

---

## 4. 定稿施工清单

- [x] **步骤 1（模块 1）**：扩展 `variants.py` 支持可选 `series_id` / `episode_number` 并落盘 `settings["hypit"]`
- [x] **步骤 2（模块 1）**：新建 `hypit_authority.py`（238 行）与 `routers/hypit_ops.py`（180 行）并在 `main.py` 挂载（覆盖 `hypit-authority`、`hypit/materialize`、`hypit/fork-openreel`、`hypit/svml`、`reference-compare`、`shots/{shot_id}/element-action`，100% 对齐 S2B 前端契约字段）
- [x] **步骤 3（模块 2A / `X01-03`）**：更新 `scheduling.py`、`storage_gc.py`、`routers/core_v1.py` 实装 deadline 确定性提权与 `plan_input_prefetch`（heartbeat/lease 下发 `prefetch_asset_ids` + `get_asset_content` 预取放行）
- [x] **步骤 4（模块 2B / `A18-07..09`）**：更新 `services/worker/adapters/gpu_discovery.py`（267 行 / 234 非空行）补齐 AMD 多源真实遥测与诚实空值回退；更新 `core_v1.py` 心跳滞回刷新与 `/api/v1/cluster` 遥测透出
- [x] **步骤 5（模块 2C / `审06`）**：更新 `production.py`、`casting.py`、`routers/v3_cluster_cognition.py`、`routers/core_v1.py` 实装 `director_ready()` 统一探测、消除已配 AI 不必要的手动交接阻塞
- [x] **步骤 6（模块 3）**：编写 `services/controller/tests/test_s2_hypit_authority_and_ops.py`（241 行）与更新 `services/worker/tests/test_ops_worker.py`
- [x] **步骤 7（验收闭环）**：运行 `pytest tests/test_s2_hypit_authority_and_ops.py tests/test_s1_series_orchestration.py tests/test_r2a_remediation.py tests/test_c2a_closure.py -v`、worker `pytest tests/ -q`（43 passed）、`ruff check --select F,E9,S110`（0 告警）与 `gates/anti_reinvent_gate.py --mode full`（`GATE PASS`）
- [x] **步骤 8（Phase 2 审计 P0-A/B/C）**：`hypit_authority.py` 与 `routers/hypit_ops.py` 补齐 409 `not_hypit_authority` 守卫、`authority_alias` 区分 `openreel`/`derived_openreel` 及 `reference-compare` 同源兄弟撤权与缺失原片检查
- [x] **步骤 9（Phase 2 审计 P0-D.2）**：`series_activities.py`、`adapters/series_workflows.py`、`adapters/orchestrator_bridge.py`、`routers/series_ops.py` 贯通 `WAITING_GATE:pilot` 持久化与 `production-status` 接管告警
- [x] **步骤 10（Phase 2 审计 P1-1/2/3）**：`core_v1.py` + `worker_entry.py` 闭环预取白名单与后台非阻塞消费；`production.py` + `v3_cluster_cognition.py` 封堵 `text_only` 媒体出境；`gpu_discovery.py` 修复 `engtype_3D` 钳位与 `acpi_temp_c` 诚实标签
- [x] **步骤 11（Phase 2 最终验收）**：扩展 controller/worker 实测用例并跑通指定 pytest（20/20 passed）、全量 controller pytest（106 passed, 1 skipped）、worker pytest（45 passed）、`ruff F,E9,S110`（0 告警）与 `anti_reinvent_gate.py --mode full`（`GATE PASS`）
