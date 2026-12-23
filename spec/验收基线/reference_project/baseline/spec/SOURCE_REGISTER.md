# 源码/依赖技术证据登记（2026-12-17）

选择角色：runtime_primary=确定运行时底座；runtime_specialist=专项能力；reuse_first=优先抽取可复用源码；fallback_only=实测必要才启用；reference_only=对照；evidence_only=文档/模型依据；build_test=施工支撑；conditional_feature=条件功能；own=本工程自研。冻结SHA、实际源码符号和Windows兼容结果由对应工包归档，不能将此登记视为实机结论。

## OD · OpenDirector · reuse_first

- 主地址：https://github.com/ThinkFlowLab/OpenDirector
- 辅助：https://github.com/ThinkFlowLab/OpenDirector/blob/main/docs/development/local-h3-runtime.md
- 可定位：apps/、packages/、tests/；本地 H3 /api/local-h3/status、install、start、stop、connection；CLI 项目/资产/画布/生成
- 限制：远程代码尚未克隆；16GB 性能及独立后端适配待测
- 抽取规则：首选复用本地H3 runtime安装/检测、project/asset/canvas操作、Motion Studio可提取组件；通过 docs/development/local-h3-runtime.md、docs/guides/cli.md定位；不复用专有界面。

## IV · IV Studio · reuse_first

- 主地址：https://github.com/hollisorg/iv-studio
- 辅助：https://github.com/hollisorg/iv-studio/blob/main/skills/iv-studio/SKILL.md
- 可定位：本地 stdio MCP；write_film_script、break_down_film、sketch_film_shots、rank_takes、review_take、build_rough_cut、edit_timeline、export_edit
- 限制：11/12月活动与实际测试需锁 SHA；不要把描述当已验证功能
- 抽取规则：首选复用真实MCP工具、shot/take数据转换、候选挑选、粗剪/时间线操作；以锁版 skills/iv-studio/SKILL.md 和 MCP工具注册表定位；不得把整个Electron app变成第二真源。

## VL · Velorn · reuse_first

- 主地址：https://github.com/VelornLabs/velorn
- 辅助：见主仓库
- 可定位：electron/、src/、tests/；时间线编辑、MCP、本地 ComfyUI 工作流导入
- 限制：部分 Visuals/Sound 依赖云付费；替换或关闭，不能作为离线依赖
- 抽取规则：首选提取 timeline交互、preview/apply undo、局部生成及交付逻辑；从 docs/MCP.md 与 src/electron 目录定位真实文件。若耦合不可分则以统一timeline命令适配，记录理由/测试。

## DS · Drama Studio · reference_only

- 主地址：https://github.com/jeffreycayao/Drama-Studio
- 辅助：见主仓库
- 可定位：本地 MCP http://127.0.0.1:19790/mcp；Ollama/LM Studio 编辑助手；确认后应用
- 限制：核对与 Velorn 代码血缘、具体 CLI 支持、离线功能边界

## WG · WanGP · runtime_primary

- 主地址：https://github.com/deepbeepmeep/WanGP
- 辅助：https://github.com/deepbeepmeep/WanGP/blob/main/docs/API.md
- 可定位：docs/SHOWRUNNER.md、docs/API.md、docs/PLUGINS.md；API 提交、状态、取消；Showrunner 编排；插件
- 限制：项目崩溃恢复风险 #2802；工程文件不作为唯一真相；并发需压测

## CR · ComfyReel · reuse_first

- 主地址：https://github.com/jtydhr88/ComfyReel
- 辅助：https://comfyreel.org/
- 可定位：api/、src/、workflows/、nodes/；图像/视频/音频编辑、3D、MCP
- 限制：部分遮罩、镜头时长限制；不是所有编辑能力都可直接复用
- 抽取规则：首选复用图片画布、mask、3D、视频编辑工作流相关独立实现；通过api/、src/、workflows/、nodes/定位。若集成失败用Konva+Comfy原生模板替代并记录。

## CF · ComfyUI · runtime_primary

- 主地址：https://github.com/Comfy-Org/ComfyUI
- 辅助：https://github.com/Comfy-Org/docs/blob/main/development/comfyui-server/comms_routes.mdx
- 可定位：server.py、execution.py；POST /prompt、WS /ws、/history/{prompt_id}、/queue、/interrupt、/free、/system_stats、/object_info、/upload/image
- 限制：默认界面不暴露给普通用户；官方云端 Agent 不作为本地依赖；隔离自定义节点

## LT · LTX Desktop · reference_only

- 主地址：https://github.com/Lightricks/LTX-Desktop
- 辅助：https://docs.ltx.io/open-source-model/getting-started/overview
- 可定位：项目资产、队列、Retake、Extend、IC-LoRA；调用链待源码定位
- 限制：官方本地推荐 24GB+，16GB 需实测 offload、短片段与质量；非默认

## JL · Jellyfish · reference_only

- 主地址：https://github.com/Forget-C/Jellyfish
- 辅助：见主仓库
- 可定位：共享素材库、Canvas MCP、助手审核；服务模块待定位
- 限制：默认 Docker、外部 API 依赖需剥离验证

## JS · 剧流 Studio · reference_only

- 主地址：https://github.com/JerrIsTheBesta/AI-Short-Drama-Studio
- 辅助：见主仓库
- 可定位：src/services/ai/；Vue3/TS/Pinia/Vue Flow/Electron；FFmpeg.wasm
- 限制：不照搬节点式默认UI；离线生成和媒体性能待测

## FF · FFmpeg / ffprobe · runtime_primary

- 主地址：https://github.com/FFmpeg/FFmpeg
- 辅助：https://ffmpeg.org/ffmpeg-filters.html
- 可定位：ffmpeg/ffprobe binaries; libavfilter; filter/encoder discovery (ffmpeg -filters/-encoders); ffprobe -show_streams/-show_format -of json
- 限制：不同 Windows 构建的编码器、硬件加速能力需探测

## SEG · SAM3.1 workflow · runtime_specialist

- 主地址：https://huggingface.co/Comfy-Org/sam3.1
- 辅助：https://github.com/Comfy-Org/workflow_templates/blob/main/templates/utility_video_segment_sam3.json
- 可定位：官方图片/视频工作流；文本、点、矩形mask与跟踪
- 限制：核对真实工作流、节点兼容及显存；使用Comfy原生支持

## KR · Krita AI Diffusion · reference_only

- 主地址：https://github.com/Acly/krita-ai-diffusion
- 辅助：见主仓库
- 可定位：Krita 插件内选择、局部编辑及 ComfyUI 调用；不直接复用成 React
- 限制：桌面插件可作辅助工具，非默认整套依赖

## LD · Local Director · reference_only

- 主地址：https://github.com/ratneshjha/local-director
- 辅助：见主仓库
- 可定位：本地导演/分镜；代码走读待做
- 限制：需审查运行和工具覆盖

## QA · Qamba Studio OSS · reference_only

- 主地址：https://github.com/qamba-labs/qamba-studio-oss
- 辅助：见主仓库
- 可定位：src/lib/localStore.ts 原子 JSON、本地 Python 规划流程、Tauri
- 限制：README 测试数并非本地实际测试；核实实现

## FLOW · Google Flow 产品基准 · evidence_only

- 主地址：https://blog.google/innovation-and-ai/models-and-research/google-labs/google-flow-agent-preview/
- 辅助：见主仓库
- 可定位：官方 2026-12-15 Flow Agent 预览；非开源代码
- 限制：以能力为基准，不复制专有界面；不依赖长期订阅

## H3 · MiniMax H3 GGUF · evidence_only

- 主地址：https://huggingface.co/unsloth/MiniMax-H3-GGUF/blob/main/README.md
- 辅助：见主仓库
- 可定位：Q4_K FL2VA=10.64 GiB；Ref2VA=10.60 GiB；共享文本编码器 Q4_K_M=16.97 GiB
- 限制：是否支持 GGUF、模型阶段交换、GPU/CPU offload 在具体引擎实测

## IDE · Ideogram 4.6 · evidence_only

- 主地址：https://blog.comfy.org/p/ideogram-46-open-weights-are-now
- 辅助：见主仓库
- 可定位：ComfyUI 官方开放权重介绍；生成与编辑一套 checkpoint；12步示例
- 限制：显存和质量待测；不能直接断言胜过其他图像模型

## LLM · llama.cpp · runtime_primary

- 主地址：https://github.com/ggml-org/llama.cpp
- 辅助：https://github.com/ggml-org/llama.cpp/blob/master/grammars/README.md
- 可定位：llama-server /v1/chat/completions、JSON schema grammar；本地 GGUF
- 限制：工具调用模型模板需实测；更高质模型可替代，不购买API

## WG-D · WanGP Showrunner / 插件 · evidence_only

- 主地址：https://github.com/deepbeepmeep/WanGP/blob/main/docs/SHOWRUNNER.md
- 辅助：https://github.com/deepbeepmeep/WanGP/blob/main/docs/PLUGINS.md
- 可定位：docs/SHOWRUNNER.md；媒体流模块及插件接口
- 限制：需隔离媒体与状态；确认接口适用于独立调度

## WG-I · WanGP 可靠性问题 · evidence_only

- 主地址：https://github.com/deepbeepmeep/WanGP/issues/2802
- 辅助：见主仓库
- 可定位：公开 issue #2802
- 限制：本项目必须采用独立的版本、原子写和备份

## OD-C · OpenDirector CLI · evidence_only

- 主地址：https://github.com/ThinkFlowLab/OpenDirector/blob/main/docs/guides/cli.md
- 辅助：https://github.com/ThinkFlowLab/OpenDirector/blob/main/docs/architecture/unified-project.md
- 可定位：项目列表、资产导入、画布、视频生成 CLI；统一项目架构文档
- 限制：锁定版本后逐项验证参数、退出码、断网恢复

## CF-A · ComfyUI Agent · evidence_only

- 主地址：https://blog.comfy.org/p/comfy-agent-is-now-available-in-desktop
- 辅助：见主仓库
- 可定位：官方桌面 Agent 公告
- 限制：本项目必须有独立本地 Agent，不使用收费额度作为必需组件

## TTS · Qwen3-TTS · runtime_primary

- 主地址：https://github.com/QwenLM/Qwen3-TTS
- 辅助：见主仓库
- 可定位：Python qwen-tts；本地模型加载；voice design/clone；0.6B/1.7B
- 限制：Windows依赖和量化路径需验证；使用有权使用的声音

## MOSS · MOSS-TTS · runtime_specialist

- 主地址：https://github.com/nanowindlab/MOSS-TTS
- 辅助：见主仓库
- 可定位：MossTTSLocal 4B v1.5；SGLang-Omni /v1/audio/speech；长语音/多说话人/环境音
- 限制：Windows是否需要独立环境、GPU需求、音色与停顿需基准

## ACE · ACE-Step 1.5 · runtime_primary

- 主地址：https://github.com/ACE-Music/ACE-Step-1.5
- 辅助：https://github.com/ACE-Music/ACE-Step-1.5/blob/main/acestep/api_server.py
- 可定位：acestep/inference.py、acestep/api_server.py；POST /release_task、/query_result，GET /v1/audio、/health
- 限制：API in-memory queue，需外部作业持久化；与视频引擎分进程

## ASR · faster-whisper + WhisperX · runtime_primary

- 主地址：https://github.com/SYSTRAN/faster-whisper
- 辅助：https://github.com/m-bain/whisperX
- 可定位：WhisperModel.transcribe(word_timestamps=True)，INT8/FP16；WhisperX align/diarize
- 限制：时间戳边界仍需验证；模型初次下载并缓存；语种对齐模型要分别测

## LIP · MuseTalk · runtime_specialist

- 主地址：https://github.com/TMElyralab/MuseTalk
- 辅助：见主仓库
- 可定位：1.5版本本地推理和训练脚本；视频+音频驱动口型
- 限制：项目V100速度不能视作本机速度；跟踪、人脸边缘和Windows待测

## OC · OpenCut · reference_only

- 主地址：https://github.com/OpenCut-app/OpenCut
- 辅助：https://github.com/OpenCut-app/opencut-classic
- 可定位：crates/media/、apps/desktop/README.md；React/ Rust；classic和重写分支区分
- 限制：重写版 Editor API/MCP/headless 属路线图；试classic并核验是否满足完整剪辑

## CORE · 本工程 FilmForge · own

- 主地址：local://filmforge
- 辅助：见主仓库
- 可定位：自研单一项目数据、控制层、DAG、适配、UI、版本、日志
- 限制：禁止用第三方 UI 并列拼接

## WEB · React / Vite + TypeScript · runtime_primary

- 主地址：https://github.com/vitejs/vite
- 辅助：https://github.com/facebook/react
- 可定位：packages/create-vite/template-react-ts；React 19 compatible pair；pnpm-lock.yaml
- 限制：浏览器桌面优先，自有界面；先锁实际兼容版

## UI · Radix primitives / shadcn UI · runtime_primary

- 主地址：https://github.com/radix-ui/primitives
- 辅助：https://github.com/shadcn-ui/ui
- 可定位：dialog、tooltip、popover、dropdown menu、tabs via npm package; shadcn仅组件源码
- 限制：不得复制 Google Flow 界面

## STATE · TanStack Query / Zustand · runtime_primary

- 主地址：https://github.com/TanStack/query
- 辅助：https://github.com/pmndrs/zustand
- 可定位：@tanstack/react-query；Zustand transient UI state
- 限制：服务端是项目唯一真源；UI缓存不是工程

## DND · dnd-kit · runtime_primary

- 主地址：https://github.com/clauderic/dnd-kit
- 辅助：见主仓库
- 可定位：React sortable / drag sensors；键盘与指针
- 限制：核查当前包API

## CANVAS · React Konva · runtime_primary

- 主地址：https://github.com/konvajs/react-konva
- 辅助：https://github.com/konvajs/konva
- 可定位：Stage、Layer、Shape；mask绘制和transform；React 19版本配对
- 限制：画面预览仅代理；导出采用确定性渲染

## THREE · React Three Fiber · runtime_specialist

- 主地址：https://github.com/pmndrs/react-three-fiber
- 辅助：https://github.com/mrdoob/three.js
- 可定位：Canvas/PerspectiveCamera；轨迹、3D previz；配对 React 版本
- 限制：3D预演不是视频生成能精确遵循任意轨迹的保证

## BACK · FastAPI + Pydantic · runtime_primary

- 主地址：https://github.com/fastapi/fastapi
- 辅助：https://github.com/pydantic/pydantic
- 可定位：FastAPI routers、WebSocket、OpenAPI；Pydantic strict models
- 限制：合同自定义；每次变更更新schema

## DB · SQLAlchemy + Alembic · runtime_primary

- 主地址：https://github.com/sqlalchemy/sqlalchemy
- 辅助：https://github.com/sqlalchemy/alembic
- 可定位：ORM/transactions + SQLite WAL本机；Alembic revisions
- 限制：SQLite文件不放SMB；DB写入只在controller

## OTIO · OpenTimelineIO · runtime_primary

- 主地址：https://github.com/AcademySoftwareFoundation/OpenTimelineIO
- 辅助：https://github.com/AcademySoftwareFoundation/OpenTimelineIO/blob/main/docs/tutorials/architecture.md
- 可定位：otio.schema.Timeline/Stack/Track/Clip；RationalTime；adapters
- 限制：仅交换，不当渲染器；自有schema保留effects

## MLT · MLT Framework · fallback_only

- 主地址：https://github.com/mltframework/mlt
- 辅助：https://www.mltframework.org/
- 可定位：melt XML、producer/tractor/playlist/filter；可选渲染对照
- 限制：Windows实测后才可启用，不是默认必须依赖

## OCIO · OpenColorIO · runtime_specialist

- 主地址：https://github.com/AcademySoftwareFoundation/OpenColorIO
- 辅助：见主仓库
- 可定位：OCIO configs/colorspace/processor；LUT与ACES
- 限制：软件正确处理颜色管理，HDR交付需额外设备实测

## WFT · ComfyUI workflow_templates · runtime_primary

- 主地址：https://github.com/Comfy-Org/workflow_templates
- 辅助：https://github.com/Comfy-Org/docs
- 可定位：templates/*.json；官方模型工作流；API格式由已锁版本导出并校验
- 限制：UI workflow不能直接当/prompt API JSON；需要编译或真实API export

## VACE · Wan VACE / WanVideoWrapper · runtime_specialist

- 主地址：https://github.com/kijai/ComfyUI-WanVideoWrapper
- 辅助：https://github.com/Comfy-Org/docs/blob/main/tutorials/video/wan/vace.mdx
- 可定位：VACE/pose/depth/camera 对应锁版节点；优先Comfy原生工作流
- 限制：视频inpaint/多参考/姿态深度仅按模型真实支持暴露

## ANIM · Wan Animate / camera workflows · runtime_specialist

- 主地址：https://github.com/Wan-Video/Wan2.2
- 辅助：https://github.com/Comfy-Org/docs/blob/main/tutorials/video/wan/wan2-2-animate.mdx
- 可定位：官方Wan2.2 Animate及Fun Camera模板先走Comfy；动作/换人/运镜
- 限制：原生相机预设另见 docs/tutorials/video/wan/wan2-2-fun-camera.mdx；任意轨迹需验证

## IMG · Qwen-Image / image edit workflows · runtime_specialist

- 主地址：https://github.com/QwenLM/Qwen-Image
- 辅助：https://github.com/Comfy-Org/docs/blob/main/tutorials/image/qwen/qwen-image.mdx
- 可定位：使用官方Comfy生成/编辑/Union Control模板与权重；原生工作流优先
- 限制：新一代模型优先比较而非强行使用旧版

## TRAIN · AI Toolkit · runtime_specialist

- 主地址：https://github.com/ostris/ai-toolkit
- 辅助：https://github.com/ostris/ai-toolkit/blob/main/FAQ.md
- 可定位：run.py config/*.yml；config/examples；LoRA恢复checkpoint
- 限制：16GB训练未保证；量化训练先测试；训练独占GPU

## MM · MMAudio · runtime_specialist

- 主地址：https://github.com/hkchengrex/MMAudio
- 辅助：https://github.com/hkchengrex/MMAudio/blob/main/demo.py
- 可定位：demo.py --duration --video --prompt；mmaudio.eval_utils.generate
- 限制：视频条件动作/环境音；模型默认8秒，长片按段处理

## SEP · Demucs · runtime_specialist

- 主地址：https://github.com/facebookresearch/demucs
- 辅助：见主仓库
- 可定位：python -m demucs --two-stems=vocals；分轨CLI
- 限制：仓库维护状态及更先进分离模型需比较；隔离依赖

## DENOISE · DeepFilterNet · runtime_specialist

- 主地址：https://github.com/Rikorose/DeepFilterNet
- 辅助：见主仓库
- 可定位：Windows兼容CLI/Python运行路径由本地验证；48k语音增强
- 限制：Linux PipeWire demo不用于Windows；fallback FFmpeg afftdn/arnndn按探测

## VFI · ComfyUI Frame Interpolation · runtime_specialist

- 主地址：https://github.com/Fannovel16/ComfyUI-Frame-Interpolation
- 辅助：https://github.com/Fannovel16/ComfyUI-Frame-Interpolation/blob/main/__init__.py
- 可定位：__init__.py NODE_CLASS_MAPPINGS；RIFE VFI、FILM
- 限制：Windows安装依赖与插帧伪影需比较；可退FFmpeg minterpolate但标明非同等AI质量

## UP · Real-ESRGAN · runtime_specialist

- 主地址：https://github.com/xinntao/Real-ESRGAN
- 辅助：https://github.com/xinntao/Real-ESRGAN/blob/master/inference_realesrgan.py
- 可定位：inference_realesrgan.py；Windows ncnn Vulkan executable
- 限制：图像增强可能闪烁；视频需时间一致性基准，优先原生视频超分对照

## VISION · Qwen3-VL / Transformers · runtime_specialist

- 主地址：https://github.com/huggingface/transformers
- 辅助：https://github.com/QwenLM/Qwen3-VL
- 可定位：docs/source/en/model_doc/qwen3_vl.md；本地小/中型VLM，采样视频帧
- 限制：更先进兼容模型可按门禁替代；VLM判断非客观真值

## HUB · huggingface_hub · runtime_primary

- 主地址：https://github.com/huggingface/huggingface_hub
- 辅助：https://github.com/huggingface/huggingface_hub/blob/main/src/huggingface_hub/_snapshot_download.py
- 可定位：hf_hub_download/snapshot_download(revision=commit,local_files_only=True)
- 限制：仅拉白名单文件，校验SHA；不自动trust_remote_code

## PYAV · PyAV · runtime_specialist

- 主地址：https://github.com/PyAV-Org/PyAV
- 辅助：见主仓库
- 可定位：av.open / frame pts / audio resample；FFmpeg bindings
- 限制：时间戳严格按 time_base，Windows轮子待检

## MON · psutil & NVIDIA NVML · runtime_primary

- 主地址：https://github.com/giampaolo/psutil
- 辅助：https://developer.nvidia.com/management-library-nvml
- 可定位：CPU/RAM/disk; nvidia-smi --query-gpu... and official NVML binding
- 限制：无NVML的节点标unknown；不编造数据

## PW · Playwright · build_test

- 主地址：https://github.com/microsoft/playwright
- 辅助：见主仓库
- 可定位：@playwright/test；screenshots、browser tests、trace
- 限制：实际Windows和Chrome/Edge测试

## PYTEST · pytest · build_test

- 主地址：https://github.com/pytest-dev/pytest
- 辅助：见主仓库
- 可定位：pytest -m unit/contract/integration/hardware/offline；JUnit XML
- 限制：禁止把mock通过当真机通过

## UV · uv · build_test

- 主地址：https://github.com/astral-sh/uv
- 辅助：见主仓库
- 可定位：uv lock/sync --frozen；独立venv和wheel cache
- 限制：每引擎独立锁，不混用torch环境

## MAP · MapLibre GL JS · conditional_feature

- 主地址：https://github.com/maplibre/maplibre-gl-js
- 辅助：见主仓库
- 可定位：地图可选离线导入GeoJSON/本地tiles及自有style
- 限制：默认不联网、地图素材用户导入；无瓦片就显示本地地图数据或明确不可用

## MCP · Model Context Protocol Python SDK · runtime_specialist

- 主地址：https://github.com/modelcontextprotocol/python-sdk
- 辅助：见主仓库
- 可定位：本地stdio / streamable HTTP；typed tools
- 限制：不接受远端未经授权的工具/命令

## OPENCV · OpenCV · runtime_specialist

- 主地址：https://github.com/opencv/opencv
- 辅助：见主仓库
- 可定位：optical flow、tracking、mask transform、image ops
- 限制：算法辅助，不把光流当生成模型

