"""Global Multi-Platform Publish Viewership Monitor (SQLite-backed, SSRF-guarded, same-snapshot analytics)."""
from __future__ import annotations

import ipaddress, json, os, re, shutil, socket, subprocess, uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from adapters.studio_config import load_studio_settings
from narralume_controller.models import PublishMonitorModel, PublishSnapshotModel

_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
_DEFAULT_DOMAINS = ("youtube.com", "youtu.be", "tiktok.com", "douyin.com", "iesdouyin.com", "bilibili.com", "b23.tv", "vimeo.com", "instagram.com", "kuaishou.com", "xiaohongshu.com", "xhslink.com", "x.com", "twitter.com")


def _now_dt() -> datetime:
    return datetime.now(timezone.utc)


def _parse_iso(ts: str | datetime | None) -> datetime | None:
    if isinstance(ts, datetime):
        return ts if ts.tzinfo else ts.replace(tzinfo=timezone.utc)
    if not ts:
        return None
    try:
        dt = datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except Exception:
        return None


def _to_int(val: Any) -> int | None:
    if val is None or isinstance(val, bool) or val == "":
        return None
    try:
        n = int(float(val))
        return n if n >= 0 else None
    except Exception:
        return None


def _to_float(val: Any) -> float | None:
    if val is None or isinstance(val, bool) or val == "":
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


def _is_non_public_ip(ip_str: str) -> bool:
    try:
        ip = ipaddress.ip_address(ip_str.strip("[]"))
        return bool(ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved or ip.is_unspecified)
    except ValueError:
        return False


def validate_public_publish_url(url: str) -> tuple[bool, str]:
    """Strict SSRF guard: allow only HTTP(S) public allowlisted video platform hosts (blocks loopback/LAN/metadata IPs)."""
    raw = (url or "").strip()
    if not raw or "://" not in raw:
        return True, "station_id_only"
    parsed = urlparse(raw)
    if parsed.scheme.lower() not in {"http", "https"}:
        return False, f"禁止非 HTTP(S) 协议目标: {parsed.scheme}"
    host = (parsed.hostname or "").strip().lower()
    if not host or host in {"localhost", "localhost.localdomain"} or host.endswith((".local", ".internal", ".lan")):
        return False, f"禁止访问本机或内网主机: {host or '<empty>'}"
    if _is_non_public_ip(host):
        return False, f"禁止访问私网/回环/保留 IP 地址: {host}"
    allowed = list((load_studio_settings().get("publish_monitor") or {}).get("allowed_domains") or _DEFAULT_DOMAINS)
    if not any(host == d or host.endswith(f".{d}") for d in allowed):
        return False, f"域名 `{host}` 不在允许采集的公开视频平台白名单内"
    try:
        for info in socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80), type=socket.SOCK_STREAM):
            if _is_non_public_ip(str(info[4][0])):
                return False, f"域名 `{host}` 解析到非公网地址，已拦截 SSRF"
    except OSError:
        pass
    return True, "ok"


def detect_platform_and_id(url: str, hint_platform: str | None = None) -> tuple[str, str]:
    u, low = (url or "").strip(), (url or "").strip().lower()
    if m := re.search(r"(?:youtu\.be/|youtube\.com/(?:watch\?v=|shorts/|embed/))([A-Za-z0-9_-]{6,20})", u):
        return ("YouTube Shorts" if "/shorts/" in low else "YouTube"), m.group(1)
    if m := re.search(r"(BV[0-9A-Za-z]{8,14})", u):
        return "Bilibili", m.group(1)
    for needle, label, pat in (
        ("tiktok.com", "TikTok", r"/video/(\d+)"), ("douyin.com", "抖音", r"/video/(\d+)"), ("iesdouyin.com", "抖音", r"/video/(\d+)"),
        ("instagram.com", "Instagram Reels", r"/(?:reel|p)/([A-Za-z0-9_-]+)"), ("vimeo.com", "Vimeo", r"vimeo\.com/(?:video/)?(\d+)"),
        ("kuaishou.com", "快手", r"short-video/([A-Za-z0-9_-]+)"), ("xiaohongshu.com", "小红书", r"/explore/([A-Za-z0-9_-]+)"),
        ("xhslink.com", "小红书", r"/([A-Za-z0-9_-]+)$"), ("x.com/", "X", r"/status/(\d+)"), ("twitter.com/", "X", r"/status/(\d+)"),
    ):
        if needle in low:
            m = re.search(pat, u)
            return label, m.group(1) if m else u[-24:]
    return (hint_platform or "其他平台"), (u[-24:] or f"pub-{uuid.uuid4().hex[:8]}")


def _probe_with_yt_dlp(url: str) -> dict[str, Any] | None:
    try:
        import yt_dlp  # type: ignore

        with yt_dlp.YoutubeDL({"quiet": True, "no_warnings": True, "skip_download": True, "noplaylist": True, "socket_timeout": 10}) as ydl:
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
        return json.loads(proc.stdout.strip()) if proc.returncode == 0 and proc.stdout.strip().startswith("{") else None
    except Exception:
        return None


def probe_published_video_metrics(url: str, *, platform_hint: str | None = None, timeout_s: float = 10.0) -> dict[str, Any]:
    """Fetch genuine publicly visible stats for an allowlisted public video URL (NEVER fabricates missing metrics)."""
    platform, vid = detect_platform_and_id(url, platform_hint)
    base: dict[str, Any] = {
        "observed_at": _now_dt().isoformat(), "platform": platform, "video_id": vid, "source": "unavailable",
        "metric_status": "PUBLIC_METRIC_UNAVAILABLE", "title": None, "thumbnail_url": None, "duration_s": None,
        "views": None, "likes": None, "comments": None, "shares": None, "favorites": None,
        "retention_3s_pct": None, "completion_rate_pct": None, "note": "",
    }
    if not url or "://" not in url:
        base["note"] = "仅记录站内 ID（未提供公开链接，支持手工补录或导入创作者后台报表）"
        return base
    ok_url, reason = validate_public_publish_url(url)
    if not ok_url:
        raise ValueError(reason)

    headers = {"User-Agent": _UA}
    if platform == "Bilibili" and vid.startswith("BV"):
        try:
            with httpx.Client(timeout=timeout_s, follow_redirects=True, headers=headers) as cli:
                r = cli.get(f"https://api.bilibili.com/x/web-interface/view?bvid={vid}")
            if r.status_code == 200 and (d := (r.json() or {}).get("data") or {}):
                st = d.get("stat") or {}
                pic = str(d.get("pic") or "").replace("http://", "https://", 1)
                return {**base, "source": "bilibili_public_api", "metric_status": "LIVE_OBSERVED", "title": d.get("title"), "thumbnail_url": pic or None, "duration_s": _to_int(d.get("duration")), "views": _to_int(st.get("view")), "likes": _to_int(st.get("like")), "comments": _to_int(st.get("reply")), "shares": _to_int(st.get("share")), "favorites": _to_int(st.get("favorite")), "note": "已通过 B 站公开接口实时拉取"}
        except Exception as exc:
            base["note"] = f"B 站接口暂不可达：{type(exc).__name__}"

    if platform == "Vimeo" and vid.isdigit():
        try:
            with httpx.Client(timeout=timeout_s, follow_redirects=True, headers=headers) as cli:
                r = cli.get(f"https://vimeo.com/api/v2/video/{vid}.json")
            if r.status_code == 200 and isinstance(r.json(), list) and r.json():
                it = r.json()[0]
                return {**base, "source": "vimeo_public_api", "metric_status": "LIVE_OBSERVED", "title": it.get("title"), "thumbnail_url": it.get("thumbnail_large") or it.get("thumbnail_medium"), "duration_s": _to_int(it.get("duration")), "views": _to_int(it.get("stats_number_of_plays")), "likes": _to_int(it.get("stats_number_of_likes")), "comments": _to_int(it.get("stats_number_of_comments")), "note": "已通过 Vimeo 公开接口实时拉取"}
        except Exception as exc:
            base["note"] = f"Vimeo 接口暂不可达：{type(exc).__name__}"

    yt_key = os.getenv("NARRALUME_YOUTUBE_API_KEY", "").strip()
    if platform.startswith("YouTube") and yt_key and vid:
        try:
            with httpx.Client(timeout=timeout_s, headers=headers) as cli:
                r = cli.get("https://www.googleapis.com/youtube/v3/videos", params={"part": "snippet,statistics,contentDetails", "id": vid, "key": yt_key})
            if r.status_code == 200 and (items := (r.json() or {}).get("items") or []):
                sn, st = items[0].get("snippet") or {}, items[0].get("statistics") or {}
                turl = ((sn.get("thumbnails") or {}).get("high") or (sn.get("thumbnails") or {}).get("default") or {}).get("url")
                return {**base, "source": "youtube_data_api_v3", "metric_status": "LIVE_OBSERVED", "title": sn.get("title"), "thumbnail_url": turl, "views": _to_int(st.get("viewCount")), "likes": _to_int(st.get("likeCount")), "comments": _to_int(st.get("commentCount")), "note": "已通过 YouTube Data API v3 实时拉取"}
        except Exception:
            pass

    if info := _probe_with_yt_dlp(url):
        views, likes, comments, shares = _to_int(info.get("view_count")), _to_int(info.get("like_count")), _to_int(info.get("comment_count")), _to_int(info.get("repost_count") or info.get("share_count"))
        got_any = any(v is not None for v in (views, likes, comments, shares))
        return {**base, "source": "yt_dlp_metadata", "metric_status": "LIVE_OBSERVED" if got_any else "LOGIN_OR_CREATOR_CENTER_REQUIRED", "title": info.get("title") or info.get("fulltitle"), "thumbnail_url": info.get("thumbnail"), "duration_s": _to_int(info.get("duration")), "views": views, "likes": likes, "comments": comments, "shares": shares, "note": "已通过 yt-dlp 公开元数据实时读取" if got_any else "目标平台公开页未暴露播放量，请在创作者后台导出 CSV 或补录"}

    if platform.startswith("YouTube"):
        try:
            with httpx.Client(timeout=timeout_s, headers=headers) as cli:
                r = cli.get("https://www.youtube.com/oembed", params={"url": url, "format": "json"})
            if r.status_code == 200 and (oe := r.json() or {}):
                return {**base, "source": "youtube_oembed", "metric_status": "OEMBED_ONLY_REQUIRES_YTDLP_OR_API_KEY", "title": oe.get("title"), "thumbnail_url": oe.get("thumbnail_url"), "note": "已验证标题与封面；配置 yt-dlp 或 YouTube API Key 可拉取播放量"}
        except Exception:
            pass

    return {**base, "metric_status": "LOGIN_OR_CREATOR_CENTER_REQUIRED", "note": f"{platform} 公开页未返回播放数据，请导入创作者中心 CSV 或手动补录"}


def compute_monitor_analytics(snapshots: list[dict[str, Any]]) -> dict[str, Any]:
    """Compute velocity, same-snapshot engagement, counter-adjustment detection, and per-metric provenance."""
    cfg = load_studio_settings().get("publish_monitor") or {}
    vph_thr, views_thr, comp_thr = float(cfg.get("breakout_views_per_hour", 500)), int(cfg.get("breakout_total_views", 50000)), float(cfg.get("breakout_min_completion_pct", 35.0))
    ordered = sorted(snapshots or [], key=lambda s: str(s.get("observed_at") or ""))
    latest = ordered[-1] if ordered else {}
    view_pts = [(s, _to_int(s.get("views"))) for s in ordered if _to_int(s.get("views")) is not None]

    def _latest(key: str, conv: Any) -> tuple[Any, dict[str, Any] | None]:
        for s in reversed(ordered):
            if (v := conv(s.get(key))) is not None:
                return v, {"value": v, "observed_at": s.get("observed_at"), "source": s.get("source"), "metric_status": s.get("metric_status")}
        return None, None

    latest_views, prov_views = _latest("views", _to_int)
    latest_likes, prov_likes = _latest("likes", _to_int)
    latest_comments, prov_comments = _latest("comments", _to_int)
    latest_shares, prov_shares = _latest("shares", _to_int)
    ret3, prov_ret3 = _latest("retention_3s_pct", _to_float)
    comp, prov_comp = _latest("completion_rate_pct", _to_float)

    delta_views: int | None = None
    views_per_hour: float | None = None
    elapsed_hrs, counter_adjusted = 0.0, False
    if len(view_pts) >= 2:
        (prev_s, prev_v), (cur_s, cur_v) = view_pts[-2], view_pts[-1]
        assert prev_v is not None and cur_v is not None
        delta_views = cur_v - prev_v
        t0, t1 = _parse_iso(prev_s.get("observed_at")), _parse_iso(cur_s.get("observed_at"))
        elapsed_hrs = ((t1 - t0).total_seconds() / 3600.0) if (t0 and t1 and t1 > t0) else 1.0
        if delta_views < 0:
            counter_adjusted, views_per_hour = True, 0.0
        else:
            views_per_hour = round(delta_views / max(0.05, elapsed_hrs), 1)

    eng_pct: float | None = None
    eng_basis: dict[str, Any] | None = None
    for s in reversed(ordered):
        sv = _to_int(s.get("views"))
        if sv and sv > 0:
            sl, sc, sh = _to_int(s.get("likes")), _to_int(s.get("comments")), _to_int(s.get("shares"))
            if any(x is not None for x in (sl, sc, sh)):
                eng_pct = round(((sl or 0) + (sc or 0) + (sh or 0)) / sv * 100.0, 2)
                eng_basis = {"observed_at": s.get("observed_at"), "source": s.get("source"), "views": sv}
                break

    if latest_views is None:
        alert = "needs_manual_stats"
    elif counter_adjusted:
        alert = "counter_adjusted"
    elif (views_per_hour is not None and views_per_hour >= vph_thr) or (len(view_pts) >= 2 and (delta_views or 0) > 0 and latest_views >= views_thr and comp is not None and comp >= comp_thr):
        alert = "breakout"
    elif views_per_hour is not None and views_per_hour <= 5 and len(view_pts) >= 2 and elapsed_hrs >= 0.5:
        alert = "stalled"
    else:
        alert = "steady" if len(view_pts) >= 2 else "tracking"

    return {
        "snapshot_count": len(ordered), "latest_views": latest_views, "latest_likes": latest_likes, "latest_comments": latest_comments, "latest_shares": latest_shares,
        "engagement_rate_pct": eng_pct, "engagement_basis": eng_basis, "delta_views": delta_views, "views_per_hour": views_per_hour, "counter_adjusted": counter_adjusted,
        "retention_3s_pct": ret3, "completion_rate_pct": comp, "alert_level": alert, "last_checked_at": latest.get("observed_at"), "metric_status": latest.get("metric_status") or "PENDING",
        "metric_provenance": {"views": prov_views, "likes": prov_likes, "comments": prov_comments, "shares": prov_shares, "retention_3s_pct": prov_ret3, "completion_rate_pct": prov_comp},
        "sparkline": [{"t": str(s.get("observed_at") or "")[:16], "v": v} for s, v in view_pts[-16:]],
    }


def append_snapshot_db(db: Session, mon: PublishMonitorModel, snap: dict[str, Any], *, sync_feedback: bool = True) -> PublishSnapshotModel:
    row = PublishSnapshotModel(
        monitor_id=mon.id, observed_at=_parse_iso(snap.get("observed_at")) or _now_dt(), platform=str(snap.get("platform") or mon.platform),
        video_id=str(snap.get("video_id") or mon.video_id), source=str(snap.get("source") or "unavailable"), metric_status=str(snap.get("metric_status") or "PENDING"),
        title=snap.get("title"), thumbnail_url=snap.get("thumbnail_url"), duration_s=_to_int(snap.get("duration_s")), views=_to_int(snap.get("views")),
        likes=_to_int(snap.get("likes")), comments=_to_int(snap.get("comments")), shares=_to_int(snap.get("shares")), favorites=_to_int(snap.get("favorites")),
        retention_3s_pct=_to_float(snap.get("retention_3s_pct")), completion_rate_pct=_to_float(snap.get("completion_rate_pct") if snap.get("completion_rate_pct") is not None else snap.get("completion_rate")),
        metric_definitions=dict(snap.get("metric_definitions") or {}), note=str(snap.get("note") or ""),
    )
    db.add(row)
    if sync_feedback and (mon.run_id or mon.recipe_id) and (row.views is not None or row.completion_rate_pct is not None):
        from narralume_controller.routers.v3_viral_factory import sync_publish_snapshot_feedback

        sync_publish_snapshot_feedback(db, mon, snap)
    return row


def serialize_monitor_db(db: Session, mon: PublishMonitorModel) -> dict[str, Any]:
    snaps = [
        {"id": s.id, "observed_at": s.observed_at.isoformat() if s.observed_at else _now_dt().isoformat(), "platform": s.platform, "video_id": s.video_id, "source": s.source, "metric_status": s.metric_status, "title": s.title, "thumbnail_url": s.thumbnail_url, "duration_s": s.duration_s, "views": s.views, "likes": s.likes, "comments": s.comments, "shares": s.shares, "favorites": s.favorites, "retention_3s_pct": s.retention_3s_pct, "completion_rate_pct": s.completion_rate_pct, "note": s.note}
        for s in db.scalars(select(PublishSnapshotModel).where(PublishSnapshotModel.monitor_id == mon.id).order_by(PublishSnapshotModel.observed_at)).all()
    ]
    return {
        "id": mon.id, "url": mon.url, "platform": mon.platform, "video_id": mon.video_id, "market": mon.market, "title": mon.title, "title_locked": mon.title_locked,
        "thumbnail_url": mon.thumbnail_url, "project_id": mon.project_id, "run_id": mon.run_id, "revision_id": mon.revision_id, "variant_id": mon.variant_id,
        "recipe_id": mon.recipe_id, "hook_label": mon.hook_label, "auto_poll": mon.auto_poll, "poll_interval_minutes": mon.poll_interval_minutes, "auth_state": mon.auth_state,
        "created_at": mon.created_at.isoformat() if mon.created_at else None, "last_polled_at": mon.last_polled_at.isoformat() if mon.last_polled_at else None,
        "snapshots": snaps, "analytics": compute_monitor_analytics(snaps),
    }


def migrate_legacy_json_monitors(db: Session, data_dir: Path) -> int:
    fp = data_dir / "publish_monitors.json"
    if not fp.is_file() or db.scalar(select(PublishMonitorModel.id).limit(1)) is not None:
        return 0
    try:
        items = list((json.loads(fp.read_text(encoding="utf-8")) or {}).get("items") or [])
    except Exception:
        return 0
    imported = 0
    for it in items:
        mid = str(it.get("id") or f"mon-{uuid.uuid4().hex[:10]}")
        if db.get(PublishMonitorModel, mid):
            continue
        mon = PublishMonitorModel(id=mid, url=str(it.get("url") or ""), platform=str(it.get("platform") or "其他平台"), video_id=str(it.get("video_id") or ""), market=str(it.get("market") or "US").upper(), title=str(it.get("title") or mid), title_locked=bool(it.get("title_locked", False)), thumbnail_url=it.get("thumbnail_url"), project_id=it.get("project_id"), variant_id=it.get("variant_id"), hook_label=it.get("hook_label"), auto_poll=bool(it.get("auto_poll", True)), poll_interval_minutes=max(15, int(it.get("poll_interval_minutes") or 60)), created_at=_parse_iso(it.get("created_at")) or _now_dt(), last_polled_at=_parse_iso(it.get("last_polled_at")))
        db.add(mon)
        db.flush()
        for sn in it.get("snapshots") or []:
            append_snapshot_db(db, mon, sn, sync_feedback=False)
        imported += 1
    db.flush()
    try:
        fp.rename(fp.with_suffix(".json.migrated"))
    except Exception:
        pass
    return imported


def poll_due_publish_monitors_db(db: Session, *, max_per_tick: int = 5) -> int:
    now = _now_dt()
    rows = db.scalars(select(PublishMonitorModel).where(PublishMonitorModel.auto_poll.is_(True)).order_by(PublishMonitorModel.last_polled_at.asc().nullsfirst())).all()
    polled = 0
    for mon in rows:
        if polled >= max_per_tick or not (mon.url or "").startswith(("http://", "https://")):
            continue
        if mon.last_polled_at and (last_dt := _parse_iso(mon.last_polled_at)) and (now - last_dt).total_seconds() < max(15, int(mon.poll_interval_minutes or 60)) * 60:
            continue
        try:
            snap = probe_published_video_metrics(mon.url, platform_hint=mon.platform)
        except ValueError:
            continue
        append_snapshot_db(db, mon, snap)
        mon.last_polled_at = _parse_iso(snap["observed_at"]) or now
        if snap.get("title") and not mon.title_locked:
            mon.title = str(snap["title"])[:255]
        if snap.get("thumbnail_url"):
            mon.thumbnail_url = str(snap["thumbnail_url"])
        polled += 1
    return polled
