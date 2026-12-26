"""Vendored `vendor/screenwriting-skills` SKILL.md playbook loader & FilmPlan duration balancer."""
from __future__ import annotations

import math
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
    "SEA": ["sw-chinese-series-practice", "sw-korean-french-screenwriting", "sw-series-structure", "sw-format-adaptation"],
}
TASK_SKILL_MAP: dict[str, list[str]] = {
    "ideate": ["sw-premise-theme", "sw-genre-anatomy", "sw-series-engine-bible"],
    "script": ["sw-story-structure", "sw-character-bio", "sw-character-conflict", "sw-dialogue", "sw-scene-craft"],
    "storyboard": ["sw-scene-craft", "sw-dialogue", "sw-series-structure"],
    "director": ["sw-scene-craft", "sw-character-conflict", "sw-dialogue", "sw-workflow"],
    "adapt": ["sw-format-adaptation", "sw-genre-anatomy", "sw-dialogue"],
    "audit": ["sw-writers-room", "sw-series-structure", "sw-character-conflict"],
}
GENRE_SKILL_MAP: dict[str, list[str]] = {
    "comedy": ["sw-sitcom-comedy", "sw-dialogue", "sw-scene-craft"],
    "sitcom": ["sw-sitcom-comedy", "sw-dialogue"],
    "prestige": ["succession-series-writing", "chekhov-dramaturgy", "sw-truby-anatomy"],
    "opera": ["sw-chinese-opera-banqiang", "sw-chinese-opera-qupai", "sw-chinese-opera-banqiang-cases", "sw-chinese-opera-qupai-cases"],
    "opera_banqiang": ["sw-chinese-opera-banqiang", "sw-chinese-opera-banqiang-cases", "sw-chinese-opera-qupai"],
    "opera_qupai": ["sw-chinese-opera-qupai", "sw-chinese-opera-qupai-cases", "sw-chinese-opera-banqiang"],
    "short_drama": ["sw-truby-anatomy", "sw-series-structure", "sw-scene-craft", "sw-character-conflict"],
    "cinema": ["sw-story-structure", "sw-truby-anatomy", "chekhov-dramaturgy"],
    "cinema_short": ["chekhov-dramaturgy", "sw-truby-anatomy", "sw-scene-craft"],
    "documentary": ["sw-story-structure", "sw-series-case-studies", "sw-scene-craft"],
    "brand_film": ["sw-industry-business", "sw-series-case-studies", "sw-premise-theme"],
    "business": ["sw-industry-business", "sw-series-case-studies"],
}

CAMERA_PRESET_ZH: dict[str, str] = {
    "wide": "广角建立", "medium": "中景叙事", "closeup": "情绪特写", "over_shoulder": "过肩反打",
    "tracking": "稳定跟拍", "push_in": "缓慢推镜", "orbit": "环绕运镜", "overhead": "俯拍走位", "static": "固定构图",
}

_STAGE_ALIASES: dict[str, str] = {"story_bible": "series_bible", "sample_scripts": "episode_script"}
_DEFAULT_STAGE_PLAYBOOKS: dict[str, dict[str, Any]] = {
    "concepts": {"skills": ["sw-premise-theme", "sw-genre-anatomy", "sw-series-engine-bible"], "sections": ["前提", "主控思想", "戏核", "一句话", "引擎", "工作流程"]},
    "series_bible": {"skills": ["sw-series-engine-bible", "sw-character-conflict", "sw-character-bio"], "sections": ["引擎", "人物网", "文档", "主人公", "对手", "对立统一", "分级", "工作流程"]},
    "series_outline": {"skills": ["sw-series-structure", "sw-series-engine-bible"], "include_market": True, "sections": ["集为单位", "单集容器", "出幕", "编织", "季形", "文档链", "工作流程"]},
    "episode_script": {"skills": ["sw-scene-craft", "sw-dialogue", "sw-series-structure"], "sections": ["场景设计", "进出与节奏", "动作优于对白", "场结构", "对白是什么", "角色专属", "节拍", "工作流程"]},
    "continuity_audit": {"skills": ["sw-writers-room", "sw-series-structure", "sw-character-bio", "sw-character-conflict"], "sections": ["诊断清单", "对账", "核对表", "接 note", "场级检查表", "自检"]},
    "format_adapt": {"skills": ["sw-format-adaptation", "sw-dialogue"], "include_market": True, "sections": ["格式硬规则", "版面规格", "输出格式", "中文剧本格式", "改编", "工作流程"]},
}
_CHECKLIST_KEYS = ("诊断清单", "核对表", "自检", "检查表")
_SKIP_SECTION_KEYS = ("来源与各书关系", "训练")


def repo_root() -> Path:
    import sys
    cands: list[Path] = [Path(os.environ["NARRALUME_APP_ROOT"])] if os.getenv("NARRALUME_APP_ROOT") else []
    if (mp := getattr(sys, "_MEIPASS", None)):
        cands.extend([Path(mp), Path(mp).parent])
    if getattr(sys, "frozen", False):
        cands.extend([Path(sys.executable).resolve().parent, Path(sys.executable).resolve().parent / "_internal"])
    cands.extend([here := Path(__file__).resolve(), *here.parents, Path.cwd()])
    return next((p for p in cands if (p / "vendor" / "screenwriting-skills").is_dir()), cands[0] if cands else Path.cwd())


def list_screenwriting_skills() -> list[dict[str, str]]:
    root = repo_root() / "vendor" / "screenwriting-skills"
    return [{"name": md.parent.name, "path": md.relative_to(root).as_posix()} for md in sorted(root.rglob("SKILL.md"))] if root.is_dir() else []


def _playbook_routing_cfg() -> dict[str, dict[str, Any]]:
    try:
        from adapters.studio_config import load_studio_settings
        s = load_studio_settings()
    except Exception:
        s = {}
    pb = s.get("playbook_routing") if isinstance(s.get("playbook_routing"), dict) else {}
    return {
        "stage_playbook_routing": {**_DEFAULT_STAGE_PLAYBOOKS, **(pb.get("stage_playbook_routing") or {}), **(s.get("stage_playbook_routing") or {})},
        "market_skill_map": {**MARKET_SKILL_MAP, **(pb.get("market_skill_map") or {}), **(s.get("market_skill_map") or {})},
        "task_skill_map": {**TASK_SKILL_MAP, **(pb.get("task_skill_map") or {}), **(s.get("task_skill_map") or {})},
        "genre_skill_map": {**GENRE_SKILL_MAP, **(pb.get("genre_skill_map") or {}), **(s.get("genre_skill_map") or {})},
    }


def _resolve_genre_skills(genre: str | None, genre_map: dict[str, list[str]]) -> list[str]:
    if not (g := (genre or "").strip().lower()):
        return []
    if g in genre_map:
        return list(genre_map[g] or [])
    for key, kws in (("opera_banqiang", ("banqiang", "京剧", "板腔")), ("opera_qupai", ("qupai", "昆曲", "曲牌")), ("opera", ("opera", "戏曲")), ("documentary", ("documentary", "纪录", "纪实")), ("brand_film", ("brand", "品牌", "商业", "广告", "business")), ("comedy", ("comedy", "sitcom", "喜剧", "搞笑")), ("prestige", ("prestige", "succession", "chekhov", "精品", "群像")), ("cinema_short", ("cinema", "film", "电影"))):
        if any(k in g for k in kws) and key in genre_map:
            return list(genre_map[key] or [])
    return []


def _balanced_skill_order(genre_skills: list[str], task_skills: list[str], market_skills: list[str]) -> list[str]:
    picked: list[str] = []
    for src, q in ((genre_skills, 2), (task_skills, 2), (market_skills, 1)):
        picked.extend([s for s in src if s not in picked][:q])
    return list(dict.fromkeys([*picked, *genre_skills, *task_skills, *market_skills]))


def load_playbook_excerpts(task: str = "director", market: str = "CN", max_skills: int = 5, max_chars_each: int = 900, *, genre: str | None = None) -> list[dict[str, str]]:
    root = repo_root() / "vendor" / "screenwriting-skills"
    if not root.is_dir():
        return []
    rcfg = _playbook_routing_cfg()
    wanted = _balanced_skill_order(_resolve_genre_skills(genre, rcfg["genre_skill_map"]), list(rcfg["task_skill_map"].get(task) or ["sw-scene-craft"]), list(rcfg["market_skill_map"].get((market or "CN").upper()) or []))
    by_name, excerpts = {md.parent.name: md for md in sorted(root.rglob("SKILL.md"))}, []
    for name in wanted:
        if not (p := by_name.get(name)):
            continue
        raw = p.read_text(encoding="utf-8", errors="ignore")
        desc_m, body = re.search(r"description:\s*(.+)", raw), re.sub(r"^---.*?---\s*", "", raw, count=1, flags=re.DOTALL).strip()
        excerpts.append({"name": name, "path": p.relative_to(root).as_posix(), "excerpt": ((f"{desc_m.group(1).strip()}\n" if desc_m else "") + body[:max_chars_each]).strip()})
        if len(excerpts) >= max_skills:
            break
    return excerpts


def _trim_lines(text: str, budget: int) -> str:
    if len(text) <= budget:
        return text.strip()
    out, acc = [], 0
    for ln in text.splitlines():
        if out and acc + len(ln) + 1 > budget:
            break
        out.append(ln)
        acc += len(ln) + 1
    return "\n".join(out).strip() or text[:budget].strip()


def _extract_stage_sections(body: str, keywords: list[str], max_chars: int) -> tuple[str, list[str], str]:
    """Extract stage-relevant full native `##` sections + diagnostic checklist without 900-char blind slicing."""
    blocks: list[tuple[str, str]] = []
    cur_h, cur_lines = "", []
    for ln in body.splitlines():
        if ln.startswith("## "):
            if cur_lines:
                blocks.append((cur_h, "\n".join(cur_lines).strip()))
            cur_h, cur_lines = ln[3:].strip(), [ln]
        else:
            cur_lines.append(ln)
    if cur_lines:
        blocks.append((cur_h, "\n".join(cur_lines).strip()))

    checklists = [(h, t) for h, t in blocks if h and any(k in h for k in _CHECKLIST_KEYS)]
    primary = [(h, t) for h, t in blocks if h and any(k.lower() in h.lower() for k in keywords) and (h, t) not in checklists]
    fallback = [(h, t) for h, t in blocks if h and (h, t) not in primary and (h, t) not in checklists and not any(s in h for s in _SKIP_SECTION_KEYS)]

    checklist_text = "\n\n".join(t for _, t in checklists[:1]).strip()
    chk_budget = min(len(checklist_text), max(400, max_chars // 3)) if checklist_text else 0
    core_budget = max(400, max_chars - (chk_budget + 2 if chk_budget else 0))

    picked_parts: list[str] = []
    picked_headings: list[str] = []
    used = 0
    for h, t in [*primary, *fallback]:
        if used >= core_budget:
            break
        rem = core_budget - used
        if len(t) <= rem:
            picked_parts.append(t)
            picked_headings.append(h)
            used += len(t) + 2
        elif not picked_parts or rem >= 450:
            picked_parts.append(_trim_lines(t, rem))
            picked_headings.append(h)
            used = core_budget
            break
    if checklist_text:
        picked_parts.append(_trim_lines(checklist_text, max(chk_budget, max_chars - used)))
        picked_headings.append(checklists[0][0])
    if not picked_parts:
        picked_parts.append(_trim_lines(body, max_chars))
    return "\n\n".join(p for p in picked_parts if p).strip(), picked_headings, checklist_text


def load_stage_playbooks(stage: str, market: str = "CN", max_skills: int = 3, max_chars_each: int = 3200, *, genre: str | None = None) -> list[dict[str, Any]]:
    """Load ONLY stage-targeted vendored playbooks & full native sections/checklists (never 900-char stubs or all 27)."""
    root = repo_root() / "vendor" / "screenwriting-skills"
    if not root.is_dir():
        return []
    norm_stage = _STAGE_ALIASES.get((stage or "").strip().lower(), (stage or "").strip().lower())
    rcfg = _playbook_routing_cfg()
    cfg_stages, mmap, tmap, gmap = rcfg["stage_playbook_routing"], rcfg["market_skill_map"], rcfg["task_skill_map"], rcfg["genre_skill_map"]
    spec = cfg_stages.get(norm_stage) or {"skills": tmap.get(norm_stage, ["sw-scene-craft"]), "sections": list(_CHECKLIST_KEYS)}
    skills = list(spec.get("skills") or [])
    market_skills = list(mmap.get((market or "CN").upper()) or [])
    genre_skills = _resolve_genre_skills(genre, gmap)
    if spec.get("include_market") and market_skills:
        skills = [skills[0], market_skills[0], *skills[1:], *market_skills[1:]] if skills else list(market_skills)
    else:
        skills = [*skills, *market_skills[:1]]
    wanted = list(dict.fromkeys([*genre_skills[:2], *skills, *genre_skills[2:]]))
    by_name = {md.parent.name: md for md in sorted(root.rglob("SKILL.md"))}
    cap, budget = max(1, min(6, int(max_skills or 3))), max(600, int(max_chars_each or 3200))
    out: list[dict[str, Any]] = []
    for name in wanted:
        p = by_name.get(name)
        if not p:
            continue
        raw = p.read_text(encoding="utf-8", errors="ignore")
        body = re.sub(r"^---.*?---\s*", "", raw, count=1, flags=re.DOTALL).strip()
        excerpt, headings, checklist = _extract_stage_sections(body, list(spec.get("sections") or []), budget)
        out.append({"name": name, "path": p.relative_to(root).as_posix(), "stage": norm_stage, "sections": headings, "checklist": checklist, "excerpt": excerpt})
        if len(out) >= cap:
            break
    return out


def clean_subject(prompt: str, fallback: str) -> str:
    clean = re.sub(r"\s+", " ", (prompt or "").strip())
    return clean if clean else fallback


def normalize_dialogues(raw: Any) -> list[dict[str, Any]]:
    """Normalize script/shot dialogue payloads (dicts or '角色：台词' strings) into a lossless structured list."""
    out: list[dict[str, Any]] = []
    for d in raw if isinstance(raw, list) else ([raw] if raw else []):
        if isinstance(d, dict):
            line, spk = str(d.get("line") or d.get("text") or "").strip(), str(d.get("speaker") or "").strip()
        else:
            txt = str(d or "").strip()
            m = re.match(r"^([^：:]{1,12})[：:](.+)$", txt)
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
    best_vram_gb, gpu_name = 0.0, ""
    for w in video_workers or []:
        vb = getattr(w, "vram_bytes", None) if not isinstance(w, dict) else w.get("vram_bytes")
        gn = getattr(w, "gpu_name", None) if not isinstance(w, dict) else w.get("gpu_name")
        gb = round(float(vb or 0) / float(1024**3), 1) if vb else 0.0
        if gb > best_vram_gb:
            best_vram_gb, gpu_name = gb, str(gn or "")
    matched = next((t for t in tiers if best_vram_gb >= float(t.get("min_vram_gb", 0))), tiers[-1])
    max_sec, max_frames = float(matched.get("max_single_pass_seconds", 5.0)), int(matched.get("max_single_pass_frames", 81))
    preferred_sec = round(max(2.5, min(float(genre_map.get(genre, float(matched.get("ideal_shot_seconds", 4.0)))), max_sec)), 2)
    gpu_desc = f"{gpu_name} ({best_vram_gb:.0f}GB)" if (gpu_name and best_vram_gb > 0) else str(matched.get("label", "16GB 安全默认"))
    return {
        "tier_id": str(matched.get("tier_id", "vram_16gb")), "gpu_name": gpu_name or "默认显卡策略", "vram_gb": best_vram_gb,
        "gpu_online": bool(video_workers), "max_single_pass_seconds": max_sec, "max_single_pass_frames": max_frames,
        "preferred_shot_seconds": preferred_sec, "genre": genre,
        "summary": f"已结合 {gpu_desc} 单次直出上限（≤{max_sec:.1f}秒/镜）与题材节奏（目标 ~{preferred_sec:.1f}秒/镜）自动拆镜",
    }


def balance_shot_frames(shots: list[dict[str, Any]], target_seconds: int, fps: int = 24, *, max_shot_seconds: float | None = None, preferred_shot_seconds: float | None = None) -> list[dict[str, Any]]:
    """Enforce A28-09 duration constraint AND GPU VRAM single-shot ceiling without blind long-take stretching."""
    if not shots:
        return shots
    target_frames, working = max(48, int(round(max(6, target_seconds) * fps))), list(shots)
    max_frames = int(round(max(2.5, float(max_shot_seconds)) * fps)) if max_shot_seconds else None
    if max_shot_seconds and max_shot_seconds >= 2.5:
        pref_sec = float(preferred_shot_seconds or min(4.0, max_shot_seconds))
        raw_total = sum(max(24, int(s.get("duration_frames") or 96)) for s in working)
        cov_sizes, cov_moves, beat_tags = ["wide", "medium", "closeup", "over_shoulder"], ["push_in", "tracking", "static", "orbit"], ["建立推进", "对白反打", "情绪特写", "细节转折"]
        expanded: list[dict[str, Any]] = []
        for s_idx, s in enumerate(working):
            share_sec = (max(24, int(s.get("duration_frames") or 96)) / max(1, raw_total)) * float(target_seconds)
            if share_sec > max_shot_seconds + 0.05:
                parts = max(math.ceil(share_sec / max(2.5, pref_sec)), math.ceil(share_sec / max_shot_seconds))
                part_frames = max(48, int(round((share_sec * fps) / parts)))
                base_title, base_prompt = str(s.get("title") or f"镜 {s_idx + 1:02d}"), str(s.get("prompt") or "")
                dlg_chunks = chunk_evenly(normalize_dialogues(s.get("dialogues") or []), parts)
                for p in range(parts):
                    sz = str(s.get("shot_size") or "medium") if p == 0 else cov_sizes[(s_idx + p) % len(cov_sizes)]
                    mv = str(s.get("movement") or "tracking") if p == 0 else cov_moves[(s_idx + p) % len(cov_moves)]
                    b_tag, p_dlg = beat_tags[p % len(beat_tags)], dlg_chunks[p]
                    expanded.append({**s, "title": f"{base_title} · 分镜{p + 1}/{parts}（{b_tag}）", "shot_size": sz, "movement": mv, "duration_frames": part_frames, "prompt": base_prompt if p == 0 else f"{base_prompt} 切至{CAMERA_PRESET_ZH.get(sz, '中景')}/{CAMERA_PRESET_ZH.get(mv, '推镜')}，承接{b_tag}节拍。", "dialogues": p_dlg, "dialogue_text": dialogue_text_of(p_dlg), "dialogue_speaker": str(p_dlg[0].get("speaker") or "") if p_dlg else ""})
            else:
                expanded.append(s)
        working = expanded
    total = sum(max(24, int(s.get("duration_frames") or 96)) for s in working)
    ratio = target_frames / max(1, total)
    durations = [min(max_frames, d) if max_frames else d for d in (max(24, int(round(max(24, int(s.get("duration_frames") or 96)) * ratio))) for s in working)]
    diff, step, idx_cursor = target_frames - sum(durations), 0, 0
    step, guard = (1 if diff > 0 else -1), abs(diff) * 4 + len(durations) * 2
    while diff != 0 and guard > 0:
        guard -= 1
        i = idx_cursor % len(durations)
        idx_cursor += 1
        cand = durations[i] + step
        if cand >= 24 and (max_frames is None or cand <= max_frames):
            durations[i], diff = cand, diff - step
    if diff != 0:
        durations[-1] = max(24, durations[-1] + diff)
    return [{**s, "duration_frames": d} for s, d in zip(working, durations)]
