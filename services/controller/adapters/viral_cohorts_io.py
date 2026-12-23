"""Standardized viral cohort ranking, ASR/OCR result回流, VIDEO.md formatter & Remotion CLI bridge."""
from __future__ import annotations

import json
import shutil
import subprocess
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
from sklearn.preprocessing import MinMaxScaler


def parse_fps(tb: str) -> float:
    try:
        if "/" in tb:
            n, d = tb.split("/", 1)
            return max(1.0, float(n) / max(1.0, float(d)))
        return max(1.0, float(tb))
    except Exception:
        return 24.0


def _age_bucket(published_at: str | None, observed_at: str | None) -> str:
    if not published_at:
        return "unknown_age"
    try:
        pub = datetime.fromisoformat(published_at.replace("Z", "+00:00"))
        obs = datetime.fromisoformat(observed_at.replace("Z", "+00:00")) if observed_at else datetime.now(timezone.utc)
        hrs = max(0.0, (obs - pub).total_seconds() / 3600.0)
        return "age_0_24h" if hrs <= 24 else ("age_24_72h" if hrs <= 72 else ("age_72h_7d" if hrs <= 168 else "age_gt_7d"))
    except Exception:
        return "unknown_age"


def _compute_growth_and_outlier_signals(item: dict[str, Any], metric: str) -> dict[str, float | None]:
    """Compute real observed velocity (Δ/hr), acceleration (Δ/hr²), low-follower outlier ratio & baseline lift."""
    m = item.get("metrics") or {}
    raw_val = m.get(metric)
    followers = m.get("followers") or m.get("subscriber_count") or m.get("author_followers")
    baseline_v = m.get("account_baseline_views") or m.get("historical_median_views")

    outlier_ratio: float | None = None
    if isinstance(raw_val, (int, float)) and isinstance(followers, (int, float)) and followers > 0:
        outlier_ratio = round(float(raw_val) / float(followers), 4)
    baseline_lift: float | None = None
    if isinstance(raw_val, (int, float)) and isinstance(baseline_v, (int, float)) and baseline_v > 0:
        baseline_lift = round(float(raw_val) / float(baseline_v), 4)

    # Extract chronological snapshots that observed this metric
    pts: list[tuple[datetime, float]] = []
    for snap in item.get("snapshots") or []:
        if not isinstance(snap, dict):
            continue
        sv = (snap.get("metrics") or {}).get(metric)
        ts_raw = snap.get("observed_at")
        if isinstance(sv, (int, float)) and isinstance(ts_raw, str):
            try:
                pts.append((datetime.fromisoformat(ts_raw.replace("Z", "+00:00")), float(sv)))
            except Exception:
                continue
    pts.sort(key=lambda x: x[0])

    velocity: float | None = None
    acceleration: float | None = None
    if len(pts) >= 2:
        dt1 = (pts[-1][0] - pts[-2][0]).total_seconds() / 3600.0
        if dt1 > 1e-4:
            velocity = round((pts[-1][1] - pts[-2][1]) / dt1, 4)
    if len(pts) >= 3:
        dt_prev = (pts[-2][0] - pts[-3][0]).total_seconds() / 3600.0
        dt_curr = (pts[-1][0] - pts[-2][0]).total_seconds() / 3600.0
        if dt_prev > 1e-4 and dt_curr > 1e-4:
            v_prev = (pts[-2][1] - pts[-3][1]) / dt_prev
            v_curr = (pts[-1][1] - pts[-2][1]) / dt_curr
            acceleration = round((v_curr - v_prev) / ((dt_prev + dt_curr) / 2.0), 4)

    return {
        "velocity_per_hour": velocity,
        "acceleration_per_hour2": acceleration,
        "low_follower_outlier_ratio": outlier_ratio,
        "is_low_follower_breakout": bool(outlier_ratio is not None and outlier_ratio >= 5.0),
        "baseline_lift": baseline_lift,
    }


def compute_cohort_ranking(candidates: list[dict[str, Any]], metric: str = "views") -> dict[str, Any]:
    """Rank trend candidates strictly within standardized (platform, market, language, category, publish_age) cohorts."""
    if not candidates:
        return {"ranked_groups": [], "denominator": 0, "confidence": "insufficient_sample", "engine": "scikit-learn"}
    valid_items, missing_count = [], 0
    for c in candidates:
        m = (c.get("metrics") or {}).get(metric)
        if isinstance(m, (int, float)) and m >= 0:
            valid_items.append((c, float(m)))
        else:
            missing_count += 1
    if not valid_items:
        return {"ranked_groups": [], "denominator": len(candidates), "missing_metric_count": missing_count, "confidence": "no_valid_metric", "engine": "scikit-learn"}

    cohorts: dict[str, list[tuple[dict[str, Any], float]]] = {}
    for item, val in valid_items:
        age_b = _age_bucket(item.get("published_at"), item.get("observed_at"))
        key = f"{item.get('platform', 'unknown')}|{item.get('market', 'global')}|{item.get('language', 'unknown')}|{item.get('category', 'general')}|{age_b}"
        cohorts.setdefault(key, []).append((item, val))

    ranked_groups: list[dict[str, Any]] = []
    for key, pairs in cohorts.items():
        vals = np.array([v for _, v in pairs], dtype=float)
        scaled = MinMaxScaler().fit_transform(vals.reshape(-1, 1)).ravel() if len(vals) > 1 and np.ptp(vals) > 0 else np.ones(len(vals))
        mean_v, std_v = float(np.mean(vals)), float(np.std(vals))
        members: list[dict[str, Any]] = []
        for (item, raw_val), norm_s in zip(pairs, scaled):
            z_score = round((raw_val - mean_v) / std_v, 3) if std_v > 1e-6 else 0.0
            signals = _compute_growth_and_outlier_signals(item, metric)
            members.append({
                "candidate_id": item.get("id"),
                "title": item.get("title"),
                "metric_name": metric,
                "metric_value": raw_val,
                "cohort_score": round(float(norm_s), 4),
                "z_score": z_score,
                **signals,
                "source_receipt": item.get("source_receipt"),
            })
        members.sort(key=lambda x: (x["cohort_score"], x["metric_value"]), reverse=True)
        platform, market, language, category, age_b = key.split("|", 4)
        ranked_groups.append({
            "platform": platform,
            "market": market,
            "language": language,
            "category": category,
            "age_bucket": age_b,
            "sample_count": len(members),
            "cohort_confidence": "observed_cohort" if len(members) >= 3 else "small_sample",
            "mean_score": round(float(np.mean([m["cohort_score"] for m in members])), 4),
            "top_items": members[:10],
        })
    ranked_groups.sort(key=lambda g: (g["sample_count"] >= 3, g["mean_score"]), reverse=True)
    return {
        "ranked_groups": ranked_groups,
        "denominator": len(candidates),
        "valid_sample_count": len(valid_items),
        "missing_metric_count": missing_count,
        "standardized_dimensions": ["platform", "market", "language", "category", "publish_age_bucket"],
        "confidence": "observed_cohort" if len(valid_items) >= 3 else "small_sample",
        "engine": "scikit-learn",
    }


def analyze_cross_platform_and_contrast(
    candidates: list[dict[str, Any]],
    feedback_observations: list[dict[str, Any]] | None = None,
    metric: str = "views",
) -> dict[str, Any]:
    """Compute cross-platform topic spread, hit-vs-flop contrast & historical prediction backtest (X03)."""
    # 1. Cross-platform & cross-market spread by category
    by_cat: dict[str, list[dict[str, Any]]] = {}
    for c in candidates:
        by_cat.setdefault(str(c.get("category") or "general"), []).append(c)

    cross_platform_spread: list[dict[str, Any]] = []
    for cat, items in by_cat.items():
        platforms = sorted({str(x.get("platform") or "unknown") for x in items})
        markets = sorted({str(x.get("market") or "global") for x in items})
        if len(platforms) >= 2 or len(markets) >= 2:
            dated: list[tuple[datetime, str]] = []
            for x in items:
                ts = x.get("published_at") or x.get("observed_at")
                if isinstance(ts, str):
                    try:
                        dated.append((datetime.fromisoformat(ts.replace("Z", "+00:00")), str(x.get("platform") or "unknown")))
                    except Exception:
                        pass
            dated.sort(key=lambda t: t[0])
            lead_platform = dated[0][1] if dated else platforms[0]
            spread_hours = round((dated[-1][0] - dated[0][0]).total_seconds() / 3600.0, 2) if len(dated) >= 2 else None
            cross_platform_spread.append({
                "category": cat,
                "platforms": platforms,
                "markets": markets,
                "sample_count": len(items),
                "lead_platform": lead_platform,
                "spread_span_hours": spread_hours,
            })
    cross_platform_spread.sort(key=lambda x: (len(x["platforms"]), x["sample_count"]), reverse=True)

    # 2. Hit vs Flop contrast (top quartile vs bottom quartile on observed metric)
    scored_pairs: list[tuple[float, dict[str, Any]]] = []
    for c in candidates:
        v = (c.get("metrics") or {}).get(metric)
        if isinstance(v, (int, float)) and v >= 0:
            scored_pairs.append((float(v), c))
    scored_pairs.sort(key=lambda x: x[0])

    if len(scored_pairs) >= 4:
        q = max(1, len(scored_pairs) // 4)
        flops = scored_pairs[:q]
        hits = scored_pairs[-q:]
        hit_avg = round(float(np.mean([v for v, _ in hits])), 2)
        flop_avg = round(float(np.mean([v for v, _ in flops])), 2)
        hit_vs_flop: dict[str, Any] = {
            "status": "COMPUTED",
            "metric": metric,
            "sample_count": len(scored_pairs),
            "hits_count": len(hits),
            "flops_count": len(flops),
            "hits_mean": hit_avg,
            "flops_mean": flop_avg,
            "hit_to_flop_ratio": round(hit_avg / max(1.0, flop_avg), 2),
            "top_hit_categories": sorted({str(c.get("category") or "general") for _, c in hits}),
            "top_flop_categories": sorted({str(c.get("category") or "general") for _, c in flops}),
        }
    else:
        hit_vs_flop = {
            "status": "INSUFFICIENT_SAMPLES",
            "metric": metric,
            "sample_count": len(scored_pairs),
            "reason": "至少需要 4 条含真实实测指标的样本才能执行高低分位爆款/失败对照",
        }

    # 3. Historical prediction backtest against real committed publication feedback
    obs = [o for o in (feedback_observations or []) if isinstance(o, dict)]
    pairs_bt: list[tuple[float, float]] = []
    for o in obs:
        act = (o.get("metrics") or {}).get(metric)
        pred = o.get("predicted_score") if o.get("predicted_score") is not None else o.get("predicted_views")
        if isinstance(act, (int, float)) and isinstance(pred, (int, float)):
            pairs_bt.append((float(pred), float(act)))
    if len(pairs_bt) >= 2:
        preds = np.array([p for p, _ in pairs_bt], dtype=float)
        acts = np.array([a for _, a in pairs_bt], dtype=float)
        mae = round(float(np.mean(np.abs(preds - acts))), 4)
        corr: float | None = None
        if np.std(preds) > 1e-6 and np.std(acts) > 1e-6:
            corr = round(float(np.corrcoef(preds, acts)[0, 1]), 4)
        backtest: dict[str, Any] = {
            "status": "BACKTESTED",
            "observations_used": len(pairs_bt),
            "pearson_correlation": corr,
            "mae": mae,
        }
    else:
        backtest = {
            "status": "INSUFFICIENT_FEEDBACK_SAMPLES",
            "observations_used": len(pairs_bt),
            "total_feedback_records": len(obs),
            "reason": "需至少 2 条带预测基线与真实发布回流数据的反馈记录才能计算历史回测相关系数",
        }

    return {
        "cross_platform_spread": cross_platform_spread,
        "hit_vs_flop_contrast": hit_vs_flop,
        "prediction_backtest": backtest,
        "engine": "scikit-learn+numpy",
    }


def merge_reference_aux_result(analysis: dict[str, Any], kind: str, payload: dict[str, Any], asset_id: str) -> dict[str, Any]:
    """Merge real committed ASR or OCR worker results back into ReferenceModel.analysis_data shots & evidence."""
    updated = json.loads(json.dumps(analysis or {}))
    track_status = dict(updated.get("track_status") or {})
    evidence = list(updated.get("evidence") or [])
    shots = list(updated.get("shots") or [])
    fps_val = parse_fps(str(updated.get("timebase") or "24/1"))
    sha = str(updated.get("source_sha256") or "0" * 64)

    if kind == "asr.transcribe":
        segments = payload.get("segments") or ([] if not payload.get("text") else [{"start": 0.0, "end": 3.0, "text": payload["text"]}])
        updated["asr_transcript"] = {"asset_id": asset_id, "language": payload.get("language"), "segments": segments}
        track_status["asr"] = "COMPLETE"
        for seg in segments[:20]:
            st_s, en_s, txt = float(seg.get("start", 0.0)), float(seg.get("end", 1.0)), str(seg.get("text", "")).strip()
            if not txt:
                continue
            st_t, en_t = int(round(st_s * fps_val)), max(int(round(st_s * fps_val)) + 1, int(round(en_s * fps_val)))
            for sh in shots:
                if int(sh.get("start_tick", 0)) <= en_t and int(sh.get("end_tick", 0)) >= st_t:
                    sh.setdefault("asr_lines", []).append(txt)
            evidence.append({"field": "asr_dialogue", "source_sha256": sha, "start_tick": st_t, "end_tick": en_t, "kind": "observed", "text": txt, "confidence": 0.92, "method": "faster-whisper", "engine_lock": "faster-whisper", "asset_ids": [asset_id], "documented_source": None})
    elif kind == "ocr.extract":
        entries = payload.get("lines") or payload.get("results") or ([] if not payload.get("text") else [{"time_s": 0.0, "text": payload["text"]}])
        updated["ocr_captions"] = {"asset_id": asset_id, "entries": entries}
        track_status["ocr"] = "COMPLETE"
        for ent in entries[:20]:
            txt = str(ent.get("text") if isinstance(ent, dict) else ent).strip()
            if not txt:
                continue
            t_s = float(ent.get("time_s", 0.0)) if isinstance(ent, dict) else 0.0
            tick = int(round(t_s * fps_val))
            for sh in shots:
                if int(sh.get("start_tick", 0)) <= tick <= max(int(sh.get("end_tick", 0)), tick):
                    sh.setdefault("ocr_lines", []).append(txt)
            evidence.append({"field": "ocr_caption", "source_sha256": sha, "start_tick": tick, "end_tick": tick + int(fps_val), "kind": "observed", "text": txt, "confidence": 0.9, "method": "paddleocr", "engine_lock": "paddleocr", "asset_ids": [asset_id], "documented_source": None})

    updated["shots"] = shots
    updated["evidence"] = evidence
    updated["track_status"] = track_status
    return updated


def render_video_md_blueprint(reference_id: str, analysis: dict[str, Any]) -> str:
    """Format a reference analysis into REA-Video VIDEO.md (L0/L1/timeline) compatible blueprint."""
    shots = analysis.get("shots") or []
    audio = analysis.get("audio_features") or {}
    tstat = analysis.get("track_status") or {}
    lines = ["---", "format: videomd", "version: 1", f"reference_id: {reference_id}", f"source_sha256: {analysis.get('source_sha256', '')}", f"timebase: {analysis.get('timebase', '24/1')}", f"shots_status: {tstat.get('shots', 'UNKNOWN')}", f"shots: {len(shots)}", f"audio_bpm: {audio.get('estimated_bpm')}", "originality_boundary: abstract_structure_only_no_raw_copy", "---", "", f"# VIDEO.md — 抽象叙事与节奏蓝图 ({reference_id})", "", "```videomd-timeline"]
    for idx, shot in enumerate(shots, start=1):
        lines.append(f"{idx:02d} | {shot['shot_id']} | ticks:{shot['start_tick']}..{shot['end_tick']} | keyframes={len(shot.get('keyframe_asset_ids') or [])}")
    lines.extend(["```", "", "## 实测证据区间（Observed vs Inferred vs Unknown）"])
    for ev in analysis.get("evidence") or []:
        lines.append(f"- [{ev.get('kind')}] `{ev.get('field')}` ({ev.get('start_tick')}..{ev.get('end_tick')}, conf={ev.get('confidence')}): {ev.get('text')}")
    return "\n".join(lines) + "\n"


def render_remotion_variant(remotion_project_dir: Path, composition_id: str, props: dict[str, Any], output_mp4: Path) -> dict[str, Any]:
    """Invoke Remotion CLI (`npx remotion render`) for programmatic hybrid graphic/caption renders."""
    npx = shutil.which("npx") or shutil.which("npx.cmd")
    if not npx or not remotion_project_dir.is_dir():
        raise RuntimeError("Remotion 渲染需要 Node.js npx 与有效 Remotion 工程目录")
    output_mp4.parent.mkdir(parents=True, exist_ok=True)
    props_file = output_mp4.with_suffix(".props.json")
    props_file.write_text(json.dumps(props, ensure_ascii=False), encoding="utf-8")
    res = subprocess.run([npx, "remotion", "render", composition_id, str(output_mp4), f"--props={props_file}"], cwd=str(remotion_project_dir), capture_output=True, text=True, timeout=600, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"Remotion render failed: {(res.stderr or res.stdout)[-400:]}")
    return {"engine": "remotion", "composition": composition_id, "output_path": str(output_mp4), "bytes": output_mp4.stat().st_size}
