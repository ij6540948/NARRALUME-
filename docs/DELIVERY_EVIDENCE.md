# NARRALUME · 叙光 — v1.4.0 零弱化全栈实机与云端双验账本

## 1. v1.4.0 全 8 大域零弱化闭环清单（全部接入真实可执行模块）
1. **双视频主力引擎（6×16GB RTX 50 系 `video` 池）**：
   - `ComfyUI`（`services/worker/adapters/comfy_runner.py`）：自动发现本机 `8188/8189/8190/8180` 运行中的 ComfyUI，原生驱动 `FLUX.1-schnell`、`Wan 2.2 14B + LightX2V 4-step`、`Z-Image Turbo`、`Qwen-Image`、`MiniMax H3`、`PathchSageAttentionKJ`、`SAM3_Detect`、`SeedVR2`、`UpscaleModelLoader`。
   - `WanGP`（`services/worker/adapters/wangp_runner.py`）：第二视频生成执行器，驱动 `deepbeepmeep/WanGP` 无头队列（`api_cli.py` / `wgp.py --process --profile 4` `mmgp` 16GB 卸载），自动共享复用本地 `C:\AI-Engines\Shared-Models` 与 `C:\Studio-Next\ComfyUI\models`，零重复下载。
   - 视觉增强与训练（`services/worker/adapters/visual_enhance.py`）：真实接入 `SeedVR2` / 模型超分（`enhance.video`）、`RIFE/FILM`/光流补帧、`SAM 3` 开放词表分割与 `ostris/ai-toolkit` 16GB 本地 LoRA 训练桥接。
2. **RTX 3050 8GB 全套辅助引擎（`aux_cuda` 池，物理禁止视频生成）**：
   - `services/worker/adapters/aux_engines.py` + `aux_audio_vision.py`：完整接入 `FFmpeg`/`Shotcut melt`（已加 `MLT` 版本校验，彻底杜绝 WiX `melt.exe` 误判）、`PySceneDetect`、`ffprobe` 质检、`Qwen3-TTS` + `OpenMOSS MOSS-TTS`、`ACE-Step 1.5`、`MMAudio`（视频同步音效）、`MuseTalk`（人物口型同步）、`adefossez/demucs` + `python-audio-separator`（BS-RoFormer/MDX）、`DeepFilterNet` 降噪、`faster-whisper`/`WhisperX`、`PaddleOCR`。
   - 同步修复 `gpu_discovery.py` 纯 CPU 机器误判为 `aux_cuda` 的缺陷。
3. **主控端全量专业能力（`services/controller`）**：
   - 多模态/跨项目语义向量检索：`adapters/vector_index.py` + `GET /api/v1/assets/search`（安装可选 `[vector]` 后自动启用 `faiss + sentence-transformers/open_clip`，开箱即用持久化 `scikit-learn` 余弦向量索引）。
   - `RustFS` S3 兼容多机对象库同步：`adapters/asset_vault.py`（配置 `RUSTFS_ENDPOINT` 自动镜像同步，默认不可变本地 SHA-256 库）。
   - 全渠道合规热点与素材采集：`adapters/trend_collector.py` + `POST /api/v3/trends/collect`（支持本地 `RSSHub`、Google Trends RSS、公开 Atom/RSS、`TikHub` API、`Apify` API 及有权素材 `yt-dlp`）。
   - `REA-Video` + `Hypit SVML` + `Remotion` 程序混合成片：`adapters/viral_breakdown.py`。
   - AI 导演与单订阅协议：`adapters/director_graph.py`（支持云端单订阅 API、自动探测本地 `llama.cpp 8080` / `Ollama 11434` OpenAI 兼容网关、以及人工交接包 `handoff_envelope.v1`）+ 官方 `mcp 2.x` 工具服务端 `narralume_controller/mcp_tools.py`。
   - `OpenTimelineIO` 双向无损导入导出（含 C++ `AnyVector` 分离修复）：`POST /api/v1/projects/{id}/exports`（MP4 / `.otio` / `.srt`）与 `POST /api/v1/projects/{id}/timeline/import-otio`。
4. **商业级前端与打包验包红灯（`apps/web` + `packaging/`）**：
   - `WaveformTrack.tsx` 实接音频 URL 解码（无音频时诚实提示，零伪造波形）；`StudioPrevisTools.tsx` 升级为可交互 2D SAM3 锚点、3D 机位切换（广角/中景/特写/俯拍）与离线地图坐标标注；`ExportModal.tsx` 支持真实 MP4 直下。
   - `packaging/narralume-controller.spec` 完整打包 `static/`、`deploy/`、`spec/`、`vendor/`、`alembic/`、`scripts/install_*_engines.ps1`、`imageio_ffmpeg`（静态 `ffmpeg.exe`）及 `litellm/prefect/mcp/langgraph/opentimelineio/temporalio/jsonschema/sklearn` 全量动态模块；云端流水线强制启动冻结版 `.exe` 跑通 `--smoke-check`、`--probe-only` 及双进程互连后才允许发布。

## 2. 本机 RTX 5070 Ti（`GPU-02`）实机 14/14 端到端验收实证
- 物理防自研与打包完整性全量门禁（`gates/anti_reinvent_gate.py --mode full`，19 个适配器均 ≤ 300 行）：PASS
- 主控契约与向量/OTIO 双向/MCP 单测：8/8 PASS；算力机硬件隔离与双引擎单测：9/9 PASS
- `scripts/e2e_live_acceptance.py` 在真实 `NVIDIA GeForce RTX 5070 Ti 16GB` + 本机 `ComfyUI 8189` 全部 **14/14 PASS**：
  - 主控资源完整性 + 3050/5070Ti 硬件硬隔离拦截（422）+ 独立进程 Worker 注册上线
  - 真实 `FLUX.1-schnell` 生图（`832×480` PNG, 506 KB，视觉核验无黑图）
  - 真实 `Wan 2.2 14B + LightX2V 4-step` 生视频（`640×384` 17 帧 H.264 MP4, 149 KB，抽帧视觉核验无黑图）
  - 真实 `enhance.video` GPU 超分任务（ComfyUI 8189 8 秒出图回传成功）
  - 真实时间线无头合成导出 1280×720 H.264 MP4（26 帧, 202 KB）+ `.otio` 双向导出再导入（HTTP 200）+ `.srt` 导出
  - 跨项目语义向量检索（`GET /api/v1/assets/search`）+ 实时热点采集（Google Trends RSS 5 条）+ 参考视频 schema 校验
  - 辅助池实跑真 MP4 代理转码（`media.proxy`）、渲染导出（`render.final`）、切镜检测（`scene.detect`）全部通过

## 3. 诚实标注现场权重与多机边界
- 本机 `GPU-02` 已有 220.23 GB 现成模型（100% 就地复用，零重复下载）；其余 50 系节点与 RTX 3050 辅助机（`192.168.1.19`）安装包自带 `scripts\install_gpu_50xx_engines.ps1`（含 `WanGP` 就地共享模型）与 `scripts\install_aux_3050_engines.ps1`（先查已有再按缺补装 `Qwen3-TTS / MOSS-TTS / ACE-Step / MMAudio / MuseTalk / Demucs / WhisperX / PaddleOCR`）。
