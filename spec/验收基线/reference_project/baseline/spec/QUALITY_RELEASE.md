# 自审、闭环、发行门禁

## 1. 节点、模型、媒体的实测
每个模型配置锁实际repo revision、文件sha、adapter/plugin/template commit、driver/torch、GPU uuid、RAM与输入digest；同一任务分别在冷/热缓存执行至少3次，记录P50/P95、峰值VRAM/RAM、总耗时（含加载/上传/导出）、失败及真实输出。六台单节点和并行跑同任务集合，测实际吞吐，计算 speedup=串行总耗时/并行总耗时，不假定线性。
可选设备仅当带来可测吞吐或控制稳定性且维护成本合理才启用；未启用是合法条件结果，证据说明。主力六台不可访问则P01/P06/P34阻塞，不能宣称全部验收。
统一测试素材（施工AI生成/自行制作或有权使用，记录来源，禁止盗用真人声音/身份）：10组图像，文字/Logo/产品、多人、室内外、复杂构图、低光；12个短视频，静物、快速运动、遮挡、人物对白、多人、运镜、首尾帧、多个参考、mask局部改、续写、风格、视频条件音效。单独一套60秒12镜商业样片、5分钟多章节压力片。生成帧率、尺寸等用ffprobe探测，并保留脚本及输入。
质量盲评维度1–5：提示/参考符合、构图美学、时序稳定、角色/道具一致、运动/相机、非编辑区保护、音画/口型、文字/品牌。适用维度均≥3且核心维度多数≥4才为可交付候选；此为默认验收目标而非已测表现，失败需调参/候选替代，人工审核仍不可少。VLM仅辅助，注明reviewer、样本与不确定性，无人类时据实记录自动评分与需人工之处，不能假装有人工。
以质量合格优先；相近质量选最快。有证据才用更先进量化；用户没有时间限制，不能以耗时为由删P1/P2。若同能力尚无量化可达到目标，按已验证非量化/独立worker offload等备选尝试，记录无法闭环的能力，不宣称完整。

## 2. 最终集成并行门
- 功能：516项每条由一个工包负责。源码映射、真实操作入口、具体feature test与证据对应。所有required，包括P2，全通过。12个conditional项要么测试通过，要么基于条件不成立（可选设备未接入、用户未订阅/未授权、地图/联网功能关闭等）有证据。不得用not_applicable隐藏必选能力，不得弱化验收文本。
- 基础质量：500+ feature assertions（每项至少一条）、unit/contract/integration、Playwright、真实GPU与媒体检查；可共享fixture但不能重复引用无关日志。
- 真实三模式测试：手动/辅助/自动各自从工程到可播放最终视频。手动换镜、AI对话变更预览+确认+撤销，自动阶段中断后接续；保持同工程/资产ID及版本。
- 60秒、5分钟两组原始工程+输出样片，成片可打开继续编辑。ffprobe JSON验证fps、duration、width/height、音轨、字幕、色彩标签、编码器；目标容差≤1输出帧，音画无异常漂移、黑帧冻结检查（预期静止不误判）、音质/LUFS、黑边及字幕正确。4K明确增强非原生。逐镜审查品牌及角色一致、剪辑与声音；失败有回修证据。
- 断公网：缓存后无公网DNS/HTTP可达，登录订阅撤销，controller/worker实际完整创作、渲染及导出；初安装使用离线包另验。第三方UI退订不影响本地路径。
- 故障：kill worker during generation、kill controller/重启、旧attempt迟到、断LAN30s/5min、磁盘满、OOM、损坏模型缓存、重复触发、用户cancel与commit竞态，检查唯一状态、引用一致、原件不丢、资源释放、重试上限、恢复日志；不可自动重复有副作用手工订阅动作。
- UI：1366/1920/2K高DPI，三主路径、所有按钮实际API、键盘焦点、触摸、常规界面无节点图、错误有恢复方案、视觉检查；10k素材列表、SCRUB及UI P95记录。没有真实用户参与时不可编造易用性结果，施工AI按脚本实测，保留限制。
- 安全：token过期/越权/CSRF/路径穿越/绝对路径/压缩包逃逸/恶意插件/私有API凭据/含密钥工程导出拒绝；程序只在授权LAN监听，默认本地；模型、插件锁定与无任意shell。
- 安装：clean Windows + 现有配置重启，升级失败回滚，卸载/重装保留素材模型；所有脚本可复制试跑。离线包hash匹配、依赖锁齐全、用户使用手册实际对应UI。

## 3. 工包门与证据协议
在 filmforge/tools/run_gate.py 实现真实测试执行及证据输出，先建立pytest真实测试、Playwright、FFmpeg技术校验，并将结果关联每个feature.test_id；本交付包的planctl仅校验记录格式、文件、hash与依赖，不判定真实画质。
证据样式见 spec/contracts.json evidence_example；每包summary要求 result=pass、gate_log、source_lock、code_paths、features逐条、actual commands、文件sha；文件定位到真实施工工程；有condition的feature只有明确理由和证据才能not_applicable。gate_log需要真实测试退出码与测试组，code_paths须真实存在，源锁记录不可变版本。不能凭空写PASS JSON。每包测试日志与source_lock保留该次不可变快照，不能覆盖同名历史文件；否则旧记录hash会失效。后续修源码须reopen并复验相关工包。 
失败修正：planctl record --result blocked/failed+原因；施工AI主动修复，reopen清除该包及依赖下游通过状态，保留历史记录。测试不能删除或改断言掩盖缺陷。最终验收严格检查 required P00–P36，O01必须有明确设备评估记录；可按not_applicable关闭，不要求启用可选机器。P36先运行verify-release --preflight（除了P36本身，其余必选与O01 disposition闭环），再记录P36并运行正式verify-release。条件功能的实际入口仍应有reason和用户可理解状态。

## 4. 成品必须交付给用户
1. Windows原生controller/worker安装或portable package（路径可配置），配套启动/停止/状态/doctor/备份/回滚脚本。用户只需启动controller、配对worker并打开URL；不得要求安装多个UI自己操作。
2. 完整源码仓库及不可变Git revision、依赖锁、模型/工作流清单、已复用源代码定位证据、部署机器清单及实际性能矩阵、架构文档与运行手册。
3. 用户可编辑的60秒样片工程、5分钟压力工程及实际播放成品、三模式录屏/截图、关键媒体测试与性能日志、失败/修复记录。
4. 功能逐项可审计映射、门禁报告、真实 Windows 六卡验收与可选设备状态、断公网/故障恢复/备份报告。
5. release manifest 列明项目版本、git SHA、适配器及模型 revision、文件hash、测试结果、安装产物、必选功能零阻塞；原用户资料完整保留。最终运行 planctl verify-release，任何失败返回对应工包，重跑下游，不能以计划完成度替代真实可用性。

本包自身只完成需求覆盖、DAG、源入口和施工控制器验证；项目实际构建、仓库锁与真实模型性能需由施工AI再执行。

## 5. P36机器可核验发布清单
P36 evidence.json 增加 release_manifest 字段，指向真实项目中的JSON文件：version、git_commit（40/64位hex）、artifacts数组，每项含 role、path（项目内实际非空文件）、sha256。必须覆盖以下role：controller_install、worker_install、offline_bundle、source_snapshot、performance_report、qa_report、user_manual、sample_60s_project、sample_60s_video、sample_5min_project、sample_5min_video、lock_manifest、feature_traceability、fault_recovery_report。工程及目录可压缩为单个归档。实际安装产物和媒体必须用真实安装及媒体测试验证；结构检查通过不代替质量验收。
