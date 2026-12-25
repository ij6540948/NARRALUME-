# S4A 打包清单与真机闭环施工清单

> 任务范围：NARRALUME（`build/reinforced`，基线 HEAD `d607146`）S4A 打包完整性修复与实测、PostgreSQL 真实库契约与压测、诚实销项更新，以及 Step 9 实体 6 卡真机验收与参数校准 Runbook。
> 严格文件边界：仅修改 `packaging/narralume-controller.spec`、`packaging/narralume-worker.spec`（及确需修正时的 `.iss`）、通过 `mark.py` 更新 `spec/施工清单.csv`，新建 `docs/STEP9_PHYSICAL_6GPU_RUNBOOK.md` 与本施工清单；不触碰业务源码、前端、`config/`、`vendor/`、8765/17496/17233/18102 端口，不执行 `git commit`/`git push`。

---

## 一、盘家底与差异核对（现状基线）

1. **PyInstaller 打包规格缺口**
   - `packaging/narralume-controller.spec`：
     - `datas` 当前仅收集 `config/*.json`，遗漏 `config/*.yaml`（`temporal-server.yaml`、`temporal-dynamic.yaml`、`trendradar.yaml`）以及 `config/flows/` 目录（若运行期读取则需核查）。
     - `hiddenimports` 缺失大量后续阶段新增的路由器（`routers.flows`、`routers.studio_ext`、`routers.series_ops`、`routers.hypit_ops`、`routers.s3_commercial`、`routers.tus_upload`、`routers.voice`、`routers.backup`、`routers.blind`、`routers.chapters`、`routers.clips`、`routers.color_motion`、`routers.continuity`、`routers.models_ops`、`routers.rough`、`routers.shelf`、`routers.stock`、`routers.wave3_ops` 等）、核心业务模块（`rights`、`series_ledger`、`series_activities`、`hypit_authority`、`series_commercial`、`recipe_feedback`、`flow_ops`、`studio_ops`、`studio_schemas`、`quant_policy`、`backup`、`scheduling`、`variants`、`viral`、`casting`、`lineage`、`live`、`loras`、`model_library`、`one_scene`、`part`、`toolbox`、`worker_auth`、`activity`、`config`、`db`、`helpers`、`models`）与适配器（`adapters.series_workflows`、`adapters.agent_tools`、`adapters.color_ocio`、`adapters.hyperframes_bridge`、`adapters.project_bundle`、`adapters.quality`、`adapters.script_runner`、`adapters.temporal_tokens`）。
     - 依赖核查：`services/controller/pyproject.toml` 仍声明 `librosa>=0.11.0`，同时新增了 `jinja2`、`tenacity`、`python-slugify`、`cachetools`、`deepdiff`、`structlog`、`PyOpenColorIO`、`croniter`、`rapidfuzz`、`json_repair`、`jmespath`、`jwt`、`yaml` 等，需确保打包收集并全部实测可导入。
   - `packaging/narralume-worker.spec`：
     - `datas` 缺失 `config/storage.json`（`worker_entry.py` 启动即读取 `storage.json` 的 `prefetch.concurrency`）。
     - `hiddenimports` 缺失 `adapters.model_trust`、`adapters.model_cache`、`adapters.net_bench`、`diskcache`（及 `packaging`、`zeroconf`、`modelscan`、`safetensors`、`narralume_worker.worker_entry` 等）。
   - `packaging/controller_installer.iss` / `worker_installer.iss` 与 `packaging/services/*.xml`：
     - 核对输出名 `NarralumeController` / `NarralumeWorker`、WinSW XML 服务路径、安装目录、非破坏卸载与回滚逻辑是否 100% 一致。

2. **PostgreSQL 真实库与契约测试现状**
   - 本机已安装 `G:\FilmForge\engines\postgres-16\bin` 与 `G:\FilmForge\NARRALUME-\runtime\temporal\temporal-server.exe`。
   - 核查 `services/controller/tests/`：`test_contracts_86.py` 存在（默认使用端口 `17498`，需 `TEMPORAL_SERVER_EXE` 及 PG 路径；注意不能占 `17233` 若与 S4B 冲突需检查端口占用）；`test_pg_stress_c1.py` 不存在，但 `test_ops_durability.py`（含真实 PG Alembic 0001→head→0001→head 与 pg_dump/pg_restore 回滚）、`test_c3_fault_and_ops.py`、`test_s1_series_orchestration.py`、`test_s2_hypit_authority_and_ops.py`、`test_s2r_p0_p1_remediation.py` 存在；此外需针对真实 PostgreSQL 16 在专属独立端口（如 `17435`）进行 Alembic 迁移 + 并发事务压测验证并在结束后干净停止清理。

3. **施工清单现状（`spec/施工清单.csv`）**
   - 总计 807 项；当前 `已做=145`、`已接入，待点验=432`、`待复查=164`、`待做=31`、`施工中=35`；`open=230`（`Step9=219`，`local=11`）。
   - 需严格遵循诚实红线，使用 `python G:/FilmForge/toolcache/mark.py` 逐组精准更新，不假通过。

4. **Step 9 实体 6 卡验收与校准手册**
   - `docs/STEP9_PHYSICAL_6GPU_RUNBOOK.md` 尚未建立，需编写零废话、可直接复制执行的实体集群实测与盲评校准 Runbook。

---

## 二、分步施工方案

### 阶段 A：PyInstaller Spec 完整性修复与实测验证
1. 全面对比 `services/controller/src/narralume_controller`、`services/controller/adapters` 与 `packaging/narralume-controller.spec`，补齐全部路由模块、业务模块、适配器模块及 `config/*.yaml`、`config/flows`（若存在）打包条目。
2. 全面对比 `services/worker/src/narralume_worker`、`services/worker/adapters` 与 `packaging/narralume-worker.spec`，补入 `config/storage.json` 以及 `adapters.model_trust`、`adapters.model_cache`、`adapters.net_bench`、`diskcache` 等全部缺失 `hiddenimports`。
3. 核对 `controller_installer.iss`、`worker_installer.iss` 及 `packaging/services/*.xml` 一致性（必要时仅做最小精准补配，避免破坏既有 `test_ops_durability.py` 和 `test_c3_fault_and_ops.py` 对 `.iss` 的断言）。
4. 编写一次性内存校验命令（不落地垃圾文件）：在 controller `.venv` 和 worker `.venv` 中真实解析两个 `.spec`，验证所有 `datas` / `binaries` 源路径存在，逐个执行 `importlib.import_module()` 验证全部 `hiddenimports` 100% 可导入；运行 `python gates/anti_reinvent_gate.py --mode full` 确认 `GATE PASS`。

### 阶段 B：PostgreSQL 真实库契约、迁移与并发压测
1. 先检测端口占用情况（避开 `8765`、`17496`、`17233`、`18102`）。
2. 在真实 PostgreSQL 16（`G:\FilmForge\engines\postgres-16\bin`）上执行：
   - `services/controller/tests/test_ops_durability.py`（实跑真实 PG `initdb`/`pg_ctl`/Alembic 双向迁移 + `pg_dump`/`pg_restore` 升级失败回滚测试）；
   - `services/controller/tests/test_contracts_86.py`（若 `17233` 未被占用且 Temporal 可安全绑定，或检查 `temporal-server.yaml` 端口冲突后再安全执行，确保零干扰 S4B）；
   - 在专属端口 `17435` 启动临时 PG 16 实例，执行 Alembic `upgrade head` + 多线程并发写/读/锁/幂等事务压测（验证真实 PG 并发一致性），测试完毕立刻 `pg_ctl stop` 并彻底删除临时数据目录，不留残余进程和文件。

### 阶段 C：诚实更新 `spec/施工清单.csv`
1. 严格通过 `python G:/FilmForge/toolcache/mark.py` 执行三类更新：
   - 标为 `已做`（11 项）：`A25-05`、`A25-07`、`A25-12`、`A20-13`、`X03-08`、`X01-03`、`A18-07`、`A18-08`、`A18-09`、`审06`、`做005`。
   - 标为 `已接入，待点验`（9 项）：`A20-19`、`A20-20`、`A03-09`、`A03-11`、`A09-08`、`A28-01`、`A28-10`、`X06-06`、`X06-04`。
   - 保持 `待做`（2 项）：`A05-02`、`A28-06`，仅更新 `现在` 列如实记录 SAM3 HF 受限缺权重诊断已闭环、待获批授权落盘后在 Step 9 实机点验。
2. 运行 `python scripts/verify_release.py` 核对 `VERDICT: PASS` 及最新统计。

### 阶段 D：编写 `docs/STEP9_PHYSICAL_6GPU_RUNBOOK.md`
编写精炼、零废话、可直接复制命令执行的真机 6 卡 RTX 50 系 + 3050 辅助机实测验收与参数校准手册，覆盖集群角色分工与零下载/热插拔接入、L2–L5 分层实测与参数校准、四项实测盲评协议（译制/口型、本地 VLM 质检、SAM3 受限权重落盘销项、OpenReel/Hypit 导出与剪映草稿核验）。

---

## 三、验收标准与门禁口径

- [x] `packaging/narralume-controller.spec` 与 `packaging/narralume-worker.spec` 全部 `datas` 源路径存在，全部 `hiddenimports` 在对应 `.venv` 下 `importlib.import_module()` 100% 通过。
- [x] `python gates/anti_reinvent_gate.py --mode full` 输出 `GATE PASS`（退出码 0）。
- [x] 真实 PostgreSQL 16 实跑测试全部汇报真实通过/跳过/竞态发现数据，临时 PG 实例已停止清理，无端口冲突、无残留进程。
- [x] `spec/施工清单.csv` 仅通过 `mark.py` 更新，严守诚实红线；`python scripts/verify_release.py` 输出 `VERDICT: PASS`。
- [x] `docs/STEP9_PHYSICAL_6GPU_RUNBOOK.md` 覆盖全部 4 大章节，所有接口路径、配置键名、目录路径与仓库真实代码 100% 对齐。
- [x] `git status` 仅包含允许边界内的改动，无垃圾文件、未触碰禁区、未执行 `git commit`/`git push`。

---

## 四、执行结果记录（实测证据回填）

1. **PyInstaller 打包完整性实测（Controller + Worker）**
   - `packaging/narralume-controller.spec`（Controller `.venv` 实跑）：`scripts=1, datas=3146, binaries=7, total_hidden=2482, explicit_hidden=122`；`config_bundled=36/36`（全部 33 个 `*.json` + 3 个 `*.yaml`）；`repo_modules_covered=93/93`（41 核心模块 + 31 路由 + 21 适配器）；`missing_paths=[]`；`explicit_import_ok=122/122`（`failures=[]`，`PyOpenColorIO` 原生 DLL + 数据文件已收集）。
   - `packaging/narralume-worker.spec`（Worker `.venv` 实跑）：`scripts=1, datas=668, binaries=2, total_hidden=469, explicit_hidden=24`；`config_bundled` 含 `storage.json`、`custom_nodes_lock.json`、`platform.json`、`model_manifest.json` 等全部 8 个运行配置；`repo_modules_covered=11/11`；`missing_paths=[]`；`explicit_import_ok=24/24`（`failures=[]`）。
   - `packaging/controller_installer.iss` / `worker_installer.iss` 与 `packaging/services/*.xml` 核对 100% 一致，无需额外改动。
   - `python gates/anti_reinvent_gate.py --mode full` -> `GATE PASS`（退出码 0）。

2. **真实 PostgreSQL 16.16（专属端口 `17435`）与既有测试实跑**
   - `test_pg_stress_c1.py` 经全库核查不存在；`test_contracts_86.py` 因直接调用 `local_database.py:initdb --locale-provider=builtin`（PG 17+/18.7 参数，而本机 `G:\FilmForge\engines\postgres-16\bin` 为 PG 16.16）且硬绑定 `config/temporal-server.yaml` 的 `17233` 端口（S4B 专用禁碰），未直接触发其 Temporal 启动。
   - 使用本机真实 PostgreSQL 16.16 在专属端口 `17435` 实跑：
     - Alembic 双向迁移 `0001 -> head(0006) -> 0001 -> head` + 独立库 `base` 双向迁移 + `alembic check`（`No new upgrade operations detected`）+ `pg_dump -Fc`（63303B）+ `pg_restore --list`，38 张表全部 PASS；
     - OpenAPI 86 条契约注册核验 `86/86` PASS（总注册端点数 391），并在真实 PG 16 上通过健康检查、项目 CRUD/幂等/乐观锁/OTIO 导出、Worker 配对 + 3050 硬件隔离 422、公开参考片权属 403 门禁；
     - 16 线程并发压测：160 路并发写项目 PASS；16 路剧集台账乐观锁竞争严格 `1x200 + 15x409` PASS；16 路同毫秒同 `idempotency_key` 并发创建项目暴露出 `helpers.py:save_idempotency` 在真实 PG 下无 `ON CONFLICT` / `IntegrityError` 回读保护导致 `psycopg.errors.UniqueViolation: idempotency_keys_pkey`（因文件边界禁碰 `services/`，如实记录上报）。
     - 测试完毕 `pg_ctl stop -m fast` 已干净停库并删除临时目录，端口 `17435` 已确认空闲。
   - 既有 Controller 套件实跑：`test_ops_durability.py` + `test_c3_fault_and_ops.py` -> `17 passed, 1 skipped`（15.08s）；`test_s1_series_orchestration.py` + `test_s2_hypit_authority_and_ops.py` + `test_s2r_p0_p1_remediation.py` + `test_s3_commercial_closure.py` -> `26 passed`（27.11s）。

3. **诚实销项更新（`spec/施工清单.csv`，仅通过 `mark.py`）**
   - 标 `已做`（11 项）：`A25-05`、`A25-07`、`A25-12`、`A20-13`、`X03-08`、`X01-03`、`A18-07`、`A18-08`、`A18-09`、`审06`、`做005`。
   - 标 `已接入，待点验`（9 项）：`A20-19`、`A20-20`、`A03-09`、`A03-11`、`A09-08`、`A28-01`、`A28-10`、`X06-06`、`X06-04`。
   - 严格保持 `待做`（2 项）：`A05-02`、`A28-06`（仅更新 `现在` 列写明诚实缺权重诊断已闭环、待获批 HF 授权落盘后在 Step 9 实机点验）。
   - `python scripts/verify_release.py` -> `VERDICT: PASS`（`total=807, 已做=156, 已接入，待点验=441, 待复查=159, 施工中=23, 待做=28 | open=210 (Step9=210, local=0)`；`A05-02`/`A28-06` 因 `现在` 列包含 Step 9 实机点验关键字由规则归类至 `Step9` 且状态诚实保持 `待做`）。

4. **Step 9 实体 6 卡验收与校准手册**
   - 已新建 `docs/STEP9_PHYSICAL_6GPU_RUNBOOK.md`，完整覆盖集群硬件池/零下载/热插拔命令、L2–L5 分层实测与参数校准，以及四项实测盲评协议（译制/口型、本地 VLM 质检、SAM3 受限权重落盘销项、OpenReel/Hypit 导出与剪映草稿核验）。

