"""Live viral trend collector reading editable config/trend_sources.json + optional RSSHub/TikHub/Apify.

Strictly enforces honest provenance & metric separation:
- Video platforms (Bilibili Popular, YouTube Atom, Vimeo Staff Picks) preserve real views/likes/thumbnails/durations.
- Google Trends RSS preserves real cover pictures, approx_traffic -> search_interest (views stays None), and news_items context.
"""
from __future__ import annotations

import html
import os
import re
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx

from adapters.trend_filter import (
    filter_and_rank_trends,
    load_trend_sources_config,
    resolve_niche_query,
    search_youtube_videos_ytdlp,
    select_market_sources,
    trend_config_path,
)


def _trend_config_path() -> Path:
    return trend_config_path()


def _load_trend_sources_config() -> dict[str, Any]:
    return load_trend_sources_config()


def _clean_text(raw: str | None, max_len: int = 240) -> str:
    if not raw:
        return ""
    stripped = re.sub(r"<[^>]+>", " ", html.unescape(raw))
    return re.sub(r"\s+", " ", stripped).strip()[:max_len]


def _parse_int(raw: str | None) -> int | None:
    if raw is None:
        return None
    m = re.search(r"(\d[\d,]*)", str(raw))
    if not m:
        return None
    try:
        return int(m.group(1).replace(",", ""))
    except ValueError:
        return None


def _parse_feed_xml(xml_text: str, platform: str, market: str, language: str, category: str, feed_url: str, limit: int) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    root = ET.fromstring(xml_text)
    ns = {"a": "http://www.w3.org/2005/Atom", "media": "http://search.yahoo.com/mrss/"}

    entries = root.findall("a:entry", ns)
    if entries:
        for entry in entries[:limit]:
            title = _clean_text(entry.findtext("a:title", default="", namespaces=ns), 240)
            link_el = entry.find("a:link", ns)
            href = link_el.attrib.get("href", feed_url) if link_el is not None else feed_url
            entry_id = (entry.findtext("a:id", default=href, namespaces=ns) or href).strip()
            author = _clean_text(entry.findtext("a:author/a:name", default="", namespaces=ns), 80) or None
            pub_at = (entry.findtext("a:published", default="", namespaces=ns) or "").strip() or None
            thumb_el = entry.find(".//media:thumbnail", ns)
            thumb_url = thumb_el.attrib.get("url") if thumb_el is not None else None
            desc_raw = entry.findtext(".//media:description", default="", namespaces=ns) or entry.findtext("a:summary", default="", namespaces=ns)
            summary = _clean_text(desc_raw, 220) or None
            stats_el = entry.find(".//media:statistics", ns)
            rating_el = entry.find(".//media:starRating", ns)
            views_v = _parse_int(stats_el.attrib.get("views")) if stats_el is not None else None
            likes_v = _parse_int(rating_el.attrib.get("count")) if rating_el is not None else None
            if title:
                rows.append({
                    "platform": platform,
                    "source_id": entry_id[:120],
                    "title": title,
                    "market": market,
                    "language": language,
                    "category": category,
                    "metrics": {"views": views_v, "likes": likes_v},
                    "thumbnail_url": thumb_url,
                    "summary": summary,
                    "author": author,
                    "published_at": pub_at,
                    "source_receipt": href,
                    "collection_scope": "public_rss_atom_feed",
                })
        return rows

    for item in root.findall(".//item")[:limit]:
        title = _clean_text(item.findtext("title"), 240)
        if not title:
            continue
        link = (item.findtext("link") or feed_url).strip()
        guid = (item.findtext("guid") or link or title).strip()
        pub_at = (item.findtext("pubDate") or "").strip() or None
        desc = _clean_text(item.findtext("description"), 220) or None
        traffic_val: int | None = None
        traffic_label: str | None = None
        thumb_url: str | None = None
        author: str | None = None
        duration_s: int | None = None
        news_items: list[dict[str, str]] = []
        for child in item:
            tag = child.tag.split("}")[-1]
            if tag == "approx_traffic" and child.text:
                traffic_label = child.text.strip()
                traffic_val = _parse_int(traffic_label)
            elif tag == "picture" and child.text and not thumb_url:
                thumb_url = child.text.strip()
            elif tag == "picture_source" and child.text and not author:
                author = child.text.strip()
            elif tag == "news_item":
                ni: dict[str, str] = {}
                for sub in child:
                    st = sub.tag.split("}")[-1]
                    if sub.text and st in {"news_item_title", "news_item_url", "news_item_source", "news_item_picture"}:
                        ni[st.replace("news_item_", "")] = _clean_text(sub.text, 220) if st == "news_item_title" else sub.text.strip()
                if ni.get("title"):
                    news_items.append(ni)
                    if not thumb_url and ni.get("picture"):
                        thumb_url = ni["picture"]
        for el in item.iter():
            etag = el.tag.split("}")[-1]
            if etag == "thumbnail" and el.attrib.get("url") and not thumb_url:
                thumb_url = el.attrib["url"]
            elif etag == "content" and el.attrib.get("duration") and duration_s is None:
                duration_s = _parse_int(el.attrib.get("duration"))
            elif etag == "credit" and el.text and not author:
                author = _clean_text(el.text, 80)

        lead_news = news_items[0] if news_items else None
        summary = desc or (f"{lead_news.get('source', '热点报道')}：{lead_news['title']}" if lead_news else None)
        receipt = (lead_news.get("url") if lead_news and lead_news.get("url") else None) or link
        # STRICT METRIC SEPARATION: Google Trends search traffic stays in search_interest, NEVER conflated with video views!
        metrics_obj: dict[str, Any] = (
            {"search_interest": traffic_val, "approx_traffic_label": traffic_label, "views": None, "likes": None}
            if platform == "GoogleTrends" or traffic_val is not None
            else {"views": None, "likes": None}
        )
        rows.append({
            "platform": platform,
            "source_id": guid[:120],
            "title": title,
            "market": market,
            "language": language,
            "category": category,
            "metrics": metrics_obj,
            "thumbnail_url": thumb_url,
            "summary": summary,
            "author": author,
            "duration_s": duration_s,
            "published_at": pub_at,
            "news_items": news_items[:3],
            "source_receipt": receipt,
            "collection_scope": "public_rss_feed",
        })
    return rows


def _parse_bilibili_popular(payload: dict[str, Any], market: str, language: str, limit: int) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for it in ((payload.get("data") or {}).get("list") or [])[:limit]:
        bvid = str(it.get("bvid") or it.get("aid") or "").strip()
        title = _clean_text(it.get("title"), 240)
        if not title or not bvid:
            continue
        stat = it.get("stat") or {}
        pic = str(it.get("pic") or "").strip()
        if pic.startswith("http://"):
            pic = "https://" + pic[len("http://"):]
        reason = _clean_text((it.get("rcmd_reason") or {}).get("content"), 60) or None
        pub_ts = it.get("pubdate")
        pub_iso = datetime.fromtimestamp(int(pub_ts), tz=timezone.utc).isoformat() if isinstance(pub_ts, (int, float)) and pub_ts > 0 else None
        rows.append({
            "platform": "Bilibili",
            "source_id": bvid,
            "title": title,
            "market": market,
            "language": language,
            "category": str(it.get("tname") or "热门视频")[:60],
            "metrics": {
                "views": stat.get("view"),
                "likes": stat.get("like"),
                "comments": stat.get("reply"),
                "danmaku": stat.get("danmaku"),
            },
            "thumbnail_url": pic or None,
            "summary": _clean_text(it.get("desc"), 200) or (f"平台推荐理由：{reason}" if reason else None),
            "author": _clean_text((it.get("owner") or {}).get("name"), 80) or None,
            "duration_s": _parse_int(it.get("duration")),
            "published_at": pub_iso,
            "hot_tag": reason,
            "source_receipt": f"https://www.bilibili.com/video/{bvid}",
            "collection_scope": "public_video_ranking_api",
        })
    return rows


def collect_live_trends(
    market: str = "US",
    rsshub_routes: list[str] | None = None,
    custom_feed_urls: list[str] | None = None,
    limit: int = 12,
    *,
    niche: str | None = None,
    keywords: str | None = None,
    platforms: list[str] | None = None,
    include_news_search: bool = False,
    min_views: int = 0,
    min_duration_s: int = 0,
    max_duration_s: int = 0,
    exclude_keywords: list[str] | None = None,
    exclude_noise: bool = True,
) -> dict[str, Any]:
    """Pull targeted, noise-filtered live viral video trends from editable config/trend_sources.json + yt_dlp search."""
    cfg = _load_trend_sources_config()
    mkt_key = (market or "US").upper()
    rsshub_base = os.getenv("NARRALUME_RSSHUB_URL", "http://127.0.0.1:1200").rstrip("/")
    targets: list[dict[str, Any]] = [
        {"kind": "rss_atom", "platform": "RSSHub", "url": f"{rsshub_base}/{r.lstrip('/')}", "language": "zh" if mkt_key in {"CN", "TW", "HK"} else "en", "category": "short_drama", "timeout_s": 3.0}
        for r in (rsshub_routes or [])
    ] + [
        {"kind": "rss_atom", "platform": "CustomFeed", "url": u, "language": "en", "category": "short_drama", "timeout_s": 8.0}
        for u in (custom_feed_urls or [])
    ]
    if not targets:
        targets = select_market_sources(cfg, mkt_key, platforms, include_news_search)

    collected: list[dict[str, Any]] = []
    errors: list[dict[str, str]] = []
    sources_tried: list[str] = []

    yt_allowed = (not platforms) or any("youtube" in p.lower() for p in platforms)
    search_q, niche_cat = resolve_niche_query(cfg, niche, mkt_key, keywords)
    if yt_allowed and search_q and not rsshub_routes and not custom_feed_urls:
        sources_tried.append(f"ytsearch:{search_q}")
        lang_map = {"CN": "zh-CN", "JP": "ja-JP", "KR": "ko-KR", "EU": "en-GB", "SEA": "en-SG"}
        yt_rows, yt_err = search_youtube_videos_ytdlp(search_q, market=mkt_key, language=lang_map.get(mkt_key, "en-US"), category=niche_cat, limit=max(8, limit))
        if yt_err:
            errors.append({"url": f"ytsearch:{search_q}", "error": yt_err})
        collected.extend(yt_rows)

    per_source = max(6, (limit + max(1, len(targets)) - 1) // max(1, len(targets)) + 4)
    headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36"}
    for src in targets:
        url = str(src.get("url") or "").strip()
        if not url:
            continue
        sources_tried.append(url)
        try:
            with httpx.Client(timeout=float(src.get("timeout_s") or 8.0), follow_redirects=True, headers=headers) as client:
                r = client.get(url)
            if r.status_code != 200:
                errors.append({"url": url, "error": f"HTTP {r.status_code}"})
                continue
            if src.get("kind") in {"bilibili_popular", "bilibili_ranking"}:
                items = _parse_bilibili_popular(r.json(), mkt_key, str(src.get("language") or "zh-CN"), min(limit + 8, per_source + 6))
                for it in items:
                    if src.get("platform"):
                        it["platform"] = str(src["platform"])
            else:
                items = _parse_feed_xml(r.text, str(src.get("platform") or "Feed"), mkt_key, str(src.get("language") or "en"), str(src.get("category") or "general"), url, per_source)
            collected.extend(items)
        except Exception as exc:
            errors.append({"url": url, "error": f"{type(exc).__name__}: {exc}"})

    budget_cfg = cfg.get("paid_radar_budget") or {}
    budget_allowed = bool(budget_cfg.get("enabled", False)) and float(budget_cfg.get("spent_usd_this_month") or 0.0) < float(budget_cfg.get("monthly_budget_usd") or 25.0)
    tikhub_key = os.getenv("NARRALUME_TIKHUB_API_KEY")
    if tikhub_key and budget_allowed and len(collected) < limit:
        url = "https://api.tikhub.io/api/v1/tiktok/web/fetch_trending_videos"
        sources_tried.append(url)
        try:
            with httpx.Client(timeout=10.0, headers={"Authorization": f"Bearer {tikhub_key}"}) as client:
                r = client.get(url, params={"region": mkt_key, "count": min(10, limit - len(collected))})
            if r.status_code == 200:
                for it in (r.json().get("data") or [])[: limit - len(collected)]:
                    collected.append({"platform": "TikTok/TikHub", "source_id": str(it.get("aweme_id") or it.get("id") or ""), "title": _clean_text(it.get("desc") or it.get("title") or "TikTok Trend", 240), "market": mkt_key, "language": "en", "category": "short_drama", "metrics": {"views": (it.get("statistics") or {}).get("play_count"), "likes": (it.get("statistics") or {}).get("digg_count")}, "thumbnail_url": (it.get("video") or {}).get("cover", {}).get("url_list", [None])[0] if isinstance(it.get("video"), dict) else None, "source_receipt": str(it.get("share_url") or url), "collection_scope": "authorized_tikhub_api"})
        except Exception as exc:
            errors.append({"url": url, "error": f"{type(exc).__name__}: {exc}"})

    filtered = filter_and_rank_trends(collected, cfg=cfg, keywords=keywords, exclude_keywords=exclude_keywords, platforms=platforms, min_views=min_views, min_duration_s=min_duration_s, max_duration_s=max_duration_s, exclude_noise=exclude_noise, include_news_search=include_news_search, limit=limit)
    return {"collected_at": datetime.now(timezone.utc).isoformat(), "sources_tried": sources_tried, "rows": filtered["rows"], "filtered_out_count": filtered["filtered_out_count"], "dropped_summary": filtered["dropped_summary"], "applied_filters": {"market": mkt_key, "niche": niche or "all_video", "keywords": keywords or "", "platforms": platforms or [], "include_news_search": include_news_search, "min_views": min_views, "min_duration_s": min_duration_s, "max_duration_s": max_duration_s, "exclude_noise": exclude_noise}, "errors": errors}


def fetch_authorized_media_ytdlp(source_url: str, output_dir: str, permission: str) -> dict[str, Any]:
    """Download an authorized owned/licensed reference via bundled yt_dlp Python API (or yt-dlp CLI fallback)."""
    if permission not in {"owned", "licensed"}:
        raise PermissionError("yt-dlp 下载仅允许用于拥有版权(owned)或明确授权(licensed)的素材")
    out_dir = Path(output_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    try:
        import yt_dlp  # type: ignore

        opts = {"format": "mp4/best", "outtmpl": str(out_dir / "%(id)s.%(ext)s"), "quiet": True, "no_warnings": True, "noplaylist": True}
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(source_url, download=True)
            fpath = ydl.prepare_filename(info) if isinstance(info, dict) else ""
        return {"engine": "yt_dlp_python", "path": str(fpath), "permission": permission}
    except ImportError:
        import shutil, subprocess

        ytdlp = shutil.which("yt-dlp") or shutil.which("yt-dlp.exe")
        if not ytdlp:
            raise RuntimeError("本机未安装 yt-dlp（请安装 yt-dlp Python 包或 CLI 后启用有权素材下载）")
        res = subprocess.run([ytdlp, "-f", "mp4/best", "-o", str(out_dir / "%(id)s.%(ext)s"), "--print", "after_move:filepath", source_url], capture_output=True, text=True, timeout=300, check=False)
        if res.returncode != 0:
            raise RuntimeError(f"yt-dlp failed: {res.stderr[-300:]}")
        return {"engine": "yt-dlp", "path": res.stdout.strip().splitlines()[-1] if res.stdout.strip() else "", "permission": permission}
