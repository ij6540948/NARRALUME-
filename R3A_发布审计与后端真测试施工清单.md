# R3-A 发布审计升级与后端假 Pass 清剿施工清单（NARRALUME · 叙光）

> 分支：`build/reinforced` ｜ 基准提交：`ee48816`  
> 合规前置：已读取 `C:\Users\eggda\.claude\skills\ecc-senior-builder\SKILL.md`，严格遵守文件边界（仅修改 `scripts/verify_release.py`、`services/controller/tests/test_ops_durability.py`、`services/controller/tests/test_wave3_closure.py` 与本清单；不触碰 `apps/`、`tests/e2e/`、`vendor/`、`spec/`，不执行 `git commit`/`push`）。

---

## 一、自检错误/自研盘点

通过逐行审查 `scripts/verify_release.py`、`services/controller/tests/test_ops_durability.py`、`services/controller/tests/test_wave3_closure.py` 及主控源码，定位到以下 4 类“走过场假审计 / 假 Pass”根因缺陷：

1. **`scripts/verify_release.py` 三大假审缺陷**：
   - **缺失前后端路由真实接线比对**：`_extract_routes` 仅统计路由数量，未跳过 `include_in_schema=False` 兼容薄代理，更未与 `apps/web/src/`、`apps/editor/src/`、`apps/flows/nodes/` 中的真实 URL/模板调用做 AST 交叉比对；前端 0 引用的孤儿用户级路由完全漏检。
   - **前端静态扫描过于肤浅**：`_scan_web_fake_buttons` 仅扫描单行 `onClick={() => {}}` 与 `TODO/FIXME`，未硬检 `window.confirm(`、`document.execCommand(`、裸 `<select`、裸 `<input type="range">`、裸 `<audio controls>`、裸 `<button role="tab">`，也未覆盖多行 JSX 写法。
   - **运行时/生命周期/脱敏核验形同虚设**：原 `redact_ok = (repo / "services/controller/src/narralume_controller/quant_policy.py").is_file()` 只查文件是否存在，不验 `main.py` `lifespan` 是否启动 `inbox_watch` 与 `storage_gc` 周期任务、不验 `helpers.py:emit_event` 是否在入库前调用 `quant_policy.redact_sensitive`、不验 `scheduling.py`/`production.py` 是否调用 `validate_quant_loader` 与 `egress_allowed`、不验 `ClusterPolicyModel` 是否在 `scheduling.py`/`v3_cluster_cognition.py` 中被真实读取。
2. **`services/controller/tests/test_ops_durability.py:195-200` 的 6-lambda 假 Pass**：
   - 原 `test_upgrade_failure_rolls_back_database_and_preserves_user_preferences` 将 `wait_for_db`、`current_revision`、`head_revision`、`_pre_upgrade_snapshot`、`_rollback_upgrade`、`command.upgrade` 全部 monkeypatch 成空 lambda，完全没有触发真实的 `pg_dump` / 磁盘快照生成、`pg_restore` / 数据库换库回滚或 `preferences/` 恢复验证。
   - 同文件 `test_alembic_0001_to_head_downgrade_and_reupgrade_preserves_data` 硬编码仅查找 `runtime/postgres/pgsql/bin`，忽略了环境变量 `NARRALUME_POSTGRES_BIN`（如 `toolcache` 内的真实 PostgreSQL 运行时），导致本可实测的迁移往返测试被静默 skip。
3. **`services/controller/tests/test_wave3_closure.py` 缺少强审计断言**：
   - `test_a30_09_to_a30_14_verify_release_script_runs_clean` 未校验新增的 `route_wiring.ok == True`（`orphan_user_routes == []`）与 `runtime_wiring.ok == True`，无法阻断孤儿用户路由或生命周期脱钩回归。
4. **基线预检即刻暴露的 2 条残留用户级孤儿路由（R2-A 新增、R2-B 并行未接）**：
   - 预检全量 334 条后端路由（跳过 3 条 `include_in_schema=False` 兼容薄代理，剩余 331 条 Schema 路由）：315 条已与前端真实接通，14 条属合法非 UI 机器/协议/动态下载白名单（Worker 通信 8 条 + 内部协议/停机/回调 4 条 + 动态 `download_url` 2 条），**真实揪出 2 条残留用户级孤儿路由**：
     1. `GET /api/v1/platform/backup/pending-confirm`（`services/controller/src/narralume_controller/routers/backup.py:pending_confirm_jobs`）
     2. `POST /api/v1/plugins/{plugin_id}/test-hook`（`services/controller/src/narralume_controller/routers/ops.py:post_plugin_test_hook`）
   - 严禁为凑绿灯将其塞入机器白名单；`verify_release.py` 将如实归入 `orphan_user_routes` 拉红，并将精确明细回传主控安排前端清零。

---

## 二、修复/替换清单

| 编号 | 目标文件 | 缺陷 | 修复方案 |
| :--- | :--- | :--- | :--- |
| R3A-01 | `scripts/verify_release.py` | 缺前后端路由 AST 交叉比对 | 新增 `_audit_route_wiring(repo)`：AST 提取全部路由并跳过 `include_in_schema=False` 兼容代理；完整解析 `apps/web/src/`、`apps/editor/src/`、`apps/flows/nodes/` 中真实字符串与嵌套模板字面量（跳过注释，展开 TS 字面量联合参数，将 `{param}` 正则匹配 `${...}` 路径段并校验多方法覆盖）；仅设明文分类注释的 14 条机器/内部协议/动态下载白名单；其余 0 引用用户路由全部记入 `orphan_user_routes` 并令 `route_wiring["ok"] = False` 拉红 `report["ok"]` |
| R3A-02 | `scripts/verify_release.py` | 前端静态扫描漏检原生控件与禁令 API | 升级 `_scan_web_fake_buttons(repo)`：支持跨行 JSX 扫描，除 `onClick={() => {}}` 与 `TODO/FIXME` 外，硬检 `window.confirm(`、`document.execCommand(`、裸 `<select`、裸 `<input[^>]*type=["']range["']`、裸 `<audio[^>]*controls`、裸 `<button[^>]*role=["']tab["']`，命中即拉红 |
| R3A-03 | `scripts/verify_release.py` | 仅查 `quant_policy.py` 文件存在 | 新增 `_audit_runtime_wiring(repo)`：以 Python `ast` 真实校验 ① `main.py:lifespan` 启动并清理 `inbox_watch.collect_stable_inbox_events` 与 `storage_gc.run_periodic_disk_check` 周期任务；② `helpers.py:emit_event` 在入库 `EventLogModel` / `db.add` 前调用 `quant_policy.redact_sensitive`；③ `scheduling.py`/`production.py`/`v3_cluster_cognition.py` 真实调用 `validate_quant_loader` 与 `egress_allowed`；④ `scheduling.py` 与 `v3_cluster_cognition.py` 真实读取 `ClusterPolicyModel`。同时保持返回 JSON 100% 向后兼容 `wave3_ops.py:get_release_verify` |
| R3A-04 | `services/controller/tests/test_ops_durability.py` | 6-lambda 假 Pass & 忽略 `NARRALUME_POSTGRES_BIN` | 彻底消灭 6-lambda 假 Pass：当 `NARRALUME_POSTGRES_BIN` 或内嵌 Postgres 存在时，起真实隔离 PostgreSQL 实例，跑 `alembic upgrade 0001`、写实表数据与 `preferences/platform.json`，不 mock `wait_for_db`/`current_revision`/`head_revision`/`_pre_upgrade_snapshot`/`_rollback_upgrade`，仅在 `command.upgrade` 注入单一真实中途故障（先真实推进至 `0003` + 提交破坏性表更新/删行 + 篡改 `platform.json` 后抛错），验证真实 `PGDMP` 快照文件生成、`pg_restore` 回滚回 `0001` 且表数据与用户偏好 100% 完好；无 Postgres 时走真实 SQLite 磁盘文件快照（`sqlite3.Connection.backup`）+ 真实文件回滚分支。同步改进 Postgres 路径探测使 Alembic 往返测试也能命中 `NARRALUME_POSTGRES_BIN` |
| R3A-05 | `services/controller/tests/test_wave3_closure.py` | 缺 `route_wiring` / `runtime_wiring` 强断言 | 在 `test_a30_09_to_a30_14_verify_release_script_runs_clean` 补充 `manifest["route_wiring"]["ok"] is True`、`manifest["route_wiring"]["orphan_user_routes"] == []`、`manifest["runtime_wiring"]["ok"] is True` 断言，确保任何孤儿用户路由或生命周期脱钩立即失败 |

---

## 三、成熟开源替换调研

本任务仅涉及发布静态/AST 审计脚本与后端集成测试改造，严格遵循“零自研 + 复用阶梯（标准库 → 已装锁定开源依赖 → 必要集成胶水）”，不引入任何新的自研算法或外部未锁依赖：

| 能力域 | 选用方案 | 来源与锁定状态 | 理由 |
| :--- | :--- | :--- | :--- |
| Python 源码路由与调用链静态核验 | Python 标准库 `ast` + `re` | CPython 3.12 stdlib | 官方完整语法树解析，精确识别装饰器参数、函数调用顺序与变量流向，零额外依赖 |
| PostgreSQL 真实迁移与快照回滚 | 官方 PostgreSQL (`initdb`/`pg_ctl`/`createdb`/`pg_dump`/`pg_restore`) + `alembic` + `sqlalchemy` + `psycopg` | 已在 `locks/runtime-binaries.json` 与 `services/controller/pyproject.toml` 锁定 | 直接驱动真实生产同款数据库与二进制工具，零 mock 假象 |
| 无 Postgres 环境磁盘文件热快照回滚 | Python 标准库 `sqlite3.Connection.backup` + `shutil.copytree` | CPython 3.12 stdlib | SQLite 官方在线一致性磁盘备份 API，确保无 Postgres 节点也能真实落盘快照与文件回滚 |
| 静态质量与防回归门禁 | `ruff`、`ast-grep-cli`、`pytest`、`gates/anti_reinvent_gate.py` | 仓库既有门禁体系 | 覆盖语法、反硬编码规则、反自研规则与端到端行为实证 |

---

## 四、定稿施工清单与实测回执

1. **阶段 1（前置建档）**：
   - [x] 读取 `ecc-senior-builder/SKILL.md`，盘清全仓 334 条路由、前端 97 个文件静态现状与 `db.py` 回滚真实调用链。
   - [x] 编写本 4 节施工清单 `R3A_发布审计与后端真测试施工清单.md`。
2. **阶段 2（升级 `scripts/verify_release.py`）**：
   - [x] 实现 `_audit_route_wiring(repo)`（跳过 3 条 `include_in_schema=False` 兼容薄代理、真实解析前端 100 个文件 URL/模板与 TS 字面量联合参数、显式分类 14 条非 UI 机器/协议/动态下载白名单、2 条孤儿用户路由真实拉红）。
   - [x] 升级 `_scan_web_fake_buttons(repo)`（跨行 JSX + 全部 8 类硬检规则：空 `onClick`、`TODO/FIXME`、`window.confirm`、`document.execCommand`、裸 `<select`、裸 `range`、裸 `<audio controls>`、裸 `<button role="tab">`）。
   - [x] 实现 `_audit_runtime_wiring(repo)`（4 项真实 AST 运行时/生命周期/脱敏/策略校验全部实证通过）。
   - [x] 保持 `build_release_audit()` JSON 与 `wave3_ops.py:get_release_verify`（实测 HTTP 200）100% 向后兼容。
3. **阶段 3（重构 `test_ops_durability.py` 与更新 `test_wave3_closure.py`）**：
   - [x] 消灭 `test_ops_durability.py` 6-lambda 假 Pass，实现真实 PostgreSQL `pg_dump`+`pg_restore` 失败回滚主路径（实跑通过）与真实 SQLite 磁盘快照回滚降级路径（实跑通过）；同步支持 `NARRALUME_POSTGRES_BIN` 使 Alembic 0001↔head 往返测试也实跑通过（0 skip）。
   - [x] 在 `test_wave3_closure.py` 补充 `route_wiring.ok == True`（`orphan_user_routes == []`）与 `runtime_wiring.ok == True` 强断言。
4. **阶段 4（全量门禁与实测验证）**：
   - [x] `services/controller/.venv/Scripts/python.exe scripts/verify_release.py` -> `VERDICT: BLOCKED`（`EXIT=1`），真实揪出 2 条 R2-A 新增未接线用户级路由：`GET /api/v1/platform/backup/pending-confirm`（`backup.py:pending_confirm_jobs`）、`POST /api/v1/plugins/{plugin_id}/test-hook`（`ops.py:post_plugin_test_hook`）；其余全部审计项（Locks / Web Static Scan 97 文件 0 违规 / Runtime Wiring 4/4 / Adapters 30/30）全部 `True`。
   - [x] `services/controller/.venv/Scripts/python.exe gates/anti_reinvent_gate.py --mode full` -> `GATE PASS`（`EXIT=0`）。
   - [x] `uvx -q ruff check scripts/verify_release.py services --select F,E9 --exclude .venv` -> `All checks passed!`（`EXIT=0`）。
   - [x] `uvx -q --from ast-grep-cli ast-grep scan scripts/verify_release.py services/controller/tests/test_ops_durability.py services/controller/tests/test_wave3_closure.py` -> 0 违规（`EXIT=0`）。
   - [x] 导出 `G:\FilmForge\toolcache\env.sh` 后实跑 `pytest services/controller/tests/test_ops_durability.py services/controller/tests/test_wave3_closure.py` -> **16 passed, 1 failed**（`test_ops_durability.py` 10/10 全过，含真实 PostgreSQL 往返与 `pg_dump`/`pg_restore` 故障回滚；另单独验证 SQLite 磁盘快照降级分支 1/1 通过；`test_wave3_closure.py` 6/7 通过，唯独 `test_a30_09_to_a30_14_verify_release_script_runs_clean` 按强门禁预期在 2 条残留孤儿用户路由处真实红灯拦截）。
