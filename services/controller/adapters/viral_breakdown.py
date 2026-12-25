"""把 yt-dlp、TrendRadar、last30days、rea-video 的原生结果读成平台数据，同类对比用 scikit-learn。这里不产生任何内容。"""
from __future__ import annotations

import csv
import hashlib
import io
import json
import sqlite3
import xml.etree.ElementTree as ET
from contextlib import closing
from datetime import datetime
from email.utils import parsedate_to_datetime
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


def _feed_date(raw: str | None) -> str | None:
    text = (raw or "").strip()
    if not text:
        return None
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00")).isoformat()
    except ValueError:
        pass
    try:
        return parsedate_to_datetime(text).isoformat()
    except (TypeError, ValueError):
        return None


def parse_rss_atom(xml_text: str, default_platform: str = "", limit: int = 30) -> tuple[str, list[dict[str, Any]]]:
    """Parse standard RSS 2.0 or Atom XML feed from DIYgod/RSSHub via stdlib ElementTree."""
    root = ET.fromstring(xml_text)
    tag_name = lambda tag: tag.rsplit("}", 1)[-1].lower()  # noqa: E731
    kind, feed_title, rows = tag_name(root.tag), "", []
    if kind == "rss" or root.find("channel") is not None:
        found_ch = root.find("channel")
        ch = found_ch if found_ch is not None else root
        feed_title = (ch.findtext("title") or "").strip()
        for item in ch.findall("item")[:limit]:
            title, link = (item.findtext("title") or "").strip(), (item.findtext("link") or item.findtext("guid") or "").strip()
            if not (title or link):
                continue
            rows.append({"platform": default_platform or feed_title or "RSSHub", "source_id": link or title, "title": title or link, "url": link or f"rss://{hashlib.sha256(title.encode()).hexdigest()[:16]}", "published_at": _feed_date(item.findtext("pubDate")), "metrics": {}, "extra": {"text": (item.findtext("description") or "").strip()[:1000], "feed_title": feed_title}})
    elif kind == "feed":
        for child in root:
            cname = tag_name(child.tag)
            if cname == "title" and not feed_title:
                feed_title = (child.text or "").strip()
            elif cname == "entry" and len(rows) < limit:
                title, link, summary, pub = "", "", "", None
                for field in child:
                    fname = tag_name(field.tag)
                    if fname == "title":
                        title = (field.text or "").strip()
                    elif fname == "link" and not link:
                        link = (field.attrib.get("href") or field.text or "").strip()
                    elif fname in {"summary", "content"} and not summary:
                        summary = (field.text or "").strip()
                    elif fname in {"published", "updated"} and pub is None:
                        pub = _feed_date(field.text)
                if title or link:
                    rows.append({"platform": default_platform or feed_title or "RSSHub", "source_id": link or title, "title": title or link, "url": link or f"atom://{hashlib.sha256(title.encode()).hexdigest()[:16]}", "published_at": pub, "metrics": {}, "extra": {"text": summary[:1000], "feed_title": feed_title}})
    else:
        raise ValueError(f"不支持的订阅源根节点：{root.tag}")
    return feed_title, rows


def parse_last30days_payload(report: dict[str, Any], items: list[dict[str, Any]], names: dict[str, str]) -> tuple[list[dict[str, Any]], dict[str, dict[str, Any]]]:
    """Normalize structured last30days-skill report JSON or item list into TrendCandidate rows."""
    rows, places = [], {}
    if report and isinstance(report.get("ranked_candidates"), list):
        stories = {cid: c.get("title") for c in (report.get("clusters") or []) for cid in (c.get("candidate_ids") or [])}
        for c in report["ranked_candidates"]:
            for it in c.get("source_items") or []:
                url, title = str(it.get("url") or "").strip(), str(it.get("title") or "").strip()
                if url and title:
                    src = str(it.get("source") or "discussion")
                    rows.append({"platform": names.get(src, src), "source_id": url, "title": title, "url": url, "published_at": it.get("published_at"), "metrics": {k: int(v) for k, v in (it.get("engagement") or {}).items() if isinstance(v, (int, float))}, "extra": {"author": it.get("author"), "where": it.get("container"), "text": it.get("snippet") or it.get("body") or "", "story": stories.get(c.get("candidate_id"))}})
        places = {names.get(k, k): {"state": v.get("state", "ok"), "count": int(v.get("items_returned") or 0)} for k, v in (report.get("source_status") or {}).items() if isinstance(v, dict)}
    for raw in items or []:
        url, title = str(raw.get("url") or raw.get("source_receipt") or "").strip(), str(raw.get("title") or "").strip()
        if url and title:
            src = str(raw.get("platform") or raw.get("source") or "discussion")
            m_raw = raw.get("metrics") or raw.get("engagement") or {}
            rows.append({"platform": names.get(src, src), "source_id": str(raw.get("source_id") or url), "title": title, "url": url, "published_at": raw.get("published_at"), "metrics": {k: int(v) for k, v in m_raw.items() if isinstance(v, (int, float))}, "extra": {"author": raw.get("author"), "text": raw.get("snippet") or raw.get("text") or "", "story": raw.get("story")}})
    return rows, places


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
