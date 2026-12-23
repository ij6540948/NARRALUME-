"""Intent-grounded structured executable proposal generator for offline AI Director fallback."""
from __future__ import annotations

import re
from typing import Any

from adapters.playbook_loader import CAMERA_PRESET_ZH


def build_intent_proposals(state: dict[str, Any]) -> tuple[str, list[dict[str, Any]]]:
    """Synthesize concrete, executable director operations matching the user's exact intent & context."""
    prompt = (state.get("user_prompt") or "").strip()
    title = state.get("project_title") or "当前项目"
    intent = state.get("intent") or "add_shots"
    shots = state.get("existing_shots") or []
    bible = state.get("character_bible") or []
    char_names = [str(c.get("name", "主角")) for c in bible] or ["主角"]
    ref_ids = [str(a["id"]) for a in (state.get("referenced_assets") or []) if a.get("id")]
    target_id = state.get("target_shot_id")
    target_shot = next((s for s in shots if str(s.get("id")) == target_id), shots[-1] if shots else None)

    if intent == "update_shot" and target_shot:
        sid = str(target_shot["id"])
        stitle = str(target_shot.get("title", "选中镜头"))
        base_p = str(target_shot.get("prompt", ""))
        return (
            f"已定位目标镜头「{stitle}」，提供两组局部修改方案（已保护所有锁定镜头不被波及）：",
            [
                {
                    "option_id": "opt-a",
                    "title": f"方案一 · 精准局改「{stitle}」并保留原构图",
                    "camera_plan": "保留原景别，仅更新画面元素与表演细节",
                    "description": f"保留「{stitle}」原有运镜与人物锁，精准融入导演指示：{prompt}",
                    "duration_frames": int(target_shot.get("duration_frames") or 144),
                    "continuity_locks": char_names,
                    "source": "director_playbook",
                    "operations": [
                        {"op": "update_shot", "shot_id": sid, "prompt": f"{base_p}；导演局部修订：{prompt}", "ref_asset_ids": ref_ids},
                        {"op": "queue_generation", "shot_id": sid, "capability": "video.retake"},
                    ],
                },
                {
                    "option_id": "opt-b",
                    "title": f"方案二 · 强化运镜并重拍「{stitle}」",
                    "camera_plan": "缓慢推镜至中近景，增强情绪张力",
                    "description": f"将「{stitle}」升级为缓慢推镜情绪画面，落实：{prompt}",
                    "duration_frames": int(target_shot.get("duration_frames") or 144),
                    "continuity_locks": char_names,
                    "source": "director_playbook",
                    "operations": [
                        {"op": "update_shot", "shot_id": sid, "camera": {"shot_size": "closeup", "movement": "push_in"}, "prompt": f"中近景缓慢推镜，{prompt}（承接原场景：{base_p[:40]}）", "ref_asset_ids": ref_ids},
                        {"op": "queue_generation", "shot_id": sid, "capability": "video.retake"},
                    ],
                },
            ],
        )

    if intent == "extend_shot" and target_shot:
        sid = str(target_shot["id"])
        stitle = str(target_shot.get("title", "上一镜头"))
        return (
            f"已准备基于「{stitle}」的末帧无缝续写方案（SceneBuilder Extend 模式），保证光影与人物动作连续：",
            [
                {
                    "option_id": "opt-a",
                    "title": f"方案一 · 无缝续写「{stitle}」（+5 秒动作延续）",
                    "camera_plan": "承接末帧平滑跟拍延展",
                    "description": f"从「{stitle}」末帧无缝接续：{prompt}",
                    "duration_frames": 120,
                    "continuity_locks": char_names,
                    "source": "director_playbook",
                    "operations": [{"op": "queue_generation", "shot_id": sid, "capability": "video.extend", "prompt": prompt}],
                },
                {
                    "option_id": "opt-b",
                    "title": "方案二 · 接续新增反打/揭示新镜头",
                    "camera_plan": "过肩反打切入新空间揭示",
                    "description": f"保留「{stitle}」不动，在其后追加一镜呼应：{prompt}",
                    "duration_frames": 144,
                    "continuity_locks": char_names,
                    "source": "director_playbook",
                    "operations": [{"op": "append_shot", "title": f"续接 · {prompt[:14]}", "duration_frames": 144, "camera": {"shot_size": "over_shoulder", "movement": "push_in"}, "prompt": f"承接上一镜头光影与人物，{prompt}", "ref_asset_ids": ref_ids}],
                },
            ],
        )

    if intent == "style_color":
        warm = any(k in prompt for k in ("暖", "黄昏", "复古", "日落"))
        return (
            f"已为《{title}》生成两组全片调色方案，均同步作用于时间线实时预览与最终母版渲染：",
            [
                {"option_id": "opt-a", "title": "方案一 · 电影层次氛围调色", "camera_plan": "全片时间线非破坏性色彩校准", "description": f"按「{prompt[:36]}」微调曝光、对比与饱和度，保留高光细节。", "duration_frames": 0, "continuity_locks": char_names, "source": "director_playbook", "operations": [{"op": "update_color", "color_config": {"exposure": 0.08, "contrast": 0.14, "saturation": 0.12 if warm else -0.08}}]},
                {"option_id": "opt-b", "title": "方案二 · 高反差戏剧影调", "camera_plan": "压暗暗部、拉高画面戏剧反差", "description": f"强化冲突戏剧光比以配合「{prompt[:36]}」。", "duration_frames": 0, "continuity_locks": char_names, "source": "director_playbook", "operations": [{"op": "update_color", "color_config": {"exposure": -0.05, "contrast": 0.22, "saturation": 0.04}}]},
            ],
        )

    if intent == "character_lock":
        name_m = re.search(r"角色[「「\"']?([\u4e00-\u9fa5A-Za-z0-9]{1,8})", prompt)
        cname = name_m.group(1) if name_m else f"新角色{len(bible) + 1}"
        return (
            f"已解析角色一致性设定，准备将「{cname}」写入故事圣经并锁定跨镜头外观：",
            [{"option_id": "opt-a", "title": f"方案一 · 将「{cname}」写入故事圣经并锁定外观", "camera_plan": "跨镜头角色/服装/音色资产锁定", "description": f"建档角色「{cname}」：{prompt}", "duration_frames": 0, "continuity_locks": [*char_names, cname], "source": "director_playbook", "operations": [{"op": "add_character", "name": cname, "role": "核心角色", "appearance": prompt[:80], "costume": prompt[:80], "ref_asset_ids": ref_ids}]}],
        )

    return (
        f"已结合《{title}》故事圣经与当前 {len(shots)} 个分镜，为您拟定两组可直接执行的新镜头方案：",
        [
            {"option_id": "opt-a", "title": f"方案一 · 中景叙事推进（{prompt[:12]}）", "camera_plan": f"{CAMERA_PRESET_ZH['medium']} · {CAMERA_PRESET_ZH['tracking']}", "description": f"中景平滑跟拍{char_names[0]}完成「{prompt}」，保留全片光影质感与服装一致性。", "duration_frames": 144, "continuity_locks": char_names, "source": "director_playbook", "operations": [{"op": "append_shot", "title": f"镜 {len(shots)+1:02d} · {prompt[:14]}", "duration_frames": 144, "camera": {"shot_size": "medium", "movement": "tracking"}, "prompt": f"中景跟拍，{char_names[0]}，{prompt}", "ref_asset_ids": ref_ids}]},
            {"option_id": "opt-b", "title": f"方案二 · 情绪特写推镜（{prompt[:12]}）", "camera_plan": f"{CAMERA_PRESET_ZH['closeup']} · {CAMERA_PRESET_ZH['push_in']}", "description": f"特写缓慢推进捕捉{char_names[0]}神态与细节，突出「{prompt}」的情绪张力。", "duration_frames": 120, "continuity_locks": char_names, "source": "director_playbook", "operations": [{"op": "append_shot", "title": f"镜 {len(shots)+1:02d} · 特写·{prompt[:12]}", "duration_frames": 120, "camera": {"shot_size": "closeup", "movement": "push_in"}, "prompt": f"情绪特写缓慢推镜，{char_names[0]}，{prompt}", "ref_asset_ids": ref_ids}]},
        ],
    )
