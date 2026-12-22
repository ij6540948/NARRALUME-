> **【2026-12-22 最终高星活跃开源栈同步声明】**：本文档完整保留原架构与验收要求且功能零弱化；全部具体开源依赖、6×16GB RTX 50 系 NVFP4/蒸馏 + `sm_120` SageAttention 与 3050 纯辅助分工、Temporal/Prefect 部署及可选低预算合规采集 API 均以《[最终开源代码锁定清单.md](../../规范/最终开源代码锁定清单.md)》与根目录《[施工总则.md](../../施工总则.md)》第 7 节为最终唯一权威。

# 确定技术栈、模型栈及施工入口

## S0 初锁与源码复用
1. Git、Python、Node、pnpm、uv均只从官方安装源；在现有Windows版本和GPU驱动允许范围内选相互兼容的已发布版本，记录工具版本。不强行升级驱动或更改安全策略。此包 tools/source_lock.py plan/resolve/fetch 只读公共仓库并保存SHA；实际版本必须按如下资格门冻结：查精确source file、依赖、真实启动、实际功能测试、质量和资源基准。禁止拿浮动 main/latest 当发布版本。每个配套库需独立记录包版本及锁、git源/commit（如直接从源码安装）。
2. 对 P00 主栈和 P07–P32专项依赖按需取得源码。以公开实现文件中的函数签名为准，未知路径先搜索 git ls-files/rg。将拟复用实现的相对路径、symbol、源码commit、移植patch和测试写 docs/source-audit/<ID>.json。若耦合或功能不符合，写淘汰理由、替代函数与同验收测试；不让用户决定。
3. 源码不可访问时不关闭TLS、不使用未验证镜像；允许官方发行tar或用户已缓存的sha verified文件。若来源不可取用，记录阻塞或按预定备选筛选，其他独立任务继续。禁止伪造SHA。模型权重通过官方权重仓库/可信发布者的精确revision下载，列出各文件SHA256、大小、format、loader、model family、encoder/VAE/LoRA、支持工作流/参数/设备；hub snapshot_download(revision=commit,local_files_only=...) 按白名单文件下载。不默认 trust_remote_code、不加载不可信pickle。
4. Worker各引擎独立venv或portable runtime，例如 D:\FilmForge\runtime\{comfy,wangp,tts,ace,asr,vision,lora}；具体路径由配置决定。uv.lock/requirements hashes或工具实际冻结方法；PyTorch/CUDA包按各引擎项目启动后检测，不能要求全部使用同一版本。下载与离线运行分开；引擎二进制/依赖/模型、Web assets都纳入offline bundle。

## S1 硬件实机安装
逐台运行 tools/inventory.ps1（只读）并保存JSON到部署inventory。确认6卡设备，驱动、VRAM、CPU/RAM、剩余NVMe空间、UEFI/系统、10Gb网卡协商速度。若可访问控制机通过明确授权的私网配对端点运行iperf3，逐对测真实吞吐（双向）、SSD顺序/并发读写、冷/热缓存；不使用用户未授权地址。10Gb/s理论1.25GB/s，不能当真实成绩。记录显卡专属 uuid，480p/768p视频和图像试样；没有RAM/磁盘数据不假设可offload。
PowerShell脚本须实现 init/controller/worker/start/stop/status/backup/restore/update/uninstall/doctor 入口，非交互配置文件或环境变量；worker配对由用户机器上有权限的施工AI执行。建议控制端端口8765（可配置、查冲突），ComfyUI 8188仅loopback；其他引擎分配唯一未占用本地端口；前端由controller静态托管，不暴露调试服务器。Windows计划任务/服务仅在授权情况下配置，优先普通用户权限。防火墙仅私网、明确用户许可，绝不关闭。不同PC有各自.env，本机受限目录；密钥不可硬编码。

## 适配器实现顺序
### ComfyUI (CF + WFT)
已公开源码入口 server.py (@routes)、execution.py（PromptExecutor和queue）、官方script_examples/websockets_api_example.py（获取history/output）。固定 commit，在独立venv按官方版本说明启动，默认loopback。已知路由：GET /system_stats、GET /object_info、POST /upload/image、POST /prompt（prompt API JSON+client_id）、WS /ws、GET /history/{prompt_id}、GET /view（filename/subfolder/type）、GET /queue、POST /interrupt、POST /free。精确路由/JSON以锁版源码及测试为准。
- 必须区分 UI graph 和 API prompt graph！模板优先 Comfy-Org/workflow_templates 的官网JSON和真实API导出。含subgraph须通过对应锁版官方前端导出或确认展开/编译算法；不要直接提交 UI JSON。对每工作流用/object_info校验class/input/模型选项；保存 API graph+参数绑定schema+源graph+checksum。字段动态探测不能虚构节点ID。
- 每次job上传asset（或本地hash缓存）、绑定有效seed/refs/mask、提交，记录prompt_id。WS掉线用history/queue恢复，下载真实媒体至临时目录做ffprobe并hash。POST /interrupt作用范围须先验证；单GPU独占任务避免误取消他人。未完成取消不宣称已取消；输出版本独立。
- 禁止云节点、远程调用及未经审核自定义节点；下载阶段明确白名单，正常运行可断公网。使用原生模型优先，必要时专用插件隔离安装、锁SHA、测试、登记。
### WanGP (WG)
公开 docs/API.md 中 Python API session.submit(Path .json/.zip saved queue)，session.list_queue()，session.cancel_queue_task(queue_id)，真实构造session/await/result以该commit文档与源码为准。实现私有子进程桥，仅worker访问；系统不借用WanGP工程文件持久化。将真实job/queue_id、异常、媒体路径、取消语义映射Controller job；独立环境、显存租约。Showrunner逻辑用于导演计划复用，最终不依赖其WebUI存储。
### OpenDirector H3 runtime / IV Studio
OpenDirector docs/development/local-h3-runtime.md 给出受管ComfyUI、本地H3权重、GET状态及安装/启动/停止/连接族路径（实际method以repo验证）；CLI docs/guides/cli.md：opendirector project list / asset import / canvas add-material / video create。仅抽取可复用adapter/runtime；不并列部署主App。
IV Studio skills/iv-studio/SKILL.md 和MCP注册表：write_film_script、break_down_film、sketch_film_shots、rank_takes、review_take、build_rough_cut、edit_timeline、generate_in_edit、export_edit等候选；锁版工具名/参数实际list，核实可本地运行。Velorn docs/MCP.md 提供loopback MCP和preview-first编辑。调用或复用时禁止另建权威project/timeline。
### 音频
ACE-Step 1.5 acestep/api_server.py：POST /release_task、POST /query_result、GET /v1/audio、GET /health；队列in-memory，服务单worker，controller持久化。acestep/inference.py另有Python入口。不能以UI加载成功当音乐完成，实际音频校验。
Qwen3-TTS本地qwen-tts Python API；MOSS-TTS本地模型及选定支持backend，声线创建、长文、多角色分段。用voiceID锁模型/参考/授权、采样率；不得假称能生成任何语言/说话者。
MMAudio demo.py --video --prompt --duration，环境/动作音短段后混音；模型默认8s，避免长段不稳定。MuseTalk本地video+audio口型任务，原片/face mask/输出分离；不覆盖原视频。
faster-whisper WhisperModel.transcribe(word_timestamps=True), int8_float16/float16对比；WhisperX align/diarize本地模型缓存，时间戳边界测试。Demucs CLI stems；DeepFilterNet实机确认Windows入口，否则明确FFmpeg降噪替代等级。
### 后期与剪辑
FFmpeg/ffprobe真实命令参数通过已验收过滤器/编码器表生成，不用shell拼字符串；输出格式、CFR、color/range、alpha、codec、音轨/字幕、NVENC可用情况逐台检测。原生视频超分优先和Real-ESRGAN对照；RIFE/FILM工作流补帧，硬切边界不插帧；不将输出4K当原生4K。OTIO编辑数据交换+应用专有effects/asset hash sidecar；预览/导出同RenderPlan，禁止把OTIO当渲染器。OCIO+已支持LUT，HDR仅实际校准/验收。
### LLM/VLM
llama.cpp llama-server本地 /v1/chat/completions，GGUF+schema/grammar；选择具备中文、长剧本、JSON与工具能力的模型（例如兼容Qwen系列当前Instruct/MoE量化，比较当期更优者）；模型输出只能提案，Pydantic和规则验证所有ID/参数/副作用。VLM优先当期可用Qwen3-VL/更高代小/中型量化；图像/视频采样帧，对低置信输出人工审核。不发送云端。优先本机/闲卡，不与视频同时争抢VRAM。官方订阅CLI若允许本地工具调用仅可选；Google Flow无官方允许程序接口则人工导出导入。

## 模型选型门
读取 model_matrix.json。当前模型组不是固定冠军，不要用显卡规格推测性能。对每个 capability 跑固定输入、seed、目标尺寸/时长及量化测试：真实峰值VRAM/RAM/磁盘、冷/暖耗时、成功率、技术质量、人工/VLM评分；按固定条件选择最高质量合格和最快同等级合格两档。Q4_K文件大小≠显存。H3公开体积：FL2VA pruned Q4_K 10.64 GiB、Ref2VA 10.60 GiB、共享编码器Q4_K_M16.97 GiB（未含VAE/LoRA）；OD受管runtime公开 W6A8 diffusion15.98GB、NVFP4/AWQ encoder15.69GB另加VAE/LoRA。需 F32/16/8/4 格式与真实loader匹配，阶段加载/卸载、offload、block swap按backend验证。16GB卡上若最优模型无法运行，比较已支持量化/分段/CPU offload/相同能力竞争模型；真实失败不能偷偷换低端。此包不虚构已跑通过的版本。
