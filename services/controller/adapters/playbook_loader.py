"""Vendored `vendor/screenwriting-skills` SKILL.md playbook loader & FilmPlan duration balancer."""
from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any

MARKET_SKILL_MAP: dict[str, list[str]] = {
    "CN": ["sw-chinese-series-practice", "sw-series-structure", "sw-scene-craft", "sw-dialogue"],
    "US": ["sw-american-case-studies", "sw-story-structure", "sw-scene-craft", "sw-format-adaptation"],
    "EU": ["sw-korean-french-screenwriting", "sw-story-structure", "sw-dialogue"],
    "JP": ["sw-japanese-screenwriting", "ozu-screenplay-style", "sw-scene-craft"],
    "KR": ["sw-korean-french-screenwriting", "sw-character-conflict", "sw-series-structure"],
}

TASK_SKILL_MAP: dict[str, list[str]] = {
    "ideate": ["sw-premise-theme", "sw-genre-anatomy", "sw-series-engine-bible"],
    "script": ["sw-story-structure", "sw-character-bio", "sw-character-conflict", "sw-dialogue", "sw-scene-craft"],
    "storyboard": ["sw-scene-craft", "sw-dialogue", "sw-series-structure"],
    "director": ["sw-scene-craft", "sw-character-conflict", "sw-dialogue", "sw-workflow"],
    "adapt": ["sw-format-adaptation", "sw-genre-anatomy", "sw-dialogue"],
}

CAMERA_PRESET_ZH: dict[str, str] = {
    "wide": "广角建立",
    "medium": "中景叙事",
    "closeup": "情绪特写",
    "over_shoulder": "过肩反打",
    "tracking": "稳定跟拍",
    "push_in": "缓慢推镜",
    "orbit": "环绕运镜",
    "overhead": "俯拍走位",
    "static": "固定构图",
}


def repo_root() -> Path:
    import sys

    cands: list[Path] = []
    if os.getenv("NARRALUME_APP_ROOT"):
        cands.append(Path(os.environ["NARRALUME_APP_ROOT"]))
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        cands.extend([Path(meipass), Path(meipass).parent])
    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).resolve().parent
        cands.extend([exe_dir, exe_dir / "_internal"])
    here = Path(__file__).resolve()
    cands.extend([here, *here.parents, Path.cwd()])
    for p in cands:
        if (p / "vendor" / "screenwriting-skills").is_dir():
            return p
    return cands[0] if cands else Path.cwd()


def list_screenwriting_skills() -> list[dict[str, str]]:
    """Discover all playbooks from locked upstream `vendor/screenwriting-skills`."""
    root = repo_root() / "vendor" / "screenwriting-skills"
    if not root.is_dir():
        return []
    return [{"name": md.parent.name, "path": md.relative_to(root).as_posix()} for md in sorted(root.rglob("SKILL.md"))]


def load_playbook_excerpts(task: str = "director", market: str = "CN", max_skills: int = 3, max_chars_each: int = 900) -> list[dict[str, str]]:
    """Read real craft rules from matching vendored `SKILL.md` files to inject into prompts."""
    root = repo_root() / "vendor" / "screenwriting-skills"
    if not root.is_dir():
        return []
    wanted = list(dict.fromkeys([*TASK_SKILL_MAP.get(task, ["sw-scene-craft"]), *MARKET_SKILL_MAP.get(market.upper(), [])]))
    by_name = {md.parent.name: md for md in sorted(root.rglob("SKILL.md"))}
    excerpts: list[dict[str, str]] = []
    for name in wanted:
        p = by_name.get(name)
        if not p:
            continue
        raw = p.read_text(encoding="utf-8", errors="ignore")
        desc_m = re.search(r"description:\s*(.+)", raw)
        body = re.sub(r"^---.*?---\s*", "", raw, count=1, flags=re.DOTALL).strip()
        snippet = (f"{desc_m.group(1).strip()}\n" if desc_m else "") + body[:max_chars_each]
        excerpts.append({"name": name, "path": p.relative_to(root).as_posix(), "excerpt": snippet.strip()})
        if len(excerpts) >= max_skills:
            break
    return excerpts


def clean_subject(prompt: str, fallback: str) -> str:
    clean = re.sub(r"\s+", " ", (prompt or "").strip())
    return clean if clean else fallback


import math
import re as _re


def normalize_dialogues(raw: Any) -> list[dict[str, Any]]:
    """Normalize script/shot dialogue payloads (dicts or '角色：台词' strings) into a lossless structured list."""
    out: list[dict[str, Any]] = []
    for d in raw if isinstance(raw, list) else ([raw] if raw else []):
        if isinstance(d, dict):
            line, spk = str(d.get("line") or d.get("text") or "").strip(), str(d.get("speaker") or "").strip()
        else:
            txt = str(d or "").strip()
            m = _re.match(r"^([^：:]{1,12})[：:](.+)$", txt)
            spk, line = (m.group(1).strip(), m.group(2).strip()) if m else ("", txt)
        if line:
            est = float((d.get("est_seconds") if isinstance(d, dict) else 0) or max(1.8, round(len(line) / 4.5, 2)))
            out.append({"speaker": spk, "line": line, "emotion": str(d.get("emotion") or "") if isinstance(d, dict) else "", "est_seconds": est})
    return out


def dialogue_text_of(dlgs: list[dict[str, Any]]) -> str:
    return " / ".join(f"{d.get('speaker')}：{d.get('line')}".strip("：") for d in dlgs if d.get("line"))


def chunk_evenly(items: list[Any], parts: int) -> list[list[Any]]:
    """Split items into `parts` contiguous chunks WITHOUT dropping any element."""
    parts = max(1, int(parts))
    base, extra = divmod(len(items), parts)
    out, start = [], 0
    for i in range(parts):
        size = base + (1 if i < extra else 0)
        out.append(list(items[start : start + size]))
        start += size
    return out


def resolve_gpu_shot_pacing(video_workers: list[Any] | None = None, genre: str = "short_drama") -> dict[str, Any]:
    """Compute GPU-VRAM-aware and genre-aware single-shot pacing budget from config/studio_settings.json."""
    from adapters.studio_config import load_studio_settings

    cfg = load_studio_settings().get("gpu_shot_pacing_profiles") or {}
    tiers = list(cfg.get("vram_tiers") or []) or [
        {"min_vram_gb": 24, "tier_id": "vram_24gb_plus", "label": "24GB+ 高显存视频卡", "max_single_pass_seconds": 8.0, "max_single_pass_frames": 129, "ideal_shot_seconds": 5.0},
        {"min_vram_gb": 15, "tier_id": "vram_16gb", "label": "16GB 主力视频卡", "max_single_pass_seconds": 5.0, "max_single_pass_frames": 81, "ideal_shot_seconds": 4.0},
        {"min_vram_gb": 0, "tier_id": "vram_safe_default", "label": "安全默认（按 16GB 预算）", "max_single_pass_seconds": 5.0, "max_single_pass_frames": 81, "ideal_shot_seconds": 4.0},
    ]
    genre_map = cfg.get("genre_target_seconds") or {"short_drama": 3.5, "brand_film": 3.2, "cinema_short": 4.5, "documentary": 5.0}
    best_vram_gb = 0.0
    gpu_name = ""
    for w in video_workers or []:
        vb = getattr(w, "vram_bytes", None) if not isinstance(w, dict) else w.get("vram_bytes")
        gn = getattr(w, "gpu_name", None) if not isinstance(w, dict) else w.get("gpu_name")
        gb = round(float(vb or 0) / float(1024**3), 1) if vb else 0.0
        if gb > best_vram_gb:
            best_vram_gb = gb
            gpu_name = str(gn or "")
    matched = next((t for t in tiers if best_vram_gb >= float(t.get("min_vram_gb", 0))), tiers[-1])
    max_sec = float(matched.get("max_single_pass_seconds", 5.0))
    max_frames = int(matched.get("max_single_pass_frames", 81))
    ideal_sec = float(matched.get("ideal_shot_seconds", 4.0))
    genre_sec = float(genre_map.get(genre, ideal_sec))
    preferred_sec = round(max(2.5, min(genre_sec, max_sec)), 2)
    gpu_desc = f"{gpu_name} ({best_vram_gb:.0f}GB)" if (gpu_name and best_vram_gb > 0) else str(matched.get("label", "16GB 安全默认"))
    return {
        "tier_id": str(matched.get("tier_id", "vram_16gb")),
        "gpu_name": gpu_name or "默认显卡策略",
        "vram_gb": best_vram_gb,
        "gpu_online": bool(video_workers),
        "max_single_pass_seconds": max_sec,
        "max_single_pass_frames": max_frames,
        "preferred_shot_seconds": preferred_sec,
        "genre": genre,
        "summary": f"已结合 {gpu_desc} 单次直出上限（≤{max_sec:.1f}秒/镜）与题材节奏（目标 ~{preferred_sec:.1f}秒/镜）自动拆镜",
    }


def balance_shot_frames(
    shots: list[dict[str, Any]],
    target_seconds: int,
    fps: int = 24,
    *,
    max_shot_seconds: float | None = None,
    preferred_shot_seconds: float | None = None,
) -> list[dict[str, Any]]:
    """Enforce A28-09 duration constraint AND GPU VRAM single-shot ceiling without blind long-take stretching."""
    if not shots:
        return shots
    target_frames = max(48, int(round(max(6, target_seconds) * fps)))
    working = list(shots)
    max_frames = int(round(max(2.5, float(max_shot_seconds)) * fps)) if max_shot_seconds else None

    # Auto-subdivide overly long shots into cinematic coverage beats when total duration > shots * max_shot_seconds
    if max_shot_seconds and max_shot_seconds >= 2.5:
        pref_sec = float(preferred_shot_seconds or min(4.0, max_shot_seconds))
        raw_total = sum(max(24, int(s.get("duration_frames") or 96)) for s in working)
        cov_sizes = ["wide", "medium", "closeup", "over_shoulder"]
        cov_moves = ["push_in", "tracking", "static", "orbit"]
        beat_tags = ["建立推进", "对白反打", "情绪特写", "细节转折"]
        expanded: list[dict[str, Any]] = []
        for s_idx, s in enumerate(working):
            share_sec = (max(24, int(s.get("duration_frames") or 96)) / max(1, raw_total)) * float(target_seconds)
            if share_sec > max_shot_seconds + 0.05:
                parts = max(math.ceil(share_sec / max(2.5, pref_sec)), math.ceil(share_sec / max_shot_seconds))
                part_frames = max(48, int(round((share_sec * fps) / parts)))
                base_title = str(s.get("title") or f"镜 {s_idx + 1:02d}")
                base_prompt = str(s.get("prompt") or "")
                dlg_chunks = chunk_evenly(normalize_dialogues(s.get("dialogues") or []), parts)
                for p in range(parts):
                    sz = str(s.get("shot_size") or "medium") if p == 0 else cov_sizes[(s_idx + p) % len(cov_sizes)]
                    mv = str(s.get("movement") or "tracking") if p == 0 else cov_moves[(s_idx + p) % len(cov_moves)]
                    b_tag = beat_tags[p % len(beat_tags)]
                    p_dlg = dlg_chunks[p]
                    expanded.append({
                        **s,
                        "title": f"{base_title} · 分镜{p + 1}/{parts}（{b_tag}）",
                        "shot_size": sz,
                        "movement": mv,
                        "duration_frames": part_frames,
                        "prompt": base_prompt if p == 0 else f"{base_prompt} 切至{CAMERA_PRESET_ZH.get(sz, '中景')}/{CAMERA_PRESET_ZH.get(mv, '推镜')}，承接{b_tag}节拍。",
                        "dialogues": p_dlg,
                        "dialogue_text": dialogue_text_of(p_dlg),
                        "dialogue_speaker": str(p_dlg[0].get("speaker") or "") if p_dlg else "",
                    })
            else:
                expanded.append(s)
        working = expanded

    total = sum(max(24, int(s.get("duration_frames") or 96)) for s in working)
    ratio = target_frames / max(1, total)
    durations = [max(24, int(round(max(24, int(s.get("duration_frames") or 96)) * ratio))) for s in working]
    if max_frames:
        durations = [min(max_frames, d) for d in durations]
    diff = target_frames - sum(durations)
    step = 1 if diff > 0 else -1
    idx_cursor = 0
    guard = abs(diff) * 4 + len(durations) * 2
    while diff != 0 and guard > 0:
        guard -= 1
        i = idx_cursor % len(durations)
        idx_cursor += 1
        cand = durations[i] + step
        if cand >= 24 and (max_frames is None or cand <= max_frames):
            durations[i] = cand
            diff -= step
    if diff != 0:
        durations[-1] = max(24, durations[-1] + diff)
    return [{**s, "duration_frames": d} for s, d in zip(working, durations)]
