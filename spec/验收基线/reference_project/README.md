# FilmForge 2.0 工程补足包
本包替代此前仅有基础前端的工程。包含实际服务端、节点执行器、媒体渲染、持久队列、磁盘项目库、编译前端、测试与完整原始需求。**整体正式发布门禁仍为 BLOCKED；这不是已经完成516项的最终产品。** 请阅读 docs/真实验收报告.md 和 audit/feature-audit.csv。

## Windows 正常启动（控制机）
1. 解压至固定目录，例如 D:\FilmForge。安装 Python 3.11+ 64位。安装过程需要可用的 pip 软件源与 FFmpeg 安装源。
2. 双击 安装FilmForge.cmd，或执行 PowerShell `deployment/windows/setup.ps1 -InstallFFmpeg`。若安装 FFmpeg 后环境变量尚未刷新，重新开终端。
3. 双击 启动FilmForge.cmd，浏览器打开 http://127.0.0.1:8766。保持终端开启。默认无需云端账户、模型或显卡即能制作素材剪辑。
4. 体验示例工程 -> 画面与分镜 -> 剪辑与声音 -> 预览和导出。导出由真实后台 FFmpeg Worker 编码 H.264/AAC MP4。任务中心显示持久任务及结果。
5. 数据默认存放在当前用户的 %USERPROFILE%\FilmForgeData；可使用环境变量 FILMFORGE_DATA 设置新目录。原浏览器旧项目可在同一浏览器、同一 localhost 端口且服务端数据库全新时迁移，需先备份旧项目。旧版本未实际移植测试，请勿删除旧数据。
6. 保存冲突会拒绝第二个写入而不是覆盖原项目，UI 提供冲突草稿下载和单项目备份。刷新前先备份未保存作品。素材对象不随项目删除而删除，以保护历史；暂未实施垃圾回收与配额。

## 使用六台 Windows 机器接入
详见 docs/Windows六节点与模型接入.md。默认仅控制机浏览器可以操作工程；远程节点通过 HTTPS 和 worker token 接收任务、传输素材。不要直接把端口暴露互联网。
一台电脑一个独立 GPU 工作进程，实际能力以引擎检查为准；不能合并六张显卡的显存。备用电脑只在检测适合且确有必要时加入。

## AI 生成
真实适配器通过本机 ComfyUI 请求已配置的 API prompt 工作流；需管理员安装相应型号/量化权重及依赖，提供实际导出的 API graph，并配置准确 node/input 参数绑定。未连接引擎不提供假生成。llama-server 的本地端点可通过 FILMFORGE_LLAMA_URL 和 FILMFORGE_LLAMA_MODEL 配置，AI 导演输出须通过结构化校验、用户确认和版本检查。自动工作流只有实际视频能力在线才允许开始。GPU 模型和所有自动流程尚未在用户六台机器上实测。

## 恢复备份
使用控制端 Python 执行：
```
python -m services.backup backup "D:/FilmForgeData" "E:/FilmForgeBackup-001"
python -m services.backup verify "E:/FilmForgeBackup-001"
python -m services.backup restore "E:/FilmForgeBackup-001" "D:/FilmForgeRestored"
```
备份通过 SQLite backup API 和内容 SHA256；恢复拒绝覆盖已存在路径。恢复后先停止原控制端，再设置 FILMFORGE_DATA 指向恢复目录，启动验证项目及成片。令牌不复制，重新配对节点。

## 施工 AI
- 首读 AGENTS.md、docs/真实验收报告.md 和 audit/release-review.json。
- 原始516项、49个API合同、38个工包及原规范在 baseline/spec 下，原始 V2 ZIP 也保留。audit/feature-audit.csv 逐项列出这次实现、证据与缺口；audit/api-audit.csv 逐合同检查。
- 不准将子集通过、仅有适配代码、或部署脚本视为整套功能通过。优先从原项目源码复用专业时间线、遮罩及模型适配器，而非重复造轮子。
- 使用 `npm ci && npm run build` 重建前端；测试命令见验收报告。
