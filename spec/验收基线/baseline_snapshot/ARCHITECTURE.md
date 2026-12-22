> **【2026-12-22 最终高星活跃开源栈同步声明】**：本文档完整保留原架构与验收要求且功能零弱化；全部具体开源依赖、6×16GB RTX 50 系 NVFP4/蒸馏 + `sm_120` SageAttention 与 3050 纯辅助分工、Temporal/Prefect 部署及可选低预算合规采集 API 均以《[最终开源代码锁定清单.md](../../规范/最终开源代码锁定清单.md)》与根目录《[施工总则.md](../../施工总则.md)》第 7 节为最终唯一权威。

# 架构及实施合同

## 1. 唯一工程、统一界面、独立引擎
FilmForge是原创商业级平台，经局域网浏览器访问。Controller单一项目真源，worker只执行作业与传输对象。不把OD/IV/Velorn/WanGP的UI嵌iframe并列。只抽取组件/函数或通过公开本地入口调用。

    浏览器 React/TS -> Controller FastAPI /api/v1 (REST + SSE)
      -> 本地NTFS SQLite WAL (SQLAlchemy/Alembic) + 内容寻址对象库
      -> 持久化job/DAG/Agent工具注册
      <- 六台Windows worker认证轮询、心跳与事件
         -> 每台引擎loopback：ComfyUI/WanGP/llama.cpp/audio specialist
         -> worker NVMe模型缓存 / job临时目录 / FFmpeg渲染

先绑定127.0.0.1；配对时controller显示局域网URL、随机token、证书指纹。不要猜IP。Controller优先有充足NVMe/RAM与网速的非GPU Dell（若可用），否则一台主力机同时担任controller而不永久占GPU。worker不共享DB文件。对象库可备份到另一授权节点，正常工作只有一个权威store；本地盘优先，传输HTTP分片/校验。故障恢复不声称自动HA；备份恢复后仅一个active writer。

## 2. 源码复用边界
- P00按sources.json解析不可变版本；源审计记录 source_id,commit,relative_file,line/function,role,patch,reason,test_log。只clone需要项目，不一次装几十套。
- P07查OpenDirector H3 runtime文档/CLI，抽取安装检测、路径管理，不内嵌整套OD。P16对照H3官方工作流与IV角色/shot流程。
- P20/P21核对Velorn真实timeline组件/command及IV时间线/rough cut工具；提取独立逻辑或适配。若强耦合Electron/其state、云端或兼容错误，使用React+DND/OTIO/FFmpeg完成同功能；不是退化成一轨简易播放器。对照真实能力、时基/导出、交互性能，记录采用或淘汰依据。
- P14/P15/P18首选ComfyReel画布、mask、3D与工作流函数；不兼容则Konva/Three/Comfy官方模板，统一Asset ID/坐标。
- P26/P27/P28/P31复用IV MCP参数、粗剪、rank/review路径；Velorn preview-first；WanGP Showrunner持续执行策略。隔离沙箱验证原始代码，最终统一controller tools与worker；不把上游工程文件当真源。
- 配套repo与包依赖分别锁SHA/version，记录真实签名与file:line；禁止仅引用README写完成。

## 3. 仓库目录
    filmforge/
      apps/web/src/{shell,design,projects,assets,create,editor,storyboard,script,assistant,production,audio,motion,delivery,workflows,jobs,settings,providers}
      services/controller/{api,db,auth,events,projects,assets,models,jobs,timeline,characters,workflows,providers,plugins,observability}
      services/worker/{protocol,runtime,adapters,capabilities}
      services/agent/{llm,vision,tools,director,edit,production}
      packages/{contracts,media,timeline,render,audio,graphics,workflow,plugin}
      workflows/{image,image_edit,video,video_edit,motion}
      deployment/{windows,inventory,platform,optional}; locks/; vendor/
      tests/{unit,contract,integration,e2e,hardware,offline,fault,quality}
      tools/run_gate.py; docs/{source-audit,qa,runbook}; release/; audit/final/
所有paths由相应工包创建。API类型由合同生成TS client/types；DB不由UI直接访问。mutation带expected_revision，冲突要求刷新或有依据合并。

## 4. 存储、媒体及数据一致性
- Asset为immutable blob SHA256，UUID是逻辑名；objects/sha256/ab/cd/hash。媒体探测、metadata、来源、项目引用独立。分片 .part + chunk/hash，完整文件fsync后原子rename；先对象后DB引用；孤儿对象待安全GC。拒绝路径穿越、symlink/junction、zip-slip、越权/MIME错误、绝对路径。
- Project＝project_id,title,revision_id,settings,language,style_bible_id,root_refs。Revision immutable，parent+author+delta+hash；undo/redo新revision引用旧状态，保留资产。
- Shot = UUID、场景ID、顺序、时长帧、prompt/负面prompt、镜头语言、角色场景、连续性状态、参考asset_ids、approved_take_id、sound cues。Take记录input digest、params、seed、实际模型/adapter/模板锁和输出/评分。AI改动只能经preview/apply命令，确认revision未变化。
- Timeline为project fps有理数、SampleRate、tracks、clips、effects、transitions、markers、keyframes、版本。时间线用整数frame index；源素材和音频PTS整数+有理time_base；VFR转代理CFR时保留映射，不能以浮点秒裁剪。OTIO交换+原生effects JSON和hash sidecar；不可交换特效报告。
- RenderPlan immutable：timeline revision、fps、宽高、色彩、轨序、clip trim/transform/effects、转场、audio mix、字体、字幕、源asset refs、codec与hash。预览/最终渲染同一语义。FFmpeg严格filter/codec能力表，不执行LLM任意shell。小段预渲染/代理、逐帧seek、波形缓存。
- SQLite本机WAL/foreign_keys/synchronous及备份配置经压测；事务短，job提交与outbox同事务。lease事务内选job+fencing；asset commit仅当前attempt。备份使用一致SQLite backup API，不直接复制运行db单文件。

## 5. API与作业协议
contracts.json 是拟定API协议，不存在现成实现。所有mutation需认证、schema版本、idempotency_key或expected_revision。错误结构 {code,message,detail,retryable,trace_id}。
- Worker register、capability、heartbeat、pull lease；每GPU默认独占一个GPU任务；CPU代理/音频按RAM/盘/GPU-free资源并行。worker不访问db。
- Job queued→leased→running→uploading→validating→succeeded。cancel request→cancelling→engine停止/受控进程树清理→cancelled；若已提交则保留输出，返回最终状态。不可抢占推理pause仅停止新派发、checkpoint或重启任务，UI标明。可恢复错误 retry_wait→queued；permanent_failed保留日志。heartbeat默认5s、lease30s可配置；租约过期fencing递增拒绝旧worker提交；事件sequence单调，SSE cursor恢复。
- 调度：硬capability+backend manifest→资源GPU/RAM/磁盘/offload→缓存/预测完成时间→优先级/期限。禁止总显存96GB匹配单模型；跨机推理是实验非默认。不为速度偷偷降质量。
- GPU Job包含job_id、attempt_id、fence、idempotency_key、input hashes、workflow hash、model manifests、seed、params、deadline、retry、budget、outputs expected。Adapter discover/prepare/submit/poll/cancel/collect/health/unload；各引擎独立环境/loopback。
- DAG输入digest=sha(canonical sorted JSON {tool_version,workflow_hash,model_hashes,params,input_asset_hashes,upstream_output_hashes,seed})。同版本、同规格且成功对象真实存在才缓存复用。条件、有限循环、重试、并行、暂停、人工门、定时/文件/接口触发；event id幂等，文件稳定后触发；禁止无界循环。
- Agent typed tool inputs/outputs+registry、版本、白名单；LLM提计划，不执行任意shell。手动/辅助/自动共用mutation/job API。脚本沙箱默认关闭，需明确授权、工作目录白名单、无凭据/网络、超时。

## 6. 原创商业级前端
桌面优先、简洁、图片主导、原创暗色及可选亮色。主页海报+近期；左侧创作、分镜、编辑、素材、成片入口；中心主画面/图库，右侧按需检查器；底部仅编辑时显示真实时间线/音轨。高级参数折叠到质量/模型/控制；技术节点、日志、集群在设置或专家工作台。三个模式共用一个工程。
- 手动：提示+引用、质量/时长、生成、候选、遮罩、精细剪辑、导出。
- 辅助：导演对话，拟改Shot/Asset/Timeline、范围资源、预览，确认/取消/undo。
- 自动：brief、风格、时长、画幅、预算、计划审核、阶段进度、候选、失败重试、暂停/换镜/继续、成片。默认无节点图。
- 主流程：新建→生成→参考→分镜→剪辑→配音→字幕→导出；AI改镜→对比→撤销；自动brief→计划→并行生成→审核→成片。每控件真实接API。
- 1366×768、1920×1080、2K高DPI，键盘/触屏。未支持参数不可假可用，任务长运行不阻塞UI，素材10k条虚拟列表。
## 7. 能力表达
生成一致性、精确运镜依赖模型，不能承诺绝对。提示词近似和精确相机控制明确区分；Logo/文字用确定性图层；原生与增强分辨率分开。外部订阅仅允许正规客户端/人工导入。
