# NARRALUME · 叙光 用户与运维手册

> 本手册与仓库当前真实脚本、配置文件、REST API 及前端页面严格一致（覆盖 `A30-08`）。

---

## 1. 首次启动与环境自检

### 1.1 系统服务组成

主控机由 5 个本地托管服务 + 主控应用构成：

| 服务名 | 默认端口 | 用途 | 日志位置（相对数据目录父级 `logs/`） |
| --- | --- | --- | --- |
| PostgreSQL (`NarralumeDatabase`, 18.7) | `17432` | 项目、镜头、版本、任务、素材与 Temporal 持久化 | `postgres/start.log` |
| Temporal (`narralume-temporal`, 1.33.0) | `17233` | 任务调度、定时备份、热点监控与恢复续跑 | `logs/narralume-temporal.out.log` |
| Toonflow Canvas (`narralume-canvas`) | `8010` | 无限分镜与参考图画布 | `logs/narralume-canvas.out.log` |
| n8n Flows (`narralume-flows`) | `8011` | 自动化工作流编排 | `logs/narralume-flows.out.log` |
| 本地算力节点 (`narralume-worker`) | — | 本机执行引擎与工具链 | `logs/narralume-worker.out.log` |
| 主控服务 (`NarralumeController`) | `8000` | REST/SSE 主控 API 与前端 Web 工作台托管 | `logs/controller.log` |

### 1.2 统一启停、状态查询与一键回滚

使用仓库内置生命周期脚本 `scripts/narralume-ctl.ps1`：

```powershell
# 启动全栈服务并检查健康状态
powershell -ExecutionPolicy Bypass -File scripts/narralume-ctl.ps1 -Action start -Port 8000

# 查看 Windows 服务状态与 /api/v1/health/services 回执
powershell -ExecutionPolicy Bypass -File scripts/narralume-ctl.ps1 -Action status -Port 8000

# 优雅停止（先通知 POST /api/v1/platform/shutdown 释放 mDNS 与任务，再依次停服务）
powershell -ExecutionPolicy Bypass -File scripts/narralume-ctl.ps1 -Action stop -Port 8000

# 重启全栈
powershell -ExecutionPolicy Bypass -File scripts/narralume-ctl.ps1 -Action restart -Port 8000

# 应用升级异常时回滚到上一版 Controller.prev（保留 ProgramData 下全部项目与数据库）
powershell -ExecutionPolicy Bypass -File scripts/narralume-ctl.ps1 -Action rollback -Port 8000
```

### 1.3 环境自检与无损修复

- **服务健康总览**：`GET /api/v1/health/services`（检查 PostgreSQL、Temporal、Canvas、Flows、本地算力机在线状态及延迟）。
- **版本与数据库迁移状态**：`GET /api/v1/platform/version`（核对 Alembic 当前版本、离线模式与版本集快照）。
- **冲突诊断与无损修复**：
  - `GET /api/v1/platform/diagnostics`：核查 `8000/8010/8011/17233/17432/8188` 端口占用、JSON 配置完整性、`locks/runtime-binaries.json` 运行时二进制校验与磁盘配额。
  - `POST /api/v1/platform/diagnostics/repair`（默认 `{"dry_run": true}` 预演；确认后设 `false` 自动备份损坏偏好并分配备用端口）。
- **发布前自动化终审**：`python scripts/verify_release.py`（或只读 API `GET /api/v1/platform/release-verify`）。

---

## 2. 六节点显卡集群加入、配对码与模型目录管理

### 2.1 硬件分组隔离原则（`config/device_pools.json`）

集群按显卡型号与显存自动归类，严禁杂活挤占主力出片显卡，也严禁低显存辅助卡接高负载视频生成：

| 池名称 | 典型硬件 | 允许承接的任务 | 明确拒绝的任务 |
| --- | --- | --- | --- |
| `video`（主力池） | 6 × RTX 5080 / 50 系 16GB+（`sm_120_blackwell`） | `video.generate`、`video.extend`、`video.retake`、`enhance.video`、`lora.train`、必要关键帧 | `asr.*`、`ocr.*`、`audio.*`、`agent.*`、`trend.*`、`media.proxy`、`render.final` |
| `aux_cuda`（可选辅助池） | RTX 3050 等 6GB–8GB N 卡（`cuda_aux`） | `asr.*`、`ocr.extract`、`audio.*`、设定图 `image.generate`/`image.edit`、质检、转码与合成 | `video.generate`、`video.extend`、`video.retake`、`lora.train` |
| `aux_amd`（可选辅助池） | Radeon RX / Pro 8GB+（`vulkan`） | 视觉看图、设定图、放大补帧、转码、合成与技术检查 | `video.generate`、`video.extend`、`video.retake`、`lora.train` |
| `cpu`（CPU 节点） | 无独立合用 GPU | `trend.collect`、`media.ingest`、`scene.detect`、`render.final`、`quality.technical`、`publish.video` | `video.generate`、`video.extend`、`video.retake`、`lora.train` |

查看当前集群池与硬件资格：`GET /api/v3/cluster/pools`。

### 2.2 局域网节点配对流程

1. 主控启动后自动通过 `python-zeroconf` 在局域网广播 `_narralume._tcp.local.`（**不包含任何密钥或配对码**）。
2. 在主控本机获取一次性配对码：`GET /api/v1/pairing/code`（配对码存储在系统凭据库 `keyring` 与受限 `secrets/pairing-code.txt`）。
3. 算力机携带配对码调用 `POST /api/v1/pairing/redeem` 换取节点令牌（`Authorization: Bearer <worker_token>`），注册后仅允许访问标记 `worker` 标签的节点接口，无法读取项目、删除模型或发布成片。
4. 算力机温度与功耗护栏由 `config/device_pools.json` 的 `thermal_and_budget` 控制（默认 ≥ 83℃ 限流、降至 ≤ 75℃ 恢复；内存上限 92%，磁盘剩余下限 20GB；空闲 10 分钟卸载模型释放显存）。

### 2.3 模型目录重定位与离线模型包分发

- **免重下切换模型目录**：调用 `PUT /api/v1/workers/{worker_id}/model-dirs` 传入绝对路径数组，主控自动生成 ComfyUI 原生 `extra_model_paths.yaml`（`redownload_required: false`）。
- **离线模型分发清单**：调用 `POST /api/v1/models/offline-bundle/plan`，基于 `config/model_manifest.json` 输出每个权重文件的 `target_relpath`、SHA-256 校验项与节点缺失分布；离线节点加载前强制经 `verify_model_trust` 检查符号链接阻断、SHA-256、`allow_trust_remote_code: false` 及 `ModelScan` 扫描。
- **量化格式与 Loader 校验**：调用 `POST /api/v1/models/validate-quant` 核验 `fp16`/`bf16`/`fp8`/`gguf`/`int8`/`int4`/`nvfp4`/`w6a8` 与执行后端（`comfyui`/`wangp`）、loader 及 GPU 算力架构是否互认；不满足时返回 `422` 与显式安全回退建议，绝不静默降质。

### 2.4 10GbE 局域网实测（`iperf3`）

- 触发双向测速或导入 `iperf3 -J` 报告：`POST /api/v3/cluster/network-bench`（内置 `Gb/s` 与 `MB/s` 换算说明，10GbE 理论上限 `1250 MB/s`）。
- 查看历史测速记录：`GET /api/v3/cluster/network-bench`。

---

## 3. 配置文件总览

所有配置文件位于仓库 `config/` 目录；用户在设置页的修改写入 `<data_dir>/preferences/<filename>`，升级软件不会覆盖个人偏好：

| 配置文件 | 管理内容 | 关联管理入口 |
| --- | --- | --- |
| `config/platform.json` | 项目默认画幅/帧率/清晰度档位（`480p`/`720p`/`1080p`）、快捷键、离线开关、模型缓存配额、不可重放人工操作清单 | `/settings`、`/api/v1/models/cache` |
| `config/render.json` | MLT 成片预设（`h264_standard`、`2160p_h264`、`1080p_master`、`hevc_small`、`prores_mov`、`webm_vp9`、`wav`、`mp3`、`png`）、响度标准（`-14`/`-16`/`-23 LUFS`）、字幕安全区与调色滤镜映射 | `/projects/:projectId/manual`、`/api/v1/projects/:id/render` |
| `config/templates.json` | 内置创作模板（商品广告、竖屏短剧、音乐视频）的画幅、时长与三幕骨架（不绑定具体模型权重） | `/`、`/projects` |
| `config/storage.json` | 分层存储主库路径（支持文件服务器 SMB UNC 路径）、热缓存上限、预取限速、磁盘配额、安全 GC 保留天数与文件服务器 I/O 背压 | `GET/PUT /api/v1/platform/storage`、`GET /api/v1/platform/storage/gc/dry-run` |
| `config/quant_loaders.json` | 8 类量化格式与 `comfyui`/`wangp` loader 兼容矩阵、最低 GPU 算力（如 `NVFP4`/`W6A8` 要求 `sm_120` Blackwell）、图像/视频二维质量-吞吐基准预设及 OOM 恢复策略 | `POST /api/v1/models/validate-quant`、`GET/POST /api/v1/platform/benchmarks` |
| `config/compatibility_matrix.json` | 主控 schema 版本、算力机版本、引擎版本区间（`packaging.specifiers`）、各能力最低显存与量化-架构准入矩阵 | 算力机注册与租约准入自动生效 |
| `config/model_manifest.json` | 底子模型清单、路径、格式与信任策略（禁止 `trust_remote_code`、阻断符号链接、`ModelScan` 拦截高危 pickle） | `POST /api/v1/models/offline-bundle/plan` |
| `config/device_pools.json` | 五类硬件池匹配规则、额外任务路由、温控/功耗/内存/磁盘护栏及空闲卸载策略 | `GET /api/v3/cluster/pools` |

---

## 4. 四种创作模式与离线项目包迁移

### 4.1 四种创作模式（统一单一数据源）

所有模式共享同一份 `Series → Episode → Project → Revision → Scene → Shot → Take` 数据库、时间线与素材库，切换模式不丢失任何修改：

1. **引导制作（`/projects/:projectId/guided`）**：按步推进（创意 → 剧本 → 分镜 → 角色/场景图 → 出片 → 导出），关键环节（分镜、参考图、导出）默认停下由用户确认。
2. **AI 辅助（`/projects/:projectId/assisted`）**：多轮导演对话（`/api/v1/agent/sessions`），支持 `@` 点名镜头/设定图/素材，所有修改先出差异预览（`preview`），逐条采用、拒绝或单条撤销（`apply`/`undo`）。
3. **专业手动（`/projects/:projectId/manual`）**：直接集成上游 `openreel-video` 多轨剪辑器，支持分轨、调色、字幕、OTIO/剪映草稿导出、声音工坊（`/sound`）与独立预览窗（`/preview`）。
4. **自动成片（`/projects/:projectId/auto`）**：按 `config/director.json` 步骤自动串行剧本、分镜、设定图、逐镜出片、技术/视觉质检、自动重拍与成片合成。

此外，平台提供独立工作台入口：无限画布（`/projects/:projectId/canvas`）、预演舞台（`/projects/:projectId/stage`）、快速工坊（`/studio`）、素材库（`/media`）、制作总览（`/floor`）、工作流（`/flows`）与算力设置（`/settings`）。

### 4.2 离线项目包迁移（`.narralume.zip`）

支持将单个项目的元数据、修订历史、时间线（含 `timeline.otio`）与全部关联媒体打包迁移到另一台完全离线的主控：

- **导出项目包**：`POST /api/v1/projects/{project_id}/bundle` 生成打包清单并返回 `download_url`，再通过 `GET /api/v1/projects/{project_id}/bundle/{bundle_id}` 下载 `.narralume.zip`。
- **事务性离线导入**：`POST /api/v1/projects/import`（`multipart/form-data` 上传 `.narralume.zip`），自动防路径穿越、逐文件校验 SHA-256、复用内容寻址仓库已有素材，并在单事务内完整恢复项目与修订链。

---

## 5. 备份、版本集回滚与灾备恢复

### 5.1 `restic` 定时去重备份与校验

- 配置独立备份位置（必须位于叙光数据目录之外的独立磁盘或文件服务器共享目录）：`PUT /api/v1/platform/backup`（底层自动初始化锁定版本 `restic 0.20.0` 仓库）。
- 立即触发一次备份：`POST /api/v1/platform/backup/run`。每次备份自动执行 `pg_dump -Fc` 导出 `narralume` 与 `flows` 库、记录全部素材 SHA-256 清单、执行 `restic backup` + `forget --prune` + `check`，随后还原至临时校验目录比对数据库 dump 的 SHA-256 与 `pg_restore --list`，耗时与结果写入 `backup-verify-log.json`（查询：`GET /api/v1/platform/backup/verify-log`）。

### 5.2 灾备恢复与高风险任务人工二次确认

1. 确认无活跃写任务后调用 `POST /api/v1/platform/backup/restore`（传入快照 `id`）。
2. 恢复流程自动先挂起旧调度、校验恢复出的数据库 dump 与全部已备份素材 SHA-256；若任一环节异常，自动回滚换库（`_rollback_swap`），绝不破坏当前库。
3. 恢复成功后，系统自动执行 `reconcile_after_restore`：
   - 所有进行中任务提升 `fence`（使旧算力机残留心跳/提交被物理拒绝）；
   - **纯计算任务**（如视频/图像生成）自动重新入队续跑；
   - **不可重放/外部副作用任务**（`publish.video`、`cognition.handoff`、`cognition.handoff.import`、`run.approve`、`provider.import` 等）一律挂起为 `WAITING_HUMAN_VERIFY`，绝不静默重放！
4. 运维或创作者核实外部状态后，携带一次性确认凭证 `confirmation_token` 调用 `POST /api/v1/jobs/{job_id}/confirm-after-restore`（或 `POST /api/v1/platform/backup/confirm-job/{job_id}`）选择 `skip` 或 `rerun` 解锁。

### 5.3 软件/工作流版本集快照与回滚

- 升级工作流、插件或模型清单前，调用 `POST /api/v1/platform/bundles/snapshot` 锁定当前版本、Alembic 修订、运行时二进制哈希、自定义节点锁与工作流快照。
- 回归测试（`POST /api/v1/workflows/regression-check`）发现节点漂移时，调用 `POST /api/v1/platform/bundles/{bundle_id}/rollback` 一键回滚并验证旧项目全部可读。

---

## 6. 外部单订阅服务、数据出境控制与离线/无订阅模式

### 6.1 外部服务为可选项（不强绑任何云订阅）

- 叙光的核心视频/图像生成、转码、语音合成、字幕、多轨剪辑、技术质检与本地备份全部在本地算力节点运行。
- 外部大模型（`config/director.json` 中登记的官方 CLI，如 `claude`、`gemini`、`codex`）仅作为可选导演/编剧认知增强：系统同一时刻最多激活一个用户自有单订阅（`GET /api/v3/providers`、`POST /api/v3/providers/connect`、`switch`、`disconnect`），且严格禁用外部 AI 的文件读写与命令行工具权限。
- 令牌与配对凭据仅保存在操作系统凭据库（`keyring`）与受限目录，日志与导出经过 `RedactSecretsFilter` 与 `redact_sensitive` 递归脱敏；可随时通过 `GET /api/v1/agent/logs` 查看脱敏日志并通过 `POST /api/v1/agent/logs/audit` 自检零泄露。

### 6.2 项目级数据出境控制（默认严格本地）

- 每个新项目默认关闭外部数据出境（`GET /api/v1/projects/{project_id}/egress-consent` 返回 `allow_external: false`、`mode: "local_only"`）。
- 需要上传素材至外部服务前，必须由用户在项目级显式确认 `PUT /api/v1/projects/{project_id}/egress-consent`：
  - `local_only`：拒绝出境，全部数据严格保留在本地；
  - `text_and_keyframes`：优先仅传文本与关键帧，需指定 `approved_providers`；
  - `full_media`：仅在必要时显式勾选 `approved_asset_ids` 与 `approved_providers` 方可放行。
- 每次授权变更均记录不可篡改的 `egress.consent.updated` 审计事件。

### 6.3 能力探测与无订阅/完全离线路径

- 调用 `POST /api/v3/providers/{provider_id}/probe` 按账号与客户端实际状态探测 `text`、`image`、`video`、`audio`、`web_search`、`structured_output`、`tools` 能力并记录有效期（`probed_at` / `expires_at`）。
- 当开启完全离线模式（`NARRALUME_OFFLINE_MODE=1` 或 `platform.json` 中 `offline_mode: true`，自动注入 `HF_HUB_OFFLINE=1`、`TRANSFORMERS_OFFLINE=1`、`UV_OFFLINE=1`、`DO_NOT_TRACK=1` 并阻断公网外连），或未安装/未连接外部订阅时：
  - 探测如实返回 `available: false` 与缺失能力清单，**绝不以弱本地小模型冒充高阶云模型**（`weak_local_impersonation: false`）；
  - 系统无缝保留两条合规替代路径：通过 `/api/v3/cognition/tasks/{task_id}/handoff` 导出/导入标准 `handoff_envelope.v1` 人工交接包，以及使用本地算力池完成全部视音频生产与剪辑交付。
