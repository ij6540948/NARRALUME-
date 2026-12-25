# S3A 整剧参考、海外译制与归因配方后端施工清单

> 范围：`services/controller/`、`services/worker/`、`config/`（与 S3B 前端严格文件隔离；不改 `apps/web/`、`vendor/`、`.claude/`、`.codex/`、`.serena/`、`spec/`，不占 8765，不提交 git）。
> 施工前置校验：已完整读取 `ecc-senior-builder/SKILL.md` 及相关路由、存储、质检、执行机代码。

---

## 1. 自检错误/自研盘点

1. **多集参考剧导入与跨集圣经缺失**：现有 `POST /api/v3/references` 仅支持单条参考视频/文本，缺少整剧批量多集导入（`POST /api/v3/references/series-import`）、整剧参考列表聚合（`GET /api/v3/references/series/{series_id}`）以及跨集统一 `reference_bible` 抽取合并回写至 `series.story_bible["reference_bible"]`；同时 `viral.break_down` 尚未透传 `analysis_depth`（需保留 `full_deep` 作为第一类默认值，绝不锁死仅关键帧摘要）。
2. **海外批量译制与多场景盲测切换缺失**：`config/tools.json` 虽已锁定 `pyvideotrans` 与 `MuseTalk`，但缺少可动态读取的译制/口型盲测对照候选目录（`VideoLingo`、`LatentSync` 及多场景标签），且缺少 `GET /api/v1/localization/engines` 与 `POST /api/v1/series/{series_id}/localize`（支持自动注入 `series.story_bible["static_bible"]["glossary"]` 与 `blind_test_pair=True` 成对派发）。
3. **发布归因、F09 批量回收与黄金配方生命周期缺口**：
   - `POST /api/v1/publish` 的顶层 `PublishReq` 尚未支持顶层 `run_id` / `variant_id`，尚未在 `job.params["attribution"]` 统一落盘 `client_idempotency_key` 并在同 `(idempotency_key, asset_id)` 重放时明确返回 `idempotent_replay: True` + 归因审计事件。
   - 缺少 `POST /api/v3/production/feedback/import` 批量导入 CSV/JSON 表现数据并自动匹配 `publish.video` 回执任务。
   - 缺少 `GET /api/v3/recipes` 检索列表与 `POST /api/v3/recipes/{recipe_id}/lifecycle`（`promote_golden` / `deprecate` / `rollback` 版本快照与回滚）。
4. **总监督 Phase 2.5 遗留项盘点**：
   - `config/storage.json["gc"]["quarantine_days"]`（默认 7）仅存在于配置中，尚未在 `storage_gc.py` 实现 `purge_expired_quarantine(db, now=...)` 与 `run_safe_gc()`。
   - `services/worker/adapters/comfy_cli_bridge.py` 当前有效非空行为 **283 行**，略超本阶段 `<= 275` 行紧凑红线（门禁上限 300 行）。
   - `video.segment`（`sam3`）在 `config/generation_workflows.json` 缺少 HF 受限权重元数据与缺失诊断，缺权重时未显式报出缺失 HF 受限权重名及目标落盘路径。
   - **A25-07 真实缺口**：`core_v1.py:create_proxy()` 当磁盘代理文件被清除后，仍返回已过期的旧 `succeeded` 任务与失效 `proxy_url`，未能自动清理失效引用并重建新代理任务。
   - **A25-05 真实缺口**：`media_engine.py` 缺少基于 FFmpeg 的 VFR→CFR 源 PTS 正规化包装函数（`-fps_mode cfr` + `setpts=PTS-STARTPTS` + `aresample=async=1:first_pts=0`）与 `start_pts` 探针字段。
   - **A25-12 真实缺口**：`config/tools.json` 中 `audio.mix`（`mode="loudnorm"` / `ffmpeg-normalize`）未透传可选真峰值参数 `["-tp", "{true_peak}"]`。
   - **自检发现（路由参数顺序）**：`routers/s3_commercial.py:get_recipes_list` 中 `db: DbSession = ...` 与 `Annotated[Session, Depends(get_db)]` 并用会触发 FastAPI `AssertionError`，须将 `db: DbSession` 置于默认查询参数之前。
   - **零自研核查**：上述能力全部依托现有锁版高星开源与标准库（`rea-video`、`pyvideotrans`、`VideoLingo`、`MuseTalk`、`LatentSync`、`social-auto-upload`、`FFmpeg`/`PyAV`/`ffmpeg-normalize`/`MLT`、`comfy-cli`、`huggingface_hub`、`csv.DictReader`），严禁自写视频/音视频/译制/口型引擎。

---

## 2. 修复/替换清单

| 编号 | 模块/位置 | 问题/缺口 | 精确修复/新增动作 | 行数/约束 |
|---|---|---|---|---|
| F1 | `services/controller/src/narralume_controller/series_commercial.py` | 缺少整剧参考、海外译制与配方归因业务聚合服务 | 新增独立服务模块：整剧参考导入与 `reference_bible` 抽取、动态译制引擎目录与批量/盲测派发、F09 CSV/JSON 批量回流匹配、配方搜索与版本生命周期 | `<= 240` 行，零硬编码画幅/路径/模型名单 |
| F2 | `services/controller/src/narralume_controller/routers/s3_commercial.py` + `main.py` | 缺少 S3A 7 条锁定 REST 契约 | 新增路由模块并挂载到 `main.py`：`/api/v3/references/series-import`、`/api/v3/references/series/{series_id}`、`/api/v1/localization/engines`、`/api/v1/series/{series_id}/localize`、`/api/v3/production/feedback/import`、`/api/v3/recipes`、`/api/v3/recipes/{recipe_id}/lifecycle` | `<= 240` 行，100% 匹配锁定响应结构 |
| F3 | `services/controller/src/narralume_controller/viral.py` | `break_down()` 未透传 `analysis_depth` | 在 `break_down()` 中透传 `analysis_depth`（默认 `full_deep`）与可选 `series_id`/`episode_number` | 外科手术式增量改动 |
| F4 | `services/controller/src/narralume_controller/routers/publish.py` | `PublishReq` 缺顶层归因与 `(idempotency_key, asset_id)` 回放标记 | 扩展 `PublishReq` 增加 `run_id`/`variant_id`，写入 `job.params["attribution"]`，命中同 `(idempotency_key, asset_id)` 返回 `idempotent_replay: True`，发 `publish.attribution.recorded` 审计事件 | 保持原接口 100% 向后兼容 |
| F5 | `config/tools.json` | 缺少海外译制盲测候选元数据与 `loudnorm` 可选 `-tp` | 保留 `pyvideotrans`/`MuseTalk` 默认不变；新增 `VideoLingo`（`when: {mode: dub, dub_engine: videolingo}`）、`LatentSync`（`when: {lip_engine: latentsync}`）、`localization_scenarios`；给 `ffmpeg-normalize` 增补可选 `["-tp", "{true_peak}"]` | 全锁提交号与版本 |
| F6 | `services/controller/src/narralume_controller/storage_gc.py` + `routers/ops.py` | `quarantine_days` 未接通，无 `purge_expired_quarantine` 与 `run_safe_gc` | 新增 `purge_expired_quarantine(db, now=...)` 与 `run_safe_gc(db, ...)`，仅清理超期且无引用/未锁定/非原片的未选废稿隔离文件；在 `/api/v1/platform/storage/gc/run` 接入 `run_safe_gc()` | 严防误删原片/锁定镜/活跃项目/引用 SHA |
| F7 | `services/worker/adapters/comfy_cli_bridge.py` | 非空行 283 行超 275 目标线 | 紧凑重构至 `<= 275` 非空行，100% 保持全部函数签名与行为 | `<= 275` 非空行 |
| F8 | `config/generation_workflows.json` + `services/worker/adapters/model_trust.py` + `worker_entry.py` + `diagnostics.py` | `video.segment` (`sam3`) 缺 HF 受限权重缺失诊断 | 登记 `sam3` 受限权重元数据（`facebookresearch/sam3` / `Comfy-Org/sam3.1`），新增 `diagnose_missing_checkpoints()` 在探活与执行前诚实报出 `hf_gated_checkpoint_missing` + 精确落盘路径（零静默回退/假通过） | `model_trust.py <= 280` 非空行 |
| F9 | `services/controller/src/narralume_controller/routers/core_v1.py` + `services/controller/adapters/media_engine.py` | A25-07 磁盘代理删除后无法重建；A25-05 缺 VFR→CFR PTS 正规化包装 | 修复 `create_proxy` 磁盘代理缺失检测与重建派发；在 `media_engine.py` 新增 `normalize_vfr_to_cfr()` 及 `start_pts` 探测 | `media_engine.py <= 280` 非空行 |
| F10 | `services/controller/tests/test_s3_commercial_closure.py` | 缺少 S3A 全闭环真测试套件 | 编写无 stub/无同义反复的集成测试：覆盖全部 8 条接口 + `quarantine_days` GC + SAM3 缺失诊断 + A25-05/07/12 + A20-13 | 实跑控制器+执行机全套 pytest + ruff + gate |

---

## 3. 成熟开源替换调研

> 许可说明：仅客观记录许可证，不因许可证排除候选；全部复用已锁定/头部成熟开源方案，零自研引擎。

| 能力领域 | 候选开源对比 | 选定主用 / 对照方案与锁定版本 | 许可证（客观记录） | 选型依据 |
|---|---|---|---|---|
| 整剧逐镜拆解 | `rea-video`（已锁仓 `80deb2b4`） vs `PySceneDetect`（`0.7.4`）+ `WhisperX`（`3.8.6`）+ `PaddleOCR`（`3.8.0`） | 主用已锁定 `rea-video@80deb2b46c09`（内部统一编排 PySceneDetect/WhisperX/PaddleOCR/VLM），保留 `full_deep` 默认深度 | MIT / BSD / Apache-2.0 | 仓库既有生产主链，无重复造轮 |
| 海外批量译制（Dubbing） | `jianchang512/pyvideotrans`（13k+★，已锁 `5cae22e5`） vs `Huanshere/VideoLingo`（19.7k★，已锁 `7c658ff8`） | **默认保持 `pyvideotrans`**；配置级接入 `VideoLingo` 作为多场景成对盲测对照候选 | GPL-3.0 / Apache-2.0 | `源码锁定表.csv` 已钉死双仓提交号；通过 `blind_test_pair=True` 让真机多场景实测决定胜者 |
| 对口型（Lip-Sync） | `TMElyralab/MuseTalk`（已锁 `69963839`） vs `bytedance/LatentSync`（6.4k★，已锁 `a229c394`） | **默认保持 `MuseTalk`**；配置级接入 `LatentSync` 作为盲测对照候选（注明 18GB 显存约束） | MIT / Apache-2.0 | 16GB 显卡线上默认 MuseTalk 稳定可控；保留 LatentSync 供高显存盲测对照 |
| 平台发布与归因回流 | `dreammis/social-auto-upload`（已锁 `ea113097`）+ Python stdlib `csv.DictReader` / `json` | 主用现有 `social-auto-upload`，F09 批量解析用 stdlib `csv`/`json` | MIT / PSF | 零额外重依赖，解析确定性可审计 |
| VFR→CFR PTS 正规化 & 响度标准化 | `FFmpeg`（Shotcut 锁版二进制）+ `PyAV`（`av`）+ `ffmpeg-normalize==1.46.7` + `MLT` | `FFmpeg` `-fps_mode cfr` + `ebur128` + `loudnorm` + `ffmpeg-normalize`（增补 `-tp`） | LGPL/GPL / MIT | 工业标准，无自写音视频 DSP |
| 视频分割与遮挡跟踪（SAM3） | `facebookresearch/sam3`（12.6k★，HF-gated） / `Comfy-Org/sam3.1` 官方模板 | 保持 `utility_video_segment_sam3` 路线，缺受限权重时显式诊断阻断，绝不以弱模型冒充 | NOASSERTION（HF Gated） | 严格遵守诚实诊断与零假回退红线 |

---

## 4. 定稿施工清单

1. **配置更新（`config/`）**：
   - [x] 更新 `config/tools.json`：保持 `pyvideotrans` / `MuseTalk` 默认不变；新增 `VideoLingo`、`LatentSync` 对照项、`localization_scenarios`；给 `ffmpeg-normalize` 增补可选 `["-tp", "{true_peak}"]`。
   - [x] 更新 `config/generation_workflows.json`：为 `video.segment`（`sam3`）增补 `gated_checkpoints` 元数据（`facebookresearch/sam3` / `Comfy-Org/sam3.1`、`checkpoints/sam3.1_multiplex_fp16.safetensors`）。
2. **Worker 与适配器（`services/worker/` + `services/controller/adapters/`）**：
   - [x] 压缩 `services/worker/adapters/comfy_cli_bridge.py` 至 `<= 275` 非空行（实测 257 非空行，100% 保持原行为）。
   - [x] 在 `services/worker/adapters/model_trust.py` 增补 `diagnose_missing_checkpoints()`（检查 HF 受限权重是否存在，缺失返回 `hf_gated_checkpoint_missing` + 精确目标路径），并接入 `worker_entry.py`（探活与执行前拦截）与 `diagnostics.py`。
   - [x] 在 `services/controller/adapters/media_engine.py` 增补 `start_pts` / `is_vfr` 探针字段与 `normalize_vfr_to_cfr()`（真实 FFmpeg CFR+PTS 正规化）。
3. **Controller 业务与路由（`services/controller/src/narralume_controller/`）**：
   - [x] 新增 `series_commercial.py`（189 总行 / 165 非空行）+ `recipe_feedback.py`（190 总行 / 176 非空行）：整剧参考导入/聚合与 `reference_bible` 抽取、动态译制引擎目录与批量/成对盲测派发、F09 CSV/JSON 批量导入与回执匹配、配方搜索与版本快照/晋级/废弃/回滚。
   - [x] 新增 `routers/s3_commercial.py`（114 总行 / 86 非空行）并挂载至 `main.py`：锁定全部 7 条新 REST 契约。
   - [x] 更新 `viral.py`：`break_down()` 透传 `analysis_depth`（默认 `full_deep`）。
   - [x] 更新 `routers/publish.py`：扩展 `PublishReq` 顶层 `run_id`/`variant_id`、落盘 `job.params["attribution"]`、同 `(idempotency_key, asset_id)` 幂等重放返回 `idempotent_replay: True`、写审计事件。
   - [x] 更新 `storage_gc.py` & `routers/ops.py`：实现 `purge_expired_quarantine(db, now=...)` 与 `run_safe_gc()`（读取 `quarantine_days`，仅清超期无引用未锁定的未选废稿，严保原片/锁定镜/活跃项目/引用 SHA），并在 `/api/v1/platform/storage/gc/run` 接入。
   - [x] 修复 `routers/core_v1.py:create_proxy()`：检测磁盘代理缺失并触发重建任务，确保导出始终读取原片（A25-07）。
4. **真测与门禁验收**：
   - [x] 编写 `services/controller/tests/test_s3_commercial_closure.py` 与 `services/worker/tests/test_s3a_worker_diagnostics.py` 实测全部 8 条契约 + `quarantine_days` GC + SAM3 诚实诊断 + A25-05/07/12 + A20-13。
   - [x] 实跑 Controller 目标与回归测试、Worker 全套测试（带 Shotcut `ffmpeg.exe` PATH）、`ruff check --select F,E9,S110`（0 警告）、`gates/anti_reinvent_gate.py --mode full`（`GATE PASS`）。

---

## 5. Phase 3 总监工审出 P0/P1 全量整改闭环清单

| 编号 | 缺陷摘要 | 整改文件 | 验证目标 |
|---|---|---|---|
| P0-1 | `localize_series` 缺 `from`/`voice`/`subtitles`/术语表落盘、`voice_clone` 授权、空成片拦截、裸派单输入 `audio.lip` | `services/worker/adapters/tool_runner.py`、`config/tools.json`、`series_commercial.py`、`routers/s3_commercial.py`、`routers/core_v1.py` | 真实参数直喂 `tool_runner._choose/_command` 0 报错；缺成片 422；缺 `voice_clone` 403；`glossary.json` 可选落盘；`worker_job_commit` 链式派发双输入 `audio.lip` |
| P0-2 | `SeriesProduceReq` / `OneClickReq` 未持久化 9×10×11 矩阵与 `recipe_id` | `routers/series_ops.py`、`studio_schemas.py`、`routers/studio_ext.py` | `scope`/`source`/`strategy`/`recipe_id`/`reference_ids`/`policy` 落盘可读回 |
| P0-3 | `SeriesUpdateReq` 仅合并无法删除词条或清空风格锁 | `routers/series_ops.py` | `replace_glossary=True` 真实删词条；`replace_style_lock=True` 保留 `reference_ids` |
| P0-5 | A25-05 `normalize_vfr_to_cfr` 未接生产 API | `routers/core_v1.py` | `POST /api/v1/assets/{asset_id}/normalize` 真实产出 CFR Vault 资产并写 lineage |
| P1-2 | `routers/publish.py` 幂等冲突检查顺序倒置 | `routers/publish.py` | 先跑 `check_idempotency`，同 key 改账号/文案/封面/定时必回 409 |
| P1-3 | `analysis_depth` 未在 `tools.json` 区分 CLI 参数 | `config/tools.json` | `full_deep` (`--vlm --workers 2`) / `standard` (`--vlm --workers 1`) / `keyframe_summary` (`--no-vlm`) 差异化匹配且保原有 `eyes: "ai"` 与默认 |
| P1-4 | 整剧参考接口缺少 `can_analyze`/`analysis_job_id`/`status` 与跳过原因 | `series_commercial.py` | 补齐 `status` 枚举与 `skipped_analysis_count`/`skipped_analysis_reasons` |
| P1-5 | `GcRunReq` 缺 `quarantine_days` 且未挂载周期安全 GC | `routers/ops.py`、`config/storage.json`、`main.py` | 透传 `quarantine_days`；lifespan 低频周期跑 `run_safe_gc`（异常打 warning，0 `S110`） |
| P1-6 | 补齐反假测的真实执行与契约断言 | `test_s3_commercial_closure.py`、`test_s3a_worker_diagnostics.py` | 全量 Controller + Worker pytest + ruff + anti-reinvent gate 全绿 |
| P0-R1 | `media.breakdown` 非 AI 眼睛模式（`eyes=""`）误匹配 `--vlm` 触发 `/eyes` 403 | `config/tools.json`、`services/worker/tests/test_s3a_worker_diagnostics.py` | 仅 `"eyes": "ai"` 允许 `--vlm` 与 `REA_VLM_*`；非 AI 三档走 `rea-video` 原生 `--no-vlm` / `--no-packaging` / `--no-ocr` |
| P0-R2 | `worker_entry.py` 并发预取线程在 `tmp.replace(blob)` 与 `_prune_evicted_blobs()` 间存在竞态，可能误删刚落盘未入索引的 blob | `services/worker/src/narralume_worker/worker_entry.py` | 新增 `self._cache_lock` 同步 `_fetch_ref_to_cache` 落盘入索引临界区与 `_prune_evicted_blobs()`（HTTP 下载仍保持完全并发） |
