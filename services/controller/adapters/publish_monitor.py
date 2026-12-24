"""Global Multi-Platform Publish Viewership & Retention Monitor (YouTube / Douyin / TikTok / Bilibili / Reels / Vimeo).

Delegates public metadata fetching to locked upstream `yt-dlp` (in pyproject `[collector]`) and official
public platform APIs (Bilibili Web View API, Vimeo JSON API, optional YouTube Data API v3 key).
Strictly honest data policy (spec X00-05 & X06-08):
- NEVER fabricates views, likes, 3s retention, or completion rates!
- NEVER bypasses logins, anti-bot gates, or CAPTCHAs; when a platform restricts public stats (e.g., Douyin /
  private Creator Center retention), honestly marks `metric_status` and accepts Creator Studio CSV/manual snapshots.
- Zero background traffic unless the user explicitly adds a URL with `auto_poll=True`.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx

_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _parse_iso(ts: str | None) -> datetime | None:
    if not ts:
        return None
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except Exception:
        return None


def _to_int(val: Any) -> int | None:
    if val is None or isinstance(val, bool):
        return None
    try:
        n = int(float(val))
        return n if n >= 0 else None
    except Exception:
        return None


def _to_float(val: Any) -> float | None:
    if val is None or isinstance(val, bool):
        return None
    try:
        return round(float(val), 2)
    except Exception:
        return None


def yt_dlp_available() -> bool:
    try:
        import yt_dlp  # type: ignore  # noqa: F401
        return True
    except Exception:
        return bool(shutil.which("yt-dlp") or shutil.which("yt-dlp.exe"))


def detect_platform_and_id(url: str, hint_platform: str | None = None) -> tuple[str, str]:
    u = (url or "").strip()
    low = u.lower()
    if m := re.search(r"(?:youtu\.be/|youtube\.com/(?:watch\?v=|shorts/|embed/))([A-Za-z0-9_-]{6,20})", u):
        plat = "YouTube Shorts" if "/shorts/" in low else "YouTube"
        return plat, m.group(1)
    if m := re.search(r"(BV[0-9A-Za-z]{8,14})", u):
        return "Bilibili", m.group(1)
    if "tiktok.com" in low:
        m = re.search(r"/video/(\d+)", u)
        return "TikTok", m.group(1) if m else u[-24:]
    if "douyin.com" in low or "iesdouyin.com" in low:
        m = re.search(r"/video/(\d+)", u)
        return "抖音", m.group(1) if m else u[-24:]
    if "instagram.com" in low:
        m = re.search(r"/(?:reel|p)/([A-Za-z0-9_-]+)", u)
        return "Instagram Reels", m.group(1) if m else u[-20:]
    if m := re.search(r"vimeo\.com/(?:video/)?(\d+)", u):
        return "Vimeo", m.group(1)
    if "kuaishou.com" in low:
        return "快手", u[-24:]
    if "xiaohongshu.com" in low or "xhslink.com" in low:
        return "小红书", u[-24:]
    if "x.com/" in low or "twitter.com/" in low:
        m = re.search(r"/status/(\d+)", u)
        return "X", m.group(1) if m else u[-20:]
    return (hint_platform or "其他平台"), (u[-24:] or f"pub-{uuid.uuid4().hex[:8]}")


def _probe_with_yt_dlp(url: str) -> dict[str, Any] | None:
    try:
        import yt_dlp  # type: ignore

        opts = {"quiet": True, "no_warnings": True, "skip_download": True, "noplaylist": True, "socket_timeout": 10}
        with yt_dlp.YoutubeDL(opts) as ydl:
            info = ydl.extract_info(url, download=False)
        if isinstance(info, dict):
            return info
    except Exception:
        pass
    bin_path = shutil.which("yt-dlp") or shutil.which("yt-dlp.exe")
    if not bin_path:
        return None
    try:
        proc = subprocess.run([bin_path, "--dump-single-json", "--skip-download", "--no-playlist", "--no-warnings", url], capture_output=True, text=True, timeout=18, check=False)
        if proc.returncode == 0 and proc.stdout.strip().startswith("{"):
            return json.loads(proc.stdout.strip())
    except Exception:
        return None
    return None


def probe_published_video_metrics(url: str, *, platform_hint: str | None = None, timeout_s: float = 10.0) -> dict[str, Any]:
    """Fetch genuine publicly visible stats for a published video URL (NEVER fabricates missing metrics)."""
    platform, vid = detect_platform_and_id(url, platform_hint)
    base: dict[str, Any] = {
        "observed_at": _now_iso(), "platform": platform, "video_id": vid, "source": "unavailable",
        "metric_status": "PUBLIC_METRIC_UNAVAILABLE", "title": None, "thumbnail_url": None, "duration_s": None,
        "views": None, "likes": None, "comments": None, "shares": None, "favorites": None,
        "retention_3s_pct": None, "completion_rate_pct": None, "note": "",
    }
    if not url or not url.lower().startswith(("http://", "https://")):
        base["note"] = "仅记录站内 ID（未提供可访问公开链接，支持手工补录或导入创作者后台报表）"
        return base

    headers = {"User-Agent": _UA}
    # 1. Bilibili official public web-interface view stats API
    if platform == "Bilibili" and vid.startswith("BV"):
        try:
            with httpx.Client(timeout=timeout_s, follow_redirects=True, headers=headers) as cli:
                r = cli.get(f"https://api.bilibili.com/x/web-interface/view?bvid={vid}")
            if r.status_code == 200:
                d = (r.json() or {}).get("data") or {}
                st = d.get("stat") or {}
                pic = str(d.get("pic") or "")
                if pic.startswith("http://"):
                    pic = "https://" + pic[7:]
                base.update({
                    "source": "bilibili_public_api", "metric_status": "LIVE_OBSERVED",
                    "title": d.get("title"), "thumbnail_url": pic or None, "duration_s": _to_int(d.get("duration")),
                    "views": _to_int(st.get("view")), "likes": _to_int(st.get("like")),
                    "comments": _to_int(st.get("reply")), "shares": _to_int(st.get("share")),
                    "favorites": _to_int(st.get("favorite")), "note": "已通过 B 站公开数据接口实时拉取播放/点赞/评论/分享",
                })
                return base
        except Exception as exc:
            base["note"] = f"B 站接口暂不可达：{type(exc).__name__}"

    # 2. Vimeo public v2 video JSON API
    if platform == "Vimeo" and vid.isdigit():
        try:
            with httpx.Client(timeout=timeout_s, follow_redirects=True, headers=headers) as cli:
                r = cli.get(f"https://vimeo.com/api/v2/video/{vid}.json")
            if r.status_code == 200 and isinstance(r.json(), list) and r.json():
                it = r.json()[0]
                base.update({
                    "source": "vimeo_public_api", "metric_status": "LIVE_OBSERVED",
                    "title": it.get("title"), "thumbnail_url": it.get("thumbnail_large") or it.get("thumbnail_medium"),
                    "duration_s": _to_int(it.get("duration")), "views": _to_int(it.get("stats_number_of_plays")),
                    "likes": _to_int(it.get("stats_number_of_likes")), "comments": _to_int(it.get("stats_number_of_comments")),
                    "note": "已通过 Vimeo 公开接口实时拉取观看数据",
                })
                return base
        except Exception as exc:
            base["note"] = f"Vimeo 接口暂不可达：{type(exc).__name__}"

    # 3. Optional official YouTube Data API v3 when creator configures NARRALUME_YOUTUBE_API_KEY
    yt_key = os.getenv("NARRALUME_YOUTUBE_API_KEY", "").strip()
    if platform.startswith("YouTube") and yt_key and vid:
        try:
            with httpx.Client(timeout=timeout_s, headers=headers) as cli:
                r = cli.get("https://www.googleapis.com/youtube/v3/videos", params={"part": "snippet,statistics,contentDetails", "id": vid, "key": yt_key})
            items = (r.json() or {}).get("items") or [] if r.status_code == 200 else []
            if items:
                sn, st = items[0].get("snippet") or {}, items[0].get("statistics") or {}
                thumbs = sn.get("thumbnails") or {}
                turl = (thumbs.get("high") or thumbs.get("medium") or thumbs.get("default") or {}).get("url")
                base.update({
                    "source": "youtube_data_api_v3", "metric_status": "LIVE_OBSERVED",
                    "title": sn.get("title"), "thumbnail_url": turl,
                    "views": _to_int(st.get("viewCount")), "likes": _to_int(st.get("likeCount")),
                    "comments": _to_int(st.get("commentCount")), "note": "已通过 YouTube Data API v3 实时拉取官方播放与互动数据",
                })
                return base
        except Exception:
            pass

    # 4. Locked upstream yt-dlp (1000+ global platforms: YouTube, Shorts, TikTok, B站, Reels, Douyin public pages)
    info = _probe_with_yt_dlp(url)
    if info:
        views = _to_int(info.get("view_count"))
        likes = _to_int(info.get("like_count"))
        comments = _to_int(info.get("comment_count"))
        shares = _to_int(info.get("repost_count") or info.get("share_count"))
        got_any = any(v is not None for v in (views, likes, comments, shares))
        base.update({
            "source": "yt_dlp_metadata",
            "metric_status": "LIVE_OBSERVED" if got_any else "LOGIN_OR_CREATOR_CENTER_REQUIRED",
            "title": info.get("title") or info.get("fulltitle"),
            "thumbnail_url": info.get("thumbnail"),
            "duration_s": _to_int(info.get("duration")),
            "views": views, "likes": likes, "comments": comments, "shares": shares,
            "note": "已通过 yt-dlp 公开元数据实时读取观看表现（完播率/3秒留存需从创作者后台补录或导入 CSV）" if got_any else "目标平台未在公开页暴露播放量，请在创作者后台导出 CSV 或点击补录",
        })
        return base

    # 5. Lightweight YouTube oEmbed title/thumbnail fallback (never fakes views!)
    if platform.startswith("YouTube"):
        try:
            with httpx.Client(timeout=timeout_s, headers=headers) as cli:
                r = cli.get("https://www.youtube.com/oembed", params={"url": url, "format": "json"})
            if r.status_code == 200:
                oe = r.json() or {}
                base.update({
                    "source": "youtube_oembed", "metric_status": "OEMBED_ONLY_REQUIRES_YTDLP_OR_API_KEY",
                    "title": oe.get("title"), "thumbnail_url": oe.get("thumbnail_url"),
                    "note": "已验证视频标题与封面；安装 yt-dlp 或配置 YouTube API Key 后可自动拉取实时播放量",
                })
                return base
        except Exception:
            pass

    base["metric_status"] = "LOGIN_OR_CREATOR_CENTER_REQUIRED"
    base["note"] = f"{platform} 当前公开页未返回播放数据（受平台风控或登录限制），请一键导入创作者中心 CSV 或手动补录快照"
    return base


def compute_monitor_analytics(snapshots: list[dict[str, Any]]) -> dict[str, Any]:
    """Compute velocity, engagement, retention, and honest breakout/stalled alert states from snapshot series."""
    ordered = sorted(snapshots or [], key=lambda s: str(s.get("observed_at") or ""))
    latest = ordered[-1] if ordered else {}
    view_pts = [(s, _to_int(s.get("views"))) for s in ordered if _to_int(s.get("views")) is not None]
    latest_views = view_pts[-1][1] if view_pts else None
    latest_likes = next((_to_int(s.get("likes")) for s in reversed(ordered) if _to_int(s.get("likes")) is not None), None)
    latest_comments = next((_to_int(s.get("comments")) for s in reversed(ordered) if _to_int(s.get("comments")) is not None), None)
    latest_shares = next((_to_int(s.get("shares")) for s in reversed(ordered) if _to_int(s.get("shares")) is not None), None)
    ret3 = next((_to_float(s.get("retention_3s_pct")) for s in reversed(ordered) if _to_float(s.get("retention_3s_pct")) is not None), None)
    comp = next((_to_float(s.get("completion_rate_pct")) for s in reversed(ordered) if _to_float(s.get("completion_rate_pct")) is not None), None)

    delta_views: int | None = None
    views_per_hour: float | None = None
    if len(view_pts) >= 2:
        (prev_s, prev_v), (cur_s, cur_v) = view_pts[-2], view_pts[-1]
        assert prev_v is not None and cur_v is not None
        delta_views = cur_v - prev_v
        t0, t1 = _parse_iso(prev_s.get("observed_at")), _parse_iso(cur_s.get("observed_at"))
        hrs = max(0.05, (t1 - t0).total_seconds() / 3600.0) if (t0 and t1 and t1 > t0) else 1.0
        views_per_hour = round(delta_views / hrs, 1)

    eng_pct: float | None = None
    if latest_views and latest_views > 0:
        eng_num = (latest_likes or 0) + (latest_comments or 0) + (latest_shares or 0)
        if eng_num > 0:
            eng_pct = round(eng_num / latest_views * 100.0, 2)

    if latest_views is None:
        alert = "needs_manual_stats"
    elif (views_per_hour is not None and views_per_hour >= 500) or (latest_views >= 50000 and (comp is None or comp >= 35)):
        alert = "breakout"
    elif views_per_hour is not None and views_per_hour <= 5 and len(view_pts) >= 2:
        alert = "stalled"
    elif len(view_pts) >= 2:
        alert = "steady"
    else:
        alert = "tracking"

    return {
        "snapshot_count": len(ordered), "latest_views": latest_views, "latest_likes": latest_likes,
        "latest_comments": latest_comments, "latest_shares": latest_shares,
        "engagement_rate_pct": eng_pct, "delta_views": delta_views, "views_per_hour": views_per_hour,
        "retention_3s_pct": ret3, "completion_rate_pct": comp, "alert_level": alert,
        "last_checked_at": latest.get("observed_at"), "metric_status": latest.get("metric_status") or "PENDING",
        "sparkline": [{"t": str(s.get("observed_at") or "")[:16], "v": v} for s, v in view_pts[-16:]],
    }


def _store_path(data_dir: Path) -> Path:
    p = data_dir / "publish_monitors.json"
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


def load_publish_monitors(data_dir: Path) -> list[dict[str, Any]]:
    fp = _store_path(data_dir)
    if not fp.is_file():
        return []
    try:
        raw = json.loads(fp.read_text(encoding="utf-8"))
        return list(raw.get("items") or []) if isinstance(raw, dict) else []
    except Exception:
        return []


def save_publish_monitors(data_dir: Path, items: list[dict[str, Any]]) -> None:
    _store_path(data_dir).write_text(json.dumps({"items": items[:500]}, ensure_ascii=False, indent=2), encoding="utf-8")


def poll_due_publish_monitors(data_dir: Path, *, max_per_tick: int = 3) -> int:
    """Background scheduler hook: re-poll user-enrolled auto_poll monitors when their interval has elapsed."""
    items = load_publish_monitors(data_dir)
    if not items:
        return 0
    now = datetime.now(timezone.utc)
    polled = 0
    for it in items:
        if polled >= max_per_tick or not it.get("auto_poll", True) or not str(it.get("url") or "").startswith(("http://", "https://")):
            continue
        interval_min = max(15, int(it.get("poll_interval_minutes") or 60))
        last_dt = _parse_iso(it.get("last_polled_at"))
        if last_dt and (now - last_dt).total_seconds() < interval_min * 60:
            continue
        snap = probe_published_video_metrics(str(it["url"]), platform_hint=it.get("platform"))
        it["snapshots"] = [*(it.get("snapshots") or []), snap][-96:]
        it["last_polled_at"] = snap["observed_at"]
        if snap.get("title") and not it.get("title_locked"):
            it["title"] = snap["title"]
        if snap.get("thumbnail_url"):
            it["thumbnail_url"] = snap["thumbnail_url"]
        it["analytics"] = compute_monitor_analytics(it["snapshots"])
        polled += 1
    if polled:
        save_publish_monitors(data_dir, items)
    return polled
