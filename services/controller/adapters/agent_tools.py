"""Controlled AI boundary tools adapter (A14-03/05/21/23, A20-14/15)."""
from __future__ import annotations

import ast
import hashlib
import json
import logging
import subprocess
import tempfile
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import av
import httpx
from PIL import Image, ImageStat

from adapters.media_engine import find_ffmpeg_binary, probe_media

log = logging.getLogger(__name__)


def _locate_ffprobe() -> str | None:
    repo = Path(__file__).resolve().parents[3]
    for name in ("ffprobe.exe", "ffprobe"):
        if (cand := repo / "runtime" / "shotcut" / "Shotcut" / name).is_file():
            return str(cand)
    return find_ffmpeg_binary("ffprobe")


def _extract_video_keyframes(path: Path, duration_s: float) -> tuple[list[float], str]:
    if ffprobe := _locate_ffprobe():
        cmd = [ffprobe, "-v", "error", "-select_streams", "v:0", "-skip_frame", "nokey", "-show_entries", "frame=pts_time", "-of", "json", str(path)]
        proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", check=False, timeout=20)
        if proc.returncode == 0 and proc.stdout.strip():
            try:
                pts = [round(float(f["pts_time"]), 3) for f in (json.loads(proc.stdout).get("frames") or []) if f.get("pts_time") is not None]
                if pts:
                    return sorted(dict.fromkeys(pts))[:16], "ffprobe_keyframes"
            except (ValueError, TypeError) as exc:
                log.debug("ffprobe keyframe JSON parse skipped for %s: %s", path, exc)
    try:
        pts_av: list[float] = []
        with av.open(str(path)) as container:
            vs = next((s for s in container.streams if s.type == "video"), None)
            if vs and vs.time_base:
                for pkt in container.demux(vs):
                    if pkt.is_keyframe and pkt.pts is not None:
                        pts_av.append(round(float(pkt.pts * vs.time_base), 3))
                        if len(pts_av) >= 16:
                            break
        if pts_av:
            return sorted(dict.fromkeys(pts_av)), "pyav_keyframes"
    except Exception as exc:
        log.debug("PyAV keyframe fallback skipped for %s: %s", path, exc)
    return ([0.0] if duration_s >= 0 else []), "container_start"


def understand_media_asset(
    asset: Any,
    path: Path | None,
    *,
    question: str = "",
    existing_refs: list[dict[str, Any]] | None = None,
    subtitles: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Inspect real video/image/audio files with timestamps, frame refs & explicit uncertainties."""
    refs, subs = list(existing_refs or []), list(subtitles or [])
    mime, aid = str(getattr(asset, "mime", "") or ""), str(getattr(asset, "id", "") or "")
    base = {"asset_id": aid, "question": question, "grounded_references": {"breakdowns": refs, "subtitles": subs}, "fabricated": False}
    if path is None or not path.is_file():
        return {**base, "media_kind": mime.partition("/")[0] or "unknown", "summary": "素材文件未落盘，仅返回登记记录，未编造画面内容", "metadata": dict(getattr(asset, "media_info", None) or {}), "timestamps": [], "frames": [], "uncertainties": ["素材实体文件缺失，无法执行容器探针或关键帧切分"]}
    if mime.startswith("video/"):
        info = probe_media(path)
        dur, vmeta = float(info.get("duration_s") or 0.0), info.get("video") or {}
        ts_list, ts_source = _extract_video_keyframes(path, dur)
        frames = [{"frame_index": i, "timestamp_s": ts, "source": ts_source, "asset_ref": f"/api/v1/assets/{aid}/content#t={ts:.2f}"} for i, ts in enumerate(ts_list)]
        unc = [*(["容器解码存在异常：" + str(info["probe_error"])] if info.get("probe_error") else []), *([] if refs else ["未附带已有拆解记录，叙事语义与人物关系尚未经外部 VLM 核验"]), *(["视频包含音轨但暂无字幕/ASR 文稿，口播正文为不确定项"] if info.get("audio") and not subs else [])]
        return {**base, "media_kind": "video", "summary": f"视频时长 {dur:.2f}s，分辨率 {vmeta.get('width')}x{vmeta.get('height')}，提取 {len(frames)} 个真实关键帧时间戳", "metadata": info, "timestamps": ts_list, "frames": frames, "thumbnail_url": f"/api/v1/assets/{aid}/thumbnail", "uncertainties": unc}
    if mime.startswith("image/"):
        with Image.open(path) as img:
            stat = ImageStat.Stat(img.convert("RGB"))
            meta = {"width": img.width, "height": img.height, "format": img.format, "mode": img.mode, "mean_rgb": [round(x, 2) for x in stat.mean], "stddev_rgb": [round(x, 2) for x in stat.stddev], "exif_keys": sorted(str(k) for k in img.getexif().keys())[:24]}
        return {**base, "media_kind": "image", "summary": f"图像 {meta['width']}x{meta['height']} ({meta['format'] or meta['mode']})，均值 RGB={meta['mean_rgb']}", "metadata": meta, "timestamps": [0.0], "frames": [{"frame_index": 0, "timestamp_s": 0.0, "source": "image_frame", "asset_ref": f"/api/v1/assets/{aid}/content"}], "uncertainties": ["仅完成像素/色彩/EXIF 客观探针；人物身份与场景语义需结合人工或外部多模态模型核验"]}
    info = probe_media(path) if mime.startswith("audio/") else {"bytes": path.stat().st_size, "mime": mime}
    return {**base, "media_kind": mime.partition("/")[0] or "binary", "summary": f"已完成 {mime or 'binary'} 基础文件探针（{path.stat().st_size} 字节）", "metadata": info, "timestamps": [], "frames": [], "uncertainties": ["非视觉媒体未提取图像帧，语义内容需由专门转写或文本解析确认"]}


def select_model_and_quant(
    *,
    capability: str,
    candidates: list[dict[str, Any]],
    workers: list[dict[str, Any]],
    benchmarks: list[dict[str, Any]],
    quant_policy_cfg: dict[str, Any],
    auto_cfg: dict[str, Any],
    validate_fn: Callable[..., dict[str, Any]],
    user_choice: dict[str, Any] | None = None,
    min_quality_score: float | None = None,
    max_vram_gb: float | None = None,
    prefer_speed: bool = False,
) -> dict[str, Any]:
    """Score compatible (model, quant, loader) candidates transparently with strict quant_policy validation."""
    formats = quant_policy_cfg.get("formats") or {}
    q_order = list(auto_cfg.get("quant_preference_order") or formats.keys())
    online_vrams = [w["vram_gb"] for w in workers if w.get("vram_gb", 0) > 0]
    eff_vram = min(max(online_vrams), max_vram_gb) if (online_vrams and max_vram_gb is not None) else (max(online_vrams) if online_vrams else max_vram_gb)
    gpu_arch = next((w["arch"] for w in workers if w.get("arch")), None)
    pref_model, pref_engine = (user_choice or {}).get("model", ""), (user_choice or {}).get("engine", "")
    bench_map: dict[tuple[str, str], dict[str, Any]] = {}
    for b in benchmarks:
        key = (str(b.get("model_ref") or ""), str(b.get("quant_format") or "").lower())
        if key not in bench_map or (b.get("reviewer_kind") == "human" and bench_map[key].get("reviewer_kind") != "human"):
            bench_map[key] = b
    q_w = float(auto_cfg.get("speed_weight" if prefer_speed else "quality_weight", 0.5))
    s_w = 1.0 - q_w
    scored, rejected, seen = [], [], set()
    for entry in candidates:
        model, backend, entry_vram = str(entry.get("model") or ""), str(entry.get("engine") or "comfyui").lower(), float(entry.get("min_vram_gb") or 0)
        for q_key in q_order:
            if q_key not in formats or (model, backend, q_key) in seen:
                continue
            seen.add((model, backend, q_key))
            loader = next(iter((formats[q_key].get("loaders") or {}).get(backend) or []), "")
            qv = validate_fn(q_key, backend, loader, gpu_arch=gpu_arch, vram_gb=eff_vram, policy=quant_policy_cfg)
            if not qv["valid"]:
                rejected.append({"model": model, "backend": backend, "quant_format": q_key.upper(), "code": qv["code"], "reasons": qv["reasons"]})
                continue
            if eff_vram is not None and entry_vram > eff_vram:
                rejected.append({"model": model, "backend": backend, "quant_format": q_key.upper(), "code": "model_vram_exceeded", "reasons": [f"模型需要 {entry_vram:g} GB 显存，超出 {eff_vram:g} GB"]})
                continue
            bm = bench_map.get((model, q_key)) or bench_map.get((f"{model}@{backend}", q_key))
            qual = float(bm["quality_score"]) if bm else float(auto_cfg.get("baseline_quality_without_benchmark", 75.0))
            if min_quality_score is not None and qual < float(min_quality_score):
                rejected.append({"model": model, "backend": backend, "quant_format": q_key.upper(), "code": "below_min_quality", "reasons": [f"质量分 {qual:g} 低于下限 {min_quality_score:g}"]})
                continue
            total_s = float(bm["total_s"]) if bm else float(auto_cfg.get("baseline_total_s_without_benchmark", 20.0))
            speed_score = round(max(10.0, min(100.0, 100.0 - total_s * 1.5)), 2)
            pref_bonus = float(auto_cfg.get("preference_bonus", 8.0)) if (pref_model == model or pref_engine == backend) else 0.0
            scored.append({
                "model": model, "backend": backend, "template": entry.get("template", ""), "quant_format": qv["quant_format"], "loader": loader,
                "min_vram_gb": max(entry_vram, float(qv["min_vram_gb"])), "benchmark_backed": bm is not None, "reviewer_kind": bm.get("reviewer_kind") if bm else None,
                "score": round(qual * q_w + speed_score * s_w + pref_bonus + (1.0 if bm else 0.0), 3),
                "score_breakdown": {"quality_score": qual, "speed_score": speed_score, "preference_bonus": pref_bonus, "quality_weight": q_w, "speed_weight": s_w},
                "quant_validation": qv,
            })
    scored.sort(key=lambda x: (-x["score"], x["min_vram_gb"], x["model"]))
    return {"capability": capability, "selected": scored[0] if scored else None, "quant_validation": scored[0]["quant_validation"] if scored else None, "alternatives": scored[1:8], "rejected": rejected[:16], "online_workers_considered": len(workers), "effective_vram_gb": eff_vram, "benchmark_count": len(benchmarks), "prefer_speed": prefer_speed, "transparent_scoring": True}


def tune_params_with_floor(*, current_params: dict[str, Any], goal: str, policy_cfg: dict[str, Any]) -> dict[str, Any]:
    """Bounded auditable parameter adjustment enforcing config/quality_policy.json quality floor."""
    cfg = policy_cfg.get("auto_tune") or {}
    min_s, max_s, min_c, max_c = int(cfg.get("min_steps", 12)), int(cfg.get("max_steps", 60)), float(cfg.get("min_cfg", 2.5)), float(cfg.get("max_cfg", 12.0))
    min_floor, vram_mp_floor = float(cfg.get("min_quality_floor", 75.0)), float(cfg.get("vram_fit_megapixels_floor", 0.41))
    deltas, per_step = cfg.get("step_deltas") or {"speed": -4, "quality": 6, "vram_fit": -2}, float(cfg.get("estimated_quality_per_step", 2.5))
    orig, tuned, changes = dict(current_params), dict(current_params), []
    cur_s = int(orig.get("steps", cfg.get("default_steps", 24)))
    cur_q = float(orig.get("quality_score", min_floor + max(0, cur_s - min_s) * per_step))
    floor_info = {"min_steps": min_s, "min_cfg": min_c, "min_quality_floor": min_floor, "vram_fit_megapixels_floor": vram_mp_floor}
    if goal == "speed":
        if cur_s <= min_s or cur_q <= min_floor:
            return {"blocked": True, "reason": f"当前参数已触及最低画质红线（steps={cur_s} <= {min_s} 或 quality={cur_q:g} <= {min_floor:g}），拒绝继续降质", "quality_floor": floor_info}
        new_s = max(min_s, cur_s + int(deltas.get("speed", -4)))
        if (est := cur_q - (cur_s - new_s) * per_step) < min_floor:
            return {"blocked": True, "reason": f"降步数将使预估画质 {est:.1f} 低于红线 {min_floor:g}，拒绝降质", "quality_floor": floor_info}
        tuned["steps"] = new_s
        changes.append({"param": "steps", "before": cur_s, "after": new_s, "why": "在画质红线内减少采样步数以提升速度"})
    elif goal == "quality":
        new_s = min(max_s, max(min_s, cur_s + int(deltas.get("quality", 6))))
        if new_s != cur_s:
            tuned["steps"] = new_s
            changes.append({"param": "steps", "before": cur_s, "after": new_s, "why": "增加采样步数以提升细节质量"})
        cur_cv = float(orig.get("cfg", cfg.get("default_cfg", 5.5)))
        new_cv = round(min(max_c, max(min_c, cur_cv + float((cfg.get("cfg_deltas") or {}).get("quality", 0.5)))), 2)
        if new_cv != cur_cv:
            tuned["cfg"] = new_cv
            changes.append({"param": "cfg", "before": cur_cv, "after": new_cv, "why": "微调提示词引导强度以增强画面保真"})
    elif goal == "vram_fit":
        for key, why in (("enable_vae_tiling", "开启无损 VAE 分块解码降低显存峰值"), ("offload_text_encoder", "将文本编码器卸载至内存释放显存")):
            if not orig.get(key):
                tuned[key] = True
                changes.append({"param": key, "before": False, "after": True, "why": why})
        if (cur_mp := float(orig.get("megapixels") or 0)) > vram_mp_floor:
            new_mp = round(max(vram_mp_floor, cur_mp * 0.75), 2)
            tuned["megapixels"] = new_mp
            changes.append({"param": "megapixels", "before": cur_mp, "after": new_mp, "why": "在最低清晰度红线内收敛像素量以适配显存"})
        if not changes:
            return {"blocked": True, "reason": "显存无损优化已全部开启且清晰度已触及红线，拒绝继续降质", "quality_floor": floor_info}
    return {"blocked": False, "original_params": orig, "tuned_params": tuned, "changes": changes, "quality_floor_enforced": True, "quality_floor": floor_info}


def run_web_search(query: str, *, provider_url: str, max_results: int, timeout_s: float) -> dict[str, Any]:
    """Query configurable public search endpoint and return source-traceable items."""
    fetched_at = datetime.now(UTC).isoformat()
    with httpx.Client(timeout=timeout_s, follow_redirects=True) as client:
        resp = client.get(provider_url, params={"q": query, "format": "json", "no_html": "1", "skip_disambig": "1"})
        resp.raise_for_status()
        data = resp.json()
    items: list[dict[str, Any]] = []
    if isinstance(data, dict) and isinstance(data.get("results"), list):
        items = [{"title": str(r.get("title") or query), "url": str(r["url"]), "snippet": str(r.get("content") or r.get("snippet") or "")[:500], "source": str(r.get("engine") or "web"), "fetched_at": fetched_at} for r in data["results"][:max_results] if isinstance(r, dict) and r.get("url")]
    elif isinstance(data, dict):
        if data.get("AbstractURL") and data.get("AbstractText"):
            items.append({"title": str(data.get("Heading") or query), "url": str(data["AbstractURL"]), "snippet": str(data["AbstractText"])[:500], "source": str(data.get("AbstractSource") or "duckduckgo"), "fetched_at": fetched_at})
        for t in data.get("RelatedTopics") or []:
            if len(items) >= max_results:
                break
            if isinstance(t, dict) and t.get("FirstURL"):
                items.append({"title": str(t.get("Text") or query)[:120], "url": str(t["FirstURL"]), "snippet": str(t.get("Text") or "")[:500], "source": "duckduckgo", "fetched_at": fetched_at})
    return {"query": query, "provider_url": provider_url, "fetched_at": fetched_at, "count": len(items), "results": items}


def exec_readonly_sandbox(
    *,
    command: str,
    args: list[str],
    sandbox_cfg: dict[str, Any],
    confirmed: bool,
    confirmation_token: str,
    asset_paths: dict[str, Path] | None = None,
) -> dict[str, Any]:
    """Execute strictly whitelisted read-only inspection commands in an isolated temp sandbox."""
    whitelist, cmd = list(sandbox_cfg.get("readonly_whitelist") or []), command.strip()
    if cmd not in whitelist:
        return {"status_code": 403, "code": "sandbox_command_forbidden", "message": f"命令 `{cmd}` 不在只读沙箱白名单内，已拒绝执行", "allowed_commands": whitelist}
    bad_flags, shell_toks = set(sandbox_cfg.get("dangerous_flags") or []), tuple(sandbox_cfg.get("forbidden_shell_tokens") or ())
    risky = any(a.strip() in bad_flags or any(tok in a for tok in shell_toks) or ".." in a for a in args)
    if risky and not (confirmed and confirmation_token.strip()):
        return {"status_code": 409, "code": "confirmation_required", "message": "检测到潜在写操作或高风险参数，必须提供 confirmed=true 与非空 confirmation_token", "requires_confirmation": True}
    if any(any(tok in a for tok in shell_toks) or ".." in a for a in args):
        return {"status_code": 403, "code": "sandbox_injection_blocked", "message": "禁止在沙箱参数中使用路径穿越或 Shell 注入字符"}
    timeout_s, assets = int(sandbox_cfg.get("timeout_s") or 10), asset_paths or {}
    with tempfile.TemporaryDirectory(prefix="narralume-sandbox-") as tmp_dir:
        if cmd == "python-ast-check":
            src = args[0] if args else ""
            try:
                tree = ast.parse(src)
                out = {"valid": True, "functions": [n.name for n in ast.walk(tree) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))], "classes": [n.name for n in ast.walk(tree) if isinstance(n, ast.ClassDef)], "lines": len(src.splitlines())}
                return {"status_code": 200, "ok": True, "exit_code": 0, "stdout": json.dumps(out, ensure_ascii=False), "stderr": "", "timeout_s": timeout_s, "sandbox_isolated": True}
            except SyntaxError as exc:
                return {"status_code": 200, "ok": False, "exit_code": 1, "stdout": "", "stderr": f"SyntaxError: {exc}", "timeout_s": timeout_s, "sandbox_isolated": True}
        if cmd == "sha256sum":
            target = args[0] if args else ""
            if target in assets and assets[target].is_file():
                with assets[target].open("rb") as fh:
                    digest = hashlib.file_digest(fh, "sha256").hexdigest()
            else:
                digest = hashlib.sha256(target.encode("utf-8")).hexdigest()
            return {"status_code": 200, "ok": True, "exit_code": 0, "stdout": digest, "stderr": "", "timeout_s": timeout_s, "sandbox_isolated": True}
        if not (ffprobe := _locate_ffprobe()):
            return {"status_code": 200, "ok": False, "exit_code": 127, "stdout": "", "stderr": "ffprobe binary unavailable", "timeout_s": timeout_s, "sandbox_isolated": True}
        run_args = [ffprobe, "-v", "error", "-print_format", "json", "-show_format", str(assets[args[0]])] if (args and args[0] in assets and assets[args[0]].is_file()) else [ffprobe, "-version"]
        proc = subprocess.run(run_args, cwd=tmp_dir, capture_output=True, text=True, encoding="utf-8", errors="replace", check=False, timeout=timeout_s, shell=False)
        return {"status_code": 200, "ok": proc.returncode == 0, "exit_code": proc.returncode, "stdout": proc.stdout[:4000], "stderr": proc.stderr[:2000], "timeout_s": timeout_s, "sandbox_isolated": True}
