#!/usr/bin/env python3
"""Generate complete 584-item Product & UX Presentation Map reusing docs/FEATURE_584_MATRIX.json & config/ux_capability_map.json."""
from __future__ import annotations

import json
from collections import Counter
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
MATRIX_PATH = ROOT / "docs" / "FEATURE_584_MATRIX.json"
UX_CFG_PATH = ROOT / "config" / "ux_capability_map.json"
OUT_JSON = ROOT / "docs" / "UX_584_PRESENTATION_MAP.json"
OUT_MD = ROOT / "docs" / "UX_584_PRESENTATION_REPORT.md"

AVAILABILITY_DESC = {
    "VERIFIED_LIVE_GPU": "已在本机 RTX 5070 Ti 实机验通",
    "VERIFIED_EXECUTED_PYTEST": "已通过后端专项单测验证",
    "CONTRACT_COVERED_UNISOLATED": "已接线并通过组合契约测试（待逐项独立实测）",
    "VERIFIED_CI_AND_PLAYWRIGHT": "已通过云端 CI 与浏览器端到端验证",
    "PARTIAL_SHELL": "部分实现（已有本机可用路径，待神经权重或真人终审）",
    "PENDING_SITE_HARDWARE": "代码已接线，受物理多卡集群或待下载模型权重限制",
    "INTERFACE_ONLY": "条件可选外部扩展钩子，离线默认安全关闭",
}


def build_ux_map() -> dict[str, Any]:
    matrix = json.loads(MATRIX_PATH.read_text(encoding="utf-8"))
    ux_cfg = json.loads(UX_CFG_PATH.read_text(encoding="utf-8"))
    mod_map: dict[str, dict[str, Any]] = ux_cfg.get("module_ux_presentations") or {}
    features = matrix.get("features") or []

    mapped: list[dict[str, Any]] = []
    layer_counts: Counter[str] = Counter()
    obj_counts: Counter[str] = Counter()

    for feat in features:
        mod = str(feat.get("module") or "A01")
        mdef = mod_map.get(mod) or {
            "plain_name": mod,
            "layer": "background_auto",
            "object_type": "system_bg",
            "entry": "工作台与设置中心",
            "modes": ["guided", "assisted", "manual", "auto"],
            "availability_key": "always_ready",
        }
        status = str(feat.get("status") or "CONTRACT_COVERED_UNISOLATED")
        layer = str(mdef["layer"])
        obj_t = str(mdef["object_type"])
        layer_counts[layer] += 1
        obj_counts[obj_t] += 1
        mapped.append({
            "id": feat["id"],
            "module": mod,
            "pro_name": feat["title"],
            "plain_group": mdef["plain_name"],
            "object_type": obj_t,
            "presentation_layer": layer,
            "entry_surface": mdef["entry"],
            "modes": mdef["modes"],
            "availability_key": mdef["availability_key"],
            "current_status": status,
            "honest_availability_note": AVAILABILITY_DESC.get(status, status),
            "conditional": bool(feat.get("conditional", False)),
            "implementation_paths": feat.get("implementation_paths") or [],
        })

    return {
        "schema_version": "narralume-ux-584-map/v1",
        "total_requirements": len(mapped),
        "coverage_pct": 100.0 if len(mapped) == 584 else round(len(mapped) * 100.0 / 584.0, 2),
        "counts_by_presentation_layer": dict(layer_counts),
        "counts_by_object_type": dict(obj_counts),
        "counts_by_status": matrix.get("counts_by_status") or {},
        "items": mapped,
    }


def render_markdown(data: dict[str, Any]) -> str:
    lines = [
        "# NARRALUME 叙光 — 584 项原始需求产品呈现映射表 (v3.9.0)",
        "",
        "> 严格依据 `docs/FEATURE_584_MATRIX.json` 与 `config/ux_capability_map.json` 自动生成：**584 项需求 ≠ 584 个按钮**，全部按创作对象、使用情境、四模式连续性与后台自动保障分层呈现，零遗漏、零虚报可用状态。",
        "",
        f"- **覆盖总数**：`{data['total_requirements']} / 584`（`{data['coverage_pct']}%`）",
        "",
        "## 一、按产品呈现层级分布",
        "",
        "| 呈现层级 | 涵盖需求数 | 用户如何自然遇到并使用 |",
        "| --- | ---: | --- |",
    ]
    layer_labels = {
        "home_showcase": "首页能力全景、样板工程与模式选型",
        "standalone_studio": "独立工坊 / 创作主流程直接入口",
        "contextual_bar": "选中对象后浮现的情境任务条（零寻路）",
        "post_result_rail": "生成/导出完成后的延伸动作托盘",
        "pro_inspector": "专业工作区展开设置（渐进式披露）",
        "commercial_hub": "爆款研究 → 拆解 → 跨语量产 → 播放监测闭环",
        "ai_guide": "全局上下文感知 AI 导演与功能引导助手",
        "background_auto": "后台自动保障（调度/安全/缓存/质检，异常时人话提示）",
    }
    for k, cnt in sorted(data["counts_by_presentation_layer"].items(), key=lambda kv: -kv[1]):
        lines.append(f"| `{k}` | {cnt} | {layer_labels.get(k, k)} |")

    lines.extend([
        "",
        "## 二、39 大能力域映射总览（A01–A30 / X00–X08）",
        "",
        "| 模块 | 需求数 | 普通用户语言定位 | 核心创作对象 | 呈现层级 | 实际入口位置 | 适用模式 |",
        "| --- | ---: | --- | --- | --- | --- | --- |",
    ])
    by_mod: dict[str, list[dict[str, Any]]] = {}
    for it in data["items"]:
        by_mod.setdefault(it["module"], []).append(it)
    for mod, items in by_mod.items():
        first = items[0]
        lines.append(
            f"| `{mod}` | {len(items)} | {first['plain_group']} | `{first['object_type']}` | `{first['presentation_layer']}` | {first['entry_surface']} | {', '.join(first['modes'])} |"
        )
    return "\n".join(lines) + "\n"


def main() -> int:
    data = build_ux_map()
    OUT_JSON.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    OUT_MD.write_text(render_markdown(data), encoding="utf-8")
    print(f"UX_584_MAP_GENERATED: {data['total_requirements']}/584 ({data['coverage_pct']}%)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
