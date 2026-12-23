"""Live viral trend collector integrating local RSSHub, Google Trends RSS, and public Atom/RSS feeds.

Strictly enforces honest provenance: every collected candidate carries its real HTTP `source_receipt`
URL and observed timestamp; unknown metrics remain `None` (never fabricated).
"""
from __future__ import annotations

import os
import re
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from typing import Any

import httpx


def _parse_approx_traffic(raw: str | None) -> int | None:
    if not raw:
        return None
    m = re.search(r"(\d[\d,]*)", raw)
    if not m:
        return None
    try:
        return int(m.group(1).replace(",", ""))
    except ValueError:
        return None


def _parse_feed_xml(xml_text: str, platform: str, market: str, language: str, category: str, feed_url: str, limit: int) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    root = ET.fromstring(xml_text)
    ns_atom = {"a": "http://www.w3.org/2005/Atom"}

    entries = root.findall("a:entry", ns_atom)
    if entries:
        for entry in entries[:limit]:
            title = (entry.findtext("a:title", default="", namespaces=ns_atom) or "").strip()
            link_el = entry.find("a:link", ns_atom)
            href = link_el.attrib.get("href", feed_url) if link_el is not None else feed_url
            entry_id = (entry.findtext("a:id", default=href, namespaces=ns_atom) or href).strip()
            if title:
                rows.append(
                    {
                        "platform": platform,
                        "source_id": entry_id[:120],
                        "title": title[:240],
                        "market": market,
                        "language": language,
                        "category": category,
                        "metrics": {"views": None, "likes": None},
                        "source_receipt": href,
                        "collection_scope": "public_rss_atom_feed",
                    }
                )
        return rows

    for item in root.findall(".//item")[:limit]:
        title = (item.findtext("title") or "").strip()
        link = (item.findtext("link") or feed_url).strip()
        guid = (item.findtext("guid") or link or title).strip()
        traffic_val: int | None = None
        for child in item:
            if child.tag.endswith("approx_traffic"):
                traffic_val = _parse_approx_traffic(child.text)
                break
        if title:
            # STRICT METRIC SEPARATION: Google Trends search traffic belongs in `search_interest`, NEVER conflated with video `views`!
            metrics_obj: dict[str, Any] = (
                {"search_interest": traffic_val, "views": None, "likes": None}
                if platform == "GoogleTrends" or traffic_val is not None
                else {"views": None, "likes": None}
            )
            rows.append(
                {
                    "platform": platform,
                    "source_id": guid[:120],
                    "title": title[:240],
                    "market": market,
                    "language": language,
                    "category": category,
                    "metrics": metrics_obj,
                    "source_receipt": link,
                    "collection_scope": "public_rss_feed",
                }
            )
    return rows


def collect_live_trends(
    market: str = "US",
    rsshub_routes: list[str] | None = None,
    custom_feed_urls: list[str] | None = None,
    limit: int = 12,
) -> dict[str, Any]:
    """Pull genuine live trend entries from local RSSHub, Google Trends RSS, and public feeds."""
    rsshub_base = os.getenv("NARRALUME_RSSHUB_URL", "http://127.0.0.1:1200").rstrip("/")
    geo = (market or "US").upper()
    if geo not in {"US", "GB", "CA", "AU", "KR", "JP", "TW", "HK", "SG", "DE", "FR"}:
        geo = "US"

    collected: list[dict[str, Any]] = []
    errors: list[dict[str, str]] = []
    sources_tried: list[str] = []

    targets: list[tuple[str, str, str, str, str, float]] = []
    for route in rsshub_routes or []:
        url = f"{rsshub_base}/{route.lstrip('/')}"
        targets.append(("RSSHub", url, geo, "zh" if geo in {"TW", "HK"} else "en", "short_drama", 3.0))
    for url in custom_feed_urls or []:
        targets.append(("CustomFeed", url, geo, "en", "short_drama", 8.0))
    if not targets:
        targets.extend(
            [
                ("RSSHub", f"{rsshub_base}/bilibili/ranking/0/3/1", "CN", "zh", "short_drama", 1.5),
                ("GoogleTrends", f"https://trends.google.com/trending/rss?geo={geo}", geo, "en", "trending_topic", 8.0),
                ("HackerNews/VideoAI", "https://hnrss.org/newest?q=video+AI", "GLOBAL", "en", "ai_video", 8.0),
            ]
        )

    headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) NARRALUME/1.4"}
    for platform, url, mkt, lang, cat, to_sec in targets:
        if len(collected) >= limit:
            break
        sources_tried.append(url)
        try:
            with httpx.Client(timeout=to_sec, follow_redirects=True, headers=headers) as client:
                r = client.get(url)
            if r.status_code != 200:
                errors.append({"url": url, "error": f"HTTP {r.status_code}"})
                continue
            items = _parse_feed_xml(r.text, platform, mkt, lang, cat, url, max(1, limit - len(collected)))
            collected.extend(items)
        except Exception as exc:
            errors.append({"url": url, "error": f"{type(exc).__name__}: {exc}"})

    # Optional authorized low-cost commercial APIs when user configures keys (TikHub / Apify)
    tikhub_key = os.getenv("NARRALUME_TIKHUB_API_KEY")
    if tikhub_key and len(collected) < limit:
        url = "https://api.tikhub.io/api/v1/tiktok/web/fetch_trending_videos"
        sources_tried.append(url)
        try:
            with httpx.Client(timeout=10.0, headers={"Authorization": f"Bearer {tikhub_key}"}) as client:
                r = client.get(url, params={"region": geo, "count": min(10, limit - len(collected))})
            if r.status_code == 200:
                for it in (r.json().get("data") or [])[: limit - len(collected)]:
                    collected.append(
                        {
                            "platform": "TikTok/TikHub",
                            "source_id": str(it.get("aweme_id") or it.get("id") or ""),
                            "title": str(it.get("desc") or it.get("title") or "TikTok Trend")[:240],
                            "market": geo,
                            "language": "en",
                            "category": "short_drama",
                            "metrics": {"views": (it.get("statistics") or {}).get("play_count"), "likes": (it.get("statistics") or {}).get("digg_count")},
                            "source_receipt": str(it.get("share_url") or url),
                            "collection_scope": "authorized_tikhub_api",
                        }
                    )
        except Exception as exc:
            errors.append({"url": url, "error": f"{type(exc).__name__}: {exc}"})

    apify_token = os.getenv("NARRALUME_APIFY_TOKEN")
    apify_dataset = os.getenv("NARRALUME_APIFY_DATASET_ID")
    if apify_token and apify_dataset and len(collected) < limit:
        url = f"https://api.apify.com/v2/datasets/{apify_dataset}/items"
        sources_tried.append(url)
        try:
            with httpx.Client(timeout=10.0) as client:
                r = client.get(url, params={"token": apify_token, "limit": limit - len(collected)})
            if r.status_code == 200 and isinstance(r.json(), list):
                for it in r.json()[: limit - len(collected)]:
                    collected.append(
                        {
                            "platform": str(it.get("platform") or "Apify"),
                            "source_id": str(it.get("id") or it.get("url") or ""),
                            "title": str(it.get("title") or it.get("text") or "Apify Trend")[:240],
                            "market": geo,
                            "language": "en",
                            "category": "short_drama",
                            "metrics": {"views": it.get("playCount") or it.get("views"), "likes": it.get("diggCount") or it.get("likes")},
                            "source_receipt": str(it.get("webVideoUrl") or it.get("url") or url),
                            "collection_scope": "authorized_apify_dataset",
                        }
                    )
        except Exception as exc:
            errors.append({"url": url, "error": f"{type(exc).__name__}: {exc}"})

    return {
        "collected_at": datetime.now(timezone.utc).isoformat(),
        "sources_tried": sources_tried,
        "rows": collected[:limit],
        "errors": errors,
    }


def fetch_authorized_media_ytdlp(source_url: str, output_dir: str, permission: str) -> dict[str, Any]:
    """Download an authorized owned/licensed reference via yt-dlp (strictly forbidden without permission)."""
    import shutil
    import subprocess
    from pathlib import Path

    if permission not in {"owned", "licensed"}:
        raise PermissionError("yt-dlp 下载仅允许用于拥有版权(owned)或明确授权(licensed)的素材")
    ytdlp = shutil.which("yt-dlp") or shutil.which("yt-dlp.exe")
    if not ytdlp:
        raise RuntimeError("本机未安装 yt-dlp CLI（pip install yt-dlp 后即可启用有权素材下载）")
    out_dir = Path(output_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    res = subprocess.run([ytdlp, "-f", "mp4/best", "-o", str(out_dir / "%(id)s.%(ext)s"), "--print", "after_move:filepath", source_url], capture_output=True, text=True, timeout=300, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"yt-dlp failed: {res.stderr[-300:]}")
    fpath = res.stdout.strip().splitlines()[-1] if res.stdout.strip() else ""
    return {"engine": "yt-dlp", "path": fpath, "permission": permission}
