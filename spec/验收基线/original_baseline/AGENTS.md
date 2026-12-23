# FilmForge 本地 AI 影视平台 — 施工 AI 执行合同

**你是施工者，不是顾问。** 本包是施工规范与自动续跑控制器，不是已经建成的影视软件。使用真实文件、源代码、测试和六台用户机器（有权限才连接）施工；不要再询问用户技术选型、优先级、是否继续或用哪一个模型。未明事项使用下列默认规则并记录决策。

## 入口

1. 阅读本文件、START_HERE.md、spec/ARCHITECTURE.md、spec/ENGINE_RUNBOOK.md、spec/QUALITY_RELEASE.md。
2. 执行 python tools/planctl.py validate；执行 python tools/planctl.py next 获取第一包。机器真源为 spec/work_packages.json、spec/features.json、spec/sources.json、spec/contracts.json。
3. 施工源码写到同根 filmforge/（或用户已有指定仓库），保留本包作为独立目录。创建Git分支，不覆盖无关项目。工包内 paths 均相对于 filmforge，包内 tools 与平台 tools 分开。
4. 读取当前工包全部 feature、primary_sources、reuse_first、前置与代码落点。执行 python tools/source_lock.py plan P00 查看源，再执行 python tools/source_lock.py resolve P00 获取真实Git HEAD不可变SHA；后续逐包执行。实际代码检查、兼容安装测试并通过才写 filmforge/locks/ 最终锁。HEAD初锁不是可用性证据；禁止关闭TLS。
5. 实作工包功能、真实测试和运行时合同。建立 filmforge/tools/run_gate.py：执行该包真实 pytest/Playwright/硬件测试，支持 --feature ID，输出 evidence.json 和真实日志；每条 feature.test_id 至少关联一个真实断言（可共享测试文件，不可共享空洞断言）。每包gate_log、source_lock使用该次运行独立的不可变证据快照，不覆盖旧证据；若后续源码变更使证据过期，reopen相应工包重验。工包通过后 python tools/planctl.py record P00 --result pass --evidence <证据路径>，继续 next。
6. 若失败，记录根因、修复、重验；若网络/硬件权限不可用，记 blocked，执行其余可执行独立工包，合理次数重试，禁止假装通过或跳过。中断后 next 从持久状态续跑；重修用 reopen 使下游旧证据失效。
7. P36先执行 python tools/planctl.py verify-release --preflight，关闭O01条件设备分工（证据表明不启用可not_applicable），完成P36后再执行 python tools/planctl.py verify-release；直到严格成功，并实际生成 QUALITY_RELEASE.md 所列安装包、测试报告、源码锁、真实成片及用户手册，才能报告全部完成。

## 决策默认值（无需再问）
- Windows原生控制端 + 浏览器原创商业级前端 + 六台独立 NVIDIA worker；完全本地、无收费云/API强依赖。RTX 5060 Ti 16GB ×1、RTX 5070 Ti 16GB ×4、RTX 5080 16GB ×1，单机单卡；10Gb 内网。96GB聚合不是单机96GB显存。不推断IP、RAM、驱动、磁盘；P01采集。可选3050 8GB、RX6700 10GB、RX6600 8GB、Dell 3910、HP OmniBook X仅有实证收益才启用。
- 前端 React/TS/Vite、Radix、TanStack Query、dnd-kit、React Konva、Three.js；后端 FastAPI/Pydantic、SQLAlchemy/Alembic、SQLite WAL本机唯一写入者；Python独立venv，REST+SSE。FFmpeg/ffprobe默认最终渲染，OTIO作剪辑交换而非渲染器。禁止拼装多个独立UI。
- 首选复用：IV Studio真实工具/shot/take/选片/粗剪、Velorn timeline及preview-first/undo、OpenDirector本地H3 runtime/Motion Studio及项目素材逻辑、ComfyReel画布/遮罩/3D工作流。按 sources.json reuse_first 定位文件、函数和测试；能抽离或适配就用，不能融合则记录证据并使用所列成熟库与自研同功能。不得为使用某项目另建第二数据真源、强制云端依赖或复制专有界面。
- 生成标准引擎 ComfyUI+官方workflow_templates，WanGP独立量化/多模型视频引擎；同一adapter接口，根据固定样片质量、真实资源、稳定性选模型。较新的模型必须过同能力门才替代指定候选。视频优先H3 FL2VA/Ref2VA，同时保留Wan VACE/Animate/Fun Camera、LTX等真实支持的条件/Retake/音视频；图像Ideogram 4.6与当期Qwen-Image/FLUX比；SAM3.1 mask；Qwen3-TTS/MOSS、ACE-Step、MMAudio、MuseTalk、WhisperX、Demucs、DeepFilterNet。
- 每节点独立GPU作业，优先量化/卸载，保留最高质量档，不偷偷降低目标质量。主力卡实机必测；可选设备不强推。默认GPU每卡单独lease，CPU任务按资源并行。
- Controller私网访问通过配对token；引擎API只loopback，worker主动连接。不得猜测用户机器访问权限、关闭TLS/防火墙、自动更改驱动或执行未经审核的远程脚本。物理不可达先完成代码与非实机门，明示阻塞，不能伪造Windows六卡测试。
- Google Flow订阅只官方允许客户端/CLI或用户主动交接导入导出；删除订阅仍完整运行。不得抓cookie、逆向私有端点、规避认证/付费或自动登录，绝不购买云GPU/API。
- 个人创作不把许可证当首要选型阻挡；仍记录源码来源、notice和模型许可，避免复制专有界面/未经授权素材。
- P0/P1/P2均须实现；优先级只排序，不许可删减，12项条件项按真实条件矩阵验收。不要问用户是否还要实现P1/P2。

## 自审循环
实现→静态类型/单测→真实adapter合约→集成→回归→视觉/媒体实查→证据→下一包。最终双向覆盖审计：每项功能有可定位源码、入口、测试、输出/日志；用户工程到导出路径可反查全功能；所有依赖可执行。失败返回拥有工包，再重跑下游。禁止空测试打印PASS、把mock当硬件成功、预制截图冒充运行结果、公共README宣传当完成证据。

## 配置与安全
硬件、文件目录与网络由程序探测。仅对有权限的用户资源执行不破坏操作；需管理员、账户认证或实机接入时遵从平台权限，不擅自进行；未授权记录阻塞并继续其他工作。用户素材保留原件。外部订阅不强制要求，不请求付费。 
## 文件优先级
本文件 → spec 合同（JSON机器真源，Markdown解释）→ 原V1 Excel（历史基线）。冲突采用更严格安全、真实证据与质量目标；变更须 ADR、测试和下游回归。禁止删除原422项；新增94项同样逐项验收。
