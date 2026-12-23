# Windows 六节点的真实接入方式
当前控制端、worker 协议和 CPU 渲染已运行验证。以下 Windows、GPU 与局域网拓扑是部署工程入口，不是实机通过证明。

## 1. 物理节点
控制机：充足 NVMe 和 RAM 的设备；可优先 Dell 3910，是否适用以实测为准，也可主力机兼任。
GPU 主节点：5080 16GB ×1、5070 Ti 16GB ×4、5060 Ti 16GB ×1。每机器独立一个 Worker；若同一物理节点运行多个 Worker ID，本版本不能保证独占同一物理GPU，所以必须一个节点一个进程。10Gb LAN 仅为用户提供条件，未实际测速。先运行 baseline/tools/inventory.ps1 记录实况。

## 2. 初始化
每台机器运行 setup.ps1。不要对尚未测试的 GPU 执行自动驱动升级。保留不同引擎独立的 Python 环境。
控制端默认 127.0.0.1。LAN 模式需要 TLS 证书、私钥、CA 文件，证书 SAN 同时包含 127.0.0.1 与节点访问时的真实控制机私网 IP/DNS 名称。使用可信本地 CΑ；私钥和生成的 worker-token.txt 必须在当前用户的受限目录，禁止共享给非授权设备。由用户或施工 AI 按真实私网配置，不猜测IP、不关闭防火墙。
```powershell
.\.venv\Scripts\python.exe launch.py --host 0.0.0.0 --ssl-certfile C:/cert/controller.pem --ssl-keyfile C:/cert/controller-key.pem --ca-file C:/cert/ca.pem
```
仅允许私网节点访问 8766，禁止公网端口转发。浏览器控制界面仍通过控制机本机访问（远程 worker token 不具工程写权限）。HTTPS 未在实机测试。

各节点复制 worker 配置样例，填实际 CA 路径；将 controller 的 worker-token.txt 安全复制到节点本机私有路径。
```powershell
.\deployment\windows\worker.ps1 -Controller "https://控制端真实地址:8766" -TokenFile "C:/secure/worker-token.txt" -Config "C:/FilmForge/worker-config.json" -Node "RTX5070Ti-01"
```
六台节点 ID 必须唯一；启动后在本地设置查看实际心跳。协议会拒绝一个 ID 的第二个活动租约；worker 断线后租约过期再分派，旧 fence 拒绝提交。当前 shared worker token 不具逐节点身份隔离，正式生产需逐节点凭据、轮换、审计。若一个节点物理 GPU 上有其他进程，仍需真实 VRAM/并发门禁。

## 3. 本地推理
- 从已核验的 ComfyUI 源码/官方发行和真实模型说明安装对应 Windows 环境；锁定版本/权重 SHA256；实际图像与视频模型质量、量化、峰值显存以本机测试决定。不要将模型文件大小等同于显存。
- 每个 Worker 的 ComfyUI 仅绑定127.0.0.1:8188。正常 GUI 下导出 **API 格式 prompt graph**，不能直接用普通 UI 保存格式。
- 编辑 worker-config.json templates.image.generate 或 video.generate，graph 指向实际导出文件；bindings 的 prompt 必须填对应 node ID 与 inputs 字段，duration、aspect_ratio 等只有真实工作流支持时再绑定。缺少 prompt 绑定/节点不存在，Worker 不报告该能力。视频时长、画幅和帧率约束必须通过该工作流专项测试，当前不会自动保证模型原生参数。
- 使用本机 llama-server（独立模型权重、实际聊天模板）监听 loopback，控制机设置 FILMFORGE_LLAMA_URL=http://127.0.0.1:8080 和 FILMFORGE_LLAMA_MODEL=实际模型名。没有本地模型时 AI 导演明确返回503。
- 当前 GPU 推理适配没有下载或包含模型权重/引擎源码，也未在用户硬件实际运行；未提供 WanGP/TTS/音乐生成真实适配、模型管理、量化自动部署、LoRA一致性测试。
- 原基线 model_matrix.json、ENGINE_RUNBOOK.md、SOURCE_REGISTER.md 仍保留完整待实施方案。必须核查实际源代码与依赖、锁定并逐工包完成。

## 4. 构建与升级
应用更新保留整个数据目录并先执行一致备份。当前生产用安装脚本不包含全离线 wheelhouse、模型包、Windows服务、卸载和正式更新器。部署时依法保护账户与数据。外部订阅素材通过正常用户下载导入；无未经验证的免API订阅直连承诺。
