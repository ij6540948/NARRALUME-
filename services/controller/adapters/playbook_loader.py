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


def balance_shot_frames(shots: list[dict[str, Any]], target_seconds: int, fps: int = 24) -> list[dict[str, Any]]:
    """Enforce A28-09 duration constraint: sum(duration_frames) == round(target_seconds * fps)."""
    if not shots:
        return shots
    target_frames = max(48, int(round(max(6, target_seconds) * fps)))
    total = sum(max(24, int(s.get("duration_frames") or 96)) for s in shots)
    ratio = target_frames / max(1, total)
    adjusted: list[dict[str, Any]] = []
    running = 0
    for idx, s in enumerate(shots):
        if idx == len(shots) - 1:
            dur = max(24, target_frames - running)
        else:
            dur = max(24, int(round(max(24, int(s.get("duration_frames") or 96)) * ratio)))
            running += dur
        adjusted.append({**s, "duration_frames": dur})
    return adjusted
