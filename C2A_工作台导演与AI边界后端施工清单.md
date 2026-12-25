# NARRALUME · 叙光 C2-A 工作台缺失能力、导演方法库、岗位纯配置与 AI 能力边界后端施工清单

> 分支：`build/reinforced`（基线 HEAD=`c7895a6`）｜范围：`services/**`、`config/**`、`C2A_工作台导演与AI边界后端施工清单.md`

## 1. 自检错误/自研盘点

对主控后端与配置逐项对照 24 项待补能力，定位以下 6 类缺口与配置债务：

1. **工作台缺失 4 项生成/复刻能力与可视化运镜/风格配置（`启008`/`启012`/`启016`/`补11`/`做026`/`A18-06`）**：
   - `config/quick.json`、`config/generation_workflows.json`、`config/device_pools.json` 尚未补齐 `video.condition`（运镜/姿势/深度控制）、`video.inpaint`（局部修补重绘）、`image.keyframe`（首尾关键帧）、`video.replace_element`（元素替换复刻，挂接锁版 `ComfyUI-WanAnimatePreprocess`）。
   - `GET /api/v1/make/options` 未下发 `camera_presets` 与 `style_presets` 供前端做可视化示意选型。
   - 缺少非阻塞生成预览接口 `GET /api/v1/jobs/{job_id}/preview`。
2. **一句话/丢素材直接成片与分步设置向导入口缺失（`补01`/`做025`）**：
   - 缺少 `POST /api/v1/projects/one-click` 统一入口，将创意、参考素材、成片目标、类型、风格、时长、画幅、预算上限及分镜确认开关一步落库并建立 `WorkflowRunModel`（Temporal 未连时不崩溃）。
3. **多镜头勾选重拍、导演方法库、岗位纯配置与硬编码阈值债务（`补04`/`补05`/`提11`/`提13`）**：
   - 缺少纯配置驱动的 `config/roles.json` 与 `GET/POST/PUT /api/v1/director/roles`（持久化至 `preferences/roles.json`），以及 `config/director_methods.json` + `GET/POST/DELETE /api/v1/director/methods`（持久化至 `preferences/director_methods.json`）。
   - 缺少保留未勾选/已锁定镜头并继承连续性状态的 `POST /api/v1/projects/{project_id}/shots/batch-reshoot`。
   - `quality.py` 中存在部分字面量阈值（如 `0.95`、帧容差 `1`），且缺少独立的 `config/quality_policy.json` 与 `config/platform.json` 的 `studio_limits` 成批生产上限收口。
4. **角色体态/多人物同场检查与授权数字分身缺失（`A09-04`/`A09-07`/`A09-11`）**：
   - 缺少 `GET/PUT /api/v1/cast/{cast_id}/avatar-consent` 授权状态读写与未提供授权证明/人工审看样片时的 422 强阻断。
   - 缺少 `POST /api/v1/projects/{project_id}/continuity/multi-char-check` 对角色多角度体态覆盖与同场 ≥2 角色身份/对白归属/站位景别的逐镜核查。
5. **AI 能力边界工具集缺失（`A14-03`/`05`/`21`/`22`/`23` + `A20-14`/`15`）**：
   - 缺少受控适配器 `services/controller/adapters/agent_tools.py` 与对应 6 组接口：真实 `ffprobe`/Pillow 多模态理解（带时间戳与不确定项）、经 `quant_policy.validate_quant_loader` 强制校验的透明自动选模/选量化、受 `config/quality_policy.json` 画质红线保护的可审计自动调参、默认关闭且可追溯来源的可选联网检索、允许无坐标导入的地图/场景参考，以及极严只读白名单隔离临时沙箱执行。
   - 终检发现 `services/controller/adapters/agent_tools.py:38,52` 存在 `ruff S110` 静默吞错（`except ...: pass`），须改为显式 `logging.debug` 记录后方可提交。
6. **单订阅认知任务角色路由与会话额度控制缺失（`X02-05`/`X02-06`）**：
   - 缺少 `GET /api/v3/cognition/sessions/{project_id}/quota` 与 `POST /api/v3/cognition/sessions/{project_id}/route`，以按项目集中维护增量摘要、调用与 Token 预算、真实 429/耗尽/超时/取消状态，并确保高阶认知不占主力视频池且绝不自动切换付费渠道（`auto_switch_paid: false`）。

---

## 2. 修复/替换清单

| 模块 | 覆盖编号 | 改动位置 | 修复/实现方案 | 锁定契约 / 验收点 |
|---|---|---|---|---|
| 模块 1 | `启008`/`启012`/`启016`/`补11`/`做026`/`A18-06` | `config/quick.json`, `config/generation_workflows.json`, `config/device_pools.json`, `config/toolbox.json`, `routers/desk.py`, `routers/studio_ext.py` | 补齐 4 大能力配置与路由准入；`make/options` 返回 4 项及 `camera_presets`/`style_presets`；`POST /make` 与 `POST /jobs` 真实入队；新增非阻塞 `GET /api/v1/jobs/{job_id}/preview` | 4 项能力均可真实入队；预览不阻塞且诚实返回 `has_preview` |
| 模块 2 | `补01`/`做025` | `routers/studio_ext.py`, `main.py` | 新增 `POST /api/v1/projects/one-click`，创建项目、关联 `asset_ids`、写入 `settings.production_setup` 与 `confirm_storyboard_before_generate`、创建 `WorkflowRunModel` 并记审计事件，Temporal 未连不崩溃 | 返回 `{project, run, linked_assets, setup}` |
| 模块 3 | `补04`/`补05`/`提11`/`提13` | `config/roles.json`, `config/director_methods.json`, `config/quality_policy.json`, `config/platform.json`, `quality.py`, `routers/studio_ext.py` | 新增岗位纯配置 CRUD（`preferences/roles.json`）、导演方法库 CRUD（`preferences/director_methods.json`）、勾选重拍保留连续性与锁定镜头、质量底线与 `studio_limits` 收口至配置 | 加/改岗位免改代码；勾选重拍跳过锁定镜头；工具仅报客观事实 |
| 模块 4 | `A09-04`/`A09-07`/`A09-11` | `routers/studio_ext.py` | 新增 `GET/PUT /api/v1/cast/{cast_id}/avatar-consent`（复用 `CastModel.request` JSON 列免迁移、缺证明或人工审看报 422、写审计）；新增 `POST /api/v1/projects/{project_id}/continuity/multi-char-check` | 422 拦截未审样片/缺证明；同场对白与体态多角度核查通过 |
| 模块 5 | `A14-03`/`05`/`21`/`22`/`23`, `A20-14`/`15` | `config/agent_tools.json`, `adapters/agent_tools.py`（≤260 行）, `routers/studio_ext.py` | 多模态真实 `ffprobe`/Pillow 探针与不确定项（修复 `S110` 异常日志）；结合在线节点+基准台账+`quant_policy` 透明选模；红线保护可审计调参；默认关联网检索；可选坐标场景参考；只读白名单隔离沙箱+二次确认+脱敏审计 | 适配器 ≤ 280 行；违规量化 0 放行；画质红线 422 拦截；非白名单命令 403；pre-commit ruff 0 告警 |
| 模块 6 | `X02-05`/`X02-06` | `routers/v3_cluster_cognition.py`, `config/agent_tools.json` | 新增 `GET /api/v3/cognition/sessions/{project_id}/quota` 与 `POST /api/v3/cognition/sessions/{project_id}/route`，集中增量摘要、预算/429/超时/取消真实状态、高阶外接/轻量辅助池、严禁占主力视频池与自动换付费 | `auto_switch_paid: false`、`uses_video_pool: false`、真实状态全覆盖 |

---

## 3. 成熟开源替换调研（经 `discover.js` 实测比选，全部复用已锁版高星开源，零新增未锁依赖）

1. **元素替换复刻与动作/深度条件控制**：
   - 选定锁版：`kijai/ComfyUI-WanAnimatePreprocess`（commit `0e0b6a2a555625acf4d4aefb780e27d06937132f`）、`kijai/ComfyUI-WanVideoWrapper`（`a7439db3...`）、`Fannovel16/comfyui_controlnet_aux`（`31f5a055...`）与 `Comfy-Org/workflow_templates` 官方模板（均已在 `config/custom_nodes_lock.json` 与 `config/generation_workflows.json` 锁版）。
2. **图片/视频多模态容器探针与关键帧提取**：
   - 候选 A：`PyAV-Org/PyAV`（3,364★，1 天前更新，已锁版 `av>=14.3.0`）+ 官方 `FFmpeg/ffprobe`（Shotcut 运行时）+ `Pillow`（`PIL.Image`/`ImageStat`）— **选定复用**。
   - 候选 B：`hhtznr/pyvideothumbnailer`（93★，536 天未更新）— 淘汰（低星停更）。
3. **可选联网检索协议与客户端**：
   - 候选 A：`searxng/searxng`（40,830★，0 天前更新，标准 JSON 检索协议）与 DuckDuckGo 公开 JSON 端点，经已锁版 `encode/httpx`（`httpx>=0.28.1`）薄调用，默认严格关闭 — **选定接入**。
   - 候选 B：`ythx-101/ask-search`（541★，需额外自建 MCP/CLI 包装层）/ `soudshoja/websearch`（0★）— 淘汰。
4. **量化兼容性校验、敏感日志脱敏与受限只读沙箱**：
   - 复用仓库已锁单源模块 `quant_policy.validate_quant_loader` 与 `quant_policy.redact_sensitive`（含 `gitleaks` 协作），以及 Python 标准库 `ast` / `hashlib` / `tempfile` / `subprocess`（`shell=False`）与 `logging`，适配层 `services/controller/adapters/agent_tools.py` 严格 ≤ 260 行。

---

## 4. 定稿施工清单

### 阶段 1：配置收口与能力登记（零硬编码）
- [x] 更新 `config/quick.json`、`config/generation_workflows.json`、`config/device_pools.json`、`config/toolbox.json`、`config/platform.json`
- [x] 新增 `config/roles.json`、`config/director_methods.json`、`config/quality_policy.json`、`config/agent_tools.json`

### 阶段 2：精简适配器与核心模块更新
- [x] 新增 `services/controller/adapters/agent_tools.py`（严格 ≤ 260 有效代码行，消除 `S110` 静默吞错）
- [x] 更新 `services/controller/src/narralume_controller/quality.py` 读取 `config/quality_policy.json` 并标注客观事实边界

### 阶段 3：6 大模块路由实现与挂载
- [x] 更新 `services/controller/src/narralume_controller/routers/desk.py`（`make/options` 与 `POST /make` 支持 4 大能力 + 运镜/风格预设 + `studio_limits`）
- [x] 新增 `services/controller/src/narralume_controller/studio_ops.py`、`studio_schemas.py`、`routers/studio_ext.py` 并在 `main.py` 挂载（覆盖模块 1 预览、模块 2、模块 3、模块 4、模块 5）
- [x] 更新 `services/controller/src/narralume_controller/routers/v3_cluster_cognition.py`（覆盖模块 6 会话额度与任务角色路由）

### 阶段 4：全量闭环单测与 5 项门禁实跑验证
- [x] 新增 `services/controller/tests/test_c2a_closure.py`（常量全读 `config/tests.json`，零硬编码），同步 `test_contracts_86.py` 新增工作台 kind 断言
- [x] 全量实跑 `anti_reinvent_gate.py --mode full`、`ruff`、`ast-grep`、controller pytest 与 worker pytest 全部 100% 通过
