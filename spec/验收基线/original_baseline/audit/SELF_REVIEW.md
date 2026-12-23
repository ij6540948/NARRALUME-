# 自审记录：施工规范本身已闭环，平台尚未施工

自审日期：2026-12-17。
- 原Excel直接读取，422项ID、名称、优先级、验收标准和参考候选逐项比对，零删除或改写。新增94项，合计516项：369 P0、132 P1、15 P2；504必选、12条件。每项恰好一个工包，有实现策略、源码组、代码落点、具体测试ID及验收要求。
- 共37必选工包及1个可选设备处置工包。全DAG验证无环、无孤儿feature、无未知源码ID、无必选对可选实现的依赖。首次校验发现 P18 未被终端依赖，已修复并使P28依赖P18；同时避免P19角色检查与P26 VLM的隐式倒置，将P26提前、P19/P18依赖P26。重新检查终端闭包 PASS。
- 最终门禁最初存在P36自证完成逻辑问题：改用 verify-release --preflight，再记录P36并正式验收；条件设备O01明确关闭，不能无记录跳过；最终release_manifest须含14类实际非空交付文件及哈希。
- 源组61个，所有git采集入口是仓库根而不是blob/docs路径；修正FFmpeg与ACE-Step主地址；保留真实源码/官方文档与精确调用线索，非已固定SHA。新增OTIO、Konva、Three、MMAudio、原生Wan VACE/Animate/Camera、SAM3.1、AI Toolkit、VFI、Real-ESRGAN等来源。模型矩阵18组；49个自有API合同均有唯一工包。
- 工程控制器6个合成自测全部通过：静态覆盖、初始发布拒绝、blocked后继续独立包、reopen下游失效、拒绝无证据/必选N/A/越界路径/floating lock、过期证据拒绝、源码plan输出。详见日志。测试是规范控制器的合成验证，不是影视平台的功能、GPU、Windows、电源/网络实测。
- 首次发布验收预期BLOCKED（未施工，非规划缺漏）；机器真实可访问后由施工AI按 P00–P36 实作。未固定真实Git commit、未克隆全仓库、未在用户机器测量。公开源码/官方接口及模型文档调研，不宣称存量项目或模型已通过所有516项。初锁脚本和工序将这些不确定性变为不可越过的实际验收门。
- 依据：本包 spec/SOURCE_REGISTER.md、sources.json、model_matrix.json；原始 baseline Excel 原样保留。包内容hash见 MANIFEST.sha256。 
