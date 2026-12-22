> **【2026-12-22 最终高星活跃开源栈同步声明】**：本文档完整保留原架构与验收要求且功能零弱化；全部具体开源依赖、6×16GB RTX 50 系 NVFP4/蒸馏 + `sm_120` SageAttention 与 3050 纯辅助分工、Temporal/Prefect 部署及可选低预算合规采集 API 均以《[最终开源代码锁定清单.md](../../规范/最终开源代码锁定清单.md)》与根目录《[施工总则.md](../../施工总则.md)》第 7 节为最终唯一权威。

# 工包执行顺序（机器可读版 work_packages.json 为准）

每包从依赖已通过后开始；源码角色按 sources.json。测试入口是必须创建的项目脚本，不是交付包中已经实现的应用测试。

## P00 工程初始化与源锁 (required)

- 前置：无
- 代码落点：locks/, vendor/, docs/source-audit/, tools/run_gate.py
- 主组件：CORE, UV, PYTEST, PW
- 实施：创建Git工程、CI、源与模型锁、证据目录、生成测试入口；核验基础栈代码路径及source pin；后续每工包锁当包依赖。
- 门禁：基础栈源码/包版本可解析并锁定；依赖hash；初始静态闭环通过；专用引擎分包验证
- 功能：基础设施门禁
- 命令：`python tools/run_gate.py P00`

## P01 硬件盘点与Windows兼容 (required)

- 前置：P00
- 代码落点：deployment/inventory/, deployment/platform/
- 主组件：CORE, MON, UV
- 实施：采集6台GPU、驱动、CPU、RAM、NVMe、Windows版本、网卡、标记可访问机器；决定controller与GPU引擎兼容矩阵。
- 门禁：实机或明确阻塞；每主力GPU CUDA smoke、iperf3；无硬件则其门禁未过
- 功能：A19-04, A19-05
- 命令：`python tools/run_gate.py P01`

## P02 工程数据合同与数据库 (required)

- 前置：P00
- 代码落点：packages/contracts/, services/controller/db/, services/controller/api/
- 主组件：CORE, BACK, DB
- 实施：Project、Asset、Revision、Timeline、Job、Model等合同和迁移；事务+outbox+版本冲突。
- 门禁：schema roundtrip、迁移、事务、崩溃原子性与幂等单元+集成
- 功能：A15-11, A15-12, A26-01, A26-02
- 命令：`python tools/run_gate.py P02`

## P03 对象存储与媒体导入 (required)

- 前置：P02
- 代码落点：services/controller/assets/, packages/media/
- 主组件：CORE, FF, PYAV
- 实施：哈希存储、原子写、分片上传、人类可读元数据、快照、代理、素材导入和预览。
- 门禁：大文件损耗/校验/分片续传/路径穿越/代理测试可复现
- 功能：A02-09, A03-16, A22-03, A22-04, A22-11, A26-03, A26-04, A26-05, A26-06
- 命令：`python tools/run_gate.py P03`

## P04 控制面和身份安全 (required)

- 前置：P02, P03
- 代码落点：services/controller/auth/, services/controller/events/, services/controller/api/
- 主组件：BACK, CORE, DB
- 实施：Controller唯一API；局域网认证、事件流、受限访问、请求日志及密钥。
- 门禁：未授权拒绝、过期token、事件重连、并发revision冲突
- 功能：A22-05, A26-07, A26-08
- 命令：`python tools/run_gate.py P04`

## P05 作业租约和持久队列 (required)

- 前置：P02, P04
- 代码落点：services/controller/jobs/, services/worker/protocol/
- 主组件：CORE, DB, MON
- 实施：状态机、租约fencing、idempotency、重试预算、暂停和取消语义。
- 门禁：重复请求、worker重启、租约过期、旧worker提交、取消竞态
- 功能：A18-01, A18-02, A18-03, A18-04, A18-05, A18-06, A18-10, A18-12, A18-13, A18-14, A22-06, A22-08, A22-12, A22-13, A26-09, A26-10, A26-11
- 命令：`python tools/run_gate.py P05`

## P06 Windows worker和硬件路由 (required)

- 前置：P01, P05
- 代码落点：services/worker/, deployment/windows/
- 主组件：CORE, MON, UV
- 实施：独立进程和独立venv、GPU独占、模型缓存、heartbeat、温控、动态能力路由。
- 门禁：六张卡同时独立作业、可选节点不影响核心、断网恢复
- 功能：A17-18, A18-07, A18-08, A18-09, A18-11, A18-15, A18-16, A22-01, A22-02, A22-07, A22-09, A22-10, A22-14, A22-15, A22-16, A22-17, A26-12, A26-13
- 命令：`python tools/run_gate.py P06`

## P07 离线模型包与引擎管理 (required)

- 前置：P03, P06
- 代码落点：services/controller/models/, services/worker/runtime/, locks/
- 主组件：CORE, HUB, CF, WG
- 实施：模型文件hash、显存估计、backend兼容、冷暖缓存、量化/卸载、安装回滚和隔离。
- 门禁：安装/卸载不删素材；离线从缓存重建；查明模型格式与loader
- 功能：A17-01, A17-02, A17-03, A17-04, A17-05, A17-06, A17-07, A17-08, A17-09, A17-10, A17-11, A17-12, A17-13, A17-14, A17-15, A17-16, A17-17, A17-19, A17-20, A19-03, A19-06, A19-07, A19-10, A19-12, A19-14, A23-08, A26-14, A26-15, A27-01, A27-06
- 命令：`python tools/run_gate.py P07`

## P08 ComfyUI适配与模板编译 (required)

- 前置：P07
- 代码落点：services/worker/adapters/comfy/, workflows/
- 主组件：CF, WFT, CORE
- 实施：独立本地API、模板编译、object_info校验，提交、进度、history、输出和取消；云节点拦截。
- 门禁：真GPU工作流输出媒体，缺节点报错，云请求被拒绝，adapter contract
- 功能：A27-02, A27-03, A27-04
- 命令：`python tools/run_gate.py P08`

## P09 WanGP适配 (required)

- 前置：P07
- 代码落点：services/worker/adapters/wangp/
- 主组件：WG, CORE
- 实施：使用已锁Python API；独立子进程包装submit/list/cancel；输出真媒体。
- 门禁：真实request/job映射、cancel及重启孤儿任务回收
- 功能：A27-05
- 命令：`python tools/run_gate.py P09`

## P10 原创商业级UI壳 (required)

- 前置：P02, P04
- 代码落点：apps/web/src/shell/, apps/web/src/design/, apps/web/src/routes/
- 主组件：WEB, UI, STATE, CORE
- 实施：建设应用路由、原始品牌、响应式工作台、导航、模式切换、键盘、多语言。
- 门禁：Playwright导航、i18n、无节点默认、键盘、1366/1920截屏
- 功能：A01-01, A01-06, A01-09, A01-10, A01-11, A01-12, A29-01, A29-02
- 命令：`python tools/run_gate.py P10`

## P11 项目/资产/版本操作 (required)

- 前置：P03, P10
- 代码落点：apps/web/src/projects/, apps/web/src/assets/, apps/web/src/history/, services/controller/projects/
- 主组件：CORE, DND, STATE
- 实施：工程管理、资产网格、拖放、搜索、标签、收藏、人物场景库、版本历史、导入导出。
- 门禁：真实库CRUD、拖拽、重开和跨工程复用；不允许假数据
- 功能：A01-02, A01-03, A01-04, A01-05, A01-07, A02-01, A02-02, A02-03, A02-04, A02-05, A02-06, A02-07, A02-08, A02-10, A03-01, A03-02, A03-03, A03-04, A03-05, A03-06, A03-07, A03-08, A03-09, A03-10, A03-11, A15-01, A15-02, A15-03, A15-04, A15-05, A15-06, A15-07, A15-08, A15-09, A15-10, A29-03, A29-04
- 命令：`python tools/run_gate.py P11`

## P12 任务中心及诊断 (required)

- 前置：P05, P06, P10
- 代码落点：apps/web/src/jobs/, apps/web/src/settings/, services/controller/observability/
- 主组件：WEB, UI, MON, CORE
- 实施：任务进度、节点在线/利用率、模型下载、失败原因、取消/重试及资源配置。
- 门禁：实时状态与server一致；离线节点明确；任务可追踪
- 功能：A01-08, A29-05, A29-06
- 命令：`python tools/run_gate.py P12`

## P13 图片生成与结果管理 (required)

- 前置：P08, P09, P11, P12
- 代码落点：services/worker/capabilities/image/, apps/web/src/create/image/, workflows/image/
- 主组件：CF, WFT, IMG, WG
- 实施：生成/参考/seed/比例/预设/对比；Ideogram当前量化与Qwen/FLUX当前可用版本实测。
- 门禁：真实输出图、可重复参数、商业文字/人脸/商品样本及真实OOM
- 功能：A04-01, A04-02, A04-03, A04-04, A04-05, A04-06, A04-07, A04-08, A04-09, A04-10, A04-11, A04-12, A04-13, A04-14, A27-07
- 命令：`python tools/run_gate.py P13`

## P14 图片画布和智能遮罩 (required)

- 前置：P13
- 代码落点：apps/web/src/editor/image/, services/worker/capabilities/segmentation/
- 主组件：CANVAS, CF, SEG, OPENCV
- 实施：自由选择、SAM智能遮罩、hover、画笔、mask存储、撤销、资产化。
- 门禁：遮罩像素与变换准确；保留原图、透明度、重开
- 功能：A05-02, A05-03, A05-04, A05-05, A05-06
- 命令：`python tools/run_gate.py P14`

## P15 图片编辑/结构/修复 (required)

- 前置：P14
- 代码落点：services/worker/capabilities/image_edit/, workflows/image_edit/, apps/web/src/editor/image/
- 主组件：CF, WFT, IMG, UP, OPENCV
- 实施：局部重绘/删替/扩展/结构姿态/背景/风格/超分、批量和对话编辑工具。
- 门禁：编辑区域与保护区域对比；输出版本可回退；所有编辑类型实测
- 功能：A05-01, A05-07, A05-08, A05-09, A05-10, A05-11, A05-12, A05-13, A05-14, A05-15, A05-16, A05-17, A05-18, A05-19, A05-20, A05-21, A05-22, A05-23, A05-24, A28-04
- 命令：`python tools/run_gate.py P15`

## P16 视频生成/量化基准 (required)

- 前置：P08, P09, P11, P12
- 代码落点：services/worker/capabilities/video/, workflows/video/, apps/web/src/create/video/
- 主组件：CF, WG, WFT
- 实施：H3量化和视频主备后端；T2V/I2V/首尾帧/参考/参数、音视频联动。
- 门禁：5080和5070Ti实测；5060Ti capability实际；固定集盲评与质量资源门
- 功能：A06-01, A06-02, A06-04, A06-05, A06-06, A06-07, A06-08, A06-09, A06-10, A06-11, A06-12, A06-13, A06-14, A06-15, A06-16, A06-17, A06-18, A06-21, A27-08
- 命令：`python tools/run_gate.py P16`

## P17 多条件视频/延长/Retake (required)

- 前置：P16, P14
- 代码落点：services/worker/capabilities/video_edit/, workflows/video_edit/, apps/web/src/editor/video/
- 主组件：CF, WFT, VACE, WG
- 实施：区间重生成、VACE、局部动态mask、视频续写、保护原片、未改区直接拼接。
- 门禁：保留未修改片段、音轨同步、可逆；真实生成
- 功能：A06-03, A06-19, A06-20, A07-01, A07-02, A07-03, A07-04, A07-05, A07-06, A07-07, A07-08, A07-09, A07-10, A07-11, A07-13, A07-14, A07-15, A07-16, A07-18, A07-19, A07-20, A07-21, A07-22, A28-05, A28-06
- 命令：`python tools/run_gate.py P17`

## P18 运镜/运动迁移/3D预演 (required)

- 前置：P16, P17, P26
- 代码落点：apps/web/src/camera/, services/worker/capabilities/motion/, workflows/motion/
- 主组件：ANIM, VACE, THREE, CF
- 实施：预设相机、关键帧、视角/焦距/景深、Wan Animate动作迁移；自定义轨迹仅已验证adapter。
- 门禁：预览→工作流真实绑定；与实际运动比对，不伪称精确
- 功能：A07-12, A08-01, A08-02, A08-03, A08-04, A08-05, A08-06, A08-07, A08-08, A08-09, A08-10, A08-11, A08-12, A08-13, A08-14, A08-15, A08-16, A25-18, A27-09, A28-07, A28-08
- 命令：`python tools/run_gate.py P18`

## P19 角色、场景、道具一致性 (required)

- 前置：P13, P16, P11, P26
- 代码落点：services/controller/characters/, services/worker/capabilities/consistency/, apps/web/src/library/
- 主组件：CORE, CF, WG, VISION, TRAIN
- 实施：参考包、状态/服装/配音ID、跨镜头约束、质量检测、LoRA训练/版本。
- 门禁：多镜头同角色、授权声音和人物引用；LoRA有效并回退
- 功能：A03-12, A03-13, A03-14, A09-01, A09-02, A09-03, A09-04, A09-05, A09-07, A09-08, A09-09, A09-10, A09-11, A09-12, A09-13, A28-01, A28-02, A28-03
- 命令：`python tools/run_gate.py P19`

## P20 时间线核心与共享时基 (required)

- 前置：P03, P10, P11
- 代码落点：packages/timeline/, services/controller/timeline/, apps/web/src/editor/timeline/
- 主组件：CORE, OTIO, FF, DND
- 实施：轨道/片段/关键帧/历史；rational时间；确定性渲染计划；复用IV/VL已验证组件但不依赖整套App。
- 门禁：组合/trim/split/ripple/undo/OTIO roundtrip测试；时间线模型唯一
- 功能：A11-01, A11-02, A11-03, A11-04, A11-05, A11-07, A11-08, A11-09, A11-10, A11-17, A11-19, A25-01, A25-02, A25-03, A25-04
- 命令：`python tools/run_gate.py P20`

## P21 编辑器预览和确定性渲染 (required)

- 前置：P20, P12
- 代码落点：packages/render/, apps/web/src/editor/preview/, services/worker/capabilities/render/
- 主组件：FF, PYAV, CORE, CANVAS, OCIO
- 实施：代理预览、逐帧seek、复合轨道、画中画、速度、变换、过渡及渲染计划。
- 门禁：golden frames与导出FFmpeg逐帧对照；预览差异受控；音画偏差<=1帧
- 功能：A11-06, A11-11, A11-12, A11-13, A11-14, A11-15, A11-16, A11-18, A11-20, A25-05, A25-06, A25-07, A29-07
- 命令：`python tools/run_gate.py P21`

## P22 语音、口型与对白 (required)

- 前置：P19, P21
- 代码落点：services/worker/capabilities/voice/, apps/web/src/audio/voice/
- 主组件：TTS, MOSS, LIP, ASR
- 实施：本地TTS、配音、情感、角色声音ID、授权声音、口型与对齐，保留多音轨。
- 门禁：中英文多说话人、字级时间戳、授权记录、嘴型偏差人工复核
- 功能：A09-06, A12-01, A12-02, A12-03, A12-04, A12-05, A12-06, A12-12, A12-13, A12-19
- 命令：`python tools/run_gate.py P22`

## P23 配乐、环境音和音频后期 (required)

- 前置：P21, P22
- 代码落点：services/worker/capabilities/audio/, apps/web/src/audio/mixer/, packages/audio/
- 主组件：ACE, MM, SEP, DENOISE, FF
- 实施：配乐、动作音、背景声、人声音乐分离、降噪、节拍、混音/音量包络、ducking。
- 门禁：真实多轨输出、loudness/peak、可回退、声画同长度
- 功能：A12-07, A12-08, A12-09, A12-10, A12-11, A12-14, A12-15, A12-16, A12-17, A12-18, A12-21, A25-12, A25-13, A25-14, A25-15
- 命令：`python tools/run_gate.py P23`

## P24 字幕、动图与品牌图层 (required)

- 前置：P21, P22
- 代码落点：apps/web/src/motion/, packages/graphics/, services/worker/capabilities/graphics/
- 主组件：CANVAS, FF, ASR, CORE
- 实施：字幕/字幕文件、文本/矢量Logo、品牌模板、动画和确定性排版。
- 门禁：Logo像素/文本准确；字体随工程；字幕时序；矢量右至最终渲染
- 功能：A07-17, A12-20, A13-01, A13-02, A13-03, A13-04, A13-05, A13-06, A13-07, A13-08, A13-09, A13-10, A13-11, A13-12, A25-16, A25-17
- 命令：`python tools/run_gate.py P24`

## P25 视频增强、色彩、交付 (required)

- 前置：P21, P23, P24
- 代码落点：services/worker/capabilities/post/, packages/render/export/, apps/web/src/delivery/
- 主组件：FF, VFI, UP, OCIO
- 实施：高质量超分、插帧、色彩、防抖、reframe、编码、批导及后期中间格式。
- 门禁：ffprobe规格、颜色条/音频、长片；分辨率不误称原生
- 功能：A16-01, A16-02, A16-03, A16-04, A16-05, A16-06, A16-07, A16-08, A16-09, A16-10, A16-11, A16-12, A16-13, A16-14, A16-15, A25-08, A25-09, A25-10, A25-11, A28-13
- 命令：`python tools/run_gate.py P25`

## P26 本地LLM/VLM与工具注册 (required)

- 前置：P07, P12, P16
- 代码落点：services/agent/llm/, services/agent/vision/, services/agent/tools/
- 主组件：LLM, VISION, MCP, BACK, CORE
- 实施：本地规划模型和视觉审核模型、JSON schema/工具白名单、结构化工具、保留输入输出证据。
- 门禁：完全拔公网；200条工具schema成功规则校验，错误拒绝且可恢复
- 功能：A03-15, A14-01, A14-02, A14-03, A14-05, A14-06, A14-07, A14-08, A14-11, A14-12, A14-13, A14-17, A14-23, A14-24
- 命令：`python tools/run_gate.py P26`

## P27 剧本、分镜、导演工作台 (required)

- 前置：P19, P20, P26
- 代码落点：services/agent/director/, apps/web/src/storyboard/, apps/web/src/script/
- 主组件：CORE, LLM, VISION
- 实施：文字主题到结构化FilmPlan；每镜头参考、演员状态、对白、时长、音轨，单项修订。
- 门禁：12镜60秒计划，约束与总时长验证；修改单镜不重做无关镜
- 功能：A10-01, A10-02, A10-03, A10-04, A10-05, A10-06, A10-07, A10-08, A10-09, A10-10, A10-11, A10-12, A10-13, A10-14, A10-15, A10-16, A28-09, A28-10
- 命令：`python tools/run_gate.py P27`

## P28 AI辅助交互与自然语言编辑 (required)

- 前置：P15, P17, P18, P25, P26, P27
- 代码落点：apps/web/src/assistant/, services/agent/edit/
- 主组件：CORE, LLM, MCP
- 实施：工具调用预览、确认、撤销；作用范围与预算；支持同工程自然语言改图改片。
- 门禁：对话修改镜头/剪辑/声音，预览与确认前后revision验证
- 功能：A14-04, A14-09, A14-10, A14-15, A14-18, A29-08
- 命令：`python tools/run_gate.py P28`

## P29 第三方订阅与可选外部素材 (required)

- 前置：P04, P11, P26
- 代码落点：services/controller/providers/, apps/web/src/providers/
- 主组件：CORE, MCP, MAP
- 实施：仅官方允许的订阅客户端/手工交接；导入、来源记录、无API付费；本地地图数据。
- 门禁：断开Google及全部外网仍可成片，账号不存cookie；外部入口可隐藏
- 功能：A14-21, A14-22, A23-01, A23-02, A23-03, A23-04, A23-05, A23-06, A23-07, A23-09
- 命令：`python tools/run_gate.py P29`

## P30 持久DAG与工作流版本 (required)

- 前置：P05, P25, P26, P27
- 代码落点：services/controller/workflows/, packages/workflow/
- 主组件：CORE, DB, BACK
- 实施：工作流DAG、条件、并行、有限循环、事件触发、定时、输入hash、节点局部缓存与重试。
- 门禁：合成DAG、失败修复、修改后精确无效化，重复事件去重，暂停/恢复
- 功能：A20-07, A20-08, A20-09, A20-10, A20-23, A20-24, A20-25, A20-26, A20-27, A20-28, A20-30, A20-31, A20-33, A27-10, A27-11, A27-12
- 命令：`python tools/run_gate.py P30`

## P31 全自动制片与人工门禁 (required)

- 前置：P28, P30
- 代码落点：services/agent/production/, apps/web/src/production/
- 主组件：CORE, LLM, VISION
- 实施：brief→script→shot→takes→QC→timeline→audio→brand→render→review；人工/AI/自动共用工具。
- 门禁：三种模式同一工程；失败后只重跑失败任务；预算封顶、明确留人工审核
- 功能：A14-14, A14-16, A14-19, A14-20, A20-05, A20-06, A20-11, A20-12, A20-13, A20-14, A20-15, A20-16, A20-17, A20-18, A20-19, A20-20, A20-21, A20-22, A20-29, A28-11, A28-12, A28-14, A29-09
- 命令：`python tools/run_gate.py P31`

## P32 工作流编辑器和插件扩展 (required)

- 前置：P30, P31
- 代码落点：apps/web/src/workflows/, packages/plugin/, services/controller/plugins/
- 主组件：CORE, WEB, MCP
- 实施：模板、参数映射、测试导入、动作分层、节点图仅高级；插件schema和隔离。
- 门禁：损坏DAG、循环、未信任插件、超预算/远端调用拒绝；可导入导出
- 功能：A20-01, A20-02, A20-03, A20-04, A20-32, A20-34, A27-13, A27-14
- 命令：`python tools/run_gate.py P32`

## P33 真实商业级UI打磨 (required)

- 前置：P28, P31, P32
- 代码落点：apps/web/, tests/e2e/
- 主组件：WEB, UI, PW
- 实施：全路径键盘、触控、错误反馈、素材网格、专注剪辑、任务折叠、首次引导、敏捷快速启动。
- 门禁：基础新用户样本完成任务；统一设计无过密节点；视觉截图检查
- 功能：A21-01, A21-02, A21-03, A21-04, A21-05, A21-06, A21-07, A21-08, A21-09, A21-10, A21-11, A21-12, A21-13, A21-14, A21-15, A21-16, A21-17, A21-18, A21-19, A21-20, A21-21, A21-22, A29-10, A29-11, A29-12, A29-13, A29-14
- 命令：`python tools/run_gate.py P33`

## P34 质量与安全回归 (required)

- 前置：P25, P29, P31, P32, P33
- 代码落点：tests/, audit/, docs/qa/
- 主组件：PYTEST, PW, FF, CORE
- 实施：所有功能证据、真实视频/音频、整套断公网、路径攻击、故障注入、备份还原、数据迁移。
- 门禁：全功能门禁通过，不得只测试UI/mock；真实样片和故障日志
- 功能：A24-01, A24-02, A24-03, A24-04, A24-05, A24-06, A24-07, A24-08, A24-09, A24-10, A24-14, A24-15, A26-16, A26-17, A27-15, A30-01, A30-02, A30-03, A30-04, A30-05, A30-06
- 命令：`python tools/run_gate.py P34`

## P35 安装升级交付 (required)

- 前置：P34
- 代码落点：deployment/windows/, release/, docs/runbook/
- 主组件：CORE, UV
- 实施：Windows installer、controller/worker无交互启动、卸载、更新、配置保留、离线依赖包、用户指南。
- 门禁：洁净Windows节点和重启测试；升级回滚；60秒和5分钟样片及三模式
- 功能：A19-01, A19-02, A19-08, A19-09, A19-11, A19-13, A19-15, A19-16, A24-11, A24-12, A24-13, A26-18, A30-07, A30-08
- 命令：`python tools/run_gate.py P35`

## P36 自审闭环最终发布 (required)

- 前置：P35
- 代码落点：release/, audit/final/
- 主组件：CORE, PYTEST, PW
- 实施：依赖/源/功能/证据/质量/隐私/硬件复核；每项未通过返回拥有工包重修，重跑下游。
- 门禁：严格全部必选P0-P2通过，条件能力按条件矩阵验收；无未决阻塞；签发release manifest
- 功能：A27-16, A30-09, A30-10, A30-11, A30-12, A30-13, A30-14
- 命令：`python tools/run_gate.py P36`

## O01 可选设备收益验证 (conditional)

- 前置：P06
- 代码落点：deployment/optional/
- 主组件：CORE, MON, UP
- 实施：仅设备可访问且实测节省成本再接入；3050、RX6700、RX6600、Dell、HP独立标签。
- 门禁：缺设备可标not_applicable；兼容性和性能实证，不影响6核心节点
- 功能：A22-18, A22-19, A22-20, A22-21, A22-22
- 命令：`python tools/run_gate.py O01`

