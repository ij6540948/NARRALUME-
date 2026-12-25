# NARRALUME 叙光 — 584 项原始需求产品呈现映射表 (v3.9.0)

> 严格依据 `docs/FEATURE_584_MATRIX.json` 与 `config/ux_capability_map.json` 自动生成：**584 项需求 ≠ 584 个按钮**，全部按创作对象、使用情境、四模式连续性与后台自动保障分层呈现，零遗漏、零虚报可用状态。

- **覆盖总数**：`584 / 584`（`100.0%`）

## 一、按产品呈现层级分布

| 呈现层级 | 涵盖需求数 | 用户如何自然遇到并使用 |
| --- | ---: | --- |
| `background_auto` | 138 | 后台自动保障（调度/安全/缓存/质检，异常时人话提示） |
| `contextual_bar` | 122 | 选中对象后浮现的情境任务条（零寻路） |
| `standalone_studio` | 101 | 独立工坊 / 创作主流程直接入口 |
| `pro_inspector` | 100 | 专业工作区展开设置（渐进式披露） |
| `home_showcase` | 51 | 首页能力全景、样板工程与模式选型 |
| `commercial_hub` | 33 | 爆款研究 → 拆解 → 跨语量产 → 播放监测闭环 |
| `ai_guide` | 24 | 全局上下文感知 AI 导演与功能引导助手 |
| `post_result_rail` | 15 | 生成/导出完成后的延伸动作托盘 |

## 二、39 大能力域映射总览（A01–A30 / X00–X08）

| 模块 | 需求数 | 普通用户语言定位 | 核心创作对象 | 呈现层级 | 实际入口位置 | 适用模式 |
| --- | ---: | --- | --- | --- | --- | --- |
| `A01` | 12 | 统一创作工作台 | `project` | `home_showcase` | 顶部导航与首页总控台 | guided, assisted, manual, auto |
| `A02` | 10 | 工程与多集管理 | `project` | `home_showcase` | 顶栏「项目」页与首页最近项目 | guided, assisted, manual, auto |
| `A03` | 16 | 智能素材库与去重 | `asset` | `standalone_studio` | 「素材与出海 → 本地素材库」及创作区内置素材选择器 | guided, assisted, manual, auto |
| `A04` | 14 | AI 绘画与关键帧生成 | `image` | `standalone_studio` | 首页快捷入口、工坊「图像生成」与单镜上下文菜单 | guided, assisted, manual, auto |
| `A05` | 24 | 画布局部改图、换装与智能抠图 | `image` | `contextual_bar` | 选中图片后情境操作条 →「局部改图/换装」 | guided, assisted, manual, auto |
| `A06` | 21 | AI 视频生成与首尾帧控制 | `video` | `standalone_studio` | 首页快捷入口、工坊「视频生成」与分镜生成卡片 | guided, assisted, manual, auto |
| `A07` | 22 | 视频局部精修、去物、换字与动作迁移 | `video` | `contextual_bar` | 选中视频/镜头后情境操作条 →「视频局部精修」 | guided, assisted, manual, auto |
| `A08` | 16 | 3D 导演运镜与景别构图 | `shot` | `contextual_bar` | 工坊「3D 导演运镜」及专业剪辑监视器「3D 机位」 | guided, assisted, manual, auto |
| `A09` | 13 | 虚拟演员、角色锁脸与 LoRA 训练 | `character` | `contextual_bar` | 「参考资产包」、AI 辅助导演「角色设定」及首页锁角色入口 | guided, assisted, manual, auto |
| `A10` | 16 | 剧本分场与可视化故事板 | `project` | `standalone_studio` | 引导制作步骤 1-3、AI 辅助导演与首页「导入剧本」 | guided, assisted, manual, auto |
| `A11` | 20 | 专业六轨时间线剪辑 | `timeline` | `pro_inspector` | 「专业多轨精剪」模式（V2/V1/T1/A1/A2/A3） | manual, assisted, guided, auto |
| `A12` | 21 | 多角色配音、声音克隆、口型同步、配乐音效与转字幕 | `audio` | `contextual_bar` | 工坊「声音与口型」页签、多轨页声音/字幕面板及视频情境条 | guided, assisted, manual, auto |
| `A13` | 12 | 品牌套件与动态标题包装 | `timeline` | `pro_inspector` | 专业多轨右侧「品牌」检查器与自动成片品牌叠加 | manual, auto |
| `A14` | 24 | AI 导演协作与智能问答助手 | `project` | `ai_guide` | 「AI 辅助导演」模式与顶栏全局「AI 助手」 | assisted, guided, manual, auto |
| `A15` | 12 | 生成历史、参数追溯与多版本回滚 | `project` | `contextual_bar` | 顶栏「版本历史」按钮与镜头多 Take 对比抽屉 | guided, assisted, manual, auto |
| `A16` | 15 | 4K 超分、60fps 补帧与多格式商业交付 | `export` | `post_result_rail` | 顶栏「导出」弹窗及视频生成后情境操作条 | guided, assisted, manual, auto |
| `A17` | 20 | 开放模型库、热插拔引擎与权重下载 | `system_bg` | `pro_inspector` | 「设置中心 → 模型与能力组合」（普通创作默认自动推荐） | auto, manual |
| `A18` | 16 | 任务队列、优先级与夜间无人值守排产 | `system_bg` | `background_auto` | 顶栏「任务中心」、底部浮动执行条与「设置 → 本地算力」 | auto, guided, assisted, manual |
| `A19` | 16 | 30 岗位 AI 专家团队与三家订阅账号轮切 | `system_bg` | `pro_inspector` | 顶栏「账号切换」与「设置中心 → AI 大脑与账号」 | auto, assisted, guided |
| `A20` | 34 | 全自动可视化工作流编排与人工检查点 | `project` | `standalone_studio` | 「全自动生产」模式（流水线全景 / 可视化编排 / 批量变体 / 质检） | auto |
| `A21` | 22 | 商业级设计体系、新手样板与交互引导 | `project` | `home_showcase` | 首页能力全景、模式选型器、可编辑样板工程与全局 AI 助手 | guided, assisted, manual, auto |
| `A22` | 22 | 多台 GPU 算力集群调度与局域网监控 | `system_bg` | `background_auto` | 后台自动调度；「设置 → 本地算力电脑」及「副屏大屏」可视化查看 | auto, manual |
| `A23` | 9 | Google 云端短剧与 Colab GPU 福利算力桥接 | `system_bg` | `pro_inspector` | 「设置中心 → AI 大脑与账号」及 AI 辅助导演监视器按钮 | assisted, auto |
| `A24` | 15 | 音画质检、一致性复核与打包可靠性保障 | `export` | `background_auto` | 后台自动拦截黑帧/静音/超差；「全自动生产 → 质检与数据回流」人工签核 | auto, manual |
| `A25` | 18 | 原生 OpenReel + Shotcut MLT 专业渲染与 OTIO 交换 | `timeline` | `background_auto` | 多轨剪辑与导出弹窗透明调用，支持无损导出 .otio / .mlt | manual, auto, guided, assisted |
| `A26` | 18 | 原件保护、局域网权限隔离、DPAPI 加密与备份恢复 | `system_bg` | `background_auto` | 后台默认守护；顶栏「局域网多端访问」与「设置 → 备份与系统维护」 | guided, assisted, manual, auto |
| `A27` | 16 | 后台缓存、断点续传、显存管理与事件推送 | `system_bg` | `background_auto` | 全站后台静默运行，异常时以人话提示并支持一键恢复 | guided, assisted, manual, auto |
| `A28` | 14 | 锁镜保护、自动选优、风格圣经与 9:16 智能构图 | `shot` | `contextual_bar` | 各模式单镜锁头、多 Take 选优及导出智能构图 | assisted, auto, manual, guided |
| `A29` | 14 | 多分辨率适配、无障碍快捷键与零卡顿渲染体验 | `project` | `background_auto` | 全站自适应（1366~4K/iPad/手机）与顶栏快捷键帮助 | guided, assisted, manual, auto |
| `A30` | 14 | 长片章节分段渲染、定向返工与成片终审放行 | `project` | `pro_inspector` | 「全自动生产 → 质检与数据回流」章节合流与终审面板 | auto |
| `X00` | 5 | 三铁律防自研与商业合规总控 | `system_bg` | `background_auto` | 系统构建与运行时自动门禁保障 | auto |
| `X01` | 8 | 多显卡硬件资格认证与算力池管理 | `system_bg` | `background_auto` | 后台自动按显存分流；「设置 → 本地算力电脑」可视化查看 | auto |
| `X02` | 9 | 外接多厂商 AI 编剧大脑与离线交接包 | `system_bg` | `pro_inspector` | 顶栏「账号切换」与「设置 → AI 大脑与账号」 | guided, assisted, auto |
| `X03` | 8 | 全球热点趋势雷达与高潜选题提炼 | `campaign` | `commercial_hub` | 「素材与出海 → 热点雷达」一键拉取并直接立项或拆解 | auto, guided, assisted |
| `X04` | 9 | 参考片/爆款双片逐镜拆解与镜头节拍分析 | `campaign` | `commercial_hub` | 「素材与出海 → 逐镜拆解」或从视频情境操作条一键送入 | auto, assisted, manual |
| `X05` | 7 | 跨文化原创本土化改编与原创度安全复核 | `campaign` | `commercial_hub` | 「素材与出海 → 跨市场量产」（自动承接拆解结果） | auto, guided |
| `X06` | 9 | 结构化批量变体生产、算力复用与播放数据回流学习 | `campaign` | `commercial_hub` | 「跨市场量产」「全自动批量变体」与「全网浏览量监察」一键闭环 | auto |
| `X07` | 7 | 全站统一能力认知、主动呈现与四模式连续体验 | `project` | `home_showcase` | 首页全景、情境任务条、结果延伸栏与全局 AI 引导助手 | guided, assisted, manual, auto |
| `X08` | 6 | 正式安装包发行与实机多卡生产验证 | `system_bg` | `background_auto` | 无黑框桌面安装版、开机自启与工作室副屏大屏 | auto |
