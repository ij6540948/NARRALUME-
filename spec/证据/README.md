复审证据，仅供查证，不是安装脚本、生产素材、施工步骤或新增门禁。
参考工程复现测试.py 使用临时文件数据库，仅对原参考工程复现；参数为已解压V4.0/reference_project；模拟timeout以mock记录外部调用，不代表GPU实测。
MLT合成测试工程.mlt与red.mp4/blue.mp4/music.wav是本环境生成的合成色块/音调夹具，MLT合成测试片.mp4为真实melt渲染产物，不是AI生成视频/真实电影/商业剪辑验收。原运行使用绝对素材临时路径，附带XML使用相对路径方便复核。原测试测50帧，.2/.6/1.2秒红蓝红，440/880Hz均实际出现。可选复现：在本目录使用合格MLT同版本执行 melt MLT合成测试工程.mlt -consumer avformat:out.mp4 vcodec=libx264 acodec=aac real_time=-1 threads=2；不要求现场重复该基础测试，Windows与真实专业项目仍按原验收。
