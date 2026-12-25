# NARRALUME · 叙光 — Wave 3 后端能力收口与发布审计施工清单（W3-A）

> 分支：`build/reinforced` ｜ 职责范围：后端策略/运维接口收口、技术校验增强、发布终审脚本、用户与运维手册及完整自动化实测。
> 严守文件边界：仅读写任务授权的 9 个后端/配置/脚本/文档/测试文件，严禁触碰 `apps/`、`vendor/`、`spec/`、`.claude/`、`services/worker/` 及既有锁定配置与核心路由。

## 一、自检错误/自研盘点

1. **量化格式与执行后端/Loader 互认及硬件不降级缺口（`A27-06`、`A27-07`、`A27-08`、`A27-09`、`A18-10`）**：
   - `config/compatibility_matrix.json` 仅有粗粒度量化与架构列表，缺少 `fp16`/`bf16`/`fp8`/`gguf`/`int8`/`int4`/`nvfp4`/`w6a8` 与执行后端（`comfyui`/`wangp`）及 loader 标识的显式外置映射表，缺少图像/视频二维质量-吞吐预设约束配置与 OOM 恢复策略声明。
   - 未提供独立的校验 API（`POST /api/v1/models/validate-quant`）在错配或非 Blackwell 架构执行 NVFP4 时返回 422 与明确冲突原因及非静默安全回退建议。
2. **可观测性、脱敏与盲评/基准历史闭环缺口（`A14-24`、`A18-15`、`A18-16`、`A24-10`、`A27-15`）**：
   - `helpers.py` 已有 `RedactSecretsFilter` 与 `redact_text`，但尚无面向 Agent/导演/认知日志查询与脱敏自检的专用接口（`GET /api/v1/agent/logs`、`POST /api/v1/agent/logs/audit`）。
   - `JobModel.events` 缺乏跨任务按 `queue_ms` / `model_load_ms` / `inference_ms` / `encode_ms` 汇总 P50/P95 及按能力分组统计的端点（`GET /api/v1/platform/metrics/timings`）。
   - `routers/blind.py` 仅管理单镜头盲投，尚未落库记录含 `dataset_version`、`seed`、`gpu_name`、`quant_format`、`peak_vram_mb`、`total_s`、`quality_score`、`failed_attempts` 且严格区分 `reviewer_kind: "vlm" | "human"` 的基准历史台账（`GET/POST /api/v1/platform/benchmarks`）。
3. **项目级数据出境控制、离线模型包清单与外部能力诚实探测缺口（`A23-05`、`A23-08`、`X02-02`、`X02-08`、`X02-09`）**：
   - 缺少基于 `config/model_manifest.json` 产出离线分发清单与 SHA-256 校验步骤的规划端点（`POST /api/v1/models/offline-bundle/plan`）。
   - 缺少项目级数据出境控制端点（`GET/PUT /api/v1/projects/{project_id}/egress-consent`），需默认 `allow_external: false`、`mode: "local_only"`，拒绝出境即严格留在本地。
   - 缺少单订阅/官方能力探测端点（`POST /api/v3/providers/{provider_id}/probe`），离线或未连接时须如实回报不可用与人工/本地替代路径，绝不拿弱本地模型冒充高阶云模型。
4. **4K 来源标示与输出技术校验字段补齐（`A16-03`、`A24-04`）**：
   - `quality.py` 已有 `look()` / `_record()` / `delivery()`，尚未提供直接针对真实视频文件输出 `fps`、`duration_s`、`has_audio`、`black_frames`、`freeze_frames`、`decode_ok` 的 `check_film()` 客观核验函数，以及区分原生 4K 与放大 4K 的 `classify_resolution_source()`。
5. **发布前自动化终审脚本与用户运维手册缺口（`A30-08`~`A30-14`、`A24-11`）**：
   - 仓库已有 `gates/anti_reinvent_gate.py`，但缺少可产出最终发行清单 JSON（含锁定表 SHA-256、CSV 状态精确分布、前端静态无假按钮扫描、路由/适配器上限清单、依赖锁文件校验）的 `scripts/verify_release.py`、对应的只读 API `GET /api/v1/platform/release-verify`，以及与真实代码一致的 `docs/USER_AND_OPS_MANUAL.md`。
6. **零自研红线核查**：
   - 本批任务严禁自研编解码引擎、严禁自研媒体分析算法、严禁引入 `cv2`/`scipy`/`heapq`/`sched`/`difflib`/`skimage`/`librosa`、严禁自写 `lru_cache` 或重试循环、严禁在代码中写死模型名/画幅/路径/UUID。

## 二、修复/替换清单

| 编号 | 目标文件 | 操作 | 覆盖需求项 | 核心交付 |
| --- | --- | --- | --- | --- |
| 1 | `config/quant_loaders.json` | 新增 | `A27-06`, `A27-07`, `A27-08`, `A27-09`, `A18-10` | 外置 8 类量化格式与 `comfyui`/`wangp` loader、最低算力架构、二维预设约束及 OOM 恢复策略（零硬编码模型名） |
| 2 | `services/controller/src/narralume_controller/quant_policy.py` | 新增 | `A27-06`, `A27-09`, `A14-24`, `A24-10`, `A23-08` | `validate_quant_loader`、`redact_sensitive`、`audit_redaction_leak`、`plan_offline_model_bundle` |
| 3 | `services/controller/src/narralume_controller/routers/wave3_ops.py` | 新增 | `A14-24`, `A18-15`, `A18-16`, `A23-05`, `A23-08`, `A24-10`, `A27-06`~`09`, `A27-15`, `X02-02`, `X02-08`, `X02-09`, `A30-09`~`14` | 挂载 8 组 Pydantic 严格校验接口，不破坏任何既有 86 条合同路由 |
| 4 | `services/controller/src/narralume_controller/main.py` | 修改 | 路由注册 | 仅新增 `wave3_ops` 导入与 `app.include_router(wave3_ops.router)` |
| 5 | `services/controller/src/narralume_controller/quality.py` | 修改 | `A16-03`, `A24-04` | 保留全部既有接口行为；补齐 `classify_resolution_source()` 与基于真实 `ffprobe`/FFmpeg/PyAV 的 `check_film()` 技术校验字段 |
| 6 | `scripts/verify_release.py` | 新增 | `A30-09`~`14`, `A24-11` | 纯标准库可复现发布前只读终审脚本，支持 `--json-out` |
| 7 | `docs/USER_AND_OPS_MANUAL.md` | 新增 | `A30-08` | 与仓库真实脚本、路由与配置一一对应的用户与运维手册 |
| 8 | `services/controller/tests/test_wave3_closure.py` | 新增 | 全量闭环验证 | 覆盖 7 大测试场景，严格遵守 `ast-grep` 规则，真文件/真路由实测 |

## 三、成熟开源替换调研

依据零自研最高规则，本批工作仅编写最小配置映射、权限与审计集成代码，所有底层能力均直接调用仓库已锁定并验证的头部成熟开源方案：

1. **音视频技术校验与帧级解码检查（`A24-04`）**：
   - 对比候选：`FFmpeg/FFmpeg`（70k★，`ffprobe` + `blackdetect` / `freezedetect` / `-f null -`，随锁定 `runtime/shotcut` 分发）+ `PyAV-Org/PyAV`（`av==19.1.0`，已锁入 `services/controller/pyproject.toml`）vs `OpenCV`（已由 `gates/rules/no-own-algorithm.yml` 禁用）。
   - 定案：优先调用已锁定运行时 `ffprobe` / `ffmpeg`（`blackdetect`、`freezedetect`、`silencedetect`），并在主机缺少 CLI 时回退至 `adapters.media_engine.probe_media`（`PyAV`），零自研图像/音频像素算法。
2. **API 契约校验、数据持久化与脱敏集成（`A14-24`、`A18-15`、`A18-16`、`X02-08`）**：
   - 对比候选：`fastapi/fastapi`（105k★）+ `pydantic/pydantic` + `sqlalchemy/sqlalchemy`（均已锁定）配合既有 `helpers.redact_text` / `gitleaks`（`locks/runtime-binaries.json` 已锁 `v8.30.1`）。
   - 定案：全部使用 FastAPI + Pydantic v2 `BaseModel` 严格校验与 `EventLogModel` / `ProjectModel` / `JobModel` / `WorkerModel` ORM 持久化，脱敏复用并扩展既有 `helpers.redact_text` 规则集。
3. **离线依赖/模型校验与发布审计（`A23-08`、`A24-11`、`A30-09`~`14`）**：
   - 对比候选：Python 标准库 `hashlib` / `ast` / `csv` / `json` + 既有 `adapters/route_admission.py`（封装 `protectai/modelscan` 与 `pypa/packaging`）+ 既有 `restic/restic`（`v0.20.0`）+ `iperf3`（`3.22.1`）。
   - 定案：`scripts/verify_release.py` 使用 Python 标准库做静态 AST 路由提取、SHA-256 锁定核验与前端空壳按钮正则扫描，保证在无虚拟环境依赖的裸 Python 下亦可一键复现审计。

## 四、定稿施工清单

1. **阶段 1（策略配置与核心库）**：创建 `config/quant_loaders.json` 与 `services/controller/src/narralume_controller/quant_policy.py`。
2. **阶段 2（技术校验增强）**：外科手术式更新 `services/controller/src/narralume_controller/quality.py`，新增 `classify_resolution_source()` 与 `check_film()`，保持全部原有函数签名与返回结构不变。
3. **阶段 3（发布终审脚本与路由挂载）**：创建 `scripts/verify_release.py`（支持 `--json-out` 与模块导入复用）；创建 `services/controller/src/narralume_controller/routers/wave3_ops.py` 并在 `services/controller/src/narralume_controller/main.py` 挂载 `wave3_ops.router`。
4. **阶段 4（用户与运维手册）**：基于仓库真实脚本/配置/路由撰写 `docs/USER_AND_OPS_MANUAL.md`。
5. **阶段 5（实测与全门禁验收）**：编写 `services/controller/tests/test_wave3_closure.py` 并按顺序跑通全部 5 道硬门禁命令：
   - `python gates/anti_reinvent_gate.py --mode full`
   - `uvx -q ruff check ... --select F,E9`
   - `uvx -q --from ast-grep-cli ast-grep scan ...`
   - `services/controller/.venv/Scripts/python.exe -m pytest services/controller/tests/test_wave3_closure.py -v`
   - `python scripts/verify_release.py`
   - 额外回归既有单测（`test_security_compat.py`、`test_editing_post.py`、`test_ops_durability.py`）确保零回归。
