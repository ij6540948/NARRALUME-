# R2-A 后端生命周期启动、全链路参数对齐与深层零自研施工清单

> 仓库：`G:\FilmForge\NARRALUME-`（分支 `build/reinforced`，基线 `a27c4c6`）  
> 合规前置：已读取 `ecc-senior-builder/SKILL.md` 并对全部新增第三方 Python 依赖完成 `discover.js` 竞品比选（每类 ≥ 2 候选）与精确锁版。

---

## 一、自检错误/自研盘点

1. **后端生命周期“做了但不启动”与重复死代码**：
   - `inbox_watch.py`（`collect_stable_inbox_events`）已实现但未在 `main.py` `lifespan` 启动，属于 0 调用死代码。
   - `storage_gc.py` 中 `storage_backpressure_penalty`（第 74 行）与 `thermal_throttle_reason`（第 90 行）与 `scheduling.py` 重复实现，且无周期磁盘巡检与自动回收任务。
   - `routers/ops.py:209` 写的 `extra_model_paths.yaml` 仅留在主控数据目录，未通过 `POST /api/v1/workers/{worker_id}/heartbeat` 下发给算力机 `worker_entry.py` 写入 `self.dir / "extra_model_paths.yaml"`（与 `local_engine.py:207` 路径错位）。
   - `routers/backup.py:87` 与 `routers/ops.py:222`、`routers/ops.py:227,234` 与 `routers/flows.py:381,386` 存在重复路由实现，且缺少待人工确认任务查询接口。
   - `packaging/services/narralume-gpu.xml` 缺少 `--discover` 自动发现支持；`scripts/narralume-ctl.ps1` 在开发态缺 `services\narralume-*.exe` 时静默跳过无提示。
2. **全链路参数错配、空转伪接线与 Wave 3 双重孤儿未强执行**：
   - `ExportReq` 与 `production.py` 未接收与执行 `naming_template`。
   - `ProviderSwitchReq` 切换单订阅时硬编码覆盖 `consent_scope=["director.plan", "script.adapt"]`，抹掉用户原有授权。
   - `create_cognition_task` / `cognition_handoff` 缺乏非 `Script` 角色（`ShotList`、`SceneAnalysis`、`MarketBrief`、`QualityReport`）Schema 校验，且未联动项目 `egress_consent` 判定 `official_cli` / `manual_handoff`。
   - `GET /api/v3/cluster/pools` 硬编码 `max_parallel_per_gpu: 1`，`scheduling.py` 未读取已应用的 `ClusterPolicyModel`。
   - `POST /api/v1/providers/import` 仅写事件日志，未真实落库 `AssetModel`。
   - `plugins.py` 仅做清单注册表，未实现 `on_event`、`validate_asset`、`transform_params` 钩子实调与测试入口。
   - `GET /api/v1/capabilities` 未真实核算在线健康节点、兼容状态与资格登记，缺 `ready` / `ready_reason` / `qualified_workers` / `online_workers`。
   - `helpers.py:emit_event` 入库未调用 `quant_policy.redact_sensitive`，且与 `quant_policy.py` 存在两套正则脱敏；`quant_policy.validate_quant_loader` 未在生成任务派发前强拦截；`egress_consent` 未在外部 AI 入口强制执行。
   - `worker_entry.py:478` LoRA checkpoint 回报缺少 `step` 字段。
3. **深层自研代码盘点**：
   - `orchestrator_bridge.py`、`local_database.py`、`db.py`、`ai_director.py` 存在手写重试/退避循环。
   - `production.py` / `core_v1.py` 存在手写文件名清洗正则 `_safe_file_token`。
   - `core_v1.py` 存在手写 `_PAIRING_NONCES` TTL 字典与过期遍历清理。
   - `release_bundle.py` 缺少成熟结构化配置差异比对库。
   - `toolbox.py` 存在手写 `{var}` 正则模板占位检测与替换。
   - 主控日志缺少 `structlog` 统一结构化脱敏处理器。
   - 质检缺少 FFmpeg 原生 `libvmaf` 客观画质适配器。
   - `local_engine.py` 下载模型/引擎未优先调用已锁 `aria2@1.37.0`。
   - `backup.py` `restic` 调用未接入已装 `keyring==25.7.0` 托管仓库口令。
   - `config/model_manifest.json` 未显式区分已钉死 SHA-256 与待首次校验策略，`model_trust.py` 缺少 strict 模式空 SHA-256 拦截。

---

## 二、修复/替换清单

| 编号 | 模块/文件 | 缺陷或自研项 | 修复/替换方案 |
|---|---|---|---|
| F-01 | `main.py`, `inbox_watch.py`, `routers/flows.py` | inbox_watch 0 调用 | `lifespan` 启动 `collect_stable_inbox_events` 后台任务（`NARRALUME_DISABLE_INBOX_WATCH=1` 可关），落盘文件走 `accept_trigger_event` 幂等入库，退出干净 cancel |
| F-02 | `main.py`, `storage_gc.py`, `scheduling.py` | 重复实现 & 无周期巡检 | `storage_gc.py` 两重复函数改为单行委托 `scheduling`，`lifespan` 注册周期磁盘巡检任务（`NARRALUME_DISABLE_BG_GC=1` 可关），低于 `warn_free_gb` 自动回收并记审计 |
| F-03 | `routers/core_v1.py`, `worker_entry.py` | `model_dirs` 未下发算力机 | heartbeat 响应附带 `model_dirs`，worker `beat()` 探测变更即调 `model_trust.sync_extra_model_paths(..., engines_root()/"comfyui"/"extra_model_paths.yaml")` |
| F-04 | `routers/backup.py`, `routers/ops.py`, `routers/flows.py`, `narralume-gpu.xml`, `narralume-ctl.ps1` | 重复路由与脚本体验 | 统一单一权威实现、旧别名 `include_in_schema=False`；新增 `GET /api/v1/platform/backup/pending-confirm`；XML 支持 `--discover`；PS1 缺 exe 给明确中文提示 |
| F-05 | `routers/core_v1.py`, `production.py` | 导出忽略命名模板 + 手写正则 | `ExportReq.naming_template` 支持 `{project}/{version}/{aspect}/{preset}/{date}`，改用 `python-slugify` 清洗、冲突递增 `_v002`/`_v003` |
| F-06 | `routers/v3_cluster_cognition.py` | 切换订阅抹掉 `consent_scope` | `ProviderSwitchReq` 增加 `consent_scope`，未传优先继承原激活连接范围 |
| F-07 | `routers/v3_cluster_cognition.py`, `helpers.py` | 认知任务缺多角色 Schema 与路由裁决 | 补齐 `ShotList`/`SceneAnalysis`/`MarketBrief`/`QualityReport` Draft 2020-12 校验；结合 `egress_consent` + 激活订阅设置 `official_cli`/`READY_FOR_CLI` 或 `manual_handoff`/`WAITING_MANUAL` |
| F-08 | `routers/v3_cluster_cognition.py`, `scheduling.py` | 集群策略未生效 | 读取最新 `ClusterPolicyModel(applied=True)` 输出真实 `max_parallel_per_gpu` 并在选机并行上限中生效 |
| F-09 | `routers/core_v1.py` | `providers/import` 空转 | 真实写入 `AssetModel`（支持本机文件/非离线下载落盘算 SHA-256 或受控外部引用），返回 `asset_id` 与资产摘要并记审计 |
| F-10 | `plugins.py`, `helpers.py`, `routers/ops.py` | 插件仅账本未调钩子 | 增加 `on_event`/`validate_asset`/`transform_params` Pluggy hookspec/hookimpl，`emit_event` 与 `POST /api/v1/plugins/{plugin_id}/test-hook` 真实执行 `pm.hook` |
| F-11 | `routers/core_v1.py` | `/capabilities` 无真实就绪核算 | 综合 `local_only`/在线健康/兼容性/引擎/资格返回 `ready`、`ready_reason`、`qualified_workers`、`online_workers` |
| F-12 | `helpers.py`, `quant_policy.py`, `production.py`, `scheduling.py`, `routers/assist.py` | Wave 3 孤儿未强执行 | `emit_event` 入库即脱敏并统一收口至 `quant_policy`（协同 `gitleaks`）；派发强校验 `validate_quant_loader`；外部 AI 入口强制校验 `egress_consent` |
| F-13 | `worker_entry.py` | LoRA checkpoint 缺 `step` | 解析文件名数字步数（否则 `i+1`）回报 `{"filename", "step", "sha256"}` |
| F-14 | `orchestrator_bridge.py`, `local_database.py`, `db.py`, `ai_director.py`, `core_v1.py`, `release_bundle.py`, `toolbox.py`, `adapters/quality.py`, `local_engine.py`, `backup.py`, `model_trust.py`, `config/model_manifest.json` | 10 项深层手写逻辑替换 | 依次替换为 `tenacity`、`python-slugify`、`cachetools`、`deepdiff`、`jinja2`、`structlog`、`libvmaf`、`aria2`、`keyring` 与 strict SHA-256 策略 |

---

## 三、成熟开源替换调研（`discover.js` 实跑竞品比选与锁版）

| 能力域 | 选定开源项目 | GitHub 实测数据（`discover.js`） | 对比候选与淘汰理由 | 锁定精确版本 |
|---|---|---|---|---|
| 重试/指数退避 | `jd/tenacity` | 8,853★ · 23 天前更新 · 高星主流 | `litl/backoff`（2,690★ · 已归档 · 966 天未更新） | `tenacity==9.2.1` |
| Unicode Slug/文件名清洗 | `un33k/python-slugify` | 1,633★ · 14 天前更新 · 活跃成熟 | `voronind/awesome-slugify`（490★ · 2,442 天未更新） | `python-slugify==9.2.1` |
| TTL 自动过期缓存 | `tkem/cachetools` | 2,801★ · 3 天前更新 · 高星主流 | `mailgun/expiringdict`（353★ · 895 天未更新） | `cachetools==8.0.5` |
| 结构化字典深度 Diff | `qlustered/deepdiff` | 2,544★ · 8 天前更新 · 高星主流 | `inveniosoftware/dictdiffer`（850★ · 161 天未更新） | `deepdiff==9.3.0` |
| 结构化脱敏日志管道 | `hynek/structlog` | 5,015★ · 10 天前更新 · 高星主流 | `Delgan/loguru`（24,197★ · 0 天前更新；本项目需原生 stdlib/FastAPI 处理器链前置全局脱敏，选用 `structlog`） | `structlog==26.1.0` |
| 沙箱模板渲染（已装复用） | `pallets/jinja` | 已安装并锁定 | 替代 `toolbox.py` 手写正则占位替换 | `jinja2==3.1.6` |
| 系统凭据库（已装复用） | `jaraco/keyring` | 已安装并锁定 | 替代 `backup.py` 明文/无密 restic 仓库 | `keyring==25.7.0` |
| 插件钩子框架（已装复用） | `pytest-dev/pluggy` | 已安装并锁定 | 实现真实 hookspec/hookimpl 调度 | `pluggy==1.7.0` |
| 客观视频画质评分（内置） | FFmpeg `libvmaf` | `runtime/shotcut/Shotcut/ffmpeg.exe` + `share/vmaf/vmaf_v0.6.1.json` 实测 RC=0 | 零自研画质公式，直接跑原生 `libvmaf` | Shotcut `26.11.15` 内置 |
| 多线程断点下载（已锁） | `aria2/aria2` | `locks/runtime-binaries.json` 已锁 | 优先调用 `aria2c`，缺二进制回退 `httpx` 流式下载 | `aria2@1.37.0` |
| 密钥泄露扫描（已锁） | `gitleaks/gitleaks` | `locks/runtime-binaries.json` 已锁 | 存在时与 `audit_redaction_leak` 协同校验 | `gitleaks@8.30.1` |

---

## 四、定稿施工清单

### 阶段 1：基础脱敏、插件钩子、日志与 VMAF 适配器
- 更新 `services/controller/pyproject.toml` 锁定全部精确版本（已完成）。
- 改造 `quant_policy.py`（统一脱敏收口 + `gitleaks` 协同）、`plugins.py`（Pluggy 三钩子与测试入口）、`helpers.py`（`structlog` + `emit_event` 入库即脱敏 + 认知多角色 Schema）、新增 `services/controller/adapters/quality.py`（`libvmaf`，≤ 280 行）并在 `quality.py:check_film` 接入。

### 阶段 2：Tenacity / Jinja2 / DeepDiff / Keyring / Storage GC / Scheduling / Production
- 用 `tenacity` 替换 `orchestrator_bridge.py`、`local_database.py`、`db.py`、`ai_director.py` 手写重试。
- 用 `jinja2.sandbox.SandboxedEnvironment` 替换 `toolbox.py` 手写模板替换。
- 用 `deepdiff` 替换 `release_bundle.py` 手写对比逻辑。
- 用 `keyring` 升级 `backup.py` `restic` 受管仓库口令，并在 `routers/backup.py` 新增 `/pending-confirm`。
- 清理 `storage_gc.py` 重复实现；在 `scheduling.py` 与 `production.py` 接入 `ClusterPolicyModel`、`validate_quant_loader`、以及 `python-slugify` 驱动的导出 `naming_template`。

### 阶段 3：主控路由闭环、Lifespan 生命周期与算力机/脚本收口
- 升级 `main.py` lifespan（`structlog` 初始化 + `inbox_watch` 后台监听 + `storage_gc` 周期巡检）。
- 升级 `routers/core_v1.py`（`TTLCache`、heartbeat 下发 `model_dirs`、`ExportReq.naming_template`、`providers/import` 真实建 `AssetModel`、`GET /capabilities` 真实就绪核算）。
- 升级 `routers/v3_cluster_cognition.py`（`switch_provider` 保留 `consent_scope`、多角色 Schema、联动 `egress_consent` 路由裁决、`GET /v3/cluster/pools` 读取 `ClusterPolicyModel`）、`routers/assist.py`（强校验 `egress_consent`）、`routers/ops.py` & `routers/flows.py`（清理重复路由与新增 `/plugins/{plugin_id}/test-hook`）。
- 升级 `worker_entry.py`（heartbeat 同步 `extra_model_paths.yaml` + LoRA `step`）、`local_engine.py`（优先 `aria2c` 回退 `httpx` 流式下载）、`model_trust.py` & `config/model_manifest.json`（strict SHA-256 校验与策略区分）、`packaging/services/narralume-gpu.xml`、`scripts/narralume-ctl.ps1`。

### 阶段 4：全量实证测试与物理门禁验收
- 新增 `services/controller/tests/test_r2a_remediation.py`（严守 `ast-grep` 规则，全部常量读自 `config/tests.json`）。
- 依次实跑 5 条必跑门禁与测试命令，确认 100% 通过后向主控回传精确报告。
