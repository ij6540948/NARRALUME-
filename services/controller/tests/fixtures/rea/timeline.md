---
videomd: 1
part: timeline
shots: 10
tokens: 639
---

# 时间线

每行一个镜头：`#编号 起-止(秒) | 键 值 | …`。键后带 `~` 的是工具推断，不带的是画面里看得到或直接测得的。
`story` 在叙事里的作用和讲的点 · `seen` 画面里看到的 · `act` 表演（情绪、强度、表情）· `camera` 运镜 · `overlay` 叠加层 · `made~` 制作方式（推断）· `material~` 素材来源（推断）· `remake` 复刻路线 · `flag` 需要复核
某一镜的全部细节在 `video/shots/编号.md`（如 `video/shots/07.md`）。

```videomd-timeline
#01 0.0-1.4 | camera 平滑运镜 | overlay 静态贴纸 | made~ 代码/模板渲染 53% · 次选 3D 渲染 15% | material~ 混合（含真实素材）：录屏素材 | remake 代码渲染 · 段1 | flag 低置信
#02 1.4-2.8 | camera 固定（主体在动） | overlay 文字、标题、静态贴纸 | made~ AI 生成视频 57% · 次选 数字人口播 24% | material~ AI 生成 | remake AI 生成 · G1 | flag 低置信,待确认
#03 2.8-3.9 | camera 固定（主体在动） | overlay 文字、标题 | made~ AI 生成视频 57% · 次选 数字人口播 23% | material~ AI 生成 | remake AI 生成 · G1 | flag 低置信,待确认
#04 3.9-5.8 | camera 平滑运镜 | made~ 代码/模板渲染 40% · 次选 3D 渲染 33% | material~ 混合（含真实素材）：录屏素材 | remake 代码渲染 · 段2 | flag 低置信
#05 5.8-7.5 | camera 固定 | overlay 文字、标题 | made~ AI 生成视频 62% · 次选 数字人口播 25% | material~ AI 生成 | remake AI 生成 · G1 | flag 待确认
#06 7.5-10.5 | camera 平滑运镜 | made~ 代码/模板渲染 57% · 次选 3D 渲染 17% | material~ 混合（含真实素材）：录屏素材 | remake 代码渲染 · 段3 | flag 低置信
#07 10.5-11.5 | camera 固定（主体在动） | overlay 文字、标题 | made~ AI 生成视频 55% · 次选 数字人口播 23% | material~ AI 生成 | remake AI 生成 · G2 | flag 低置信,待确认
#08 11.5-13.5 | camera 平滑运镜 | made~ 代码/模板渲染 53% · 次选 3D 渲染 18% | material~ 混合（含真实素材）：录屏素材 | remake 代码渲染 · 段4 | flag 低置信
#09 13.5-16.1 | camera 平滑运镜 | overlay 字幕、标题 | made~ AI 生成视频 70% · 次选 数字人口播 10% | material~ AI 生成 | remake AI 生成 · G2 | flag 待确认
#10 16.1-19.0 | camera 平滑运镜 | made~ 代码/模板渲染 47% · 次选 3D 渲染 29% | material~ 混合（含真实素材）：界面截图 | remake 代码渲染 · 段5 | flag 低置信
```
