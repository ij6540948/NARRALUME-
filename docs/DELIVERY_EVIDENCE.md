# NARRALUME · 叙光 — 云端第一阶段交付与实证账本

## 1. 交付范围（合体第一步 · 100% 实装）
- **主控商业前端 (`apps/web`)**：
  - 1:1 遵循 `spec/验收基线/visual/reference/00..05` 与 `design-tokens.json`（默认矿物黑 `#17181B` / 石墨 `#202328` / 鸢尾蓝 `#8295E8` / 可切换霜瓷白 `#F2F4F8`，严禁装饰金色）。
  - 完整覆盖四入口（引导制作 / AI 辅助 / 专业手动 / 自动成片）、多集短剧（`Series → Episode → Scene → Shot → Take`）、角色与服装圣经、爆款热点雷达（合规导入 + `scikit-learn` 同龄组排名）、参考视频双片同步逐镜拆解（`VIDEO.md` + `Hypit SVML`）及设置→算力与模型中心。
  - 普通创作者主界面（`/`, `/guided`, `/assisted`, `/auto`）零技术参数红线已由 Playwright 自动化门禁强校验。
  - 真实锁定高星开源前端库：`@openreel/core`（`vendor/openreel-video/packages/core`）、`mediabunny`、`wavesurfer.js`、`@atlaskit/pragmatic-drag-and-drop`、`react-konva`、`@react-three/fiber`、`three`、`maplibre-gl`、`@tanstack/react-query`、`zustand`、`@radix-ui/*`。
- **主控端后端 (`services/controller`)**：
  - 100% 实装全部 **86 条 REST/SSE 契约**（49 原基线 `/api/v1/*` + 25 V3 增补 `/api/v3/*` + 12 生命周期契约 `/api/v3/*`），外加多集短剧 `/api/v1/series`、`/api/v1/characters`。
  - 统一 `SQLAlchemy 2.0 + Alembic` 单真源数据库（默认 SQLite WAL 单写者，支持 PostgreSQL + `pgvector`）。
  - 全部高星开源适配层均严格控制在 300 非空行红线以内：
    - `adapters/route_admission.py`：直接封装 `spec/验收基线/review/route_guard.py` 与 `route_policy.json`
    - `adapters/media_engine.py`：`PyAV` (`av`) + `PySceneDetect v0.7.4` + `librosa` + Shotcut `melt` / `FFmpeg`
    - `adapters/timeline_exchange.py`：`OpenTimelineIO` (`.otio` 双向无损交换) + OCIO 色彩配置
    - `adapters/orchestrator_bridge.py`：`temporalio`（Docker/PG 生产模式，禁用 `start-dev`）+ `prefect` 3 纯原生 Windows 兜底
    - `adapters/director_graph.py`：`langgraph` + `litellm` + `mcp` + `vendor/screenwriting-skills` + `handoff_envelope.v1`
    - `adapters/viral_breakdown.py`：`vendor/rea-video` (`VIDEO.md`) + `vendor/hypit` (`SVML`) + `scikit-learn`
    - `adapters/asset_vault.py`：不可变 SHA-256 本地对象库 + Range 206 流式传输（可选 RustFS S3）
- **轻量化算力机节点 (`services/worker`)**：
  - `adapters/gpu_discovery.py`：`NVML` (`nvidia-ml-py`) + `psutil` 自动识别显卡并物理隔离：
    - **6×16GB RTX 50 系（5080 / 5070 Ti / 5060 Ti）**：专职 `video` 池（视频生成 + 关键帧 + SeedVR2 超分），Blackwell `sm_120` 经 KJNodes `PathchSageAttentionKJ` (`sageattn_qk_int8_pv_fp16_cuda`) 启用加速，严格拒绝 ASR/OCR/音频/代理杂活。
    - **RTX 3050 8GB**：专职 `aux_cuda` 池（配音/配乐/ASR/OCR/切镜/分离降噪/代理），严禁任何视频生成任务。

## 2. 诚实硬件与未实测边界（遵循 R21 / R24）
- **已验证通过（DEV_TESTED）**：
  - `gates/anti_reinvent_gate.py --mode full`（含原方案 584 需求、85 源复用门禁、`spec/MANIFEST.sha256`、`route_guard` 27 项测试、全部 12 个适配层 ≤ 300 行）
  - 原基线全部 9 套规范验证套件
  - `docs/FEATURE_584_MATRIX.json`：584 项需求（516 原基线 + 68 V3 增补，含 12 项条件项）逐条机器映射至真实源码路径并由 pytest 校验路径存在
  - `services/controller` 86 契约 + Alembic `0001_initial_narralume` 迁移 + PyAV/FFmpeg 实测探针 + OTIO 导出 + `route_guard` 硬隔离 + LangGraph + 爆款工厂 pytest 全部通过
  - `services/worker` 50 系 vs 3050 硬隔离 + Temporal 生产任务队列（`narralume-video-50xx` / `narralume-aux-3050`）pytest 全部通过
  - `apps/web` TypeScript 严检 + Vite 生产打包 + Playwright 11 项商业红线与 6 屏 / 4 分辨率零溢出截图验证（覆盖全部 7 项独立质检精修：单 Logo 统一与 3 张不重复首页作品卡、商业级 Radix `Select/Switch/ExportModal` + MP4/9:16/`.otio`/`.srt` 真实导出下载、专业手动真逐帧播放/3 分栏素材上传与入轨/声音淡入淡出与降噪分轨/字幕实时安全区、引导 5 步各自独立向导、AI 辅助同步播放条/多 Take 对比/故事圣经与版本历史三栏/差异预览与回滚、自动成片 5 阶段内联介入 + SVML 批量变体 + 质检回流、设置页 `/api/v1/pairing/redeem` 配对核销 + `handoff_envelope.v1` 双向校验 + 市场雷达月预算开关）
- **待现场实机验证（WAITING_HARDWARE / NOT_REVIEWED）**：
  - 6×16GB RTX 50 系（1×5080、4×5070 Ti、1×5060 Ti）+ RTX 3050 8GB 10GbE 实机推理吞吐、8 小时长稳与真实权重盲评，待安装 GitHub Actions 自动打出的 `Narralume-Controller-Setup.exe` 与 `Narralume-Worker-Setup.exe` 后在现场算力机完成实测。
  - 无显卡节点在线时，系统如实展示 `WAITING_DEVICE / 等待算力机上线`，绝不伪造视频或进度百分比。

## 3. 6 大商业界面视觉验收归档
真实 Playwright 1920×1080 渲染截图已归档于 `docs/visual-audit/`：
- `00-home-light.png`（霜瓷白主题首页 · 单 Logo + 3 张不重复作品卡）
- `01-home-dark.png`（默认矿物黑创作首页 · 单 Logo + 3 张不重复作品卡）
- `02-guided.png`（引导制作 5 步各自独立向导与 2×2 可锁分镜工作台）
- `03-assisted.png`（AI 导演同步播放条、多 Take 对比、故事圣经、差异预览与一键回滚）
- `04-manual.png`（`@openreel/core` + `wavesurfer.js` 真实逐帧预览、3 分栏素材上传与实时字幕安全区）
- `05-auto.png`（自动成片 Radix 商业控件、内联 5 阶段介入、SVML 批量变体与质检回流）
