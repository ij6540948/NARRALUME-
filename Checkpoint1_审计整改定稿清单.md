# Checkpoint 1 审计整改定稿清单（2026-12-24，基线 `7eff84d`）

## 一、自检错误与自研盘点

1. **两项真实 CI 红灯（非账单问题）**：
   - `test_each_stage_keeps_its_own_toolbox` 写死 39 个环节，而 `config/toolbox.json` 已合法扩展至 48 个环节（全部 `path` 均在 `config/director.json` 有效）。
   - `test_blind_comparison_sets_the_default` 期望 `{"side", "state", "preview_url"}`，而 `blind.py` 为并排对比新增了 `asset_id`（`apps/web/src/components/Blind.tsx` 实际使用），需同步断言模型名与模型 ID 均未泄漏。
2. **F01 批次审批、预算、孤儿计数与恢复**：
   - `_batch` 用 `len(run.job_ids)` 而非真实存在的 `len(items)` 计算 `missing`，出现孤儿 ID 时仍可能返回 `SUCCEEDED`。
   - `preview_production` 未将 `req.budget`（`video_seconds` / `max_variants`）并入 `over` 判定。
   - `start_production_run` 未校验非空 `approval_id`、未把 `plan.budget` 传入 `open_run`、未对历史不完整批次补缺、未返回 `event_cursor`。
   - `start_batch` 使用 `REJECT_DUPLICATE`，导致失败/终止批次无法安全重开；`BatchWorkflow` 子流程未显式 `REJECT_DUPLICATE` 防重。
3. **F02 / F03 资格过期、交活完整性、租约与幂等**：
   - `QualificationModel.expiry` 在 `worker_lease`、`scheduling._abilities`、`production.can_do`、`publish.add_account` 中均未过滤过期记录。
   - `register_qualification` 未绑定已注册执行机的 `gpu_uuid` 与 `pool`，也未拒绝空 `evidence_hash`。
   - `worker_lease` 未锁任务行、未拦截 `paused` 与非目标 `worker_id`，且 `video` 池传入空 `active_leases=set()`。
   - `worker_job_events` 未锁行、未校验 `job.worker_id`、未拦截终态/直接报 `succeeded`、未对重复/乱序 `seq` 去重。
   - `worker_job_commit` 未锁行、无幂等重放保护、未校验 `worker_id`/输出文件存在/项目归属/SHA256 一致性/非空输出。
   - `create_job` 在 `launch_job` 之后才保存幂等记录；`create_shot_take` 可能重复插入 `TakeModel`；`create_takes` 缺少整批原子事务与批次幂等键。
4. **F04 客观可交付性与主观审片分层**：
   - `quality.passed` 未阻止标记为 `hard` 的客观故障被 AI 审片覆盖。
   - `quality.delivery` 未验证磁盘成片文件存在及 SHA256 一致性，且 `seen` 优先级高于 `checking` 和文件缺失。
   - `film_seen` 未绑定 `seen_asset_id`，也未拦截 `checking` 或文件缺失状态。
5. **F05 共享资产与物理文件清理安全**：
   - `edited._clear` 仅避开本项目活跃任务的 `input_assets`，未保护跨项目活跃任务、`outputs`、项目 `film`、历史 `RevisionModel`/`TakeModel`/`ShotModel` 引用，也未排除未提交的 `UploadSessionModel`。
   - `library._places`/`purge_assets` 未保护活跃任务引用与未提交上传会话。
   - `edited._draw` 的 `alive(done)` 收到相同进度值也会重置卡死计时器。
6. **F06 发布防重与回执可靠性**：
   - `_sent` 依赖 `AssetModel` 仍存在，删除资产记录会丢失同 SHA256 防重；未在任务 `params` 持久化 `asset_sha256`。
   - `PublishReq` 缺少 `idempotency_key`；未核对 `req.project_id` 与成片归属；带时区定时时间未按本地时区换算。
   - 多账号 `asyncio.gather` 部分失败时直接抛第一个异常，丢失其余账号状态。
7. **F07 局域网权限范围、上传完整性、Range 与 CSRF**：
   - `paired_worker` 未校验令牌过期时间（`token_max_age_days`）；`lan_guard` 未阻止本机跨站 `POST/PUT/PATCH/DELETE`（CSRF）。
   - `pairing_redeem` 未拒绝空 `nonce` 与重放 `nonce`。
   - `commit_upload` 未拦截重复提交、SHA256 不匹配、大小不匹配与执行机跨项目上传。
   - `get_asset_content` 未将远端执行机限制在其活跃租约关联的资产范围内；`Range` 解析缺少格式与 416 越界校验。

盘点结论：**以上全部属于叙光最小集成边界（鉴权、数据校验、数据库事务锁、状态机映射、产物回写），无任何自研专业引擎或算法。**

## 二、修复与替换清单

| 编号 | 文件 | 最小改动 |
| --- | --- | --- |
| CI-1 | `services/controller/tests/test_contracts_86.py` | `toolbox` 断言改为与配置一致并核对所有 `path` 有效 |
| CI-2 | `services/controller/tests/test_contracts_86.py` | 盲比断言含 `asset_id` 并显式断言无模型名/ID 泄漏 |
| F01 | `routers/v3_viral_factory.py`, `adapters/orchestrator_bridge.py`, `adapters/production_workflows.py` | 真实 `items` 计 `missing`、绑定 `req.budget`、非空 `approval_id`、补缺历史批次、返回 `event_cursor`、Temporal `ALLOW_DUPLICATE_FAILED_ONLY` + 子流程 `REJECT_DUPLICATE` |
| F02 | `routers/core_v1.py`, `routers/v3_cluster_cognition.py`, `scheduling.py`, `production.py`, `routers/publish.py` | 过滤过期资格、绑定登记机身份、锁任务行与 `active_leases`、事件 `seq` 去重与禁直接 `succeeded`、交活强校验输出/SHA/归属与幂等重放 |
| F03 | `routers/core_v1.py` | `create_job` 事务内写幂等；`create_shot_take` 去重；`create_takes` 整批原子事务与 `idempotency_key` |
| F04 | `quality.py`, `routers/core_v1.py` | 保留 `test_ai_has_the_last_word`，叠加 `hard` 客观阻断、`hard_missing` 文件校验、`checking > hard_missing > seen > wrong` 优先级、`seen_asset_id` 绑定 |
| F05 | `edited.py`, `routers/library.py` | 保护跨项目活跃任务/历史版本/成片引用及未提交上传；`_draw` 仅进度递增重置计时器 |
| F06 | `routers/publish.py` | 持久化 `asset_sha256`、请求 `idempotency_key`、归属校验、带时区本地换算、部分失败返回 `partial_errors` |
| F07 | `worker_auth.py`, `routers/core_v1.py` | 令牌过期、本机 CSRF 防护、nonce 重放拦截、上传完整性与执行机项目范围、资产租约范围隔离、Range 400/416 校验 |

## 三、成熟开源替换调研

本批问题均为控制器与数据库/调度集成边界，全部复用仓库已锁定的头部成熟组件，不新增依赖、不修改任何 `vendor/` 上游源码：
- **SQLAlchemy / PostgreSQL 18.7**：`SELECT ... FOR UPDATE`（`with_for_update()`）处理并发锁与事务原子性。
- **Temporal Python SDK (`temporalio`)**：原生 `WorkflowIDReusePolicy.ALLOW_DUPLICATE_FAILED_ONLY`、`REJECT_DUPLICATE`、`WorkflowAlreadyStartedError` 处理批次重开与子流程防重。
- **FastAPI**：原生 `Depends`、`request.state`、`HTTPException` 处理鉴权范围、CSRF 与 400/401/403/409/416/422 状态码。
- **FFmpeg / ffprobe & SHA256 Vault**：保持已有媒体探测与内容寻址，不重写任何媒体或推理逻辑。

## 四、定稿施工清单

1. 修复 2 条 CI 红灯断言（`test_contracts_86.py`）。
2. 完成 F01（`v3_viral_factory.py`、`orchestrator_bridge.py`、`production_workflows.py`）。
3. 完成 F02 / F03（`core_v1.py`、`v3_cluster_cognition.py`、`scheduling.py`、`production.py`、`publish.py`）。
4. 完成 F04（`quality.py`、`core_v1.py`）。
5. 完成 F05（`edited.py`、`library.py`）。
6. 完成 F06（`publish.py`）。
7. 完成 F07（`worker_auth.py`、`core_v1.py`）。
8. 增补覆盖 F01–F07 正反例的合同测试，运行 `gates/anti_reinvent_gate.py --mode seed`、`ruff check`、完整 `pytest`；执行 OpenReel 后台导出诊断探针并输出中文实证总结。

## 五、验收结果（2026-12-24，本地实测）

- **物理防自研与基线门禁**（`gates/anti_reinvent_gate.py --mode seed`）：`GATE PASS`（全部 25 个适配器 ≤ 300 非空行、85 源复用白名单与原基线 5 套门禁全过）。
- **静态语法检查**（`uvx ruff check services --select F --exclude .venv`）：通过（0 报错）。
- **主控合同与 F01–F07 集成回归**（`services/controller pytest -q`）：**55/55 通过**（含修复的 `test_each_stage_keeps_its_own_toolbox`、`test_blind_comparison_sets_the_default` 及新增 `test_checkpoint1_f01_to_f07_hardening`）。
- **受影响真浏览器界面检查**（`apps/web` `npx vite build` + Playwright 10 条）：构建通过且 `dist/editor` 保留完整；**9/10 通过**（`发布到平台`、`爆款变体`、`导出：`、`成片配别的语言`、`盲比`、`模型：能关能开`、`工作台：几张图`、`素材剪成片子`、`设置：配对码` 全过），1 条老问题失败（`两个本地视频引擎` 点击 `kit-engine-wangp` 后 `aria-checked` 仍为 `false`，与本轮后端改动无关，保留记录不扩大修改）。
- **剪辑台导出真线探针**（`pytest tests/line -k editing_desk`）：**1/1 通过**（37.01 秒，本机 OpenReel 后台导出 + MLT 合成端到端通过）。
- **未验证项**：真显卡出片、真外接 AI 写稿/审片/翻译、真平台扫码发布、六机与辅助机并发、真断电/断网中断、云端 GitHub Actions（受账号账单限制未运行）。

