# 源码/依赖技术证据登记（2026-12-22 最终高星活跃代码全量锁定版）

> 本清单由 `sources.json`（85 项完整登记，含 61 项原编号保留/升级 + 24 项 2026 高星成熟主力新增）自动生成，与《规范/最终开源代码锁定清单.md》及《规范/最终开源代码锁定清单.json》100% 同步。
> 角色说明：`runtime_primary`=确定运行时核心底座；`runtime_specialist`=专项成熟引擎；`fallback_only`=条件兜底备选；`build_test`=构建测试支撑；`conditional_feature`=条件功能；`own`=叙光平台自有壳与领域真源；`reference_only`/`evidence_only`=仅对照或研究依据（**严禁作为运行时依赖或被 `reuse_gate.py` 接受为可执行源码**）。

## OD · OpenDirector · reference_only

- 主地址：https://github.com/ThinkFlowLab/OpenDirector
- 辅助：https://github.com/ThinkFlowLab/OpenDirector/blob/main/docs/development/local-h3-runtime.md
- 可定位：apps/、packages/、tests/；本地 H3 /api/local-h3/status、install、start、stop、connection；CLI 项目/资产/画布/生成
- 限制与注意：【已淘汰升级】原876★早期仓，已升级替换为高星活跃栈：ComfyUI (~152k★) + WanGP (~13.5k★) + LANGGRAPH (~46.5k★) + SAGEATTN (~4k★)
- 复用规则：禁止直接作为运行依赖；原876★早期仓，已升级替换为高星活跃栈：ComfyUI (~152k★) + WanGP (~13.5k★) + LANGGRAPH (~46.5k★) + SAGEATTN (~4k★)

## IV · IV Studio · reference_only

- 主地址：https://github.com/hollisorg/iv-studio
- 辅助：https://github.com/hollisorg/iv-studio/blob/main/skills/iv-studio/SKILL.md
- 可定位：本地 stdio MCP；write_film_script、break_down_film、sketch_film_shots、rank_takes、review_take、build_rough_cut、edit_timeline、export_edit
- 限制与注意：【已淘汰升级】原206★早期仓，已升级替换为高星活跃栈：LANGGRAPH (~46.5k★) + MCP (~25k★) + LITELLM (~65.5k★) + SCREENWRITING (~2.4k★) + OPENREEL (~6.8k★)
- 复用规则：禁止直接作为运行依赖；原206★早期仓，已升级替换为高星活跃栈：LANGGRAPH (~46.5k★) + MCP (~25k★) + LITELLM (~65.5k★) + SCREENWRITING (~2.4k★) + OPENREEL (~6.8k★)

## VL · Velorn · reference_only

- 主地址：https://github.com/VelornLabs/velorn
- 可定位：electron/、src/、tests/；时间线编辑、MCP、本地 ComfyUI 工作流导入
- 限制与注意：【已淘汰升级】原565★且改GPLv3桌面仓，已升级替换为高星活跃MIT栈：OPENREEL (~6.8k★ MIT) + MEDIABUNNY (~7.7k★) + WAVESURFER (~10.5k★) + SHOTCUT/MLT (~16k★)
- 复用规则：禁止直接作为运行依赖；原565★且改GPLv3桌面仓，已升级替换为高星活跃MIT栈：OPENREEL (~6.8k★ MIT) + MEDIABUNNY (~7.7k★) + WAVESURFER (~10.5k★) + SHOTCUT/MLT (~16k★)

## DS · Drama Studio · reference_only

- 主地址：https://github.com/jeffreycayao/Drama-Studio
- 可定位：本地 MCP http://127.0.0.1:19790/mcp；Ollama/LM Studio 编辑助手；确认后应用
- 限制与注意：核对与 Velorn 代码血缘、具体 CLI 支持、离线功能边界

## WG · WanGP · runtime_primary

- 主地址：https://github.com/deepbeepmeep/WanGP
- 辅助：https://github.com/deepbeepmeep/WanGP/blob/main/docs/API.md
- 可定位：docs/SHOWRUNNER.md、docs/API.md、docs/PLUGINS.md；API 提交、状态、取消；Showrunner 编排；插件
- 限制与注意：项目崩溃恢复风险 #2802；工程文件不作为唯一真相；并发需压测

## CR · ComfyReel · reference_only

- 主地址：https://github.com/jtydhr88/ComfyReel
- 辅助：https://comfyreel.org/
- 可定位：api/、src/、workflows/、nodes/；图像/视频/音频编辑、3D、MCP
- 限制与注意：【已淘汰升级】原270★且GPLv3插件仓，已升级替换为高星活跃MIT栈：CANVAS react-konva (~6.5k★) + THREE react-three-fiber (~34.6k★) + BLENDER 无头控制图
- 复用规则：禁止直接作为运行依赖；原270★且GPLv3插件仓，已升级替换为高星活跃MIT栈：CANVAS react-konva (~6.5k★) + THREE react-three-fiber (~34.6k★) + BLENDER 无头控制图

## CF · ComfyUI · runtime_primary

- 主地址：https://github.com/Comfy-Org/ComfyUI
- 辅助：https://github.com/Comfy-Org/docs/blob/main/development/comfyui-server/comms_routes.mdx
- 可定位：server.py、execution.py；POST /prompt、WS /ws、/history/{prompt_id}、/queue、/interrupt、/free、/system_stats、/object_info、/upload/image
- 限制与注意：默认界面不暴露给普通用户；官方云端 Agent 不作为本地依赖；隔离自定义节点

## LT · LTX Desktop · reference_only

- 主地址：https://github.com/Lightricks/LTX-Desktop
- 辅助：https://docs.ltx.io/open-source-model/getting-started/overview
- 可定位：项目资产、队列、Retake、Extend、IC-LoRA；调用链待源码定位
- 限制与注意：官方本地推荐 24GB+，16GB 需实测 offload、短片段与质量；非默认

## JL · Jellyfish · reference_only

- 主地址：https://github.com/Forget-C/Jellyfish
- 可定位：共享素材库、Canvas MCP、助手审核；服务模块待定位
- 限制与注意：默认 Docker、外部 API 依赖需剥离验证

## JS · 剧流 Studio · reference_only

- 主地址：https://github.com/JerrIsTheBesta/AI-Short-Drama-Studio
- 可定位：src/services/ai/；Vue3/TS/Pinia/Vue Flow/Electron；FFmpeg.wasm
- 限制与注意：不照搬节点式默认UI；离线生成和媒体性能待测

## FF · FFmpeg / ffprobe · runtime_primary

- 主地址：https://github.com/FFmpeg/FFmpeg
- 辅助：https://ffmpeg.org/ffmpeg-filters.html
- 可定位：ffmpeg/ffprobe binaries; libavfilter; filter/encoder discovery (ffmpeg -filters/-encoders); ffprobe -show_streams/-show_format -of json
- 限制与注意：不同 Windows 构建的编码器、硬件加速能力需探测

## SEG · Meta SAM 3 / SAM 2 分割跟踪 · runtime_specialist

- 主地址：https://github.com/facebookresearch/sam3
- 辅助：https://github.com/facebookresearch/sam2
- 可定位：facebookresearch/sam3（~12.6k★，2026 开放词表图文/视频分割跟踪）兼容 sam2（~15k+★）及 ComfyUI 原生分割工作流
- 限制与注意：在 16GB 50 系主力池按需加载

## KR · Krita AI Diffusion · reference_only

- 主地址：https://github.com/Acly/krita-ai-diffusion
- 可定位：Krita 插件内选择、局部编辑及 ComfyUI 调用；不直接复用成 React
- 限制与注意：桌面插件可作辅助工具，非默认整套依赖

## LD · Local Director · reference_only

- 主地址：https://github.com/ratneshjha/local-director
- 可定位：本地导演/分镜；代码走读待做
- 限制与注意：需审查运行和工具覆盖

## QA · Qamba Studio OSS · reference_only

- 主地址：https://github.com/qamba-labs/qamba-studio-oss
- 可定位：src/lib/localStore.ts 原子 JSON、本地 Python 规划流程、Tauri
- 限制与注意：README 测试数并非本地实际测试；核实实现

## FLOW · Google Flow 产品基准 · evidence_only

- 主地址：https://blog.google/innovation-and-ai/models-and-research/google-labs/google-flow-agent-preview/
- 可定位：官方 2026-12-15 Flow Agent 预览；非开源代码
- 限制与注意：以能力为基准，不复制专有界面；不依赖长期订阅

## H3 · MiniMax H3 GGUF · evidence_only

- 主地址：https://huggingface.co/unsloth/MiniMax-H3-GGUF/blob/main/README.md
- 可定位：Q4_K FL2VA=10.64 GiB；Ref2VA=10.60 GiB；共享文本编码器 Q4_K_M=16.97 GiB
- 限制与注意：MiniMax H3 社区权重明文排除美国、欧盟、英国、韩国商业使用；默认商业主力视频模型锁定 Wan 2.2 (Apache-2.0) / LTX-2.3+ / HunyuanVideo 1.5，H3 仅作非受限区或另获授权后的可选对照

## IDE · Ideogram 4.6 · evidence_only

- 主地址：https://blog.comfy.org/p/ideogram-46-open-weights-are-now
- 可定位：ComfyUI 官方开放权重介绍；生成与编辑一套 checkpoint；12步示例
- 限制与注意：显存和质量待测；不能直接断言胜过其他图像模型

## LLM · llama.cpp · runtime_primary

- 主地址：https://github.com/ggml-org/llama.cpp
- 辅助：https://github.com/ggml-org/llama.cpp/blob/master/grammars/README.md
- 可定位：llama-server /v1/chat/completions、JSON schema grammar；本地 GGUF
- 限制与注意：工具调用模型模板需实测；更高质模型可替代，不购买API

## WG-D · WanGP Showrunner / 插件 · evidence_only

- 主地址：https://github.com/deepbeepmeep/WanGP/blob/main/docs/SHOWRUNNER.md
- 辅助：https://github.com/deepbeepmeep/WanGP/blob/main/docs/PLUGINS.md
- 可定位：docs/SHOWRUNNER.md；媒体流模块及插件接口
- 限制与注意：需隔离媒体与状态；确认接口适用于独立调度

## WG-I · WanGP 可靠性问题 · evidence_only

- 主地址：https://github.com/deepbeepmeep/WanGP/issues/2802
- 可定位：公开 issue #2802
- 限制与注意：本项目必须采用独立的版本、原子写和备份

## OD-C · OpenDirector CLI · evidence_only

- 主地址：https://github.com/ThinkFlowLab/OpenDirector/blob/main/docs/guides/cli.md
- 辅助：https://github.com/ThinkFlowLab/OpenDirector/blob/main/docs/architecture/unified-project.md
- 可定位：项目列表、资产导入、画布、视频生成 CLI；统一项目架构文档
- 限制与注意：锁定版本后逐项验证参数、退出码、断网恢复

## CF-A · ComfyUI Agent · evidence_only

- 主地址：https://blog.comfy.org/p/comfy-agent-is-now-available-in-desktop
- 可定位：官方桌面 Agent 公告
- 限制与注意：本项目必须有独立本地 Agent，不使用收费额度作为必需组件

## TTS · Qwen3-TTS · runtime_primary

- 主地址：https://github.com/QwenLM/Qwen3-TTS
- 可定位：Python qwen-tts；本地模型加载；voice design/clone；0.6B/1.7B
- 限制与注意：Windows依赖和量化路径需验证；使用有权使用的声音

## MOSS · MOSS-TTS · runtime_specialist

- 主地址：https://github.com/OpenMOSS/MOSS-TTS
- 辅助：https://github.com/OpenMOSS/MOSS-TTS-Nano
- 可定位：OpenMOSS/MOSS-TTS (~4.5k★) 与 MOSS-TTS-Nano (~4.8k★)；长语音/多说话人/环境音/立体声停顿控制
- 限制与注意：Windows是否需要独立环境、GPU需求、音色与停顿需基准

## ACE · ACE-Step 1.5 · runtime_primary

- 主地址：https://github.com/ACE-Music/ACE-Step-1.5
- 辅助：https://github.com/ACE-Music/ACE-Step-1.5/blob/main/acestep/api_server.py
- 可定位：acestep/inference.py、acestep/api_server.py；POST /release_task、/query_result，GET /v1/audio、/health
- 限制与注意：API in-memory queue，需外部作业持久化；与视频引擎分进程

## ASR · faster-whisper + WhisperX · runtime_primary

- 主地址：https://github.com/SYSTRAN/faster-whisper
- 辅助：https://github.com/m-bain/whisperX
- 可定位：WhisperModel.transcribe(word_timestamps=True)，INT8/FP16；WhisperX align/diarize
- 限制与注意：时间戳边界仍需验证；模型初次下载并缓存；语种对齐模型要分别测

## LIP · MuseTalk · runtime_specialist

- 主地址：https://github.com/TMElyralab/MuseTalk
- 可定位：1.5版本本地推理和训练脚本；视频+音频驱动口型
- 限制与注意：项目V100速度不能视作本机速度；跟踪、人脸边缘和Windows待测

## OC · OpenCut · reference_only

- 主地址：https://github.com/OpenCut-app/OpenCut
- 辅助：https://github.com/OpenCut-app/opencut-classic
- 可定位：crates/media/、apps/desktop/README.md；React/ Rust；classic和重写分支区分
- 限制与注意：【已淘汰升级】opencut-classic 已归档且 Rust 重写版未就绪，已升级替换为 OPENREEL (~6.8k★ MIT) + MEDIABUNNY (~7.7k★)
- 复用规则：禁止直接作为运行依赖；opencut-classic 已归档且 Rust 重写版未就绪，已升级替换为 OPENREEL (~6.8k★ MIT) + MEDIABUNNY (~7.7k★)

## CORE · 叙光 NARRALUME 核心平台 · own

- 主地址：local://filmforge
- 可定位：平台自有核心：叙光商业级原创UI壳、统一Series→Episode→Scene→Shot→Take项目/资产/版本领域模型、86条REST/SSE契约、多GPU物理隔离路由策略与受控适配桥；专业引擎内核一律复用成熟高星开源组件
- 限制与注意：禁止用第三方 UI 并列拼接

## WEB · React / Vite + TypeScript · runtime_primary

- 主地址：https://github.com/vitejs/vite
- 辅助：https://github.com/facebook/react
- 可定位：packages/create-vite/template-react-ts；React 19 compatible pair；pnpm-lock.yaml
- 限制与注意：浏览器桌面优先，自有界面；先锁实际兼容版

## UI · Radix primitives / shadcn UI · runtime_primary

- 主地址：https://github.com/radix-ui/primitives
- 辅助：https://github.com/shadcn-ui/ui
- 可定位：dialog、tooltip、popover、dropdown menu、tabs via npm package; shadcn仅组件源码
- 限制与注意：不得复制 Google Flow 界面

## STATE · TanStack Query / Zustand · runtime_primary

- 主地址：https://github.com/TanStack/query
- 辅助：https://github.com/pmndrs/zustand
- 可定位：@tanstack/react-query；Zustand transient UI state
- 限制与注意：服务端是项目唯一真源；UI缓存不是工程

## DND · Atlassian Pragmatic Drag and Drop (升级替代 dnd-kit) · runtime_primary

- 主地址：https://github.com/atlassian/pragmatic-drag-and-drop
- 辅助：https://github.com/atlassian/pragmatic-drag-and-drop
- 可定位：packages/core + packages/hitbox；跨资产库/分镜/时间线生产级拖拽（~12.8k+★，Apache-2.0，2026持续活跃）
- 限制与注意：升级替代文档仓已归档的 clauderic/dnd-kit

## CANVAS · React Konva · runtime_primary

- 主地址：https://github.com/konvajs/react-konva
- 辅助：https://github.com/konvajs/konva
- 可定位：Stage、Layer、Shape；mask绘制和transform；React 19版本配对
- 限制与注意：画面预览仅代理；导出采用确定性渲染

## THREE · React Three Fiber · runtime_specialist

- 主地址：https://github.com/pmndrs/react-three-fiber
- 辅助：https://github.com/mrdoob/three.js
- 可定位：Canvas/PerspectiveCamera；轨迹、3D previz；配对 React 版本
- 限制与注意：3D预演不是视频生成能精确遵循任意轨迹的保证

## BACK · FastAPI + Pydantic · runtime_primary

- 主地址：https://github.com/fastapi/fastapi
- 辅助：https://github.com/pydantic/pydantic
- 可定位：FastAPI routers、WebSocket、OpenAPI；Pydantic strict models
- 限制与注意：合同自定义；每次变更更新schema

## DB · SQLAlchemy + Alembic · runtime_primary

- 主地址：https://github.com/sqlalchemy/sqlalchemy
- 辅助：https://github.com/sqlalchemy/alembic
- 可定位：ORM/transactions + SQLite WAL本机；Alembic revisions
- 限制与注意：SQLite文件不放SMB；DB写入只在controller

## OTIO · OpenTimelineIO · runtime_primary

- 主地址：https://github.com/AcademySoftwareFoundation/OpenTimelineIO
- 辅助：https://github.com/AcademySoftwareFoundation/OpenTimelineIO/blob/main/docs/tutorials/architecture.md
- 可定位：otio.schema.Timeline/Stack/Track/Clip；RationalTime；adapters
- 限制与注意：仅交换，不当渲染器；自有schema保留effects

## MLT · MLT Framework · runtime_primary

- 主地址：https://github.com/mltframework/mlt
- 辅助：https://www.mltframework.org/
- 可定位：MLT Framework 多轨 XML 与帧服务核心（~1.9k★），在 Windows 统一经由 SHOTCUT 预编译 melt.exe 无头调用，避免硬编译 mlt7 Python 扩展
- 限制与注意：Windows实测后才可启用，不是默认必须依赖

## OCIO · OpenColorIO · runtime_specialist

- 主地址：https://github.com/AcademySoftwareFoundation/OpenColorIO
- 可定位：OCIO configs/colorspace/processor；LUT与ACES
- 限制与注意：软件正确处理颜色管理，HDR交付需额外设备实测

## WFT · ComfyUI workflow_templates · runtime_primary

- 主地址：https://github.com/Comfy-Org/workflow_templates
- 辅助：https://github.com/Comfy-Org/docs
- 可定位：templates/*.json；官方模型工作流；API格式由已锁版本导出并校验
- 限制与注意：UI workflow不能直接当/prompt API JSON；需要编译或真实API export

## VACE · Wan VACE / WanVideoWrapper · runtime_specialist

- 主地址：https://github.com/kijai/ComfyUI-WanVideoWrapper
- 辅助：https://github.com/Comfy-Org/docs/blob/main/tutorials/video/wan/vace.mdx
- 可定位：VACE/pose/depth/camera 对应锁版节点；优先Comfy原生工作流
- 限制与注意：视频inpaint/多参考/姿态深度仅按模型真实支持暴露

## ANIM · Wan Animate / camera workflows · runtime_specialist

- 主地址：https://github.com/Wan-Video/Wan2.2
- 辅助：https://github.com/Comfy-Org/docs/blob/main/tutorials/video/wan/wan2-2-animate.mdx
- 可定位：官方Wan2.2 Animate及Fun Camera模板先走Comfy；动作/换人/运镜
- 限制与注意：原生相机预设另见 docs/tutorials/video/wan/wan2-2-fun-camera.mdx；任意轨迹需验证

## IMG · Qwen-Image / image edit workflows · runtime_specialist

- 主地址：https://github.com/QwenLM/Qwen-Image
- 辅助：https://github.com/Comfy-Org/docs/blob/main/tutorials/image/qwen/qwen-image.mdx
- 可定位：使用官方Comfy生成/编辑/Union Control模板与权重；原生工作流优先
- 限制与注意：新一代模型优先比较而非强行使用旧版

## TRAIN · AI Toolkit · runtime_specialist

- 主地址：https://github.com/ostris/ai-toolkit
- 辅助：https://github.com/ostris/ai-toolkit/blob/main/FAQ.md
- 可定位：run.py config/*.yml；config/examples；LoRA恢复checkpoint
- 限制与注意：16GB训练未保证；量化训练先测试；训练独占GPU

## MM · MMAudio · runtime_specialist

- 主地址：https://github.com/hkchengrex/MMAudio
- 辅助：https://github.com/hkchengrex/MMAudio/blob/main/demo.py
- 可定位：demo.py --duration --video --prompt；mmaudio.eval_utils.generate
- 限制与注意：视频条件动作/环境音；模型默认8秒，长片按段处理

## SEP · Demucs (原作者活跃维护版 adefossez/demucs) · runtime_specialist

- 主地址：https://github.com/adefossez/demucs
- 辅助：https://github.com/adefossez/demucs
- 可定位：demucs.separate CLI/API；多轨人声/伴奏/鼓点/贝斯分离（~3.7k★，MIT，活跃维护；搭配 AUDIO_SEP 支持 BS-RoFormer）
- 限制与注意：已彻底淘汰 2025-01-01 归档只读的 facebookresearch/demucs

## DENOISE · DeepFilterNet · runtime_specialist

- 主地址：https://github.com/Rikorose/DeepFilterNet
- 可定位：Windows兼容CLI/Python运行路径由本地验证；48k语音增强
- 限制与注意：Rikorose/DeepFilterNet (~5.3k★ 2026 活跃)；若 Windows 遇 Rust/maturin 编译问题，以 ONNX 导出推理或 xiph/rnnoise 兜底，不破坏主环境

## VFI · ComfyUI Frame Interpolation · runtime_specialist

- 主地址：https://github.com/Fannovel16/ComfyUI-Frame-Interpolation
- 辅助：https://github.com/Fannovel16/ComfyUI-Frame-Interpolation/blob/main/__init__.py
- 可定位：__init__.py NODE_CLASS_MAPPINGS；RIFE VFI、FILM
- 限制与注意：Windows安装依赖与插帧伪影需比较；可退FFmpeg minterpolate但标明非同等AI质量

## UP · SeedVR2 视频/图像超分 (升级替代停更 Real-ESRGAN) · runtime_specialist

- 主地址：https://github.com/numz/ComfyUI-SeedVR2_VideoUpscaler
- 辅助：https://github.com/IceClear/SeedVR2
- 可定位：ComfyUI 原生/SeedVR2 3B INT8/FP8 一步扩散时序超分 + ComfyUI 内置超分权重加载器（~3k+★，Apache-2.0）
- 限制与注意：已彻底淘汰多年未维护的 xinntao/Real-ESRGAN；需在 16GB 50 系主力池运行，避免 8GB 辅助卡 OOM

## VISION · Qwen3-VL / Transformers · runtime_specialist

- 主地址：https://github.com/huggingface/transformers
- 辅助：https://github.com/QwenLM/Qwen3-VL
- 可定位：docs/source/en/model_doc/qwen3_vl.md；本地小/中型VLM，采样视频帧
- 限制与注意：更先进兼容模型可按门禁替代；VLM判断非客观真值

## HUB · huggingface_hub · runtime_primary

- 主地址：https://github.com/huggingface/huggingface_hub
- 辅助：https://github.com/huggingface/huggingface_hub/blob/main/src/huggingface_hub/_snapshot_download.py
- 可定位：hf_hub_download/snapshot_download(revision=commit,local_files_only=True)
- 限制与注意：仅拉白名单文件，校验SHA；不自动trust_remote_code

## PYAV · PyAV · runtime_specialist

- 主地址：https://github.com/PyAV-Org/PyAV
- 可定位：av.open / frame pts / audio resample；FFmpeg bindings
- 限制与注意：时间戳严格按 time_base，Windows轮子待检

## MON · psutil & NVIDIA NVML · runtime_primary

- 主地址：https://github.com/giampaolo/psutil
- 辅助：https://developer.nvidia.com/management-library-nvml
- 可定位：CPU/RAM/disk; nvidia-smi --query-gpu... and official NVML binding
- 限制与注意：无NVML的节点标unknown；不编造数据

## PW · Playwright · build_test

- 主地址：https://github.com/microsoft/playwright
- 可定位：@playwright/test；screenshots、browser tests、trace
- 限制与注意：实际Windows和Chrome/Edge测试

## PYTEST · pytest · build_test

- 主地址：https://github.com/pytest-dev/pytest
- 可定位：pytest -m unit/contract/integration/hardware/offline；JUnit XML
- 限制与注意：禁止把mock通过当真机通过

## UV · uv · build_test

- 主地址：https://github.com/astral-sh/uv
- 可定位：uv lock/sync --frozen；独立venv和wheel cache
- 限制与注意：每引擎独立锁，不混用torch环境

## MAP · MapLibre GL JS · conditional_feature

- 主地址：https://github.com/maplibre/maplibre-gl-js
- 可定位：地图可选离线导入GeoJSON/本地tiles及自有style
- 限制与注意：默认不联网、地图素材用户导入；无瓦片就显示本地地图数据或明确不可用

## MCP · Model Context Protocol Python SDK · runtime_specialist

- 主地址：https://github.com/modelcontextprotocol/python-sdk
- 可定位：本地stdio / streamable HTTP；typed tools
- 限制与注意：不接受远端未经授权的工具/命令

## OPENCV · OpenCV · runtime_specialist

- 主地址：https://github.com/opencv/opencv
- 可定位：optical flow、tracking、mask transform、image ops
- 限制与注意：算法辅助，不把光流当生成模型

## OPENREEL · OpenReel Video (packages/core) · runtime_primary

- 主地址：https://github.com/Augani/openreel-video
- 辅助：https://github.com/Augani/openreel-video
- 可定位：packages/core 无头多轨剪辑引擎（actions/video/audio/graphics/text/export，WebCodecs + WebGPU，~6.8k★ MIT，2026 活跃）
- 限制与注意：浏览器专属着色器走服务端 MLT 导出前须自动栅格化透明轨保所见即所得
- 复用规则：直接复用 packages/core 剪辑核心接入叙光原创 UI 壳，不照搬原皮肤

## MEDIABUNNY · Mediabunny · runtime_primary

- 主地址：https://github.com/Vanilagy/mediabunny
- 辅助：https://github.com/Vanilagy/mediabunny
- 可定位：纯 TypeScript 零依赖浏览器 WebCodecs 音视频解复用/复用与逐帧定位引擎（~7.7k★，2026 活跃）
- 限制与注意：核验浏览器 WebCodecs 编解码支持矩阵
- 复用规则：用于浏览器逐帧解码、并排同步对比复刻工作台与高速导出底层

## WAVESURFER · WaveSurfer.js · runtime_primary

- 主地址：https://github.com/katspaugh/wavesurfer.js
- 辅助：https://github.com/katspaugh/wavesurfer.js
- 可定位：Web 音轨波形渲染、缩放与区间选区组件（~10.5k★，BSD-3-Clause，2026 活跃）
- 限制与注意：长音频启用峰图缓存防主线程卡顿
- 复用规则：用于多轨剪辑与并排审片工作台的音频波形交互

## SHOTCUT · Shotcut (预编译 Windows melt.exe) · runtime_primary

- 主地址：https://github.com/mltframework/shotcut
- 辅助：https://github.com/mltframework/shotcut/releases
- 可定位：Windows 官方预编译便携包内置无头 melt.exe CLI 渲染器（~16k★，2026 活跃）
- 限制与注意：以独立 CLI 子进程隔离调用渲染 MLT XML，避免 Windows 编译 mlt7 绑定与 GPL 传染
- 复用规则：作为服务端专业多轨渲染与批导出执行器

## TEMPORAL · Temporal Durable Execution · runtime_primary

- 主地址：https://github.com/temporalio/temporal
- 辅助：https://github.com/temporalio/sdk-python
- 可定位：中央耐久 DAG 编排、重试/超时/心跳/取消与按 GPU 池分 Task Queue 派发（~25.2k★，MIT）
- 限制与注意：生产服务端须在主控机经 Docker/WSL2 + PostgreSQL 部署，严禁拿 start-dev 当生产；各 Windows GPU 节点跑原生 Python Worker；外部 GPU 进程清理仍由 NVML+fencing 闭环
- 复用规则：唯一中央持久执行主权，配合业务控制面状态投影，不双主

## PREFECT · Prefect 3 · fallback_only

- 主地址：https://github.com/PrefectHQ/prefect
- 辅助：https://github.com/PrefectHQ/prefect
- 可定位：纯原生 Windows Python 流程编排与并发控制备选（~24.4k★，Apache-2.0）
- 限制与注意：仅当主控机明确禁止 Docker/WSL2 时替代 Temporal，严禁与 Temporal 同时运行
- 复用规则：单一中央调度备选

## RUSTFS · RustFS (S3 Object Storage) · runtime_specialist

- 主地址：https://github.com/rustfs/rustfs
- 辅助：https://github.com/rustfs/rustfs
- 可定位：高性能 Rust S3 兼容对象存储（~37.4k+★，Apache-2.0，2026 活跃；升级替代 2026 已归档 EOL 的 MinIO）
- 限制与注意：单机控制端默认用不可变 SHA-256 本地文件对象库，多机大规模素材池化时按需启用
- 复用规则：作为可选多机 S3 内容寻址对象存储后端

## SAGEATTN · SageAttention (Blackwell sm_120) · runtime_specialist

- 主地址：https://github.com/thu-ml/SageAttention
- 辅助：https://github.com/thu-ml/SageAttention
- 可定位：2–5x 量化注意力加速核，配合 50 系 NVFP4/FP8 + LightX2V 蒸馏将 16GB 单镜压入 35–90 秒（~4k★，Apache-2.0）
- 限制与注意：Windows RTX 50 系必须安装匹配 Python/CUDA 12.8–13.0 的 sm_120 预编译 .whl，并在 ComfyUI 中通过 KJNodes Patch Sage Attention 节点（sageattn_qk_int8_pv_fp16_cuda）启用；严禁裸 pip install 与全局 --use-sage-attention 启动参数（防黑图崩溃）
- 复用规则：集成进 6 张 16GB 50 系 ComfyUI 推理环境

## SEEDVR2 · ComfyUI-SeedVR2 VideoUpscaler · runtime_specialist

- 主地址：https://github.com/numz/ComfyUI-SeedVR2_VideoUpscaler
- 辅助：https://github.com/IceClear/SeedVR2
- 可定位：基于 ICLR 2026 Apache-2.0 SeedVR2 3B/7B 的一步扩散时序一致视频/图像超分（~3k+★，支持 BlockSwap/Tiling/FP8/GGUF）
- 限制与注意：3B/7B 需 8–14GB+ 显存，归属 6×16GB 50 系主力池（如 5060 Ti 机动位），严禁下放 8GB 3050
- 复用规则：替代停更的 Real-ESRGAN 承担视频时序增强与 1080p/4K 提清

## AUDIO_SEP · Python Audio Separator (BS-RoFormer/MDX/Demucs) · runtime_specialist

- 主地址：https://github.com/nomadkaraoke/python-audio-separator
- 辅助：https://github.com/nomadkaraoke/python-audio-separator
- 可定位：统一 Python API/CLI 音频分离工具，支持 BS-RoFormer、Mel-Band RoFormer、MDX-Net 与 Demucs v4（~1.58k★，MIT，2026 活跃）
- 限制与注意：与 adefossez/demucs 协同，优先用 RoFormer 模型获得更干净人声/伴奏分离
- 复用规则：升级替代已归档的 facebookresearch/demucs

## LANGGRAPH · LangGraph · runtime_primary

- 主地址：https://github.com/langchain-ai/langgraph
- 辅助：https://github.com/langchain-ai/langgraph
- 可定位：有状态多步 AI 导演图编排、持久化 Checkpoint、人机审批中断（HITL）与多轮修订（~46.5k★，MIT）
- 限制与注意：作为 AI 导演与认知子流程编排，受中央 Temporal 作业与权限契约管控，不另建 GPU 派单权威
- 复用规则：升级替代低星导演壳（IV Studio / OpenDirector）的 Agent 编排层

## LITELLM · LiteLLM · runtime_primary

- 主地址：https://github.com/BerriAI/litellm
- 辅助：https://github.com/BerriAI/litellm
- 可定位：统一外部单订阅与本地 llama.cpp 模型调用网关、结构化输出、预算限额与脱敏审计日志（~65.5k★，MIT）
- 限制与注意：仅接入用户明确授权的单一活跃订阅入口或本地 llama-server，严禁擅开额外付费生成 API
- 复用规则：作为 X02 认知网关统一适配与预算治理底座

## SCREENWRITING · Screenwriting Skills · runtime_specialist

- 主地址：https://github.com/jtydhr88/screenwriting-skills
- 辅助：https://github.com/jtydhr88/screenwriting-skills
- 可定位：职业编剧、长剧故事圣经、季弧、角色冲突、对白润色与跨文化本土化 Skill 集（~2.4k★，2026 活跃）
- 限制与注意：仅复用编剧方法论与模板，不作为全局钩子安装，不照搬样例剧本
- 复用规则：融合进叙光 Series→Episode→Scene→Shot 编剧与长剧连续性正典

## BLENDER · Blender (Headless 3D Control) · runtime_specialist

- 主地址：https://github.com/blender/blender
- 辅助：https://www.blender.org/
- 可定位：全球最成熟开源 3D 引擎，按需无头 CLI 渲染精确深度/法线/骨骼姿态/相机轨迹控制图（~15k★ 镜像）
- 限制与注意：仅在 R3F 轻量预演无法满足精确几何约束时以独立 CLI 子进程调用，不建完整 3D 建模软件
- 复用规则：与 react-three-fiber 协同升级替代 GPLv3 ComfyReel 的 3D 导演功能

## REA · REA-Video (VIDEO.md) · runtime_primary

- 主地址：https://github.com/JuneYaooo/rea-video
- 辅助：https://github.com/JuneYaooo/rea-video
- 可定位：参考视频逐镜逆向拆解（实拍/AI/3D/程序分类、分轨取证）并输出标准 VIDEO.md 蓝图（~18.9k★，Apache-2.0）
- 限制与注意：Windows 统一使用 PowerShell 7+ 与无空格短正斜杠路径；禁用默认未授权付费 VLM .env，接入单订阅认知网关或人工交接
- 复用规则：作为 X04 参考逆向拆解首选引擎

## HYPIT · Hypit (SVML Video-as-Code) · runtime_primary

- 主地址：https://github.com/hypit-ai/hypit
- 辅助：https://github.com/hypit-ai/hypit
- 可定位：词级锚定 SVML 可执行配方、显式 build-record 局部缓存、批量变体与 HyperFrames 渲染管线（~33k+★，2026 活跃）
- 限制与注意：修改版 Apache-2.0（个人与单租户企业内部商用免费，对外多租户 SaaS 或商业再分发需商授）；Windows 须用 PowerShell 7+ 及无空格短路径；禁用默认云付费 provider
- 复用规则：作为 X05/X06 可执行配方与多变体混合制片引擎

## REMOTION · Remotion · runtime_specialist

- 主地址：https://github.com/remotion-dev/remotion
- 辅助：https://github.com/remotion-dev/remotion
- 可定位：React 程序化动效、动态字幕、标题图表与数据可视化视频渲染引擎（~78k+★，2026 活跃）
- 限制与注意：个人及 ≤3 人团队免费商用，>3 人公司需商业许可
- 复用规则：承担确定性文字/Logo/动态图形/解说图表图层渲染

## TRENDRADAR · TrendRadar · runtime_primary

- 主地址：https://github.com/sansan0/TrendRadar
- 辅助：https://github.com/sansan0/TrendRadar
- 可定位：多平台热点榜单聚合、RSS、AI 语义过滤与 MCP 趋势发现服务（~64.6k★，2026 活跃）
- 限制与注意：仅作公开热点发现层，不冒充全平台播放/留存数据
- 复用规则：与 RSSHub、官方 API 及按需低成本合规数据 API（如 TikHub/Apify）协同构成 X03 灵感雷达

## RSSHUB · RSSHub · runtime_primary

- 主地址：https://github.com/DIYgod/RSSHub
- 辅助：https://github.com/DIYgod/RSSHub
- 可定位：可扩展公开订阅路由与信息发现引擎（~47.7k★，MIT，2026 活跃）
- 限制与注意：按实际路由可用性配置退避缓存，不冒充全站播放统计
- 复用规则：作为 X03 公开订阅与热点发现路由

## SCRAPY · Scrapy · runtime_specialist

- 主地址：https://github.com/scrapy/scrapy
- 辅助：https://github.com/scrapy/scrapy
- 可定位：通用合法公开数据采集与断点恢复框架（~66k★，BSD-3）
- 限制与注意：仅在官方接口/授权数据 API 未覆盖的合法公开缺口使用，严禁绕登录/反爬/抓 Cookie
- 复用规则：作为 X03 合法公开采集兜底框架

## FAISS · FAISS · runtime_specialist

- 主地址：https://github.com/facebookresearch/faiss
- 辅助：https://github.com/facebookresearch/faiss
- 可定位：高性能稠密向量相似度检索与聚类库（~42k★，MIT，2026 活跃）
- 限制与注意：SQLite 模式下作为单机向量索引权威；切换 PostgreSQL 后统一改用 PGVECTOR 不双权威
- 复用规则：用于跨项目素材、镜头与配方多模态检索

## PGVECTOR · pgvector · runtime_specialist

- 主地址：https://github.com/pgvector/pgvector
- 辅助：https://github.com/pgvector/pgvector
- 可定位：PostgreSQL 原生 HNSW/IVFFlat 向量检索扩展（~24k★，2026 活跃）
- 限制与注意：仅在启用 PostgreSQL 时替代 FAISS，保持唯一检索权威
- 复用规则：PG 部署模式下的统一向量检索扩展

## OPENCLIP · OpenCLIP · runtime_specialist

- 主地址：https://github.com/mlfoundations/open_clip
- 辅助：https://github.com/mlfoundations/open_clip
- 可定位：开源视觉-文本多模态嵌入模型框架（~14.3k★，MIT，2026 活跃）
- 限制与注意：与 Sentence Transformers 分工负责视觉与文本模态
- 复用规则：用于视觉素材检索、相似镜头去重与视觉特征提取

## PYANNOTE · pyannote-audio · runtime_specialist

- 主地址：https://github.com/pyannote/pyannote-audio
- 辅助：https://github.com/pyannote/pyannote-audio
- 可定位：PyTorch 说话人分离（Diarization）与语音活动检测工具包（~10.9k★，MIT，2026 活跃）
- 限制与注意：与 WhisperX 统一部署在辅助机/3050，核验权重访问许可
- 复用规则：承担多人对白说话人切分与角色音轨映射
