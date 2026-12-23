# 上游查证记录（2026-12-19）
区分：网页文档定位 ≠ 实际检出源码 ≠ 运行 ≠ 工程接入。原登记表保留，所有源码锁定与工程实测待施工。不得根据项目自述宣称能够在Windows 16GB执行。

|对象|实际核查及源码入口|限制/下一步|
|---|---|---|
|Hypit|https://github.com/hypit-ai/hypit/blob/main/docs/quickstart.md ；https://github.com/hypit-ai/hypit/tree/main/docs ；文档定位 .svml/.svs/.svrun 与运行、输出操作|本环境 git ls-remote TLS证书链验证失败；未克隆、未执行。施工先锁SHA，跑有权样例，从实际接口提取复用功能，不接付费服务；若不满足Windows/本地运行须记录真实阻塞或验证备选。|
|PySceneDetect|https://github.com/Breakthrough/PySceneDetect/blob/main/scenedetect/detectors/adaptive_detector.py ；https://www.scenedetect.com/docs/|查看实际源码入口；未执行上游包。FFmpeg参考测试不计入专业镜头检测验收。|
|faster-whisper|https://github.com/SYSTRAN/faster-whisper/blob/master/faster_whisper/transcribe.py|确认转写代码入口；未安装模型、未评估WER。|
|OpenTimelineIO|https://opentimelineio.readthedocs.io/|确认时间线交换层定位，不等同编辑渲染引擎；需验证轨道、源PTS与效果往返。|
|YouTube|https://developers.google.com/youtube/data/revision_history|热门榜与Shorts指标已变化；账号权限未测。|
|TikTok|https://developers.tiktok.com/docs/en/research-api-faq/ ；https://ads.tiktok.com/resources/help/article/how-to-use-the-top-ads-dashboard?lang=en-0|商业用户无Research Tools资格；Top Ads不是有机全量榜。|
|抖音|https://open.douyin.com/platform/resource/docs/openapi/video-management/douyin/search-video/video-data/|授权和权限约束；不承诺全网自动采集。|

其余上游沿用原source_register与baseline_snapshot/sources，需现场逐项锁版、真实运行与验收，不能声称此次全量重新检出并实测。表中URL是查证定位，不代表可匿名使用或SDK已集成。没有稳定的订阅自动化入口时以经用户授权的手工交接或等待处理，不购买额外API。
