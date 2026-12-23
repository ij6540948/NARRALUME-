# FilmForge 工程补足后整体回审报告
审查日期：2026-12-17（用户时区）。对象：实际构建源码与发行包，不是计划文档。
最终发布结论：**BLOCKED（不得作为已完成516项、完整对标 Google Flow 的最终产品）**。

## 1. 真实结构性修补
| 前一版本缺口 | 本次实际改动 | 证据与局限 |
|---|---|---|
| 无服务端 | services/controller.py FastAPI 同源页面和真实接口 | real-backend.log HTTP真实请求 |
| 浏览器状态最后写覆盖 | SQLite 权威工作区、CAS/历史版本、旧Tab拒绝、冲突草稿下载 | real-browser.log 两个真实标签页：先保存保留，后保存拒绝；未实现自动合并 |
| 二进制不校验 | ffprobe 格式、流探测，SHA256内容寻址、原子写 | 损坏MP4拒绝；未证明全部损坏模式/恶意容器安全 |
| 无真实任务队列 | SQLite持久化任务、幂等、状态、worker heartbeat/租约/fencing/取消确认 | real-backend.log、lease-guard.log。协议测试通过，非真实GPU节点并发 |
| 原声丢失、WebM实时录屏 | FFmpeg 片段渲染，保留源视频音轨、字幕、图片运动、AAC背景音乐混合、H264 MP4 | 真浏览器下载、2秒真实源声检查；media-quality.log 1080p/4K像素测试；非原生AI 4K、非完整专业多轨 |
| 任务关闭即失踪 | 任务中心读取持久作业，结果供下载 | 浏览器复测/控制端重启恢复。生成任务恢复后可进入素材库；没有完整 take 版本系统 |
| 模型执行入口缺失 | ComfyUI API prompt graph 适配与本机 llama-server 结构化导演 | 无模型时503/能力不广告测试；未跑真实GPU或LLM |
| 自动化没有服务 | 导演审批、revision CAS、持久 run 逐镜任务→合并→渲染，冲突时不覆盖 | 有实际执行代码但依赖真实视频模型，未跑完整自动闭环；复杂DAG/人工接管仍缺失 |
| 缺少一致备份 | services/backup.py SQLite backup API、对象拷贝和哈希校验/恢复 | backup-guard.log 真目录备份恢复、损坏检测、拒绝覆盖 |
| Windows 安装入口不足 | setup.ps1、launcher、worker.ps1、TLS LAN接入说明 | Linux 本地 Python 环境真实运行；Windows和六GPU部署仍未实测 |

## 2. 实测证据
实际运行环境是工具提供的 Linux 工作区，不是用户六台 Windows。主测试用真实 HTTP Controller、独立运行的协议 Worker、FFmpeg 与 Chromium；没有模拟生成媒体。协议故障注入测试通过 ASGI TestClient 进行，不是实机网络压测。
- audit/unit.log：原始项目模型6项单元测试。
- audit/build.log：Vite编译通过。
- audit/real-backend.log：真实 Controller 和 CPU-render Worker、实际 MP4 H264/AAC 640×360 2秒、原声音频非静音、重复请求去重、非法媒体拒绝、并发版本冲突、重启恢复。
- audit/real-browser.log：最终发行版真实 Chromium 点击分镜→后台任务→下载MP4；任务中心、重载工程、两个真实标签页冲突保护、没有已捕获的页面 JS 异常。
- audit/lease-guard.log：两逻辑节点独立租约、单ID任务限制、过期租约重新派发、旧fence拒绝、无媒体不得提交成功、取消确认、远程令牌权限限制。
- audit/backup-guard.log：SQLite/对象库真实备份与恢复、源哈希损坏检测、拒绝覆盖。
- audit/media-quality.log：真实1秒640×360图片和声音编码为1920×1080、3840×2160 H264/AAC、24fps（分辨率验证；不是AI原生高清生成）。
- audit/feature-audit.csv：完整516个ID逐项登记当前代码/接口/引擎/证据或无证据。
- audit/api-audit.csv：基线49个路由形状与运行时对照，实际匹配20个形状；形状匹配不等于完整协议兼容。新扩展接口共25条实际定义。
- audit/release-review.json：严格发行门禁状态，所有完整feature gates仍非PASS。

## 3. 尚未关闭的问题（必须停止正式放行）
1. 本环境不能访问用户的六台 Windows、GPU、10Gb网或权重。因此完全不能证明RTX 50系支持、最佳量化选型、实际模型质量、显存、吞吐、断LAN、Windows驱动、TLS证书部署、真实跨机数据传输。
2. 原基础前端保留并接入真实服务，但专业多轨NLE、任意轨道叠加、转场、复杂剪辑、精确编辑与音频处理、角色一致性、图片局部修复、遮罩、视频续写、补帧、TTS、音乐生成、高级模型管理仍需实现。现有实现只是顺序镜头时间线与基本音频混合。
3. ComfyUI实际API graph与模型必须配置、源码锁和真实执行验证；未完成WanGP等适配。llama-server未实际运行；计划和全自动工作流有代码，但没有端到端推理验收。没有模拟数据可以代替这些证据。
4. 49合同仍有未实现部分；工作区CAS为此版本扩展，不是原细粒度命令/完整take数据模型。SQLite不是全功能对象存储协议。恢复仅拒绝覆盖，不具自动合并、UI历史恢复与完整GC/配额。大型素材仍由浏览器Blob加载，JSON项目备份不适合巨型文件。
5. Worker 目前采用一个共享令牌、每Worker ID单任务、无物理GPU独占证明、失败不全自动分类、任务重启需租约到期，生成过程无精确百分比；不具全量生产安全与多节点压力测试。
6. FFmpeg输出做了基本流检测；尚未完成长片连续性、复杂字幕多语言字体、所有视频格式、精确逐帧色彩/音频质检和真实NVENC。浏览器预览不是完全一致的正式渲染计划。
7. Windows 安装脚本尚未在实机执行，不含完整模型和离线依赖包、系统服务、自动更新、全锁源和版本回滚。

## 4. 复核及继续施工
原始V2施工基线未经删减（包含原Excel、全部功能及验收协议），原始压缩包保持不变。再次对每项缺口实施、生成真实测试与来源证据。只有原基线P00–P36和条件设备处置全部通过，才允许将 release=BLOCKED 改为正式PASS。不得以本报告的局部通过替代最终要求。

重跑（在工程根目录；有FFmpeg/ffprobe、Python环境和浏览器）：
```
npm ci
npm run test
npm run build
python tests/backend/real_e2e.py
# Windows PowerShell: $env:PYTHONPATH="."
# Linux: export PYTHONPATH=.
python tests/backend/lease_guard.py
python tests/backend/backup_guard.py
python tests/backend/media_quality.py
# 安装 Python playwright，使用 Playwright Chromium 或设置 FILMFORGE_CHROMIUM_PATH。
python tests/browser/controller_e2e.py
python audit/review_matrix.py
```
