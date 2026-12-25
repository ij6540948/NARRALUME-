"""Config-driven targeted viral trend search (yt_dlp ytsearch) & noise/metric filter adapter.

Strict compliance:
- All niche presets, platform lists, and noise-exclusion rules come from editable `config/trend_sources.json`.
- Targeted YouTube video discovery delegates 100% to bundled upstream `yt_dlp.YoutubeDL` (`extract_flat`).
- Keeps adapter minimal (<= 300 non-empty lines).
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from typing import Any


def trend_config_path() -> Path:
    candidates = [
        Path(getattr(sys, "_MEIPASS", "")) / "config" / "trend_sources.json",
        Path(__file__).resolve().parents[3] / "config" / "trend_sources.json",
        Path.cwd() / "config" / "trend_sources.json",
    ]
    for p in candidates:
        if p.is_file():
            return p
    return candidates[1]


def load_trend_sources_config() -> dict[str, Any]:
    path = trend_config_path()
    if path.is_file():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {"markets": {}, "niche_presets": [], "noise_filter_defaults": {}}


def get_trend_collector_options() -> dict[str, Any]:
    cfg = load_trend_sources_config()
    presets = cfg.get("niche_presets") or []
    noise_cfg = cfg.get("noise_filter_defaults") or {}
    return {
        "niches": [
            {
                "id": p.get("id"),
                "label": p.get("label"),
                "description": p.get("description", ""),
                "preferred_platforms": p.get("preferred_platforms", []),
                "category": p.get("category", "short_drama"),
            }
            for p in presets
            if isinstance(p, dict) and p.get("id")
        ],
        "platforms": [
            {"id": "YouTube", "label": "YouTube 爆款视频", "source_kind": "video"},
            {"id": "Bilibili影视", "label": "B站影视榜", "source_kind": "video"},
            {"id": "Bilibili", "label": "B站全站热门", "source_kind": "video"},
            {"id": "Vimeo精选", "label": "Vimeo 导演短片", "source_kind": "video"},
            {"id": "GoogleTrends", "label": "Google 全网热搜（含综合新闻，默认关闭）", "source_kind": "news_search"},
        ],
        "noise_filter_defaults": {
            "exclude_general_news_by_default": bool(noise_cfg.get("exclude_general_news_by_default", True)),
            "exclude_keywords_count": len(noise_cfg.get("exclude_keywords") or []),
            "sample_excluded": list(noise_cfg.get("exclude_keywords") or [])[:12],
        },
    }


def resolve_niche_query(cfg: dict[str, Any], niche: str | None, market: str, keywords: str | None) -> tuple[str, str]:
    """Return (search_query, category) from user keywords or editable niche_presets."""
    kw = (keywords or "").strip()
    niche_key = (niche or "").strip()
    preset = next((p for p in (cfg.get("niche_presets") or []) if isinstance(p, dict) and p.get("id") == niche_key), None)
    category = str((preset or {}).get("category") or "short_drama")
    if kw:
        return kw, category
    queries = (preset or {}).get("queries") or {}
    mkt = (market or "US").upper()
    q = str(queries.get(mkt) or queries.get("US") or "").strip()
    return q, category


def select_market_sources(
    cfg: dict[str, Any],
    market: str,
    platforms: list[str] | None,
    include_news_search: bool,
) -> list[dict[str, Any]]:
    """Select regional sources from config/trend_sources.json, skipping news_search unless explicitly opted in."""
    markets_map = cfg.get("markets") or {}
    out: list[dict[str, Any]] = []
    for src in (markets_map.get(market) or markets_map.get("US") or []):
        plat = str(src.get("platform") or "")
        src_kind = str(src.get("source_kind") or ("news_search" if plat == "GoogleTrends" else "video"))
        if src_kind == "news_search" and not include_news_search:
            continue
        if platforms and not _platform_matches(plat, platforms):
            continue
        out.append(src)
    return out


def search_youtube_videos_ytdlp(
    query: str,
    *,
    market: str = "US",
    language: str = "en-US",
    category: str = "short_drama",
    limit: int = 12,
) -> tuple[list[dict[str, Any]], str | None]:
    """Search targeted YouTube videos using bundled upstream yt_dlp.YoutubeDL (metadata only, zero video download)."""
    q = (query or "").strip()
    if not q:
        return [], None
    fetch_n = max(6, min(25, limit + 6))
    try:
        import yt_dlp  # type: ignore

        opts = {
            "quiet": True,
            "no_warnings": True,
            "extract_flat": "in_playlist",
            "skip_download": True,
            "socket_timeout": 8,
            "ignoreerrors": True,
        }
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(f"ytsearch{fetch_n}:{q}", download=False)
        entries = (info or {}).get("entries") or []
    except Exception as exc:
        return [], f"yt_dlp search failed ({type(exc).__name__}): {exc}"

    rows: list[dict[str, Any]] = []
    for e in entries:
        if not isinstance(e, dict):
            continue
        vid = str(e.get("id") or "").strip()
        title = str(e.get("title") or "").strip()[:240]
        if not vid or not title:
            continue
        url = str(e.get("url") or f"https://www.youtube.com/watch?v={vid}").strip()
        if not url.startswith("http"):
            url = f"https://www.youtube.com/watch?v={vid}"
        thumbs = e.get("thumbnails") or []
        thumb_url = None
        if isinstance(thumbs, list) and thumbs:
            last_t = thumbs[-1]
            if isinstance(last_t, dict):
                thumb_url = last_t.get("url")
        if not thumb_url:
            thumb_url = f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"
        views = e.get("view_count")
        dur = e.get("duration")
        author = str(e.get("channel") or e.get("uploader") or "").strip()[:80] or None
        rows.append(
            {
                "platform": "YouTube",
                "source_id": f"yt:video:{vid}",
                "title": title,
                "market": market,
                "language": language,
                "category": category,
                "metrics": {
                    "views": int(views) if isinstance(views, (int, float)) and views >= 0 else None,
                    "likes": None,
                },
                "thumbnail_url": thumb_url,
                "summary": f"YouTube 精准检索「{q}」· 频道：{author or '创作者'}",
                "author": author,
                "duration_s": int(dur) if isinstance(dur, (int, float)) and dur > 0 else None,
                "published_at": None,
                "source_receipt": url,
                "collection_scope": "yt_dlp_targeted_search",
            }
        )
    return rows, None


def is_noise_entry(
    title: str,
    summary: str | None = None,
    platform: str | None = None,
    *,
    cfg: dict[str, Any] | None = None,
    extra_exclude_keywords: list[str] | None = None,
    include_news_search: bool = False,
) -> bool:
    """Return True if a candidate is unrelated sports/politics/news noise."""
    plat_lo = (platform or "").strip().lower()
    if not include_news_search and ("googletrends" in plat_lo or "google trends" in plat_lo):
        return True
    conf = cfg if cfg is not None else load_trend_sources_config()
    blocklist = list((conf.get("noise_filter_defaults") or {}).get("exclude_keywords") or [])
    for kw in extra_exclude_keywords or []:
        k = kw.strip()
        if k:
            blocklist.append(k)
    haystack = f"{title or ''} {summary or ''}".lower()
    for term in blocklist:
        t = str(term).strip().lower()
        if not t:
            continue
        if re.fullmatch(r"[a-z0-9 ]+", t):
            if re.search(rf"(?<![a-z0-9]){re.escape(t)}(?![a-z0-9])", haystack):
                return True
        elif t in haystack:
            return True
    return False


def _platform_matches(row_platform: str, allowed_platforms: list[str] | None) -> bool:
    if not allowed_platforms:
        return True
    rp = (row_platform or "").strip().lower()
    for ap in allowed_platforms:
        a = ap.strip().lower()
        if not a:
            continue
        if rp == a or rp.startswith(a) or a in rp:
            return True
    return False


def filter_and_rank_trends(
    rows: list[dict[str, Any]],
    *,
    cfg: dict[str, Any] | None = None,
    keywords: str | None = None,
    exclude_keywords: list[str] | None = None,
    platforms: list[str] | None = None,
    min_views: int = 0,
    min_duration_s: int = 0,
    max_duration_s: int = 0,
    exclude_noise: bool = True,
    include_news_search: bool = False,
    limit: int = 16,
) -> dict[str, Any]:
    """Filter raw candidates by noise rules, platform, views, duration & keywords, then rank by views & match."""
    conf = cfg if cfg is not None else load_trend_sources_config()
    kw_tokens = [tok.strip().lower() for tok in re.split(r"[\s,，;；/]+", keywords or "") if tok.strip()]
    dropped = {"noise": 0, "platform": 0, "low_views": 0, "duration": 0, "keyword": 0, "duplicate": 0}
    seen: set[tuple[str, str]] = set()
    scored: list[tuple[tuple[int, int, int], dict[str, Any]]] = []

    for row in rows:
        plat = str(row.get("platform") or "")
        sid = str(row.get("source_id") or row.get("title") or "")
        dedup_key = (plat.lower(), sid.lower())
        if dedup_key in seen:
            dropped["duplicate"] += 1
            continue
        seen.add(dedup_key)

        if not _platform_matches(plat, platforms):
            dropped["platform"] += 1
            continue

        title = str(row.get("title") or "")
        summary = str(row.get("summary") or "")
        if exclude_noise and is_noise_entry(
            title,
            summary,
            plat,
            cfg=conf,
            extra_exclude_keywords=exclude_keywords,
            include_news_search=include_news_search,
        ):
            dropped["noise"] += 1
            continue

        metrics = row.get("metrics") or {}
        views = metrics.get("views")
        views_int = int(views) if isinstance(views, (int, float)) else None
        if min_views > 0 and (views_int is None or views_int < min_views):
            dropped["low_views"] += 1
            continue

        dur = row.get("duration_s")
        dur_int = int(dur) if isinstance(dur, (int, float)) and dur > 0 else None
        if min_duration_s > 0 and dur_int is not None and dur_int < min_duration_s:
            dropped["duration"] += 1
            continue
        if max_duration_s > 0 and dur_int is not None and dur_int > max_duration_s:
            dropped["duration"] += 1
            continue

        hay = f"{title} {summary} {row.get('category') or ''}".lower()
        kw_hits = sum(1 for tk in kw_tokens if tk in hay)
        # Keep targeted yt_dlp search results even if title uses synonyms; require keyword hit for generic feed rows
        is_targeted = row.get("collection_scope") == "yt_dlp_targeted_search"
        if kw_tokens and kw_hits == 0 and not is_targeted:
            dropped["keyword"] += 1
            continue

        rank_key = (
            1 if is_targeted else 0,
            kw_hits,
            views_int if views_int is not None else 0,
        )
        scored.append((rank_key, row))

    scored.sort(key=lambda pair: pair[0], reverse=True)
    # Round-robin across platforms so multi-platform pulls (e.g. Bilibili + YouTube on CN) aren't monopolized by 1 source
    by_plat: dict[str, list[dict[str, Any]]] = {}
    for _, item in scored:
        pk = str(item.get("platform") or "other").split("/", 1)[0].strip().lower()
        by_plat.setdefault(pk, []).append(item)
    accepted: list[dict[str, Any]] = []
    buckets = list(by_plat.values())
    idx = 0
    while len(accepted) < limit and buckets:
        next_buckets: list[list[dict[str, Any]]] = []
        for b in buckets:
            if idx < len(b) and len(accepted) < limit:
                accepted.append(b[idx])
            if idx + 1 < len(b):
                next_buckets.append(b)
        buckets = next_buckets
        idx += 1
    filtered_out = sum(v for k, v in dropped.items() if k != "duplicate")
    return {
        "rows": accepted,
        "filtered_out_count": filtered_out,
        "dropped_summary": dropped,
    }
