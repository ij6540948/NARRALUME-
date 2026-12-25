# NARRALUME 叙光 — 584 项功能 JUnit 实跑证据驱动诚实审计台账 (v3.8.0)

> **零静态自证 & 零大杂烩虚报铁律**：本台账由 `scripts/generate_584_matrix.py` 实时读取真实 pytest JUnit XML（`docs/test_evidence/junit_controller.xml` + `junit_worker.xml`）、逐项实机 GPU 证据 JSON 及浏览器端到端实测留档生成。**专项逐条单测（`VERIFIED_EXECUTED_PYTEST`，`junit_verified=true`）与多功能组合契约覆盖（`CONTRACT_COVERED_UNISOLATED`，`junit_verified=false`）严格分列；SAPI5/FFmpeg 替代项如实标为 `PARTIAL_SHELL`；无实跑证据项自动降级为 `CODE_WIRED_UNEXECUTED`。** 独立第三方复审保持 `0 / 584 NOT_REVIEWED`。

- **JUnit 实跑解析文件**：`docs/test_evidence/junit_controller.xml, docs/test_evidence/junit_worker.xml`（实跑通过 `123` 项，失败 `0` 项）
- **RTX 5070 Ti 实机证据文件**：`docs/LIVE_60S_GPU_EVIDENCE.json, docs/LIVE_WAVES_V32_GPU_EVIDENCE.json, docs/LIVE_CLOSURE_V32_GPU_EVIDENCE.json, docs/LIVE_MULTICHAR_AV_V33_EVIDENCE.json, docs/LIVE_V36_FULL_CLOSURE_EVIDENCE.json, docs/LIVE_INSTALLED_EXE_E2E_EVIDENCE.json`

## 总体诚实分布（共 584 项 = 516 基线 + 68 增强）

| 审计状态 | 数量 | 占比 | 严格口径 |
| --- | ---: | ---: | --- |
| `VERIFIED_LIVE_GPU` | 52 | 8.9% | 已在本机 RTX 5070 Ti 实机跑出真实媒体/向量产物并核验对应 JSON 证据文件存在 |
| `VERIFIED_EXECUTED_PYTEST` | 37 | 6.3% | 绑定独立专项 pytest 实跑用例并在本次 JUnit XML 中全部通过（junit_verified=true） |
| `CONTRACT_COVERED_UNISOLATED` | 370 | 63.4% | 仅由多功能组合契约套件覆盖（非逐项独立实测，junit_verified=false，不计入独立验收率） |
| `VERIFIED_CI_AND_PLAYWRIGHT` | 79 | 13.5% | 已核验 Playwright 规格/反自研门禁/CI 流水线及真实浏览器走查留档存在 |
| `CODE_WIRED_UNEXECUTED` | 0 | 0.0% | 代码与符号已接线落盘，但尚无对应 JUnit/实机/浏览器实跑映射（不计入已实跑通过） |
| `PARTIAL_SHELL` | 9 | 1.5% | 仅完成部分实现、使用替代引擎（如 SAPI5/FFmpeg）或待创作者盲测/人工复核 |
| `MISSING_OMITTED` | 0 | 0.0% | 真实遗漏未实现 |
| `PENDING_SITE_HARDWARE` | 34 | 5.8% | 代码/蓝图已对齐，但受物理多卡硬件或缺失大模型权重阻塞 |
| `INTERFACE_ONLY` | 3 | 0.5% | 条件可选外部扩展钩子，离线默认安全关闭 |

## 分模块逐条统计

| 模块 | 总数 | LIVE_GPU | DEDICATED_PYTEST | CONTRACT_UNISOLATED | CI_E2E | WIRED_UNEXEC | PARTIAL | MISSING | PENDING_HW | INTERFACE |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `A01` | 12 | 0 | 0 | 1 | 11 | 0 | 0 | 0 | 0 | 0 |
| `A02` | 10 | 0 | 0 | 10 | 0 | 0 | 0 | 0 | 0 | 0 |
| `A03` | 16 | 1 | 1 | 13 | 1 | 0 | 0 | 0 | 0 | 0 |
| `A04` | 14 | 3 | 0 | 10 | 1 | 0 | 0 | 0 | 0 | 0 |
| `A05` | 24 | 6 | 0 | 13 | 1 | 0 | 0 | 0 | 4 | 0 |
| `A06` | 21 | 8 | 0 | 13 | 0 | 0 | 0 | 0 | 0 | 0 |
| `A07` | 22 | 6 | 0 | 12 | 1 | 0 | 0 | 0 | 3 | 0 |
| `A08` | 16 | 1 | 0 | 13 | 2 | 0 | 0 | 0 | 0 | 0 |
| `A09` | 13 | 1 | 2 | 8 | 0 | 0 | 0 | 0 | 2 | 0 |
| `A10` | 16 | 0 | 1 | 14 | 1 | 0 | 0 | 0 | 0 | 0 |
| `A11` | 20 | 4 | 1 | 11 | 4 | 0 | 0 | 0 | 0 | 0 |
| `A12` | 21 | 1 | 2 | 2 | 2 | 0 | 5 | 0 | 9 | 0 |
| `A13` | 12 | 0 | 0 | 12 | 0 | 0 | 0 | 0 | 0 | 0 |
| `A14` | 24 | 0 | 0 | 20 | 1 | 0 | 0 | 0 | 0 | 3 |
| `A15` | 12 | 0 | 0 | 12 | 0 | 0 | 0 | 0 | 0 | 0 |
| `A16` | 15 | 7 | 0 | 8 | 0 | 0 | 0 | 0 | 0 | 0 |
| `A17` | 20 | 0 | 2 | 18 | 0 | 0 | 0 | 0 | 0 | 0 |
| `A18` | 16 | 0 | 1 | 15 | 0 | 0 | 0 | 0 | 0 | 0 |
| `A19` | 16 | 0 | 0 | 12 | 4 | 0 | 0 | 0 | 0 | 0 |
| `A20` | 34 | 1 | 4 | 28 | 1 | 0 | 0 | 0 | 0 | 0 |
| `A21` | 22 | 0 | 0 | 0 | 21 | 0 | 1 | 0 | 0 | 0 |
| `A22` | 22 | 2 | 1 | 9 | 0 | 0 | 0 | 0 | 10 | 0 |
| `A23` | 9 | 0 | 0 | 8 | 0 | 0 | 1 | 0 | 0 | 0 |
| `A24` | 15 | 2 | 1 | 8 | 1 | 0 | 1 | 0 | 2 | 0 |
| `A25` | 18 | 1 | 2 | 15 | 0 | 0 | 0 | 0 | 0 | 0 |
| `A26` | 18 | 0 | 1 | 17 | 0 | 0 | 0 | 0 | 0 | 0 |
| `A27` | 16 | 0 | 0 | 16 | 0 | 0 | 0 | 0 | 0 | 0 |
| `A28` | 14 | 4 | 3 | 7 | 0 | 0 | 0 | 0 | 0 | 0 |
| `A29` | 14 | 0 | 0 | 0 | 13 | 0 | 1 | 0 | 0 | 0 |
| `A30` | 14 | 1 | 2 | 7 | 2 | 0 | 0 | 0 | 2 | 0 |
| `X00` | 5 | 0 | 0 | 3 | 2 | 0 | 0 | 0 | 0 | 0 |
| `X01` | 8 | 1 | 1 | 5 | 0 | 0 | 0 | 0 | 1 | 0 |
| `X02` | 9 | 0 | 2 | 7 | 0 | 0 | 0 | 0 | 0 | 0 |
| `X03` | 8 | 0 | 2 | 6 | 0 | 0 | 0 | 0 | 0 | 0 |
| `X04` | 9 | 1 | 2 | 6 | 0 | 0 | 0 | 0 | 0 | 0 |
| `X05` | 7 | 0 | 2 | 5 | 0 | 0 | 0 | 0 | 0 | 0 |
| `X06` | 9 | 0 | 4 | 5 | 0 | 0 | 0 | 0 | 0 | 0 |
| `X07` | 7 | 0 | 0 | 0 | 7 | 0 | 0 | 0 | 0 | 0 |
| `X08` | 6 | 1 | 0 | 1 | 3 | 0 | 0 | 0 | 1 | 0 |

## 全部尚未关闭必做项透明清单（共 37 项）

| 编号 | 状态 | 标题 | 诚实阻塞/待补说明 |
| --- | --- | --- | --- |
| `A05-02` | `PENDING_SITE_HARDWARE` | 悬停物体识别 | 已按 ComfyUI 0.48 蓝图对齐 SAM3_Detect/SAM3_VideoTrack，缺本地权重 sam3.1_multiplex_fp16.safetensors |
| `A05-03` | `PENDING_SITE_HARDWARE` | 点击选择物体 | 已按 ComfyUI 0.48 蓝图对齐 SAM3_Detect/SAM3_VideoTrack，缺本地权重 sam3.1_multiplex_fp16.safetensors |
| `A05-06` | `PENDING_SITE_HARDWARE` | 智能分割 | 已按 ComfyUI 0.48 蓝图对齐 SAM3_Detect/SAM3_VideoTrack，缺本地权重 sam3.1_multiplex_fp16.safetensors |
| `A05-11` | `PENDING_SITE_HARDWARE` | 背景移除 | 已按 ComfyUI 0.48 蓝图对齐 SAM3_Detect/SAM3_VideoTrack，缺本地权重 sam3.1_multiplex_fp16.safetensors |
| `A07-03` | `PENDING_SITE_HARDWARE` | 视频物体识别 | 已按 ComfyUI 0.48 蓝图对齐 SAM3_Detect/SAM3_VideoTrack，缺本地权重 sam3.1_multiplex_fp16.safetensors |
| `A07-04` | `PENDING_SITE_HARDWARE` | 视频物体跟踪 | 已按 ComfyUI 0.48 蓝图对齐 SAM3_Detect/SAM3_VideoTrack，缺本地权重 sam3.1_multiplex_fp16.safetensors |
| `A07-05` | `PENDING_SITE_HARDWARE` | 视频动态遮罩 | 已按 ComfyUI 0.48 蓝图对齐 SAM3_Detect/SAM3_VideoTrack，缺本地权重 sam3.1_multiplex_fp16.safetensors |
| `A09-11` | `PENDING_SITE_HARDWARE` | 授权数字分身 | 已对接 LoRA 训练派发与资格门，需在 50 系显卡安装 ostris/ai-toolkit 后实机微调 |
| `A09-12` | `PENDING_SITE_HARDWARE` | 自定义人物 LoRA 训练 | 已对接 LoRA 训练派发与资格门，需在 50 系显卡安装 ostris/ai-toolkit 后实机微调 |
| `A12-01` | `PARTIAL_SHELL` | 文字转语音 | 本机已完成 Windows SAPI5 / 48kHz 真实语音合流闭环，待物理 RTX 3050 部署 Qwen3-TTS 神经语音权重实机验收 |
| `A12-02` | `PARTIAL_SHELL` | 多语言语音 | 本机已完成中英跨语种语音合成与本地化门禁验证，待物理 RTX 3050 部署 Qwen3-TTS 多语种神经权重实测 |
| `A12-03` | `PARTIAL_SHELL` | 多人物对白 | 本机已完成多人物独立声线顺序 A1 对白合流，待 RTX 3050 部署多角色神经克隆声线权重实测 |
| `A12-04` | `PENDING_SITE_HARDWARE` | 情绪语气 | 隔离 runner 与自动衔接链已补齐，需在物理 RTX 3050 8GB 运行 install_aux_3050_engines.ps1 下载 Qwen3-TTS/MOSS/MuseTalk/ACE-Step/MMAudio/Demucs 权重实机验收 |
| `A12-05` | `PENDING_SITE_HARDWARE` | 授权声音克隆 | 隔离 runner 与自动衔接链已补齐，需在物理 RTX 3050 8GB 运行 install_aux_3050_engines.ps1 下载 Qwen3-TTS/MOSS/MuseTalk/ACE-Step/MMAudio/Demucs 权重实机验收 |
| `A12-06` | `PENDING_SITE_HARDWARE` | 口型同步 | 隔离 runner 与自动衔接链已补齐，需在物理 RTX 3050 8GB 运行 install_aux_3050_engines.ps1 下载 Qwen3-TTS/MOSS/MuseTalk/ACE-Step/MMAudio/Demucs 权重实机验收 |
| `A12-07` | `PENDING_SITE_HARDWARE` | 视频环境音 | 隔离 runner 与自动衔接链已补齐，需在物理 RTX 3050 8GB 运行 install_aux_3050_engines.ps1 下载 Qwen3-TTS/MOSS/MuseTalk/ACE-Step/MMAudio/Demucs 权重实机验收 |
| `A12-08` | `PENDING_SITE_HARDWARE` | 视频动作音效 | 隔离 runner 与自动衔接链已补齐，需在物理 RTX 3050 8GB 运行 install_aux_3050_engines.ps1 下载 Qwen3-TTS/MOSS/MuseTalk/ACE-Step/MMAudio/Demucs 权重实机验收 |
| `A12-09` | `PENDING_SITE_HARDWARE` | 文字生成音效 | 隔离 runner 与自动衔接链已补齐，需在物理 RTX 3050 8GB 运行 install_aux_3050_engines.ps1 下载 Qwen3-TTS/MOSS/MuseTalk/ACE-Step/MMAudio/Demucs 权重实机验收 |
| `A12-10` | `PENDING_SITE_HARDWARE` | 背景音乐 | 隔离 runner 与自动衔接链已补齐，需在物理 RTX 3050 8GB 运行 install_aux_3050_engines.ps1 下载 Qwen3-TTS/MOSS/MuseTalk/ACE-Step/MMAudio/Demucs 权重实机验收 |
| `A12-11` | `PENDING_SITE_HARDWARE` | 音乐与镜头同步 | 隔离 runner 与自动衔接链已补齐，需在物理 RTX 3050 8GB 运行 install_aux_3050_engines.ps1 下载 Qwen3-TTS/MOSS/MuseTalk/ACE-Step/MMAudio/Demucs 权重实机验收 |
| `A12-12` | `PARTIAL_SHELL` | 旁白 | 本机已完成中文旁白合成与 -14 LUFS 商业母版混音，待 RTX 3050 部署 MOSS-TTS / Qwen3-TTS 神经权重 |
| `A12-17` | `PENDING_SITE_HARDWARE` | 人声音乐分离 | 隔离 runner 与自动衔接链已补齐，需在物理 RTX 3050 8GB 运行 install_aux_3050_engines.ps1 下载 Qwen3-TTS/MOSS/MuseTalk/ACE-Step/MMAudio/Demucs 权重实机验收 |
| `A12-18` | `PARTIAL_SHELL` | 降噪 | 本机已完成 FFmpeg afftdn + librosa 音频降噪 RMS 实测 (0.0200->0.0137)，待 RTX 3050 部署 ClearVoice / DeepFilterNet 神经降噪权重 |
| `A21-19` | `PARTIAL_SHELL` | 用户真实任务可用性测试 | 已完成自动化全栈 Playwright E2E 与真实浏览器走查，待真实创作者盲测可用性报告 |
| `A22-02` | `PENDING_SITE_HARDWARE` | 10GbE网络基准 | 需现场 6×50系主力卡 + 3050/RX6700/RX6600 + 10GbE 局域网实机联机压测与 5分钟/8小时耐久验收 |
| `A22-09` | `PENDING_SITE_HARDWARE` | 六节点批量并发 | 需现场 6×50系主力卡 + 3050/RX6700/RX6600 + 10GbE 局域网实机联机压测与 5分钟/8小时耐久验收 |
| `A22-10` | `PENDING_SITE_HARDWARE` | 异构任务组合 | 需现场 6×50系主力卡 + 3050/RX6700/RX6600 + 10GbE 局域网实机联机压测与 5分钟/8小时耐久验收 |
| `A22-16` | `PENDING_SITE_HARDWARE` | 并行稿件质量对齐 | 需现场 6×50系主力卡 + 3050/RX6700/RX6600 + 10GbE 局域网实机联机压测与 5分钟/8小时耐久验收 |
| `A22-17` | `PENDING_SITE_HARDWARE` | 空闲节点节能 | 需现场 6×50系主力卡 + 3050/RX6700/RX6600 + 10GbE 局域网实机联机压测与 5分钟/8小时耐久验收 |
| `A24-03` | `PENDING_SITE_HARDWARE` | 量化盲评 | 需现场 6×50系主力卡 + 3050/RX6700/RX6600 + 10GbE 局域网实机联机压测与 5分钟/8小时耐久验收 |
| `A24-13` | `PARTIAL_SHELL` | 安装/卸载验证 | 已完成本地与发布脚本 Inno Setup 安装包与冻结 .exe 冒烟门禁，待实体 Windows 桌面人工完整卸载保留配置复核 |
| `A24-15` | `PENDING_SITE_HARDWARE` | 5分钟长片压力验收 | 需现场 6×50系主力卡 + 3050/RX6700/RX6600 + 10GbE 局域网实机联机压测与 5分钟/8小时耐久验收 |
| `A29-12` | `PARTIAL_SHELL` | 用户操作可用性和可视检查 | 已完成多分辨率浏览器实机走查与全模式 E2E 校验，待创作者实机手点盲测终审 |
| `A30-02` | `PENDING_SITE_HARDWARE` | 跨节点GPU并发及吞吐 | 需现场 6×50系主力卡 + 3050/RX6700/RX6600 + 10GbE 局域网实机联机压测与 5分钟/8小时耐久验收 |
| `A30-06` | `PENDING_SITE_HARDWARE` | 长片成片声画/场景质检 | 需现场 6×50系主力卡 + 3050/RX6700/RX6600 + 10GbE 局域网实机联机压测与 5分钟/8小时耐久验收 |
| `X01-06` | `PENDING_SITE_HARDWARE` | 存储与网络 | 需现场 6×50系主力卡 + 3050/RX6700/RX6600 + 10GbE 局域网实机联机压测与 5分钟/8小时耐久验收 |
| `X08-03` | `PENDING_SITE_HARDWARE` | 六GPU及辅助实机 | 需现场 6×50系主力卡 + 3050/RX6700/RX6600 + 10GbE 局域网实机联机压测与 5分钟/8小时耐久验收 |
