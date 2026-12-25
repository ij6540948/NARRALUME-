# Wave 1 总装集成施工清单（剪辑后期 + 人物训练与模型链路 + 运维耐久与回流）

> 编制日期：2026-12-25｜目标仓库：`G:\FilmForge\NARRALUME-`｜分支：`build/reinforced`（基线 `a313bea`）
> 本清单汇总 W1-A（`剪辑后期施工清单.md`）、W1-B（`安装运维与耐久施工清单.md`）、W1-C（`人物训练与生成工具施工清单.md`）三路零冲突并行施工成果的跨模块总装接线，不修改 `vendor/` 与 `spec/` 原文（仅在验收通过后经 `mark.py` 更新 `spec/施工清单.csv`）。

---

## 一、自检错误/自研盘点

1. **三路跨清单交叉冲突核销**：
   - `接036`（`getTimeline`）被 `apps/editor/src/main.tsx` 真实调用，已保留未误删；仅删除真死封装 `renderProject`（`接037`）与 `pairingRedeem`（`接038`）。
   - `spec/规范/源码锁定表.csv` 属受保护方案原文，绝不修改；所有新锁版本落在 `pyproject.toml`、`package.json`/`pnpm-lock.yaml`、`locks/runtime-binaries.json` 与 `接着干.md`。
   - `comfy_cli_bridge.py` 早先自研 `digests()` 及 `model-digests.json` 已彻底移除，由 `resolved_model_hashes()`（ComfyUI `--enable-asset-hashing` + `/api/assets` 原生 BLAKE3）与 `huggingface_hub` LFS SHA-256 + `modelscan` 取代。
2. **三路未互联的 6 处总装断点**：
   - `main.py` 尚未挂载 `routers/ops.router`、`routers/models_ops.router` 及 `helpers.start_mdns_advertiser/stop_mdns_advertiser`。
   - `config/tools.json` 尚未合入 `config/lora_training.json["lora_train_tool"]["entry"]` 至 `capabilities["lora.train"]`。
   - `production.py` 尚未接通 `storage_gc.configured_vault()`、磁盘配额门禁、`scheduling.validate_resolution_for_hardware()`、`toolbox.resolve_shot_model()` / `check_explicit_compatibility()`、角色 LoRA 自动穿戴、`reopen_job` 补调 `toolbox.dress()`、`set_sheet`/`show_on_shot` 标旧钩子与成片帧率转换记录。
   - `routers/core_v1.py` 尚未在 `_NO_OUTPUT_JOB_KINDS` 补 `"model.cache_evict"` / `"network.benchmark"`，未挂 `fps_options`、`unified_models`、`lineage.stale_info`、兼容矩阵与温控准入、`approve_run`/`provider_import` 幂等凭证、`worker_job_commit` 的 `on_train_done`/`lineage.record_edges`/帧率核对及 `/cluster` 缓存/兼容/限流状态。
   - `scheduling.py` 尚未把 `route_admission.check_compatibility()` 接入 `able()` 与 `nobody()`。
   - 两条旧测试断言仍针对已修复的旧行为：`test_contracts_86.py` 中 `test_two_local_video_engines` 原断言显式 `engine="comfyui"` 在 20 秒时被强改 `@wangp`；`test_worker_isolation.py` 原断言调用已删除的自研 `comfy.digests()`。

---

## 二、修复/替换清单

| 目标文件 | 最小集成修复动作 |
|---|---|
| `services/controller/src/narralume_controller/main.py` | 挂载 `ops.router`、`models_ops.router`；在 `lifespan` 启停 mDNS 广播（异常不阻塞主控测试） |
| `config/tools.json` | 写入 `capabilities["lora.train"]`（锁 `ostris/ai-toolkit@0365b2d59267295242b0436475ca6d8a784c185c`） |
| `services/controller/src/narralume_controller/production.py` | 接入 `configured_vault`、分辨率上限校验、磁盘配额门禁、`resolve_shot_model` / `check_explicit_compatibility`、`reopen_job` 补 `dress()`、角色 LoRA、上游标旧与帧率透传 |
| `services/controller/src/narralume_controller/scheduling.py` | `able()` 与 `nobody()` 接入 `route_admission.check_compatibility()` |
| `services/controller/src/narralume_controller/routers/core_v1.py` | 接入 `configured_vault`、`_NO_OUTPUT_JOB_KINDS` 补项、`fps_options`、`unified_models`、`switch(db=db)`、`asset_row` `stale`、`update_meta` 帧率换算、`register_worker`/`worker_lease` 兼容与温控检查、`worker_job_commit` 接 `on_train_done`/`lineage`/`fps_conversion`、`approve_run`/`provider_import` 幂等、`/cluster` 补遥测与缓存摘要 |
| `services/controller/tests/test_contracts_86.py` | 同步更新 `test_two_local_video_engines` 中显式 `comfyui` 20s 保持 `default@comfyui` 的断言（未指定引擎仍走 `@wangp`） |
| `services/worker/tests/test_worker_isolation.py` | 将原自研 `comfy.digests` 断言替换为 `resolved_model_hashes` 原生 ComfyUI `/api/assets` 校验 |

---

## 三、成熟开源替换调研

全部复用已在 W1-A / W1-B / W1-C 比选并锁版的成熟组件，本总装阶段零新增外部依赖、零自研：
- `google/budoux==0.11.0`、`OpenMontage` (`4daa0566`)、`OpenReel` (`v2.0.3`)、`MoneyPrinterTurbo` (`v1.3.13`)、`OpenTimelineIO`、`MLT v7.42.0`
- `ostris/ai-toolkit` (`0365b2d5`)、`huggingface_hub`、`safetensors==0.8.0`、`ComfyUI v0.49.0` (`--enable-asset-hashing` / `/api/assets`)、`WanGP` (`wangp_validate` / `force_fps`)、`VBench`
- `diskcache==5.6.4`、`packaging==26.4`、`watchfiles==1.3.0`、`zeroconf==0.154.1`、`modelscan==0.8.8`、`restic 0.20.0`、`aria2 1.37.0`、`iperf3 3.22.1`、`rclone v1.76.1`、`LibreHardwareMonitor v0.9.6`、`gitleaks v8.30.1`

---

## 四、定稿施工清单

1. 一次性完成上述 7 个文件的最小总装接线。
2. 全量执行验证门禁：
   - `gates/anti_reinvent_gate.py --mode full`
   - `uvx -q ruff check services --select F,E9 --exclude .venv`
   - `uvx -q --from ast-grep-cli ast-grep scan --error`
   - 主控全量 `pytest`（覆盖原 55 条 + 本批新增 8 套测试文件）
   - 执行机全量 `pytest`（`services/worker/tests/`）
   - 剪辑台真线 `tests/line -k editing_desk` + 新建 `apps/web/dist/editor` 重编校验
3. 全部通过后用 `mark.py` 按实测证据如实更新 `spec/施工清单.csv` 与 `接着干.md`，提交并推送 **Checkpoint 2** 到 `origin/build/reinforced`，紧接启动 Wave 2（项目与界面 + 全量前端接线与 Playwright + `@axe-core/playwright` 真浏览器核验）。
