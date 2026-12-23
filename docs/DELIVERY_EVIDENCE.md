# NARRALUME · 叙光 — v1.3.0 实机验收与诚实边界账本

## 1. 本次 v1.3.0 彻底修复并实机验通的核心能力
- **打包完整性修复（消除 v1.2.0 漏包缺陷）**：
  - `packaging/narralume-controller.spec` 现完整打入 `apps/web/dist`（`static/`）、`deploy/`、`spec/验收基线`（含 `route_guard.py`、`route_policy.json`、`domain.schema.json`、`model_matrix.json`）、`spec/规范`、`vendor/`（`screenwriting-skills`、`rea-video`、`hypit`、`openreel-video/packages/core/src`）、`alembic/`、`scripts/install_*_engines.ps1`，以及 `opentimelineio`、`temporalio`、`litellm`、`certifi`、`imageio_ffmpeg`（内置静态 `ffmpeg.exe`）全部运行时插件与二进制。
  - 新增 `narralume_controller.paths` 打包/源码双态路径解析，彻底修复 frozen `_MEIPASS` 找不到策略与 schema 的问题。
  - `desktop_entry.py` 默认监听局域网 `0.0.0.0:8000`（本地浏览器自动打开 `127.0.0.1:8000`），写入轮转日志 `~/.narralume/logs/controller.log`，并内置 `--smoke-check` 自检模式。
  - Inno Setup 默认安装路径改为 `{localappdata}\Narralume\Controller` 与 `{localappdata}\Narralume\Worker`，彻底消除无 `D:` 盘 Windows 机器安装失败问题。
  - `.github/workflows/release-windows-exe.yml` 强制挂载**打包后真启动 `.exe` 实装验包红灯**（必须真实运行 `NarralumeController.exe --smoke-check`、`NarralumeWorker.exe --probe-only` 及双进程联调注册通过后才允许发布）。
- **算力机真出图 / 真出视频 / 真辅助执行闭环（消除 v1.2.0 Worker 空壳缺陷）**：
  - `services/worker/adapters/comfy_runner.py`：自动发现本机 `8188/8189/8190/8180` 运行中的 ComfyUI，动态匹配已安装模型（`flux1-schnell-fp8` / `Wan 2.2 14B + LightX2V 4-step LoRA` / `Z-Image` / `Qwen-Image` / `SeedVR2` / `PathchSageAttentionKJ`），真实提交 `/prompt`、轮询 `/history`、下载 `/view` 二进制产物。
  - `services/worker/src/narralume_worker/worker_entry.py`：认领租约后真实执行 ComfyUI 或辅助引擎，分片 SHA-256 上传产物至主控端 `/api/v1/assets/uploads`，提交 `/commit` 并自动挂载回 `Take`、`Shot.preview_url` 与项目多轨时间线；异常时自动释放 `active_attempt` 杜绝死锁。
  - `services/worker/adapters/aux_engines.py`：面向 RTX 3050 8GB 与 CPU 辅助池，严格禁止视频生成任务，真实执行 `ffmpeg`/`melt` 代理转码与导出、`ffprobe` 质检、`PySceneDetect` 切镜、`adefossez-demucs` / `DeepFilterNet` / `faster-whisper` / `PaddleOCR` / `Qwen3-TTS` / `ACE-Step 1.5` 调用，并配套提供一键隔离安装脚本 `scripts/install_gpu_50xx_engines.ps1` 与 `scripts/install_aux_3050_engines.ps1`。
- **主控端真实能力补全**：
  - `services/controller/adapters/trend_collector.py` + `POST /api/v3/trends/collect`：真实拉取本地 RSSHub 与公开 Google Trends / RSS 实时热点（附真实来源 URL，不伪造播放量）。
  - `ExportModal.tsx` + `/api/v1/projects/{id}/renders`：支持真实 MP4 下载链接直下，并支持图像关键帧与视频片段混合无头合成 MP4。
  - `WaveformTrack.tsx`：移除固定数学假波形，真实加载音频 URL 解码波形（无音频时如实提示等待音轨）。

## 2. RTX 5070 Ti 真机现场实测证据（`GPU-02`, 2026-12-23）
在真实 Windows 物理机 `GPU-02`（`NVIDIA GeForce RTX 5070 Ti 16GB` + 本机 `ComfyUI v0.48.0 @ 127.0.0.1:8189`）实跑 `scripts/e2e_live_acceptance.py` 全部 12 项通过：
- 主控健康与打包策略/校验资源检查：PASS（`route_guard_ok=true`, `route_policy_ok=true`, `domain_schema_ok=true`, `ffmpeg_ok=true`）
- 硬件隔离红线拦截：PASS（RTX 3050 申请 `video.generate` → HTTP 422；RTX 50 系申请 `asr.transcribe` → HTTP 422）
- 独立进程 Worker 自动识别 `NVIDIA GeForce RTX 5070 Ti` 并发现 `ComfyUI 8189` 注册上线：PASS
- **真实 GPU 生图（`FLUX.1-schnell FP8`）**：PASS，生成 `832×480` PNG（`506,010 bytes`），PyAV 解码及人工视觉查验均正常无黑图
- **真实 GPU 生视频（`Wan 2.2 14B + LightX2V 4-step`）**：PASS，生成 `640×384` `17 frames` H.264 MP4（`149,115 bytes`），PyAV 解码及抽帧视觉查验均正常无黑图
- **真实时间线无头合成导出 MP4**：PASS，输出 `26 frames` 1280×720 H.264 MP4（`202,148 bytes`），可经 `/api/v1/assets/{id}/content` 直接下载播放
- **真实 `.otio` 与 `.srt` 导出**：PASS（`.otio` `32,853 bytes`，`.srt` `238 bytes`）
- **真实辅助池任务（`aux_engines.py`）**：PASS，基于上述真机导出 MP4 实测跑通 `media.proxy`（`123,108 bytes`）、`render.final`（`190,707 bytes`）、`scene.detect`
- **实时热点采集（`POST /api/v3/trends/collect`）**：PASS，实时从 Google Trends RSS 拉取 5 条带真实 URL 凭证的热点样本
- **参考拆解与 `domain.schema.json` 校验**：PASS

## 3. 诚实未现场跑完边界（绝不虚报）
- **RTX 3050 8GB 独立节点（`192.168.1.19`）现场权重跑测**：已提供 `aux_engines.py` 真实调用与 `scripts/install_aux_3050_engines.ps1` 一键安装脚本；`Qwen3-TTS`、`ACE-Step 1.5`、`faster-whisper`、`PaddleOCR`、`adefossez-demucs` 需在 3050 机器执行该安装脚本拉取模型权重后进行现场音频/字幕实跑验收。
- **6×16GB RTX 50 系多机并发长稳压力测试**：单卡 5070 Ti 已真机出图/出视频验通；多机 6 卡并发与 `SeedVR2` 自定义节点安装需在其余节点就位后实测。
- **外部单订阅大模型深度编剧**：`director_graph.py` 已接入 `LangGraph + LiteLLM + vendor/screenwriting-skills`，配置您的单订阅 API Key / CLI 后自动启用大模型推理，未配置时诚实提示进入人工交接（`handoff_envelope.v1`）或本地结构蓝图。
