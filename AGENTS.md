# NARRALUME · 叙光 — 云端全自动施工最高指令（AGENTS.md）

> **本文件为 Google Antigravity Remote Agent 及一切施工助手的最高执行铁律。开工前必须完整读取本文件与 `spec/施工总则.md`、`spec/规范/最终开源代码锁定清单.json` 以及 `spec/验收基线/visual/reference/` 全部 6 张视觉原图。**

---

## 一、交付形态（严格遵循用户确认的“合体两步法”）

### 第一阶段（当前云端必须一次性完整交付）：主控端 100% 全功能正式版 + Windows 一键安装包
- **严禁拆分半成品壳子！** 必须一次性在同一仓库内完整构建主控端全部 **584 项需求（572 必做 + 12 条件项）** 对应的：
  1. **商业级完整前端（`apps/web`）**：1:1 忠实还原 `spec/验收基线/visual/reference/` 全部 **6 张设计原图**（`00_品牌与主题设计.png` 至 `05_自动成片.png`）与 `design-tokens.json`（默认矿物黑 `#17181B`、面板石墨 `#202328`、鸢尾蓝 `#8295E8`、可切换霜瓷白 `#F2F4F8`、**严禁任何土豪金/金属黄**），完整覆盖四入口（引导制作 / AI 辅助 / 专业手动 / 自动成片）、多集短剧（`Series → Episode → Scene → Shot → Take`）、爆款热点雷达、参考逐镜双片同步拆解、AI 导演与故事圣经、真实专业多轨剪辑、批量变体与发布数据回流。
  2. **完整主控后端（`services/controller`）**：100% 实装全部 **86 条 REST/SSE 契约**（49 原基线 + 25 V3 增补 + 12 生命周期契约），统一 `SQLAlchemy + Alembic` 单真源数据库（支持 SQLite WAL 及 PostgreSQL + `pgvector`），内置 `spec/验收基线/review/route_guard.py` 硬件路由硬隔离。
  3. **全部非显卡高星成熟开源引擎真接入**：按 `spec/规范/最终开源代码锁定清单.json` 真实集成（见下方硬锁表）。
  4. **诚实硬件边界（绝不造假）**：需要 6 张 16GB RTX 50 系或 RTX 3050 8GB 执行的任务（本地视频生成、关键帧、SeedVR2 超分、配音/配乐/口型）在主控端具备完整 UI、API、队列与协议；未连入真实显卡机时，界面必须如实显示 `等待算力机上线 / WAITING_DEVICE`，**严禁假视频、假进度条或定时器伪造百分比！**
  5. **自动化门禁全绿 + 云端自动打包**：必须通过 `gates/anti_reinvent_gate.py`、`tests/e2e/commercial_ui_gate.spec.ts`、全部 `spec` 验收套件，并可通过 `.github/workflows/release-windows-exe.yml` 在微软云端 Windows 机器直接打出 `Narralume-Controller-Setup.exe` 与 `Narralume-Worker-Setup.exe`。

### 第二阶段（算力机插电即用）：`services/worker` 轻量化算力节点
- 打包为极简 `Narralume-Worker-Setup.exe`；开机通过 `NVML` 自动识别显卡：
  - **6×16GB RTX 50 系（5080 / 5070 Ti / 5060 Ti）**：专职视频生成 + 重度关键帧（FLUX/Qwen-Image NVFP4）+ SeedVR2 3B 时序超分；启用 **Blackwell 原生 NVFP4/W6A8/FP8 + LightX2V 蒸馏 + `sm_120` 预编译 `SageAttention`（经 KJNodes 节点，严禁裸 `pip install` 与全局 `--use-sage-attention`）**；绝对拒绝 ASR/OCR/Agent/音频/代理杂活。
  - **RTX 3050 8GB / 辅助机**：专职轻量辅助（Qwen3-TTS / MOSS-TTS / ACE-Step 1.5 / WhisperX / PaddleOCR / PySceneDetect / adefossez-demucs + python-audio-separator / DeepFilterNet / 代理转码），**严禁承担任何视频生成**。

---

## 二、铁律：绝对禁止自研、绝对禁止将锁定开源降级为“备选”

1. **所有重型专业能力必须 100% 真实调用 `spec/规范/最终开源代码锁定清单.json` 锁定的高星活跃开源代码**：
   - 前端多轨剪辑核：`vendor/openreel-video/packages/core` (`@openreel/core`, MIT) + `mediabunny` + `wavesurfer.js`
   - 拖拽 / 2D 画布 / 3D 预演 / 离线地图：`@atlaskit/pragmatic-drag-and-drop` + `react-konva` + `@react-three/fiber` + `three` + `maplibre-gl`
   - 服务端无头剪辑/渲染/交换/色彩：`Shotcut` 预编译 `melt.exe` (MLT) + `FFmpeg` + `PyAV` + `OpenTimelineIO` + `OpenColorIO`
   - 中央耐久调度：`temporalio`（主控机 Docker Compose + PostgreSQL 生产模式，严禁拿 `start-dev` 当生产；无 Docker 纯 Windows 自动切 `prefect` 3）
   - AI 导演与单订阅认知网关：`langgraph` + `mcp` + `litellm` + `vendor/screenwriting-skills` + 本地补位 `llama.cpp`
   - 爆款拆解、配方与动效：`vendor/rea-video` (`VIDEO.md`) + `vendor/hypit` (`SVML`) + `remotion` + `PySceneDetect v0.7.4`
   - 热点雷达与检索：`TrendRadar` + `RSSHub` + `Scrapy` + `yt-dlp`（仅限有权素材）+ 可选用户月预算封顶合规数据 API（TikHub/Apify）+ `OpenCLIP` + `sentence-transformers` + `FAISS`/`pgvector` + `scikit-learn`
2. **严禁使用任何已淘汰的归档/停更/低星项目**：`facebookresearch/demucs`、`Real-ESRGAN`、`dnd-kit`、`OpenCut`、`iv-studio`、`OpenDirector`、`Velorn`、`ComfyReel`、`Capsule Cinema`、`MinIO`、`MediaCrawler`、`TransNetV2 (TF)`。
3. **物理 CI 红灯约束（每次提交必跑 `python gates/anti_reinvent_gate.py`）**：
   - 任何适配器文件（`services/controller/adapters/*.py`、`services/worker/adapters/*.py`）**超过 300 非空行直接拦截**（防借“封装”名义自研重写引擎）；
   - 严禁出现 `mock_video`、`fake_progress`、`simplified_nle`、`fallback_stub` 等假实现或未引用真实开源包；
   - 每次修改必须先通过 `spec` 全部 9 套原装门禁测试。

---

## 三、商业平台级用户体验红线（对标 Google Flow 心流，严禁极客参数面板）

1. **普通创作者主界面零技术参数**：在首页、引导制作、AI 辅助、自动成片主界面中，**严禁暴露** `CFG`、`Steps`、`Sampler`、`Denoise`、`Seed`、`LoRA Weight`、`ComfyUI Node`、`VRAM`、`localhost:8188`、`JSON Schema` 等开发参数与节点图。
2. **高级参数渐进露出**：所有模型/设备/显存/节点技术设置统一折叠收进“设置 → 算力与模型”或专业模式默认折叠的高级抽屉中。
3. **强制视觉验收**：前端完成后，必须运行 `npx playwright test tests/e2e/commercial_ui_gate.spec.ts`，在 `1366×768`、`1920×1080`、`2560×1440`、`3840×2160` 下生成真实截图并与 `spec/验收基线/visual/reference/00..05` 逐项比对修正。
4. **美国/海外商业模型合规**：商业主力视频模型默认锁定 `Wan 2.2 (Apache-2.0)`、`LTX-2.3/2.5`、`HunyuanVideo 1.5`；`MiniMax H3` 必须显式标红为美/欧/英/韩商用受限可选对照。
5. **Windows 工程卫生**：全部路径使用无空格短正斜杠路径，Windows 脚本统一兼容 PowerShell 7+。

---

## 四、云端沙盒首次启动步骤（Remote Agent 自动执行）

```bash
# 1. 拉取并锁定上游开源源码仓（OpenReel / REA-Video / Hypit / Screenwriting-Skills）
bash scripts/setup_vendor_repos.sh

# 2. 验证物理防自研门禁与原方案 9 套验收基线
python3 gates/anti_reinvent_gate.py --mode seed

# 3. 安装前后端锁定依赖并按 47 工包依赖顺序连续实现、测试、验收
pnpm install
cd services/controller && uv sync
```
