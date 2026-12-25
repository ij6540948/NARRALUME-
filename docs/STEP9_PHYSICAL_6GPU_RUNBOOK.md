# NARRALUME Step 9 实体 6 卡 RTX 50 系 + 3050 辅助机实测验收与参数校准手册

> 适用范围：实体硬件到位后的 L2–L5 分层实测、量化与多引擎盲评校准、故障恢复演练及 Windows 安装包上线前验收。
> 统一假设：主控地址 `$CTRL = "http://<CONTROLLER_LAN_IP>:8000"`，局域网为 10GbE，所有命令可直接粘贴至 Windows PowerShell 5.1+ 执行。

```powershell
$CTRL = "http://127.0.0.1:8000"   # 跨机执行时改为 http://<主控局域网IP>:8000
```

---

## 1. 集群角色分工与量化可插拔模型清单

### 1.1 硬件池与硬隔离规则（真源：`config/device_pools.json`）

| 节点角色 | 硬件规格 | 池标识 (`pool`) | 承接任务 | 严禁承接（硬件路由 403/422 硬拦截） | 默认引擎与加速策略 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **主控机** | 普通 CPU/内存主机 | `cpu`（可选本机 worker） | 86 契约 API、PG、Temporal、Toonflow、n8n、剪辑台、MLT 合成、**零模型下载** | 视频/图像扩散生成、LoRA 训练 | PostgreSQL + Temporal + Shotcut MLT + Hypit |
| **主力出片池（6 卡）** | RTX 5080×1 + RTX 5070Ti×4 + RTX 5060Ti×1（均 16GB） | `video` | `video.generate`/`extend`/`retake`/`condition`/`inpaint`/`replace_element`、`image.generate`/`keyframe`、`enhance.video`、`lora.train` | `asr.*`、`ocr.*`、`audio.*`、`agent.*`、`trend.*`、`media.proxy`、`render.final` | `comfyui` + `wangp` + `seedvr2`；`sm_120_blackwell`、`NVFP4`/`W6A8`/`FP8`、`LightX2V`/`FastH3`；仅走 KJNodes `patch_sageattn_qk_int8_pv_fp16_cuda`，**严禁** `--use-sage-attention` 或裸装 `sageattention` |
| **辅助 CUDA + 文件服务器** | RTX 3050 8GB（兼冷/热存储宿主机） | `aux_cuda` | `asr.*`、`ocr.*`、`scene.detect`、`audio.*`（TTS/音乐/音效/对口型/混音）、`image.*`、`video.segment`/`depth`/`pose`、`quality.*`、`vision.breakdown`、`media.proxy`、`render.final` | `video.generate`/`extend`/`retake`/`condition`/`inpaint`/`replace_element`、`lora.train` | `comfyui` + `wangp` + `tools` + `mlt`；在 `config/storage.json` 登记 `storage_host_backpressure.worker_ids` |
| **可选 AMD 节点（默认关闭）** | RX 6700 10GB / RX 6600 8GB | `aux_amd` | 默认 `opt_in_enabled: false`；显式启用后 RX 6700 接图/改图/看画面/后期，RX 6600 强制 `light_tasks_only`（禁 `image.generate`/`keyframe`） | 全部 `video.generate`~`replace_element`、`lora.train` | Vulkan / WinML / CPU / Media Encode（不默认 ROCm） |

#### 核验集群上线与硬件隔离
```powershell
Invoke-RestMethod "$CTRL/api/v1/health/services" | ConvertTo-Json -Depth 5
Invoke-RestMethod "$CTRL/api/v3/cluster/pools"    | ConvertTo-Json -Depth 6
Invoke-RestMethod "$CTRL/api/v1/cluster"          | ConvertTo-Json -Depth 5
```

#### 手动启用可选 AMD 节点（默认关闭，须先通过 Windows 后端探针）
```powershell
# 1. 确认节点 amd_probe.backend_verified == true
(Invoke-RestMethod "$CTRL/api/v1/cluster").workers | Where-Object { $_.pool -eq "aux_amd" } | ConvertTo-Json -Depth 6

# 2. 预览并显式审批启用策略（按需打开 enable_rx6700 / enable_rx6600）
$prev = Invoke-RestMethod "$CTRL/api/v3/cluster/policies/preview" -Method Post -ContentType "application/json" -Body '{"policy_revision":1,"change":{"aux_amd_opt_in":{"enable_rx6700":true,"enable_rx6600":false}}}'
Invoke-RestMethod "$CTRL/api/v3/cluster/policies/apply" -Method Post -ContentType "application/json" -Body (@{preview_id=$prev.preview_id; operator_approval=$true} | ConvertTo-Json)
```

---

### 1.2 主控零模型下载 & 量化可插拔模型清单（真源：`config/model_manifest.json` + `config/quant_loaders.json`）

> 铁律：**主控机不下载任何扩散/大模型权重**；所有模型由对应算力节点自行落盘、或挂载已有共享盘、或通过离线清单分发，并由 `verify_model_trust()` 校验 SHA-256、禁止 symlink 逃逸、禁止 `trust_remote_code`。

| 量化/加速候选 (`A17-05..10`) | 格式 | Loader / Custom Node | 最低显存 / 架构 | 校验接口 |
| :--- | :--- | :--- | :--- | :--- |
| 轻量化通用压缩 (`A17-05`) | `GGUF` | `unet_loader_gguf` (`ComfyUI-GGUF`) | 8GB / `sm_70+` | `POST /api/v1/models/validate-quant` |
| 8-bit 平衡精度 (`A17-06`) | `FP8` | `comfy_fp8_scaled_loader` (`ComfyUI-KJNodes`) | 12–16GB / `sm_89+` | `POST /api/v1/models/validate-quant` |
| 4/8-bit 整数压缩 (`A17-07`) | `INT4`/`INT8` | `nunchaku_int4_loader` (`ComfyUI-nunchaku`) | 8–12GB / `sm_75+` | `POST /api/v1/models/validate-quant` |
| Blackwell 原生 4-bit | `NVFP4`/`W6A8` | `comfy_nvfp4_loader` / `wangp_w6a8_loader` | 16GB / `sm_120` | `POST /api/v1/models/validate-quant` |
| 低步数蒸馏 (`A17-09`) | `FP8` + `LightX2V`/`FastH3` | `unet_loader_fp8` | 16GB / `sm_120` | 同条件对照（同 seed/prompt/尺寸） |
| 加速 LoRA (`A17-10`) | `NVFP4` + steps `[4,8,16,24]` | `comfy_nvfp4_loader` | 16GB / `sm_120` | 固定种子步数-速度-画质矩阵 |

#### 常用模型/LoRA/工作流/自定义 CLI 热插拔命令
```powershell
# A. 节点挂载已有模型目录（自动生成 extra_model_paths.yaml，免重下，主控零落盘）
Invoke-RestMethod "$CTRL/api/v1/workers/<WORKER_ID>/model-dirs" -Method Put -ContentType "application/json" `
  -Body '{"model_dirs":["D:\\NarralumeModels","\\\\3050-HOST\\ModelsCache"]}'

# B. 生成 6 卡局域网离线分发计划（SHA-256 清单 + 缺失节点差异）
Invoke-RestMethod "$CTRL/api/v1/models/offline-bundle/plan" -Method Post -ContentType "application/json" -Body '{}' | ConvertTo-Json -Depth 6

# C. 校验量化格式与 Loader/显卡兼容性（冲突直接 422，零静默降级）
Invoke-RestMethod "$CTRL/api/v1/models/validate-quant" -Method Post -ContentType "application/json" `
  -Body '{"quant_format":"NVFP4","backend":"comfyui","loader":"comfy_nvfp4_loader","gpu_arch":"sm_120_blackwell","vram_gb":16}'

# D. 接入任意自定义 ComfyUI 工作流 JSON（上传后自动派算力机识别槽位与缺口模型）
curl.exe -s -X POST "$CTRL/api/v1/toolbox/stages/video.generate/upload?kind=workflow" -F "file=@D:\workflows\my_custom_flow.json"

# E. 从官方模板库一键新增模型到某环节
Invoke-RestMethod "$CTRL/api/v1/toolbox/stages/video.generate/library" -Method Post -ContentType "application/json" `
  -Body '{"template":"video_wan2_2_14B_i2v"}'

# F. 提交自定义角色 LoRA 训练（单卡 16GB ai-toolkit，须显式授权声明）
Invoke-RestMethod "$CTRL/api/v1/loras/train" -Method Post -ContentType "application/json" `
  -Body '{"name":"主角林晚","family":"wan-2.2","trigger_word":"linwan_v1","asset_ids":["<AID1>","<AID2>","<AID3>"],"consent":{"owner_confirmed":true,"rights_basis":"self_created"}}'

# G. 切换外接单订阅 CLI（claude / gemini / codex；新增自定义 CLI 直接在 config/director.json 的 clients 下追加）
Invoke-RestMethod "$CTRL/api/v1/platform/preferences" -Method Put -ContentType "application/json" `
  -Body '{"ai":"claude","ai_model":"sonnet"}'
Invoke-RestMethod "$CTRL/api/v3/providers/claude/probe" -Method Post -ContentType "application/json" -Body '{}'

# H. 注册并校验外部插件（Pluggy Hook）
Invoke-RestMethod "$CTRL/api/v1/plugins/register" -Method Post -ContentType "application/json" `
  -Body '{"manifest":{"id":"custom.qc","name":"Custom QC","version":"1.0.0","hooks":["on_event","validate_asset"]}}'
```

---

## 2. L2–L5 分层真机实测与参数校准流程

### 2.1 L2：3–5 集真实音画连拍与跨集一致性验收

**目标**：验证单剧 3–5 集连续出片、角色设定图/音色/剧情台账继承、首集试播门禁与局部重拍隔离。

```powershell
# 1. 创建剧集并拆章生成 3-5 集项目
$series = Invoke-RestMethod "$CTRL/api/v1/series" -Method Post -ContentType "application/json" `
  -Body '{"title":"灯塔守夜人","genre":"short_drama","logline":"海岛悬疑短剧 L2 实测"}'
$sid = $series.id

Invoke-RestMethod "$CTRL/api/v1/series/$sid/split-novel" -Method Post -ContentType "application/json" `
  -Body (@{novel_text=(Get-Content -Raw -Encoding utf8 D:\test_scripts\novel_5ep.txt); max_episodes=5; create_projects=$true; aspect="9:16"; duration_seconds=60} | ConvertTo-Json)

# 2. 锁定静态圣经与第 1 集动态台账
Invoke-RestMethod "$CTRL/api/v1/series/$sid" -Method Patch -ContentType "application/json" `
  -Body '{"world_rules":"海岛雾夜冷调写实","glossary":{"灯塔":"Lighthouse","守夜人":"Keeper"}}'
Invoke-RestMethod "$CTRL/api/v1/series/$sid/ledger/commit" -Method Post -ContentType "application/json" `
  -Body '{"expected_ledger_revision":0,"episode_number":1,"character_states":{"林晚":{"costume":"深蓝风衣","injury":"左手腕纱布"}}}'

# 3. 启动连续生产（第 1 集后设试播门禁 pilot_gate_after=1，验收通过再放行 2-5 集）
Invoke-RestMethod "$CTRL/api/v1/series/$sid/produce" -Method Post -ContentType "application/json" `
  -Body '{"episode_numbers":[1,2,3,4,5],"pilot_gate_after":1,"policy_preset":"balanced","mode":"auto"}'

# 4. 实时监控进度与设备占用
Invoke-RestMethod "$CTRL/api/v1/series/$sid/production-status" | ConvertTo-Json -Depth 6

# 5. 第 1 集过关后放行试播门禁；并对每集跑多人/跨镜连续性检查
Invoke-RestMethod "$CTRL/api/v1/series/$sid/control" -Method Post -ContentType "application/json" `
  -Body '{"action":"approve_gate","gate_id":"pilot"}'
Invoke-RestMethod "$CTRL/api/v1/projects/<EP_PROJECT_ID>/continuity/multi-char-check" -Method Post
```

**L2 验收通过标准**：
- 5 集全部生成真实可播放音画成片，无黑屏/静音/截断；
- 第 2–5 集自动继承第 1 集角色表与台账（`GET /api/v1/characters?project_id=<EP2_ID>` 返回 `inherited: true`）；
- 抽选单镜触发 `POST /api/v1/projects/<EP_ID>/shots/batch-reshoot`，已锁定镜头 `skipped_locked_ids` 不被改写；
- 最终母版响度 `-14 LUFS ±1 LU`、真峰值 `≤ -1 dBTP`、音画漂移 `≤ 1` 帧。

---

### 2.2 L3：10 集多卡并行 + 多剧公平性 + 10GbE 缓存与归档阈值校准

**目标**：拉满 6 张 50 系显卡并发出片，验证多剧公平调度、加急插队、单集真实磁盘占用与 10GbE 热缓存/I/O 背压参数校准。

```powershell
# 1. 实测主控/3050 文件服务器 <-> 6 卡节点 10GbE 吞吐（在 3050 启动 iperf3 -s，在算力机执行）
& "C:\Program Files\Narralume\Worker\iperf3\iperf3.exe" -c <3050_LAN_IP> -P 4 -t 15

# 2. 配置 3050 共享冷库 + 热缓存 + 预取并发 + I/O 背压阈值（按实测 10GbE 吞吐校准）
Invoke-RestMethod "$CTRL/api/v1/platform/storage" -Method Put -ContentType "application/json" -Body '{
  "primary_vault_root": "\\\\3050-HOST\\NarralumeVault",
  "hot_cache": {"enabled": true, "max_gb": 200, "evict_policy": "least-recently-used"},
  "prefetch": {"max_mbps": 800, "concurrency": 4, "bwlimit_rclone": "100M"},
  "quota": {"min_free_gb": 50, "warn_free_gb": 120},
  "storage_host_backpressure": {"worker_ids": ["worker-aux_cuda-3050"], "net_mbps_threshold": 600, "disk_busy_mbps_threshold": 450, "penalty_weight": 5}
}'

# 3. 并发启动两部剧集（剧 A 10 集常规 + 剧 B 3 集设为加急 urgency=1）
Invoke-RestMethod "$CTRL/api/v1/series/<SERIES_A>/produce" -Method Post -ContentType "application/json" `
  -Body '{"episode_numbers":[1,2,3,4,5,6,7,8,9,10],"max_active_episodes":4,"video_queue_watermark":12}'
Invoke-RestMethod "$CTRL/api/v1/projects/<SERIES_B_EP1>/urgency" -Method Put -ContentType "application/json" -Body '{"urgency":1}'

# 4. 校准各节点模型磁盘配额与 LRU 淘汰演练（先 dry_run=true）
Invoke-RestMethod "$CTRL/api/v1/models/cache/quota" -Method Put -ContentType "application/json" `
  -Body '{"disk_quota_gb":250,"warn_ratio":0.85}'
Invoke-RestMethod "$CTRL/api/v1/models/cache/evict" -Method Post -ContentType "application/json" `
  -Body '{"worker_id":"<WORKER_ID>","dry_run":true}'

# 5. 拉取分阶段耗时 P50/P95（queue/model_load/inference/encode）与单集磁盘实测
Invoke-RestMethod "$CTRL/api/v1/platform/metrics/timings?limit=500" | ConvertTo-Json -Depth 5
Invoke-RestMethod "$CTRL/api/v1/platform/storage" | ConvertTo-Json -Depth 5
```

**L3 校准与验收标准**：
- 6 张 50 系显卡稳定并行拉活且各自粘滞同模型批次，无频繁冷加载；
- 加急项目优先出队，非加急双剧轮转不被单一长剧饿死；
- 实测记录“单集 60s 净占用 GB / 含中间素材峰值 GB / 10GbE 峰值 MB/s”，回填调整 `storage.json` 的 `quota.min_free_gb`、`hot_cache.max_gb`、`gc.retention_days`；
- 执行安全 GC 预演 `GET /api/v1/platform/storage/gc/dry-run`，确认所有在用镜头/保留窗/链接素材均处于 `protected`，零误删。

---

### 2.3 L4：6 卡 8 小时+长稳压测、断电/重启恢复与 `restic` 备份还原演练

**目标**：验证 8 小时持续满载无显存泄漏、温控滞回（83°C 暂停 / 75°C 恢复）、空闲 10min 自动卸显存、异常断电续跑及真实备份还原。

```powershell
# 1. 长稳期间每 15 分钟采样遥测、显存与分阶段延迟（建议独立窗口跑 8h）
1..32 | ForEach-Object {
  $ts = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
  $c = Invoke-RestMethod "$CTRL/api/v1/cluster"
  $m = Invoke-RestMethod "$CTRL/api/v1/platform/metrics/timings?limit=200"
  "$ts | online=$(@($c.workers | Where-Object health -eq 'online').Count) | p95_infer_ms=$($m.overall.inference_ms.p95_ms)" | Add-Content D:\l4_soak.log
  Start-Sleep -Seconds 900
}

# 2. 故障注入：模拟正在运行任务时重启某算力机 & 主控重启，验证 fence 隔离与 Temporal 续跑
#    旧 attempt 晚到回报必被 409 fence_mismatch 拦截，新 attempt 接续完成不丢进度

# 3. 真实 restic 备份 + 独立目录校验 + 还原 + 副作用任务人工核实演练
Invoke-RestMethod "$CTRL/api/v1/platform/backup" -Method Put -ContentType "application/json" `
  -Body '{"place":"E:\\NarralumeResticBackup"}'
Invoke-RestMethod "$CTRL/api/v1/platform/backup/run" -Method Post -ContentType "application/json" -Body '{}'
# 等待备份完成后检查校验日志（PG dump SHA-256 + pg_restore --list + 抽检）
Invoke-RestMethod "$CTRL/api/v1/platform/backup/verify-log" | ConvertTo-Json -Depth 4

# 4. 触发指定快照还原并检查待人工核实任务（publish.video / cognition.handoff 必挂 WAITING_HUMAN_VERIFY）
$snaps = (Invoke-RestMethod "$CTRL/api/v1/platform/backup").items
Invoke-RestMethod "$CTRL/api/v1/platform/backup/restore" -Method Post -ContentType "application/json" `
  -Body (@{id=$snaps[0].id; wait=$true} | ConvertTo-Json)
Invoke-RestMethod "$CTRL/api/v1/platform/backup/pending-confirm" | ConvertTo-Json -Depth 4
# 核实后按一次性 confirmation_token 放行或跳过（重放不重复执行，参数冲突 409）
Invoke-RestMethod "$CTRL/api/v1/platform/backup/confirm-job/<JOB_ID>" -Method Post -ContentType "application/json" `
  -Body '{"decision":"skip","confirmation_token":"l4-verify-001"}'
```

**L4 验收标准**：
- 8 小时连跑无 OOM 静默降质、无僵死进程，空闲 10 分钟后各卡显存回落基线；
- 温度达到 `83°C` 自动暂停领活，降至 `75°C` 自动恢复；
- `restic` 备份校验 `ok: true`，还原后安全计算任务自动续跑、副作用任务全部进入 `WAITING_HUMAN_VERIFY` 且资产 SHA-256 100% 吻合。

---

### 2.4 L5：商业成片交付 & Windows `.exe` 安装包实装/升级/回滚/卸载验收

```powershell
# 1. 发包前解包自检（无安装器模式）
& "services\controller\dist\NarralumeController\NarralumeController.exe" --smoke-check
& "services\worker\dist\NarralumeWorker\NarralumeWorker.exe" --probe-only

# 2. 主控安装包静默实装 + 5 服务健康验活
Start-Process ".\Releases\Narralume-Controller-Setup-<VER>.exe" -ArgumentList "/VERYSILENT /SUPPRESSMSGBOXES /LOG=D:\ctrl_install.log" -Wait
Get-Service Narralume* | Format-Table Name, Status
Invoke-RestMethod "http://127.0.0.1:8000/api/v1/health/services" | ConvertTo-Json -Depth 4

# 3. 算力机一键安装包实装（自动配对后明文配对码从 narralume-gpu.xml 擦除为 PAIRED_IN_KEYRING）
$code = (Invoke-RestMethod "http://127.0.0.1:8000/api/v1/pairing/code").pairing_code
Start-Process ".\Releases\Narralume-Worker-Setup-<VER>.exe" -ArgumentList "/VERYSILENT /SUPPRESSMSGBOXES /CONTROLLER=http://<CTRL_IP>:8000 /CODE=$code /ENGINES=D:\NarralumeEngines /LOG=D:\worker_install.log" -Wait
Select-String "C:\Program Files\Narralume\Worker\services\narralume-gpu.xml" -Pattern "NARRALUME_PAIRING_CODE"

# 4. 覆盖升级与版本回滚核验（确认 Controller.prev 已生成且升级后历史项目完好）
Start-Process ".\Releases\Narralume-Controller-Setup-<NEW_VER>.exe" -ArgumentList "/VERYSILENT /SUPPRESSMSGBOXES /LOG=D:\ctrl_upgrade.log" -Wait
Test-Path "C:\Program Files\Narralume\Controller.prev\NarralumeController.exe"
Invoke-RestMethod "http://127.0.0.1:8000/api/v1/platform/version" | ConvertTo-Json -Depth 4

# 5. 非破坏卸载验收（不传 /PURGELOGS=1 时日志保留；任何情况下数据库/素材库/模型目录必须 100% 保留）
Start-Process "C:\Program Files\Narralume\Worker\unins000.exe" -ArgumentList "/VERYSILENT" -Wait
Start-Process "C:\Program Files\Narralume\Controller\unins000.exe" -ArgumentList "/VERYSILENT" -Wait
Test-Path "C:\ProgramData\Narralume\postgres\data\PG_VERSION"   # 必须为 True
Test-Path "C:\ProgramData\Narralume\data\vault"                 # 必须为 True
Test-Path "D:\NarralumeEngines"                                 # 必须为 True
```

---

## 3. 四项实测盲评协议（含精确 API / 配置切换命令）

### 3.1 协议一：海外译制与口型多场景盲测（4 大场景全覆盖）

覆盖场景（`config/tools.json` `localization_scenarios`）：`single_speaker`、`multi_speaker`、`emotional_drama`、`fast_short_drama`。
对照组合：译制引擎 `pyvideotrans` vs `videolingo`；口型引擎 `musetalk` vs `latentsync`。

```powershell
# 1. 查询当前可用译制与口型引擎及 4 大场景定义
Invoke-RestMethod "$CTRL/api/v1/localization/engines" | ConvertTo-Json -Depth 5

# 2. 逐场景下发同源配对盲测（blind_test_pair=true 自动成对派发 pyvideotrans vs videolingo 及 musetalk vs latentsync）
foreach ($sc in @("single_speaker", "multi_speaker", "emotional_drama", "fast_short_drama")) {
  Invoke-RestMethod "$CTRL/api/v1/series/$sid/localize" -Method Post -ContentType "application/json" -Body (@{
    target_languages = @("en-US", "ja-JP")
    episode_numbers  = @(1)
    source_language  = "zh-cn"
    dub_engine       = "pyvideotrans"
    lip_engine       = "musetalk"
    use_series_glossary = $true
    blind_test_pair  = $true
    scenario_tag     = $sc
  } | ConvertTo-Json)
}
```

**裁决与切换**：人工在隐藏引擎名的播放器下按“译文自然度 / 专名一致率 / 情绪匹配 / 口型同步 / 音画延迟”打分并写入 `/api/v1/platform/benchmarks`；按场景记录胜出引擎，后续生产直接在 `POST /api/v1/series/{series_id}/localize` 显式指定胜出的 `dub_engine` 与 `lip_engine`。

---

### 3.2 协议二：本地 VLM 质检漏检率盲测 & 自动选型校准

**红线**：在本地 VLM 漏检率未实测达标前，**严禁**降级或绕过外接高质 AI（`chief`/`review`）与人工终审。

```powershell
# 1. 准备 30-50 条标注样本（含真实穿帮：多手指、换脸、服装突变、口型错位、字幕裁边、正常通过片）
#    先跑本地看图分析（engine_policy="local"）再与外接高质 AI（engine_policy="ai"）及人工真值对照
Invoke-RestMethod "$CTRL/api/v3/references/<REF_ID>/analyze" -Method Post -ContentType "application/json" `
  -Body '{"engine_policy":"local"}'

# 2. 将同批次 VLM 评测与人工复核分别记账（系统严格区分 reviewer_kind="vlm" 与 "human"）
Invoke-RestMethod "$CTRL/api/v1/platform/benchmarks" -Method Post -ContentType "application/json" -Body '{
  "media_kind":"video","preset_tier":"balanced","model_ref":"wan-2.2@comfyui",
  "dataset_version":"narralume-bench-v1.0.0","seed":2026,"gpu_name":"RTX 5080","quant_format":"NVFP4",
  "peak_vram_mb":13200,"ram_mb":9500,"total_s":15.2,"output_duration_s":5.0,"steps":8,
  "quality_score":88.5,"failed_attempts":0,"reviewer_kind":"human","reviewer_id":"director-a",
  "candidate_category":"fp8","blind_pair_id":"pair-vlm-cal-01",
  "dimensions":{"vlm_false_negative_rate":0.04,"face_consistency":91.0}
}'

# 3. 核验自动选型仅采信人工复核 benchmark.recorded 且严守显存红线（零静默降级）
Invoke-RestMethod "$CTRL/api/v1/models/auto-select" -Method Post -ContentType "application/json" `
  -Body '{"capability":"video.generate","goal":"balanced"}' | ConvertTo-Json -Depth 5

# 4. 镜头级同种子双盲 PK（A/B 不暴露模型名，投票后揭晓并带 VBench 客观分）
Invoke-RestMethod "$CTRL/api/v1/projects/<PID>/shots/<SID>/blind" -Method Post -ContentType "application/json" `
  -Body '{"models":["minimax-h3@comfyui","wan-2.2@comfyui"],"seed":2026,"quant_formats":{"minimax-h3@comfyui":"FP8","wan-2.2@comfyui":"NVFP4"}}'
Invoke-RestMethod "$CTRL/api/v1/projects/<PID>/shots/<SID>/blind/vote" -Method Post -ContentType "application/json" `
  -Body '{"vote":"left"}'
```

**放行门禁**：仅当本地 VLM 相对人工标注的严重穿帮漏检率 `≤ 5%` 且经人工签署记录后，方可将本地 VLM 作为前置粗筛提速层；任何疑似/低置信镜头仍必须回流外接高质 AI 或人工复核。

---

### 3.3 协议三：SAM3（HF 受限 `facebookresearch/sam3`）权重落盘与 `A05-02`/`A28-06` 销项

> 当前状态：`A05-02`（悬停物体识别）与 `A28-06`（遮挡跟踪与 mask 修正）已接入诚实缺权重诊断 `hf_gated_checkpoint_missing`（禁止静默降级），在清单中诚实保持 `待做`。

1. **获批授权**：使用个人 Hugging Face 账号访问 `https://huggingface.co/facebookresearch/sam3` 提交访问申请并获批（镜像参考 `Comfy-Org/sam3.1`）。
2. **精确落盘路径**（在 `aux_cuda` / 3050 节点上执行，文件非空且真实可读）：
   - 若配置了环境变量 `NARRALUME_MODELS_DIR`：
     `%NARRALUME_MODELS_DIR%\checkpoints\sam3.1_multiplex_fp16.safetensors`
   - 默认路径：
     `C:\ProgramData\Narralume\engines\comfyui\ComfyUI_windows_portable\ComfyUI\models\checkpoints\sam3.1_multiplex_fp16.safetensors`
3. **验证权重就绪与真实抠像/遮挡跟踪闭环**：
```powershell
# A. 检查诊断接口确认 hf_gated_checkpoint_missing 消失且 present=true
(Invoke-RestMethod "$CTRL/api/v1/platform/diagnostics").gated_models | ConvertTo-Json -Depth 4
# 期望输出：filename="sam3.1_multiplex_fp16.safetensors", present=true, code="ok"

# B. 触发真实 video.segment 任务验证悬停选区与遮挡重捕获/关键帧 mask 持久化
Invoke-RestMethod "$CTRL/api/v1/jobs" -Method Post -ContentType "application/json" `
  -Body '{"project_id":"<PID>","capability":"video.segment","asset_ids":["<VIDEO_AID>"],"params":{"prompt":"person in blue coat"}}'
```
4. **验收通过后销项 `A05-02` 与 `A28-06`**（须实机验证悬停候选区域开关 + 遮挡重捕获 + 手工关键帧修正 + 每帧 mask 持久）：
```powershell
python G:/FilmForge/toolcache/mark.py 已做 "已获批 facebookresearch/sam3 权重并落盘 sam3.1_multiplex_fp16.safetensors，Step 9 真机实测悬停选区开关与遮挡跟踪/关键帧 mask 持久化闭环通过" A05-02 A28-06
python scripts/verify_release.py
```

---

### 3.4 协议四：OpenReel / Hypit 真实成片导出与剪映草稿导入核验

```powershell
# 1. Hypit 非破坏只读物化与 SVML 查验（确认编辑主权清晰、不破坏原稿）
Invoke-RestMethod "$CTRL/api/v1/projects/<PID>/hypit-authority" | ConvertTo-Json -Depth 4
Invoke-RestMethod "$CTRL/api/v1/projects/<PID>/hypit/materialize" -Method Post -ContentType "application/json" -Body '{"read_only":true}'
Invoke-RestMethod "$CTRL/api/v1/projects/<PID>/hypit/svml" | ConvertTo-Json -Depth 4

# 2. Copy-on-Write 分叉进 OpenReel 精剪（母稿零改动，分叉副本独立编辑）
$fork = Invoke-RestMethod "$CTRL/api/v1/projects/<PID>/hypit/fork-openreel" -Method Post -ContentType "application/json" `
  -Body '{"title":"第1集-精剪版"}'
$forkId = $fork.derived_project_id

# 3. 真实导出多格式成片与交换工程（MP4 1080p / OTIO / SRT / 本机剪映草稿）
Invoke-RestMethod "$CTRL/api/v1/projects/$forkId/exports" -Method Post -ContentType "application/json" -Body '{"format":"mp4","preset":"h264_standard"}'
$otio = Invoke-RestMethod "$CTRL/api/v1/projects/$forkId/exports" -Method Post -ContentType "application/json" -Body '{"format":"otio"}'
Invoke-WebRequest "$CTRL$($otio.download_url)" -OutFile "D:\exports\ep1_timeline.otio"
$srt = Invoke-RestMethod "$CTRL/api/v1/projects/$forkId/exports" -Method Post -ContentType "application/json" -Body '{"format":"srt"}'
Invoke-WebRequest "$CTRL$($srt.download_url)" -OutFile "D:\exports\ep1_subtitles.srt"
# 注：format="jianying" 由主控直接写入本机剪映专业版草稿目录，不返回 download_url
$jy = Invoke-RestMethod "$CTRL/api/v1/projects/$forkId/exports" -Method Post -ContentType "application/json" -Body '{"format":"jianying"}'
$jy | ConvertTo-Json -Depth 4

# 4. 校验成片规格（ffprobe 核验 24fps CFR、分辨率、音画轨时长差 <= 1 帧）并核对剪映草稿目录已落盘
& "C:\Program Files\Narralume\Controller\shotcut\ffprobe.exe" -v error -show_format -show_streams -of json "D:\exports\ep1_final.mp4"
Get-ChildItem "$env:LOCALAPPDATA\JianyingPro\User Data\Projects\com.lveditor.draft" | Sort-Object LastWriteTime -Descending | Select-Object -First 3
```

**核验标准**：
- 剪映专业版打开 `Narralume_EP1_Verify` 草稿无素材丢失、视频轨/音频轨/字幕轨时间轴位置与 OpenReel 一致；
- Hypit 原项目 `editing_authority` 与原始资产 SHA-256 在分叉精剪与导出后保持 100% 不变；
- 最终运行发布审计确认零退化：
```powershell
python gates/anti_reinvent_gate.py --mode full
python scripts/verify_release.py
```
