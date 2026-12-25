# NARRALUME 叙光｜R1-A 上游实体补全、真机断链根修与后端高危自研打回替换施工清单

> 责任分片：**R1-A**（后端、配置、打包 spec、上游 vendor 检出与实证测试；与前端助手 R1-B 严格零文件重叠）  
> 基线分支：`build/reinforced`｜铁律：**零自研（一行不留）、上游功能块完整到位、绝不修改 `vendor/` 下任何源码、全量实测验证**

---

## 一、自检错误/自研盘点

### 1.1 五大 P0 上游真机必崩断链
1. **`ostris/ai-toolkit`（`lora.train`）样本目录与相对路径必崩**：
   - `services/controller/src/narralume_controller/loras.py:build_train_config` 将 `training_folder` 与 `datasets[0].folder_path` 写死为相对路径 `"output"` / `"dataset"`，且未处理 `resume_from_job_id` 续训 checkpoint 配置及样本 caption 映射。
   - `config/tools.json` 中 `lora.train` 开启了 `"at_home": true`（进程 `cwd` 为 `ai-toolkit` 安装目录），而 `services/worker/adapters/tool_runner.py` 既不把下载的样本图放入 `{out}/dataset` 并生成 `.txt` caption，也不展开 `train.yaml` 中的 `{out}` 占位符，真机执行 `ai-toolkit/run.py` 必然找不到样本且无法回收 `.safetensors`。
2. **`OpenMontage AutoReframe` 打包漏文件与缺少 `ffmpeg` 声明**：
   - `packaging/narralume-worker.spec` 与 `packaging/narralume-controller.spec` 均漏打 `vendor/openmontage/tools`（含 `base_tool.py`、`video/auto_reframe.py`、`analysis/face_tracker.py`），`narralume-worker.spec` 同时漏打 `vendor/openmontage/lib`。
   - `config/tools.json` 中 `media.proxy` (`mode=reframe`) 漏声明 `"own": ["ffmpeg"]`。
3. **`rea-video` 锁版漂移与联网断链 + 丢弃多语参数**：
   - `locks/vendor-commits.json` 与本地 `vendor/rea-video` 均为 `80deb2b46c09242aa3bf20fcd2ba65beb84c0345`，但 `config/tools.json` 中 `media.breakdown`（2 条）与 `vision.breakdown`（1 条）仍指向远端 `@9512756`（离线必炸），且未透传上游原生 `--ocr-lang` / `--asr-lang` / `--lang`。
4. **`WanGP` 静默丢弃本地/自训 LoRA + `model_cache.py` 漏淘 WanGP 目录**：
   - `services/worker/adapters/wangp/bridge.py:_takes` 仅接受远端 `.safetensors` URL，导致本地上传与 `ai-toolkit` 自训 LoRA（`asset_id` / `local_path`）被静默丢弃。
   - `services/worker/adapters/model_cache.py:evict_to_quota` 仅覆盖 HF Hub 与 ComfyUI，遗漏 WanGP 缓存目录的冷模型 LRU 淘汰。
5. **`WhisperX` / `VBench` / `last30days-skill` 配置补齐 + `vendor/toonflow` 缺失**：
   - `config/tools.json` 的 `asr.diarize`（WhisperX）缺少 `--hf_token`（环境/参数透传）与 `--compute_type`。
   - `VBench` 的 `parts` 与 `setup` 缺少 `subject_consistency` 所需的官方 DINO 权重（`https://dl.fbaipublicfiles.com/dino/dino_vitbase16_pretrain/dino_vitbase16_pretrain.pth` → `weights/dino_model/dino_vitbase16_pretrain.pth`）。
   - `last30days-skill`（经核实其上游为 Python 标准库优先、`pyproject.toml` 运行时零外部 PyPI 依赖）需核查并保持洁净隔离环境说明。
   - 磁盘缺失锁表中的 `vendor/toonflow`（`51faf98863adbcdfce8058bd8cf01cc772f4f53f`），需通过官方 `scripts/setup_vendor_repos.ps1` 只读检出。

### 1.2 后端 8 处高危违纪自研盘点
1. `services/controller/src/narralume_controller/routers/core_v1.py:get_asset_content`：40 行手写 HTTP `Range` 解析与切片（Starlette `FileResponse` 原生支持 RFC 7233 Range / 206 / 416）。
2. `services/controller/src/narralume_controller/loras.py:_hugging_face`：绕过已装 `huggingface_hub` 手拼 HF API URL + `httpx.get`。
3. `services/controller/adapters/mlt_project.py:_srt`：已装 `pysubs2` 却手写毫秒换算与 SRT 文本拼接。
4. `services/controller/src/narralume_controller/lineage.py`：手写 `deque` BFS `_bfs_downstream` 图遍历，未用成熟图引擎。
5. `services/controller/src/narralume_controller/plugins.py`：手写扁平 JSON 字典插件注册表，未用成熟插件钩子框架。
6. `services/controller/src/narralume_controller/config.py:_is_lan_or_local`：手写 `split(".")` 解析 IPv4 私网，漏 IPv6/链路本地且违背标准库复用原则。
7. `services/worker/adapters/model_trust.py:sync_extra_model_paths`：手拼 YAML 字符串，未用 `yaml.safe_dump`。
8. `services/worker/src/narralume_worker/worker_entry.py`：`_scrub_service_xml_pairing_code` 用正则改 XML（应改 `xml.etree.ElementTree`）；`_download_inputs` 在 `diskcache` 中仅存元数据而未清理 `blobs/` 中已被逐出的文件导致磁盘泄漏。

---

## 二、修复/替换清单

| 编号 | 目标文件 | 改动内容 | 约束/红线 |
|---|---|---|---|
| R1A-01 | `loras.py`, `tool_runner.py`, `worker_entry.py`, `config/tools.json` | `train.yaml` 用 `{out}/output` 与 `{out}/dataset`，支持 `resume_from_job_id` 续训 checkpoint，带出 `trigger_word` 与 `sample_captions`；`tool_runner` 实现 `stage_inputs_dir`（拷贝样本图并写同名 `.txt` caption）与 `expand_writes`（展开 `{out}` 为正斜杠绝对路径）；`tools.json` 配齐两项声明 | `tool_runner.py` 有效行 ≤ 280 |
| R1A-02 | `narralume-worker.spec`, `narralume-controller.spec`, `config/tools.json` | 两个 spec 补打 `vendor/openmontage/tools`（worker 同步补打 `vendor/openmontage/lib` 与 `yaml`；controller 同步收集 `networkx`/`pluggy`）；`media.proxy` `mode=reframe` 补 `"own": ["ffmpeg"]` | 绝不改 `vendor/` |
| R1A-03 | `config/tools.json`, `tool_runner.py` | 3 处 `rea-video` 全部移除 `@9512756`，统一指向本地锁版 `{vendor}/rea-video`（`80deb2b46c09242aa3bf20fcd2ba65beb84c0345`），透传可选 `--ocr-lang`/`--asr-lang`/`--lang`；`tool_runner` 离线直连本地目录并兼容 `anti_reinvent_gate` 锁版正则 | 离线优先、不写死语言 |
| R1A-04 | `wangp/bridge.py`, `model_cache.py`, `worker_entry.py` | WanGP `_takes` & `settings_for` & `WanGP.run` 支持远端 URL、本地 `.safetensors` 路径与主控上传/自训 `asset_id`；`model_cache.evict_to_quota` 覆盖 WanGP 缓存目录 LRU 淘汰并尊重 `protected_models` | 适配器有效行均 ≤ 280 |
| R1A-05 | `config/tools.json`, `tool_runner.py`, `vendor/toonflow` | `asr.diarize` 透传 `--hf_token`（环境/参数）与 `--compute_type`；`VBench` 补齐官方 DINO 权重下载与校验项（绝不编造假 SHA）；运行 `scripts/setup_vendor_repos.ps1` 检出 `vendor/toonflow@51faf988...` | 绝不改 `vendor/` |
| R1A-06 | `services/controller/pyproject.toml`, `core_v1.py`, `loras.py`, `mlt_project.py`, `lineage.py`, `plugins.py`, `config.py`, `model_trust.py`, `worker_entry.py` | 锁版 `networkx==3.7`、`pluggy==1.7.0`；8 处高危自研全部替换为 Starlette `FileResponse`、`huggingface_hub.HfApi`、`pysubs2`、`networkx`、`pluggy`、stdlib `ipaddress`、`yaml.safe_dump`、`xml.etree.ElementTree` + `diskcache` blob 同步淘汰 | 适配器有效行均 ≤ 280，零 ast-grep/ruff 违例 |
| R1A-07 | `services/controller/tests/test_r1a_remediation.py` | 新增 8 组真实行为实证测试，零硬编码模型/画幅/GPU 字面量与 `sys.path` hack，跑全量门禁 + ruff + ast-grep + worker/controller pytest | 100% 实测通过 |

---

## 三、成熟开源替换调研

1. **图依赖引擎（替代 `lineage.py` 手写 BFS）**：
   - 候选：`networkx/networkx`（`17,486★`，2 天前更新，纯 Python 零原生编译风险）vs `igraph`（C 扩展部署成本高）。
   - 定型锁定：**`networkx==3.7`**，写入 `services/controller/pyproject.toml` 与 `.venv`，使用 `nx.DiGraph` + `nx.descendants` / `nx.ancestors` / `nx.bfs_edges`。
2. **插件钩子框架（替代 `plugins.py` 扁平字典注册壳）**：
   - 候选：`pytest-dev/pluggy`（`1,731★`，1 天前更新，pytest 官方插件底座、零重依赖）vs `openstack/stevedore`（偏 entry_points 重配置）。
   - 定型锁定：**`pluggy==1.7.0`**，写入 `services/controller/pyproject.toml` 与 `.venv`，使用 `pluggy.PluginManager("narralume")` + `HookspecMarker` / `HookimplMarker`。
3. **HTTP Range 流式传输（替代 `core_v1.py` 40 行手写 Range）**：
   - 已安装 **`starlette==1.11.2`**（FastAPI 官方底座）：`FileResponse` 原生完整实现 RFC 7233 `Range`、`206 Partial Content`、`416 Range Not Satisfiable` 与 `Accept-Ranges: bytes`。
4. **Hugging Face 模型仓库元数据（替代 `loras.py` 手拼 URL）**：
   - 已安装 **`huggingface_hub==2.8.0`**：`HfApi().model_info(repo_id, files_metadata=True)` + `hf_hub_url(...)` 官方读取 LFS SHA-256、文件大小与 ModelCard。
5. **SRT 字幕生成（替代 `mlt_project.py` 手写毫秒拼接）**：
   - 已安装 **`pysubs2==1.9.1`**（配合已装 `budoux==0.11.0` 中文语义断行）：`SSAFile` / `SSAEvent` 标准输出 SRT。
6. **IP/私网判定、YAML 序列化、XML 修改与磁盘缓存淘汰**：
   - Python 标准库 **`ipaddress.ip_address`**、已装 **`PyYAML==6.0.5`** (`yaml.safe_dump`)、Python 标准库 **`xml.etree.ElementTree`**、已装 **`diskcache==5.6.4`**。

---

## 四、定稿施工清单

- [x] 1. 锁版 `networkx==3.7`、`pluggy==1.7.0` 至 `services/controller/pyproject.toml`，同步校验 `.venv`
- [x] 2. 修改 `config/tools.json`（`lora.train`、`media.proxy/reframe`、3 处 `rea-video`、`asr.diarize`、`VBench`）
- [x] 3. 修改 `packaging/narralume-worker.spec` 与 `packaging/narralume-controller.spec`
- [x] 4. 修改后端 Controller：`loras.py`、`core_v1.py`、`mlt_project.py`、`lineage.py`、`plugins.py`、`config.py`
- [x] 5. 修改后端 Worker：`tool_runner.py`、`wangp/bridge.py`、`model_cache.py`、`model_trust.py`、`worker_entry.py`
- [x] 6. 运行官方 `scripts/setup_vendor_repos.ps1` 检出 `vendor/toonflow`（`51faf98863adbcdfce8058bd8cf01cc772f4f53f`）并验证全部 `vendor/*` `git status` 100% 干净
- [x] 7. 编写 `services/controller/tests/test_r1a_remediation.py`（8 组实证测试，零硬编码字面量与 `sys.path` hack）
- [x] 8. 全量实测验证：`anti_reinvent_gate.py --mode full`（`GATE PASS`）、`ruff`（0 错）、`ast-grep`（0 违例）、Worker pytest（36 passed）、Controller pytest（39 passed, 1 skipped）
