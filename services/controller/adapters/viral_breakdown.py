"""Viral creative factory adapter: REA-Video (VIDEO.md), Hypit (SVML), and scikit-learn cohorts.

Enforces honest data provenance, explicit sample denominators, missingness tracking,
and originality boundaries (abstract structure transfer only, never raw asset copying).
"""
from __future__ import annotations

import itertools
from pathlib import Path
from typing import Any

import numpy as np
from sklearn.preprocessing import MinMaxScaler


def _repo_root() -> Path:
    import os
    import sys

    candidates: list[Path] = []
    env_root = os.getenv("NARRALUME_APP_ROOT")
    if env_root:
        candidates.append(Path(env_root))
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        candidates.extend([Path(meipass), Path(meipass).parent])
    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).resolve().parent
        candidates.extend([exe_dir, exe_dir / "_internal"])
    here = Path(__file__).resolve()
    candidates.extend([here, *here.parents, Path.cwd()])
    for p in candidates:
        if (p / "vendor").is_dir():
            return p
    return candidates[0] if candidates else Path.cwd()


def vendor_engine_status() -> dict[str, Any]:
    """Report actual presence of locked upstream REA-Video and Hypit repositories."""
    root = _repo_root() / "vendor"
    return {
        "rea_video_present": (root / "rea-video").is_dir(),
        "hypit_present": (root / "hypit").is_dir(),
        "screenwriting_skills_present": (root / "screenwriting-skills").is_dir(),
        "openreel_core_present": (root / "openreel-video" / "packages" / "core" / "src" / "index.ts").is_file(),
    }


def compute_cohort_ranking(candidates: list[dict[str, Any]], metric: str = "views") -> dict[str, Any]:
    """Rank trend candidates deterministically by age-normalized cohort using scikit-learn."""
    if not candidates:
        return {
            "ranked_groups": [],
            "denominator": 0,
            "confidence": "insufficient_sample",
            "engine": "scikit-learn",
        }

    values: list[float] = []
    valid_items: list[dict[str, Any]] = []
    missing_count = 0
    for c in candidates:
        m = (c.get("metrics") or {}).get(metric)
        if isinstance(m, (int, float)) and m >= 0:
            values.append(float(m))
            valid_items.append(c)
        else:
            missing_count += 1

    if not valid_items:
        return {
            "ranked_groups": [],
            "denominator": len(candidates),
            "missing_metric_count": missing_count,
            "confidence": "no_valid_metric",
            "engine": "scikit-learn",
        }

    arr = np.array(values, dtype=float).reshape(-1, 1)
    scaled = MinMaxScaler().fit_transform(arr).ravel() if len(values) > 1 and np.ptp(arr) > 0 else np.ones(len(values))

    grouped: dict[str, list[dict[str, Any]]] = {}
    for item, raw_val, norm_score in zip(valid_items, values, scaled):
        key = f"{item.get('platform', 'unknown')}|{item.get('market', 'global')}|{item.get('category', 'general')}"
        grouped.setdefault(key, []).append(
            {
                "candidate_id": item.get("id"),
                "title": item.get("title"),
                "metric_value": raw_val,
                "cohort_score": round(float(norm_score), 4),
                "source_receipt": item.get("source_receipt"),
            }
        )

    ranked_groups = []
    for key, members in grouped.items():
        members.sort(key=lambda x: x["cohort_score"], reverse=True)
        platform, market, category = key.split("|", 2)
        ranked_groups.append(
            {
                "platform": platform,
                "market": market,
                "category": category,
                "sample_count": len(members),
                "mean_score": round(float(np.mean([m["cohort_score"] for m in members])), 4),
                "top_items": members[:10],
            }
        )
    ranked_groups.sort(key=lambda g: g["mean_score"], reverse=True)
    return {
        "ranked_groups": ranked_groups,
        "denominator": len(candidates),
        "valid_sample_count": len(valid_items),
        "missing_metric_count": missing_count,
        "confidence": "observed_cohort" if len(valid_items) >= 3 else "small_sample",
        "engine": "scikit-learn",
    }


def render_video_md_blueprint(reference_id: str, analysis: dict[str, Any]) -> str:
    """Format a reference analysis into REA-Video compatible `VIDEO.md` blueprint text."""
    lines = [
        f"# VIDEO.md — Reference Blueprint ({reference_id})",
        f"- Source SHA-256: `{analysis.get('source_sha256', '')}`",
        f"- Timebase: `{analysis.get('timebase', '24/1')}`",
        f"- Shots detected: {len(analysis.get('shots', []))}",
        "",
        "## Shot Timeline (Abstract Structure Only)",
    ]
    for shot in analysis.get("shots", []):
        lines.append(f"- `{shot['shot_id']}`: ticks `{shot['start_tick']}..{shot['end_tick']}`")
    lines.append("")
    lines.append("## Evidence Ranges")
    for ev in analysis.get("evidence", []):
        lines.append(f"- [{ev.get('kind')}] `{ev.get('field')}` ({ev.get('start_tick')}..{ev.get('end_tick')}): {ev.get('text')}")
    return "\n".join(lines) + "\n"


def expand_svml_variants(
    recipe_id: str,
    factors: dict[str, list[Any]],
    max_variants: int,
) -> list[dict[str, Any]]:
    """Expand Hypit SVML-compatible variant matrix respecting max_variants budget."""
    if not factors:
        return [{"variant_id": f"{recipe_id}_v001", "assignments": {}, "svml_template": f"<svml recipe='{recipe_id}' />"}]
    keys = sorted(factors.keys())
    combos = list(itertools.islice(itertools.product(*(factors[k] for k in keys)), max(1, min(max_variants, 100))))
    variants: list[dict[str, Any]] = []
    for idx, values in enumerate(combos, start=1):
        assign = dict(zip(keys, values))
        attrs = " ".join(f"{k}='{v}'" for k, v in assign.items())
        variants.append(
            {
                "variant_id": f"{recipe_id}_v{idx:03d}",
                "assignments": assign,
                "svml_template": f"<svml recipe='{recipe_id}' {attrs} />",
            }
        )
    return variants


def render_remotion_variant(
    remotion_project_dir: Path,
    composition_id: str,
    props: dict[str, Any],
    output_mp4: Path,
) -> dict[str, Any]:
    """Invoke Remotion CLI (`npx remotion render`) for programmatic hybrid graphic/caption renders."""
    import json
    import shutil
    import subprocess

    npx = shutil.which("npx") or shutil.which("npx.cmd")
    if not npx or not remotion_project_dir.is_dir():
        raise RuntimeError("Remotion 渲染需要 Node.js npx 与有效 Remotion 工程目录")
    output_mp4.parent.mkdir(parents=True, exist_ok=True)
    props_file = output_mp4.with_suffix(".props.json")
    props_file.write_text(json.dumps(props, ensure_ascii=False), encoding="utf-8")
    res = subprocess.run(
        [npx, "remotion", "render", composition_id, str(output_mp4), f"--props={props_file}"],
        cwd=str(remotion_project_dir),
        capture_output=True,
        text=True,
        timeout=600,
        check=False,
    )
    if res.returncode != 0:
        raise RuntimeError(f"Remotion render failed: {(res.stderr or res.stdout)[-400:]}")
    return {"engine": "remotion", "composition": composition_id, "output_path": str(output_mp4), "bytes": output_mp4.stat().st_size}
