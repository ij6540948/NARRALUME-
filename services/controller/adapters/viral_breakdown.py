"""把 yt-dlp、TrendRadar、last30days、rea-video 的原生结果读成平台数据，同类对比用 scikit-learn。这里不产生任何内容。"""
from __future__ import annotations

import csv
import io
import json
import sqlite3
from contextlib import closing
from fractions import Fraction
from pathlib import Path
from typing import Any

import jmespath
import numpy as np
from sklearn.preprocessing import QuantileTransformer

ENGINE = "rea-video"


def read_videos(path: Path) -> list[dict[str, Any]]:
    """yt-dlp 的搜索结果；没给的数字保持为空。"""
    rows = []
    for e in json.loads(path.read_text(encoding="utf-8")).get("entries") or []:
        if e and e.get("title"):
            thumbs = e.get("thumbnails") or []
            rows.append({"source_id": e["id"], "title": e["title"], "url": e["url"], "metrics": {"views": e.get("view_count")}, "extra": {"author": e.get("channel") or e.get("uploader"), "seconds": e.get("duration"), "thumbnail": thumbs[-1]["url"] if thumbs else None}})
    return rows


def read_topics(path: Path) -> list[dict[str, Any]]:
    """TrendRadar 落库的热榜和订阅。"""
    with closing(sqlite3.connect(path)) as db:
        hot = db.execute("select 1 from sqlite_master where name='news_items'").fetchone()
        rows = db.execute(
            "select p.name, n.title, n.url, n.rank from news_items n join platforms p on p.id = n.platform_id order by n.rank"
            if hot
            else "select f.name, i.title, i.url, null from rss_items i join rss_feeds f on f.id = i.feed_id order by i.published_at desc"
        ).fetchall()
    return [{"platform": name, "source_id": url, "title": title, "url": url, "metrics": {"rank": rank}, "extra": {}} for name, title, url, rank in rows]


def read_discussions(path: Path, names: dict[str, str]) -> tuple[list[dict[str, Any]], dict[str, dict[str, Any]]]:
    """last30days 的报告：每条原帖，带上它自己归出来的同一件事；另外交回每个平台取没取到。"""
    doc = json.loads(path.read_text(encoding="utf-8"))
    stories = {i: c["title"] for c in doc["clusters"] for i in c["candidate_ids"]}
    rows = [
        {
            "platform": names.get(i["source"], i["source"]),
            "source_id": i["url"],
            "title": i["title"],
            "url": i["url"],
            "published_at": i.get("published_at"),
            "metrics": {k: int(v) for k, v in (i.get("engagement") or {}).items()},
            "extra": {"author": i.get("author"), "where": i.get("container"), "text": i.get("snippet") or i.get("body"), "story": stories.get(c["candidate_id"])},
        }
        for c in doc["ranked_candidates"]
        for i in c["source_items"]
    ]
    return rows, {names.get(k, k): {"state": v["state"], "count": v["items_returned"]} for k, v in doc["source_status"].items()}


def read_table(text: str, columns: dict[str, list[str]]) -> list[dict[str, Any]]:
    """用户从平台后台导出的 CSV，或者 JSON 数组；列名照配置里登记的叫法对上。"""
    if text.lstrip().startswith("["):
        return json.loads(text)
    known = {alias: field for field, aliases in columns.items() for alias in aliases}
    return [{known[k.strip()]: v.strip() for k, v in line.items() if k and k.strip() in known and v and v.strip()} for line in csv.DictReader(io.StringIO(text.lstrip("\ufeff")))]


def compute_cohort_ranking(candidates: list[dict[str, Any]], metric: str = "views") -> dict[str, Any]:
    """只在同一平台、同一市场、同一题材里比，给出所处分位。"""
    groups: dict[tuple[str, str, str], list[dict[str, Any]]] = {}
    for c in candidates:
        if (c.get("metrics") or {}).get(metric) is not None:
            groups.setdefault((c["platform"], c["market"], c["category"]), []).append(c)
    ranked = []
    for (platform, market, category), members in groups.items():
        values = np.array([[float(m["metrics"][metric])] for m in members])
        scores = QuantileTransformer(n_quantiles=len(members)).fit_transform(values).ravel() if len(members) > 1 else [None]
        items = [{"candidate_id": m["id"], "title": m["title"], "metric_value": m["metrics"][metric], "percentile": None if s is None else round(float(s), 4), "source_receipt": m["source_receipt"]} for m, s in zip(members, scores)]
        ranked.append({"platform": platform, "market": market, "category": category, "sample_count": len(members), "top_items": sorted(items, key=lambda x: x["metric_value"], reverse=True)[:10]})
    known = sum(g["sample_count"] for g in ranked)
    return {"ranked_groups": sorted(ranked, key=lambda g: g["sample_count"], reverse=True), "denominator": len(candidates), "valid_sample_count": known, "missing_metric_count": len(candidates) - known, "engine": "scikit-learn"}


LOOK = {"picture": "vlm.description", "size": "vlm.shot_size", "move": "vlm.camera_move", "light": "vlm.style", "who": "vlm.performance.who", "emotion": "vlm.performance.emotion", "face": "vlm.performance.face", "body": "vlm.performance.body", "voice": "vlm.performance.voice", "remake": "replication.video_prompt || vlm.replication.video_prompt"}


def read_looks(doc: dict[str, Any]) -> dict[str, dict[str, str]]:
    """看图模型对每个镜头的说明，原话照收；没看过图的镜头不写。"""
    looks = {s["id"]: {k: text for k, where in LOOK.items() if isinstance(text := jmespath.search(where, s), str) and text} for s in doc["shots"] if s.get("vlm")}
    return {k: v for k, v in looks.items() if v}


def read_flags(timeline: str) -> list[str]:
    """rea-video 逐镜表里它自己标的“需要复核”和原因，按镜头顺序；没标的是空的。"""
    rows = [line.split(" | ") for line in timeline.split("```videomd-timeline", 1)[1].splitlines() if line.startswith("#")]
    return [next((part.removeprefix("flag ") for part in row if part.startswith("flag ")), "") for row in rows]


def read_breakdown(reference_id: str, revision: int, source_sha256: str, doc: dict[str, Any], frames: dict[str, str]) -> dict[str, Any]:
    """rea-video 的拆解映射成平台的 Analysis；判断和把握程度都用它自己的。"""
    fps = Fraction(doc["source"]["fps"]).limit_denominator(1001)
    shots = [{"shot_id": s["id"], "start_tick": s["start_frame"], "end_tick": s["end_frame"], "keyframe_asset_ids": [frames[s["id"]]] if s["id"] in frames else []} for s in doc["shots"]]
    evidence = [
        {
            "field": "shot",
            "source_sha256": source_sha256,
            "start_tick": s["start_frame"],
            "end_tick": s["end_frame"],
            "kind": "inferred",
            "text": s["verdict"],
            "confidence": s["base"]["confidence"],
            "method": s["base"]["decided_by"],
            "engine_lock": ENGINE,
            "asset_ids": [frames[s["id"]]] if s["id"] in frames else [],
            "documented_source": "VIDEO.md",
        }
        for s in doc["shots"]
    ]
    done = lambda ok: "COMPLETE" if ok else "NOT_RUN"  # noqa: E731
    return {
        "reference_id": reference_id,
        "revision": revision,
        "source_sha256": source_sha256,
        "timebase": f"{fps.numerator}/{fps.denominator}",
        "origin_tick": 0,
        "end_tick": shots[-1]["end_tick"],
        "shots": shots,
        "evidence": evidence,
        "track_status": {"shots": "COMPLETE", "asr": done((doc.get("speech") or {}).get("ok")), "ocr": done(doc["packaging"]), "stems": done((doc.get("stems") or {}).get("ok")), "vision": done(read_looks(doc))},
    }
