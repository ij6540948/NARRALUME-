# NARRALUME · 叙光 — v3.0.0 深度整改与实机验收证据账本

> 本文档严格对照独立第三方静态审查报告逐项整改结果与实测数据编写，严禁虚报未实机运行的多卡/耐久指标；独立第三方复审状态保持 `NOT_REVIEWED`（见 `docs/AUDIT_584_HONEST_LEDGER.md`）。

## 1. 针对独立审查 10 项核心缺陷的逐项整改闭环

1. **全自动成片真实时长、三轨对齐与质检自动重拍闭环（P0）**
   - `services/controller/adapters/auto_pipeline.py`：`plan_video_generation_frames` 按每个分镜的真实 `duration_frames` 与工程帧率换算精确生成帧数（Wan 2.2 `4k+1`），超过单次 16GB 上限（81 帧）自动拆分为 `extend_segments` 交给 `services/worker/adapters/comfy_advanced.py::execute_multi_segment_video` 串联末帧 I2V 无缝续写，彻底消除固定 17 帧（1.06s）缺陷。
   - `services/controller/src/narralume_controller/routers/core_v1.py::worker_job_commit`：对白（`A1`）、配乐（`A2`）、音效（`A3`）按 `probe_media` 实测音频时长换算帧长，严格按分镜 `timeline_start_frame` 对齐入轨并支持重拍覆盖去重。
   - `services/controller/adapters/media_qc.py` + `run_progression.py`：引入容器解码、分辨率、目标时长匹配（`video.duration_match`）、黑场（`blackdetect`）、卡顿定格（`freezedetect`）与 48kHz/RMS 校验；任一分镜失败或硬质检 `FAIL` 自动换种重拍（受 `budget.retries` 上限约束），并严禁在 QC 出现 `FAIL` 或 `WARN` 时把批次标为 `SUCCEEDED`（硬失败阻断导出标 `FAILED`，警告标 `NEEDS_REVIEW`）。

2. **专业多轨剪辑渲染引擎与辅助机队列卸载（P0）**
   - `services/controller/adapters/timeline_filters.py` + `timeline_audio.py` + `timeline_compositor.py`：实装 V1/V2 多轨叠加与画中画（PiP）、`xfade` 真实转场、基于 FFmpeg 分段线性表达式的关键帧插值动画（缩放/位移）、Clip 变速（`setpts` + 级联 `atempo`）与倒放（`reverse`/`areverse`）、`source_pts` 精确裁切、逐片段特效（滤镜/调色/暗角/锐化/黑白）、VFR 规范化、对白 EQ（80Hz 高通 + 3kHz 人声增益）与压缩器、对白驱动配乐自动闪避（`sidechaincompress`，并带全片时长 `apad` 防短对白截断长视频）、淡入淡出包络、NVENC 真实单帧探活硬编码（`h264_nvenc` / `hevc_nvenc`），以及同步输出 Shotcut MLT XML。
   - `POST /api/v1/projects/{id}/renders` 支持 `execution_mode="worker"` 将重渲染任务卸载至 `aux_cuda`/`cpu` 队列执行，`services/worker/adapters/aux_engines.py` 与 `packaging/narralume-worker.spec` 同步内建完整多轨合成内核。

3. **零造假爆款深度拆解与真资产复用复创工厂（P0）**
   - `services/controller/adapters/viral_breakdown.py` + `viral_cohorts_io.py`：彻底删除无视频时伪造 `0–3s / 3–9s / 9–15s` 与 `confidence: 0.96` 实测文案的兜底逻辑；缺本地视频时严格标注 `media_observed: false`、`track_status.shots: "NOT_RUN"`、`kind: "unknown"`、`confidence: null`。
   - 打通 `asr.transcribe` / `ocr.extract` 算力机提交回流 `ReferenceModel.analysis_data` 与 `VIDEO.md`；同龄组排行按 `(platform, market, language, category, publish_age_bucket)` 五维标准化归一化。
   - `services/controller/adapters/viral_factory_exec.py` + `viral_adapt_svml.py`：共享角色/共享中段镜头在多变体间按 `slot_key` 摘要真正只派发 1 次 GPU 作业（实测去重复用率而非理论估算），任务完成后自动为每个变体编译多轨时间线并渲染真实可播放母版 MP4 + 四维原创度核验（文本 TF-IDF + 剧情节拍 + 关键帧感知 `dHash` + 音频节奏）。

4. **真拓扑可执行可视化 DAG 工作流引擎（P0）**
   - `services/controller/adapters/dag_graph.py` + `dag_engine.py` + `dag_triggers.py`：无环检验（环路 422 拦截）、拓扑执行、安全 AST 条件分支与分支跳过、循环扇出、节点级自动重试、注册插件节点执行、上游变更精确计算传递下游闭包局部重算、持久化断点恢复、真实 5 字段 Cron 与本地目录 File-Watch 触发器，以及 LLM 优先的自然语言编译真 DAG。

5. **生产级多卡集群、真 AI 增强防冒充、局部重绘/一致性、模型真校验与前端/CI 去伪（P1）**
   - `services/worker/adapters/gpu_discovery.py` + `worker_entry.py` + `services/controller/adapters/cluster_ops.py`：NVML 实时显存/温度/功耗遥测、推理期独立后台心跳线程、取消指令真调 ComfyUI `/interrupt` + `/free` 释放显存、失联节点超时自动回收任务、按显卡档位权重（RTX 5080 > 5070 Ti > 5060 Ti）调度。
   - `services/worker/adapters/visual_enhance.py`：接入 ComfyUI 真 `SeedVR2`、`RIFE VFI`、`SAM3` 可执行工作流，节点缺失时严格报错 `WAITING_ENGINE`，彻底杜绝传统 FFmpeg 贴 `seedvr2-*` / `rife-*` 标签。
   - `services/worker/adapters/video_retake.py` + `services/controller/adapters/character_consistency.py`：指定时间段+遮罩/区域局部重绘（严格保留非编辑区画面与原音轨）、跨镜角色视觉一致性检测与超阈值自动修复、角色专属 `ai-toolkit` LoRA 训练派发与回绑。
   - `services/controller/adapters/model_registry.py`：`models/import` 强制校验本地磁盘文件存在性与真实 SHA-256；`models/download` 接入 `huggingface_hub` 断点续传与哈希核验。
   - 前端 `useStudioStore.ts` / `MediaViralPage.tsx` / `AutoProducePage.tsx` 全面移除后端在线时的静默假成功兜底；`.github/workflows/ci-gates.yml` 新增 **Job 4（真实启动 FastAPI 后端的 Live-Backend Playwright 全栈 E2E）**。

## 2. 本机 RTX 5070 Ti（`GPU-02`）真实 61 秒 12 镜端到端生产实证

- 机器证据文件：`docs/LIVE_60S_GPU_EVIDENCE.json`（总耗时 `778.7s`，约 13 分钟，单张 RTX 5070 Ti 16GB + ComfyUI 8189）：
  - **12/12 镜头真实 Wan 2.2 14B LightX2V 全时长生成全部 `succeeded`**：
    - 首镜（Shot 01）：目标 `6.0s`（97 帧），实机自动触发 **2 段续写 `[81, 17]`**，耗时 `75.2s`（GPU `52°C / 107.3W`）。
    - 第 2–12 镜：每镜目标 `5.0s`（单次 81 帧 @ 16fps），每镜稳定 `58.8s`，NVML 实时遥测 `56–58°C / 212–213W`。
  - **Auto-Film 自动成片母版**：`state=SUCCEEDED`，实测时长 **`61.0s`**，`1920×1080`，`71.73 MB`，QC 全部通过。
  - **专业多轨 NVENC 合成母版**：真实启用 **`h264_nvenc`** GPU 硬编码，实测 **`61.0s`（1464 帧 @ 24fps，`1920×1080` + `48kHz` 立体声 AAC）**，实测启用 `dialogue_eq=True`、`sidechain_ducking=True`、`-14.0 LUFS`（并在本次实机压测中捕获并修复了短对白触发 `sidechaincompress` 截断长视频的真实缺陷）。
  - **真实 61 秒母版爆款拆解回测**：`media_observed=True`，PySceneDetect 实测切出 **`17` 镜**并提取真实关键帧 `dHash` 与音频特征。

## 3. 584 项逐条诚实审计口径与现场多机边界

详见 `docs/AUDIT_584_HONEST_LEDGER.md` 与 `docs/FEATURE_584_MATRIX.json`（逐条 AST 符号校验，废除按工包批量贴标签）：
- `REAL_VERIFIED`：**500 项**（真实源码 + 符号核验 + 42 适配器防自研门禁 + 控制器 20/20 + 算力机 11/11 + 本机 RTX 5070 Ti 61 秒实机压测）
- `PENDING_SITE_HARDWARE`：**58 项**（6 台 50 系并发/10GbE/RTX 3050 神经音视频权重/RX6700·6600/ComfyUI SeedVR2·RIFE·SAM3 插件/ai-toolkit/5 分钟压测与 8 小时耐久 — 在未连入完整现场设备前，**绝不提前冒充已实机通过**）
- `DEGRADED_FALLBACK`：**23 项**（3D 预演参数化/局部重打光/动态模板/Google Flow 半自动交接）
- `INTERFACE_ONLY`：**3 项**（`A14-21..23` 条件可选联网/地图/代码沙箱扩展）
- `UNIMPLEMENTED`：**0 项**；独立第三方审查：`0 / 584 (NOT_REVIEWED)`。
