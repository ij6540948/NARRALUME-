"""Universal Pluggable Engine Executor for NARRALUME Workers (ZERO tool/model hardcoding!).

Executes ANY user-configured `engine_spec` dispatched from Controller's dynamic Capability Registry:
  - `cli_template`      : Safe argv-list subprocess execution for ANY open-source CLI tool
                          (e.g. LatentSync, LivePortrait, Hallo3, IndexTTS, CosyVoice, Fish-Speech, AudioLDM, etc.)
  - `http_api`          : Local or remote HTTP/REST service (binary, JSON base64, or JSON download URL)
  - `comfyui_workflow`  : User-supplied ComfyUI API workflow JSON with placeholder injection
  - `builtin_runner`    : Returns None so the Worker invokes the selected built-in engine adapter cleanly
"""
from __future__ import annotations

import base64
import copy
import hashlib
import json
import shlex
import subprocess
import sys
import uuid
import wave
from pathlib import Path
from typing import Any

import httpx


def _validate_artifact_media(path: Path, mime: str) -> dict[str, Any]:
    """Validate produced file using mature PyAV/Pillow/wave/json readers so corrupt bytes can NEVER pass as valid media."""
    m = (mime or "").lower().split(";")[0].strip()
    if not path.is_file() or path.stat().st_size == 0:
        raise RuntimeError(f"INVALID_MEDIA_OUTPUT: 输出文件 `{path.name}` 为空或不存在")
    if m.startswith("video/"):
        try:
            import av  # type: ignore

            with av.open(str(path)) as c:
                v_streams = [s for s in c.streams if s.type == "video"]
                if not v_streams:
                    raise RuntimeError(f"INVALID_MEDIA_OUTPUT: `{path.name}` 缺少有效视频流")
                frame = next(c.decode(video=0), None)
                if frame is None or frame.width <= 0 or frame.height <= 0:
                    raise RuntimeError(f"INVALID_MEDIA_OUTPUT: `{path.name}` 无法解码有效视频帧")
                return {"width": frame.width, "height": frame.height, "streams": len(c.streams)}
        except RuntimeError:
            raise
        except Exception as exc:
            raise RuntimeError(f"INVALID_MEDIA_OUTPUT: `{path.name}` 声明为 {m} 但 PyAV 解码失败: {exc}") from exc
    if m.startswith("audio/"):
        if path.suffix.lower() == ".wav" or "wav" in m:
            try:
                with wave.open(str(path), "rb") as wf:
                    if wf.getnframes() > 0 and wf.getframerate() > 0:
                        return {"sample_rate": wf.getframerate(), "channels": wf.getnchannels(), "frames": wf.getnframes()}
            except Exception:
                pass
        try:
            import av  # type: ignore

            with av.open(str(path)) as c:
                a_streams = [s for s in c.streams if s.type == "audio"]
                if not a_streams:
                    raise RuntimeError(f"INVALID_MEDIA_OUTPUT: `{path.name}` 缺少有效音频流")
                aframe = next(c.decode(audio=0), None)
                if aframe is None or aframe.samples <= 0:
                    raise RuntimeError(f"INVALID_MEDIA_OUTPUT: `{path.name}` 无法解码有效音频采样")
                return {"sample_rate": aframe.sample_rate, "samples": aframe.samples}
        except RuntimeError:
            raise
        except Exception as exc:
            raise RuntimeError(f"INVALID_MEDIA_OUTPUT: `{path.name}` 声明为 {m} 但音频解码失败: {exc}") from exc
    if m.startswith("image/"):
        try:
            from PIL import Image  # type: ignore

            with Image.open(path) as im:
                im.verify()
            with Image.open(path) as im2:
                if im2.width <= 0 or im2.height <= 0:
                    raise RuntimeError(f"INVALID_MEDIA_OUTPUT: `{path.name}` 图像尺寸无效")
                return {"width": im2.width, "height": im2.height}
        except RuntimeError:
            raise
        except Exception as exc:
            raise RuntimeError(f"INVALID_MEDIA_OUTPUT: `{path.name}` 声明为 {m} 但 Pillow 解码失败: {exc}") from exc
    if m == "application/json":
        try:
            json.loads(path.read_text(encoding="utf-8"))
        except Exception as exc:
            raise RuntimeError(f"INVALID_MEDIA_OUTPUT: `{path.name}` 不是合法 JSON: {exc}") from exc
    return {}


def _pack_file(path: Path, mime: str) -> dict[str, Any]:
    media_meta = _validate_artifact_media(path, mime)
    raw = path.read_bytes()
    return {
        "filename": path.name,
        "mime": mime,
        "bytes": raw,
        "sha256": hashlib.sha256(raw).hexdigest(),
        "size": len(raw),
        "media_verified": True,
        "media_meta": media_meta,
    }


def _default_ext(mime: str) -> str:
    m = (mime or "").lower()
    if "mp4" in m or m.startswith("video/"):
        return ".mp4"
    if "wav" in m:
        return ".wav"
    if "mpeg" in m or "mp3" in m:
        return ".mp3"
    if "png" in m:
        return ".png"
    if "jpeg" in m or "jpg" in m:
        return ".jpg"
    if "json" in m:
        return ".json"
    return ".bin"


def _build_placeholders(params: dict[str, Any], input_files: list[Path], work_dir: Path, out_path: Path) -> dict[str, str]:
    video_f = next((p for p in input_files if p.suffix.lower() in {".mp4", ".mov", ".webm"}), None)
    audio_f = next((p for p in input_files if p.suffix.lower() in {".wav", ".mp3", ".flac", ".ogg", ".m4a"}), None)
    image_f = next((p for p in input_files if p.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"}), None)
    return {
        "python": sys.executable,
        "video": str(video_f) if video_f else "",
        "audio": str(audio_f) if audio_f else "",
        "image": str(image_f) if image_f else "",
        "input": str(input_files[0]) if input_files else "",
        "out": str(out_path),
        "work_dir": str(work_dir),
        "text": str(params.get("text") or params.get("prompt") or ""),
        "prompt": str(params.get("prompt") or params.get("text") or ""),
        "negative_prompt": str(params.get("negative_prompt") or ""),
        "speaker": str(params.get("speaker") or params.get("voice_hint") or ""),
        "language": str(params.get("language") or "zh-CN"),
        "width": str(int(params.get("width") or 640)),
        "height": str(int(params.get("height") or 384)),
        "frames": str(int(params.get("frames") or 33)),
        "fps": str(float(params.get("fps") or 16.0)),
        "seed": str(int(params.get("seed") or 42)),
        "duration": str(float(params.get("duration_seconds") or params.get("target_duration_seconds") or 5.0)),
    }


def _subst_obj(obj: Any, ph: dict[str, str]) -> Any:
    if isinstance(obj, str):
        out = obj
        for k, v in ph.items():
            out = out.replace("{" + k + "}", v).replace(f"__{k.upper()}__", v)
        return out
    if isinstance(obj, list):
        return [_subst_obj(x, ph) for x in obj]
    if isinstance(obj, dict):
        return {k: _subst_obj(v, ph) for k, v in obj.items()}
    return obj


def execute_pluggable_engine(
    engine_spec: dict[str, Any] | None,
    kind: str,
    params: dict[str, Any],
    input_files: list[Path],
    work_dir: Path,
    *,
    comfy: dict[str, Any] | None = None,
    on_progress=None,
    cancel_event=None,
    on_preview_frame=None,
) -> tuple[list[dict[str, Any]], str] | None:
    """Execute user-configured `cli_template`, `http_api`, or `comfyui_workflow` engine spec.

    Returns `(artifacts, model_used)` when handled, or `None` when `runner_kind == "builtin_runner"`.
    """
    if not isinstance(engine_spec, dict):
        return None
    runner_kind = str(engine_spec.get("runner_kind") or "builtin_runner").lower()
    if runner_kind == "builtin_runner":
        return None

    eid = str(engine_spec.get("id") or kind)
    run_dir = work_dir / f"run_{uuid.uuid4().hex[:8]}"
    run_dir.mkdir(parents=True, exist_ok=True)
    out_mime = str(engine_spec.get("output_mime") or "application/octet-stream")
    out_path = run_dir / f"pluggable_{eid.replace('/', '_')}{_default_ext(out_mime)}"
    ph = _build_placeholders(params, input_files, run_dir, out_path)

    if runner_kind == "cli_template":
        if cancel_event is not None and getattr(cancel_event, "is_set", lambda: False)():
            raise RuntimeError(f"自定义 CLI 引擎 `{eid}` 已被用户取消")
        raw_tpl = engine_spec.get("command_template")
        if isinstance(raw_tpl, str):
            argv_tpl = shlex.split(raw_tpl, posix=False)
        elif isinstance(raw_tpl, list):
            argv_tpl = [str(x) for x in raw_tpl if str(x)]
        else:
            argv_tpl = []
        if not argv_tpl:
            raise RuntimeError(f"自定义 CLI 引擎 `{eid}` 未配置 `command_template`")
        cmd = [str(_subst_obj(tok, ph)) for tok in argv_tpl]
        cwd_raw = str(engine_spec.get("working_dir") or "").strip()
        cwd = Path(cwd_raw) if cwd_raw and Path(cwd_raw).is_dir() else run_dir
        res = subprocess.run(cmd, cwd=str(cwd), capture_output=True, text=True, timeout=600, check=False)
        if res.returncode != 0:
            raise RuntimeError(f"自定义 CLI 引擎 `{eid}` 执行失败 (exit={res.returncode}): {(res.stderr or res.stdout)[-400:]}")
        if out_path.is_file() and out_path.stat().st_size > 0:
            return [_pack_file(out_path, out_mime)], f"cli:{eid}"
        cands = sorted(run_dir.glob(f"*{_default_ext(out_mime)}"), key=lambda p: p.stat().st_mtime, reverse=True)
        cands = [c for c in cands if c not in input_files and c.stat().st_size > 0]
        if cands:
            return [_pack_file(cands[0], out_mime)], f"cli:{eid}"
        raise RuntimeError(f"自定义 CLI 引擎 `{eid}` 返回码 0 但未产出目标文件 `{out_path.name}`")

    if runner_kind == "http_api":
        url = str(_subst_obj(str(engine_spec.get("endpoint_url") or ""), ph)).strip()
        if not url:
            raise RuntimeError(f"自定义 HTTP 引擎 `{eid}` 未配置 `endpoint_url`")
        method = str(engine_spec.get("http_method") or "POST").upper()
        headers = _subst_obj(dict(engine_spec.get("headers_template") or {}), ph)
        payload = _subst_obj(dict(engine_spec.get("payload_template") or {}), ph)
        resp_mode = str(engine_spec.get("response_mode") or "binary").lower()
        with httpx.Client(timeout=180.0, follow_redirects=True) as cli:
            r = cli.request(method, url, headers=headers, json=payload if method != "GET" else None)
            r.raise_for_status()
            if resp_mode == "json_base64":
                body = r.json()
                b64 = body.get("data_base64") or body.get("audio_base64") or body.get("video_base64") or body.get("image_base64") or body.get("data")
                if not b64:
                    raise RuntimeError(f"HTTP 引擎 `{eid}` 响应缺少 base64 字段")
                raw = base64.b64decode(str(b64))
            elif resp_mode == "json_url":
                dl_url = str((r.json() or {}).get("url") or (r.json() or {}).get("output_url") or "")
                if not dl_url:
                    raise RuntimeError(f"HTTP 引擎 `{eid}` 响应缺少输出下载 url")
                dl_r = cli.get(dl_url)
                dl_r.raise_for_status()
                raw = dl_r.content
            else:
                raw = r.content
        if not raw:
            raise RuntimeError(f"HTTP 引擎 `{eid}` 返回空内容")
        out_path.write_bytes(raw)
        return [_pack_file(out_path, out_mime)], f"http:{eid}"

    if runner_kind == "comfyui_workflow":
        wf_tpl = engine_spec.get("workflow_json")
        if not isinstance(wf_tpl, dict) or not wf_tpl:
            raise RuntimeError(f"ComfyUI 自定义工作流引擎 `{eid}` 尚未粘贴/上传 `workflow_json`")
        if not comfy or not comfy.get("reachable"):
            raise RuntimeError(f"ComfyUI 自定义工作流 `{eid}` 需要本机 ComfyUI 在线")
        from .comfy_runner import submit_and_wait_comfyui, upload_image_to_comfyui

        ph_comfy = dict(ph)
        for key, fpath_str in (("image", ph["image"]), ("video", ph["video"]), ("audio", ph["audio"])):
            if fpath_str and Path(fpath_str).is_file():
                fp = Path(fpath_str)
                try:
                    uploaded = upload_image_to_comfyui(comfy["url"], fp.name, fp.read_bytes())
                    ph_comfy[key] = uploaded
                except Exception:
                    pass
        wf = _subst_obj(copy.deepcopy(wf_tpl), ph_comfy)
        arts = submit_and_wait_comfyui(comfy["url"], wf, on_progress=on_progress, cancel_event=cancel_event, on_preview_frame=on_preview_frame)
        return arts, f"comfy_custom:{eid}"

    raise RuntimeError(f"不支持的引擎接入协议 `{runner_kind}`（支持 cli_template / http_api / comfyui_workflow / builtin_runner）")
