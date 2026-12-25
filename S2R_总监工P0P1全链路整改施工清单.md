# S2R 总监工 P0-1..P0-6 + P1-1..P1-6 全链路整改施工清单

- 仓库与分支：`G:\FilmForge\NARRALUME-`（`build/reinforced`，基于 `45ca04a` + S2A 后端闭环）
- 文件边界（与 S2B 严格互斥）：仅修改 `services/controller/`、`config/` 与本清单文档；严禁触碰 `apps/web/`、`services/worker/`、`vendor/`、`.claude/`、`.codex/`、`.serena/`、`spec/` 及 8765 端口；不执行 `git commit` / `git push`。
- 物理防自研门禁：所有适配器文件非空有效代码严格 `<= 280` 行（物理红线 300 行），零写死路径/盘符/主机名/内网 IP，零 `ruff F,E9,S110` 告警，`gates/anti_reinvent_gate.py --mode full` 必须 `GATE PASS`。

---

## 1. 自检错误/自研盘点

对 `services/controller/` 与 `config/` 全链路逐项核查，定位以下 12 处真实缺陷（6 个 P0 阻断项 + 6 个 P1 高优闭环项），并核查是否存在自研重型代码：

| 编号 | 严重度 | 现状缺陷与根因定位 | 涉及文件 | 是否存在自研引擎 |
|---|---|---|---|---|
| **P0-1** | P0 | 只读查询接口 `GET /api/v1/projects/{pid}/shots/{sid}/takes`（`list_shot_takes`）误加 `if shot.locked: raise HTTPException(409)`，导致已锁定镜头无法查看历史版本。 | `routers/core_v1.py:1730-1737` | 否（锁守卫错放至读路径） |
| **P0-2** | P0 | `SeriesProductionWorkflow` 用确定性子流程 ID `series-{sid}-ep-{num:04d}-g{gen}` 启动 `ProductionWorkflow`，但 `prepare_episode_run` 未入库该 `workflow_id`（`orchestrator_meta` 仅有 `{"engine": "temporal"}`），且 `core_v1.py`（`_control_run`/`_stop_run`）、`production.py`（`redo_job`/`launch_run`）、`backup.py` 全部硬编码用 `run.id` 给 Temporal 发信号/停机/续跑，导致剧集子流程无法被 API 审批、暂停、恢复或停止。 | `adapters/series_workflows.py`, `adapters/orchestrator_bridge.py`, `series_activities.py`, `production.py`, `routers/core_v1.py`, `backup.py` | 否（Temporal ID 未对齐） |
| **P0-3** | P0 | `SeriesProductionWorkflow` 仅检查 `len(self.completed_ids) >= pilot_after`，未在派发前受 `len(completed_ids) + len(active) < pilot_after` 约束，当 `max_active_episodes > pilot_gate_after` 时会在试播门禁前提前派发超额分集。 | `adapters/series_workflows.py:148-155` | 否（编排状态机条件疏漏） |
| **P0-4** | P0 | `ai_client.record_quota_cooldown` 仅按 `(pid, account_slot, session_id)` 单键写入冷却表，当单集带 `session_id=str(cwd)` 触发 429 时，其他分集（不同 `cwd`）、`evaluate_supply_readiness()` 和 `route_cognition_session()` 查 `(pid, slot, "")` 均看不到限流冷却。 | `adapters/ai_client.py:72-86` | 否（冷却键粒度过窄） |
| **P0-5** | P0 | ① `FlowBatchWorkflow` 调用的 `execute_flow_batch_item` 在 `add_job` 后立刻把 item 标记为 `succeeded`（假成功，未等真实子任务执行）；② `FlowScheduledRunWorkflow` 的 `execute_flow_schedule_tick` 仅写事件日志未真正派发目标 workflow/job；③ `routers/flows.py` 在 `create_flow_batch`/`create_flow_schedule`/`delete_flow_schedule` 静默吞掉 `(OrchestratorUnavailable, RPCError)`，Temporal 宕机仍返回 200 且删排程会遗留幽灵 Schedule。 | `adapters/series_workflows.py`, `series_activities.py`, `flow_ops.py`, `routers/flows.py` | 否（空转活动 + 静默吞错） |
| **P0-6** | P0 | ① `routers/touchup.py` 未校验副素材 `extra`（`req.with_id`）；② `config/touchup.json` 中 `new_camera`/`reframe_follow`/`swap_person_image`/`talk`/`speech`/`upscale_video`/`smooth`/`restore`/`steady`/`tighten`/`by_words`/`highlights`/`previz`/`rework` 等像素/人脸/声音工具缺失 `rights: true` 与 `required_scopes`；③ `rights.build_rights_record` 未对 `permission` 做白名单拦截且未锁定 `unverified_local` 导致可自提权；④ `assert_reference_can_analyze` 在 `source_asset_id` 非空时漏检 `"analyze" in scopes`；⑤ `assert_publish_allowed` 仅检查 `_linked_references` 漏检时间线 `unverified_local` 素材与封面 `cover_id`；⑥ `core_v1.py`（`use_own_media_for_shot`/`use_own_sheet`）与 `sound.py`（`POST /music` 带 `asset_id`）缺失权属校验。 | `config/touchup.json`, `rights.py`, `routers/touchup.py`, `routers/publish.py`, `routers/core_v1.py`, `routers/sound.py` | 否（策略校验覆盖不全） |
| **P1-1** | P1 | `quality._record()` 在生产成片质检回写路径仅调用旧版 `look()`，未接入 `check_film(path, delivery_profile=...)` 与真实 FFmpeg `ebur128` 响度测量，未落盘 `delivery_profile` / `loudness` 到 `project.settings["film"]` 与 `delivery()`，`_more()` 与 `delivery()` 未按 `delivery_profiles` 的 `run_lips`/`run_asr` 开关执行。 | `quality.py` | 否（已封装 FFmpeg `ebur128` 适配器未接入生产主路径） |
| **P1-2** | P1 | `authorized_analysis_only` 仅把 `analysis_sandbox_policy="purge_media_after_analysis_retain_abstract_only"` 记入参数，拆解任务完成后未自动执行沙盒原片/代理物理清理，`viral.break_down()` 也未透传该策略字段。 | `rights.py`, `viral.py` | 否（清理钩子缺失） |
| **P1-3** | P1 | `revoke_reference_rights` 在 `stop_future_only` 模式下在源素材上设置 `rights_revoked=True`，而 `_upstream_revoked` 未区分 `revoke_scope` 与 `revoked_at` 时间戳，导致 `stop_future_only` 误封杀撤权前已存在的下游派生素材。 | `rights.py:134-146,184-229` | 否（分级撤权判定条件缺失） |
| **P1-4** | P1 | ① `produce_series` 校验了 `queue_series_ids` 但未传入 `SeriesProductionWorkflow`，完结后未自动串联下一部排队剧集；② `reconcile_change` 确认执行后仅写审计事件，未真正把受影响分集未锁定镜头标脏（`needs_reshoot`）及落盘 `reconcile_revision` / `dirty_scenes.json`；③ `control_series` 用 `suppress(OrchestratorUnavailable, RPCError)` 静默吞错且先改 DB 后发信号造成 DB 与 Temporal 脑裂。 | `adapters/series_workflows.py`, `series_activities.py`, `routers/series_ops.py` | 否（串联/标脏/错报闭环缺失） |
| **P1-5** | P1 | 第 7 处（`adapters/project_bundle.py:137` 离线打包导出）与第 8 处（`routers/desk.py:417` 复制项目）仍仅查 `CharacterBibleModel.project_id == proj.id`，未走 `series_ledger.series_characters(db, proj)`，导致分集导出/复制丢失剧集级角色、声线与 LoRA 继承。 | `adapters/project_bundle.py`, `routers/desk.py` | 否（遗漏 2 处跨集查询） |
| **P1-6** | P1 | `Director._ask()` 当 `role=""` 时绕过 `resolve_provider_slot`；`resolve_provider_slot` 未接收 `requires_pictures` 导致带图回退可能选到不支持 `pictures` 的客户端（如 `gemini`）；`independent` 任务首次命中 429 抛出 `AIQuotaError` 后未当场切换至同授权池下一健康 CLI。 | `adapters/ai_client.py`, `adapters/ai_director.py` | 否（路由回退闭环缺口） |

- **适配器非空行数自查（改造前基线）**：
  - `ai_client.py`: 246 行；`ai_director.py`: 234 行；`series_workflows.py`: 201 行；`production_workflows.py`: 199 行；`orchestrator_bridge.py`: 223 行；`quality.py`: 166 行；`project_bundle.py`: 257 行。全部满足 `<= 280` 行红线，改造后继续严控所有适配器 `<= 280` 行。

---

## 2. 修复/替换清单

1. **P0-1（`routers/core_v1.py`）**：删除 `list_shot_takes` 中的 `if shot.locked: raise 409`；保留全部写路径（`update_shot`、`delete_shot`、`POST /takes`、`POST /projects/{pid}/takes`、`POST /media`、`POST /select`）的锁拦截。
2. **P0-2（`adapters/series_workflows.py`、`adapters/orchestrator_bridge.py`、`series_activities.py`、`production.py`、`routers/core_v1.py`、`backup.py`）**：
   - `SeriesProductionWorkflow` 将 `self.generation` 传入 `prepare_episode_run(series_id, ep_pid, policy, generation)`；
   - `prepare_episode_run` 计算 `child_id = deterministic_episode_workflow_id(series_id, ep_num, generation)`，写入 `run.orchestrator_meta["workflow_id"] = child_id` 并返回 `workflow_id`；
   - `production.py` 新增 `run_workflow_id(run: WorkflowRunModel) -> str`，统一替换 `core_v1.py`（`_control_run`/`_stop_run`）、`production.py`（`redo_job`/`launch_run`）、`backup.py`（`restore` 挂起与续跑）全部 Temporal 调度 ID；`orchestrator_bridge.start_production` 支持可选 `workflow_id`。
3. **P0-3（`adapters/series_workflows.py`）**：在 `pilot_after > 0 and "pilot" not in self.approved_gates` 时，先判断 `len(self.completed_ids) + len(active) >= pilot_after` 即停止派发新分集，执行 `_drain_active(cancel_children=False)` 后进入 `WAITING_GATE:pilot` 等待 `approve_gate("pilot")` 或 `cancel_series`。
4. **P0-4 + P1-6（`adapters/ai_client.py`、`adapters/ai_director.py`）**：
   - `record_quota_cooldown` 始终同时记录槽位级 `(pid, slot, "")` 与会话级 `(pid, slot, session_id)`；
   - `resolve_provider_slot` 增加 `requires_pictures: bool = False`，带图回退严格筛选 `director.json` 中配置了 `pictures` 的已安装健康客户端；
   - `Director._ask()` 统一经 `resolve_provider_slot(self.cfg, role or "director", session_id=session_id, requires_pictures=bool(pictures))` 路由（并将 `self.client` 改为与 `self.cfg["clients"][self.cfg["active"]]` 同步的属性以兼容测试覆写）；`independent` 任务命中 `AIQuotaError` 立即回退至同授权池下一健康 CLI（绝不切付费 API），`context_sticky` 严禁静默降级直接抛出 `AIQuotaError`。
5. **P0-5（`adapters/series_workflows.py`、`series_activities.py`、`flow_ops.py`、`routers/flows.py`）**：
   - `FlowBatchWorkflow` 拆为 `prepare_flow_batch_item` → 真实子工作流 `JobWorkflow.run` / `ProductionWorkflow.run` → `finalize_flow_batch_item(batch_id, item_id, ok, detail)`，仅真实子流程成功才记 `succeeded`；
   - `FlowScheduledRunWorkflow` 的 `execute_flow_schedule_tick` 改为真实异步派发（`series_id` → `SeriesProductionWorkflow`，`capability` → `JobModel` + `launch_job`，否则项目 `open_run` + `launch_run`），返回 `launched_workflow_id` / `run_id` / `last_run_at` / `next_run_at`；
   - `routers/flows.py` 移除 `create_flow_batch`/`create_flow_schedule`/`delete_flow_schedule` 静默吞错，Temporal 失败一律抛 503；`create_flow_schedule` 失败回滚 DB；`delete_flow_schedule` 先删 Temporal Schedule（`NOT_FOUND` 视作已删）再删 DB 行。
6. **P0-6 + P1-2 + P1-3（`config/touchup.json`、`rights.py`、`viral.py`、`routers/touchup.py`、`routers/publish.py`、`routers/core_v1.py`、`routers/sound.py`）**：
   - `routers/touchup.py` 对主素材 `given_assets` 和副素材 `extra`（音频校验 `voice_clone`，图/视校验 `pixel_reuse`）双校验；
   - `config/touchup.json` 全组所有像素/人脸/声音/裁剪/改编工具补齐 `rights: true` 与精确 `required_scopes`（纯分析工具 `transcribe`/`read` 设为 `["analyze"]`）；
   - `rights.build_rights_record` 强制白名单校验（未知 `permission` 抛 422）并封死 `unverified_local` 自提权（超范围抛 422）；`assert_reference_can_analyze` 无论 `source_asset_id` 是否存在均校验 `"analyze" in scopes`；`assert_publish_allowed` 全量校验时间线所有素材（含 `unverified_local`）及 `cover_asset`；`core_v1._own_media` 与 `sound.music(asset_id)` 接入 `rights.assert_assets_allowed`；
   - `revoke_reference_rights` 与 `_upstream_revoked` 严格区分 `stop_future_only`（按 `revoked_at` 放行撤权前既有派生素材、拦截未来复用与分析）与 `invalidate_derived`（封杀全部像素派生素材、始终保留独立原创作品）；
   - 新增 `rights.cleanup_analysis_sandbox(db, ref)`，并在 `viral.break_down` 透传 `analysis_sandbox_policy`、在 `viral._breakdown` 拆解完成后自动清理临时媒体与代理文件，100% 保留 `analysis_data` 与 `video_md`。
7. **P1-1（`quality.py`）**：在 `quality._record()` 成片分支接入 `check_film(film_path, files=files, delivery_profile=...)`（含真实 FFmpeg `ebur128` 响度测量），将 `delivery_profile`、`loudness`、`applied_checks` 落盘 `project.settings["film"]` 并由 `delivery()` 返回；`_more()` 与 `delivery()` 遵循 `config/quality_policy.json` 中对应 profile 的 `run_lips`/`run_asr` 开关。
8. **P1-4（`adapters/series_workflows.py`、`series_activities.py`、`routers/series_ops.py`）**：
   - `produce_series` 传入 `queue_series_ids`，`SeriesProductionWorkflow` 在 `continue_as_new` 中保持并在 `SUCCEEDED` 后执行 `trigger_next_queued_series` 自动启动下一排队剧集；
   - `reconcile_change` 执行时将受影响分集未锁定镜头标记 `status="needs_reshoot"`（绝不动锁定镜头），持久化 `reconcile_revision` 并在存在导演目录时写入 `dirty_scenes.json`，返回 `marked_shot_ids`；
   - `control_series` 删除 `suppress(OrchestratorUnavailable, RPCError)`，先发 Temporal 信号成功后再更新 DB，Temporal 不可用时抛 503 不改 DB。
9. **P1-5（`adapters/project_bundle.py`、`routers/desk.py`）**：将 2 处 `CharacterBibleModel.project_id` 单集查询替换为 `series_ledger.series_characters(db, proj)`，同时将继承角色参考图/声音素材纳入导出与复制关联资产。

---

## 3. 成熟开源替换调研

本轮整改严格遵循“零自研”铁律，全部底层能力 100% 复用仓库已锁定的高星成熟开源组件，仅编写胶水集成与策略接线：

| 领域 | 候选成熟开源对比 | 选定方案（已锁版本） | 胶水职责 |
|---|---|---|---|
| 多集长跑 / 批处理 / 定时编排 | Temporal (`temporalio`) vs Celery vs Dramatiq | **Temporal (`temporalio` >= 1.7)**（仓库已锁定，原生 ChildWorkflow / Signal / Query / Schedule / Continue-As-New） | 仅做 Workflow 状态机胶水与 DB Activity 同步，零自研调度器 |
| 血缘图谱与分级撤权传播 | NetworkX (`networkx`) vs 自写 BFS/DFS | **NetworkX (`networkx.DiGraph` + `nx.ancestors` / `nx.descendants`)**（仓库已锁定） | 复用既有 `lineage._dependency_graph(db)` 进行上游撤权与下游失效判定 |
| 响度与交付质检 | FFmpeg `ebur128` (`runtime/shotcut/Shotcut/ffmpeg`) vs `pyloudnorm` | **Shotcut 内置 FFmpeg `ebur128` + `ffprobe` / `libvmaf`**（仓库已锁定，原生支持 EBU R128 / ITU-R BS.1770 集成响度与真峰值） | `quality._record()` 直接调用 `check_film` → `adapters.quality.measure_loudness_ebur128` |
| Cron 计算与时区 | `croniter` + Python stdlib `zoneinfo` | **`croniter` + `zoneinfo`**（仓库已锁定） | 用于定时排程下次触发时间与 Temporal Schedule 对齐 |
| 多授权 CLI 并发与回退 | `psutil` + `jmespath` + `tenacity` + stdlib `threading.BoundedSemaphore` | **仓库已锁定依赖** | 按 `(provider, slot)` 限并发、记录全局槽位 429 冷却、多模态能力感知回退 |

结论：无需引入任何新的第三方包，无需改动 `pyproject.toml` 或 `vendor/`，零自研引擎代码。

---

## 4. 定稿施工清单

按依赖顺序分 6 步推进，每步改完即时做静态与测试验证：

- **步骤 1（编排核心 P0-2 / P0-3 / P0-5 / P1-4）**：
  - 修改 `adapters/orchestrator_bridge.py`、`adapters/series_workflows.py`、`series_activities.py`、`production.py`、`flow_ops.py`、`routers/flows.py`、`routers/series_ops.py`、`routers/core_v1.py`（含 P0-1）、`backup.py`。
- **步骤 2（多 AI 槽位冷却与回退 P0-4 / P1-6）**：
  - 修改 `adapters/ai_client.py`、`adapters/ai_director.py`。
- **步骤 3（全链路权属、分级撤权与沙盒清理 P0-6 / P1-2 / P1-3）**：
  - 修改 `config/touchup.json`、`rights.py`、`viral.py`、`routers/touchup.py`、`routers/publish.py`、`routers/core_v1.py`、`routers/sound.py`。
- **步骤 4（生产质检 profile 与真实 ebur128 P1-1 + 跨集角色继承 P1-5）**：
  - 修改 `quality.py`、`adapters/project_bundle.py`、`routers/desk.py`。
- **步骤 5（既有测试适配与真实集成测试套件 `test_s2r_p0_p1_remediation.py`）**：
  - 更新 `test_s1_series_orchestration.py`（`_act_prep` 接 `generation`）、`test_c1a_closure.py`（mock Temporal batch/schedule 调用以适配 P0-5 严格 503）、`test_c3_fault_and_ops.py`（自制基准素材声明 `rights_basis="owned"` 以适配 P0-6）；
  - 新增 `services/controller/tests/test_s2r_p0_p1_remediation.py`，实测覆盖 P0-1..P0-6 与 P1-1..P1-6 全部真实闭环（含真实 Temporal `WorkflowEnvironment.start_time_skipping()` 与真实 FFmpeg `ebur128`，所有 `handle.result()` 均包 `asyncio.wait_for(..., timeout=30.0)`）。
- **步骤 6（全量门禁与回归验证）**：
  - `pytest tests/test_s2r_p0_p1_remediation.py tests/test_s1_series_orchestration.py tests/test_s2_hypit_authority_and_ops.py -v`
  - `pytest tests/ --ignore=tests/test_pg_stress_c1.py --ignore=tests/test_contracts_86.py -q`
  - `ruff check --select F,E9,S110` 检查所有修改/新增文件（0 告警）
  - 核查所有改动适配器非空行 `<= 280`
  - `gates/anti_reinvent_gate.py --mode full`（必须 `GATE PASS`）
