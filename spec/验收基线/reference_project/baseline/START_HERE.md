# 直接交给施工 AI 的唯一入口

将本ZIP完整解压，让具备终端和目标机器操作权限的施工AI读取 AGENTS.md。唯一启动指令也已嵌入 AGENTS.md：
> 阅读 AGENTS.md，执行 tools/planctl.py validate 与 next，从 P00 开始按照全部工包和功能清单连续施工，不向我询问技术选型，自动修复并重验，所有必选功能及整体验收闭环后再交付。

## 文件组成
- AGENTS.md：施工执行合同、决策默认值、自动续跑与禁止事项。
- spec/features.json / features.csv：原422项完整保留、补足94项；单一工包、来源、代码落点、测试ID、验收标准。
- spec/sources.json：61个来源组；公开入口、架构/复用优先/候选/条件角色、限制、版本锁规则；配套库分别锁。
- spec/work_packages.json / WORK_PACKAGES.md：37个必选工包(P00–P36)＋1个可选设备工包(O01)，有向无环依赖。
- spec/ARCHITECTURE.md / contracts.json：拟定协议、数据库、媒体与UI架构、接口及状态机，须施工AI实现。
- spec/ENGINE_RUNBOOK.md / model_matrix.json：引擎API、模型与量化门、工作流编译、Windows部署。
- spec/CONDITIONAL_FEATURES.md：12个条件项的启用/禁用、替代路径及验收。
- spec/QUALITY_RELEASE.md：质量评测集、故障场景、证据、发布要求、自审返工门。
- tools/planctl.py：静态闭环检查、取下一工包、保存实际证据、阻塞/返工、最终闭环检查。非安装器，不自动代替AI写平台。
- tools/source_lock.py：公共Git仓库解析/下载固定源码，不执行第三方安装；不填假SHA。
- tools/test_planctl.py：6个合成施工控制器自测，不是平台测试。
- tools/inventory.ps1：Windows只读硬件盘点。
- baseline/：原Excel完整保留。
- audit/：本施工合同自审记录及校验清单，不等于平台实机验收。

常用命令：
    python tools/planctl.py validate
    python tools/planctl.py next
    python tools/planctl.py show P13
    python tools/planctl.py status
    python tools/planctl.py verify-release --preflight
    python tools/planctl.py verify-release

Python 3.10+ 标准库即可运行任务控制器。项目实际Python/Node/CUDA版本由P00/P01兼容性门分别锁定。
当前是施工合同交付，不是已经编译好的平台；未取得用户六台Windows的操作权限，故没有真实安装、固定源SHA、推理速度或质量冠军结论。施工AI按门自行取得实机证据，不需用户参与技术选型。
