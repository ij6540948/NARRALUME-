"""Official Google Cloud Video (Veo / Imagen), Google Flow Companion & Colab/GCP GPU Bridge.

100% compliant integration:
1. Official Gemini API REST LRO (`generativelanguage.googleapis.com/v1beta/models/{veo}:predictLongRunning`)
   using the user's own Google AI Studio / Cloud Credit API key (supports text-to-video, image-to-video,
   native Veo audio, and automatic failover across multiple Google accounts on HTTP 429).
2. Official Google Imagen (`:predict`) for cloud keyframe generation.
3. Official Google Flow (`https://labs.google/fx/tools/flow`) seamless creative handoff package for
   consumer Google AI Pro/Ultra Flow web credits (zero cookie scraping, zero anti-bot bypass).
4. Official Google Colab (Ultra/Pro A100/L4/T4) & Cloud Shell Worker Join Bridge so cloud GPU perks
   connect directly into NARRALUME's cluster alongside local 6x RTX 50-series GPUs.
"""
from __future__ import annotations

import base64
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx

from adapters.account_vault import is_quota_error

GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta"
GOOGLE_FLOW_URL = "https://labs.google/fx/tools/flow"
COLAB_NOTEBOOK_URL = "https://colab.research.google.com/github/ij6540948/NARRALUME-/blob/main/cloud/colab_gpu_verify.ipynb"


class QuotaExhaustedError(RuntimeError):
    """Raised when Google API returns 429 / RESOURCE_EXHAUSTED so caller can auto-failover."""


def _encode_image_b64(path: Path | None) -> tuple[str, str] | None:
    if not path or not path.is_file():
        return None
    ext = path.suffix.lower().lstrip(".")
    mime = "image/jpeg" if ext in {"jpg", "jpeg"} else ("image/webp" if ext == "webp" else "image/png")
    return base64.b64encode(path.read_bytes()).decode("ascii"), mime


def generate_google_veo_video(
    prompt: str,
    api_key: str,
    output_mp4: Path,
    *,
    model: str = "veo-3.1-fast-generate-preview",
    aspect_ratio: str = "16:9",
    resolution: str = "720p",
    duration_seconds: int = 6,
    start_image_path: Path | None = None,
    poll_interval_s: float = 8.0,
    max_wait_s: float = 420.0,
) -> dict[str, Any]:
    """Invoke official Gemini API Veo `predictLongRunning`, poll LRO, and download MP4 with native audio."""
    if not api_key or not api_key.strip():
        raise ValueError("缺少有效 Google Gemini API Key，无法直连 Veo 云端生成")

    instance: dict[str, Any] = {"prompt": prompt}
    img_payload = _encode_image_b64(start_image_path)
    if img_payload:
        b64, mime = img_payload
        instance["image"] = {"bytesBase64Encoded": b64, "mimeType": mime}

    body = {
        "instances": [instance],
        "parameters": {
            "sampleCount": 1,
            "aspectRatio": aspect_ratio if aspect_ratio in {"16:9", "9:16"} else "16:9",
            "resolution": resolution if resolution in {"720p", "1080p", "4k"} else "720p",
            "durationSeconds": int(duration_seconds) if int(duration_seconds) in {4, 5, 6, 8} else 6,
        },
    }
    headers = {"x-goog-api-key": api_key.strip(), "Content-Type": "application/json"}
    model_id = model.removeprefix("models/").strip() or "veo-3.1-fast-generate-preview"

    with httpx.Client(timeout=60.0) as client:
        start_resp = client.post(f"{GEMINI_API_BASE}/models/{model_id}:predictLongRunning", headers=headers, json=body)
        if start_resp.status_code == 429 or is_quota_error(start_resp.text):
            raise QuotaExhaustedError(f"Google Veo 账号额度已满或限流 ({start_resp.status_code}): {start_resp.text[:260]}")
        if start_resp.status_code >= 400:
            raise RuntimeError(f"Google Veo 启动失败 ({start_resp.status_code}): {start_resp.text[:320]}")

        op_data = start_resp.json()
        op_name = str(op_data.get("name") or "")
        if not op_name:
            raise RuntimeError(f"Google Veo 未返回有效 operation name: {op_data}")

        deadline = time.monotonic() + max_wait_s
        final_op = op_data
        while not final_op.get("done"):
            if time.monotonic() > deadline:
                raise TimeoutError(f"Google Veo 生成超时（>{int(max_wait_s)}s），operation={op_name}")
            time.sleep(poll_interval_s)
            poll_resp = client.get(f"{GEMINI_API_BASE}/{op_name}", headers={"x-goog-api-key": api_key.strip()})
            if poll_resp.status_code == 429 or is_quota_error(poll_resp.text):
                raise QuotaExhaustedError(f"Google Veo 轮询触达限流 ({poll_resp.status_code})")
            poll_resp.raise_for_status()
            final_op = poll_resp.json()

        if final_op.get("error"):
            err_msg = str(final_op["error"])
            if is_quota_error(err_msg):
                raise QuotaExhaustedError(err_msg)
            raise RuntimeError(f"Google Veo 任务失败: {err_msg}")

        resp_block = final_op.get("response") or {}
        videos = (
            resp_block.get("generatedVideos")
            or (resp_block.get("generateVideoResponse") or {}).get("generatedSamples")
            or []
        )
        if not videos:
            raise RuntimeError(f"Google Veo 完成但未返回视频文件: {resp_block}")

        video_obj = (videos[0] or {}).get("video") or videos[0] or {}
        output_mp4.parent.mkdir(parents=True, exist_ok=True)
        if video_obj.get("bytesBase64Encoded"):
            output_mp4.write_bytes(base64.b64decode(video_obj["bytesBase64Encoded"]))
        elif video_obj.get("uri"):
            dl = client.get(video_obj["uri"], headers={"x-goog-api-key": api_key.strip()}, follow_redirects=True, timeout=180.0)
            dl.raise_for_status()
            output_mp4.write_bytes(dl.content)
        else:
            raise RuntimeError(f"无法解析 Google Veo 视频下载地址: {video_obj}")

    return {
        "engine": "google_veo_official_api",
        "model": model_id,
        "operation_name": op_name,
        "output_path": str(output_mp4),
        "bytes": output_mp4.stat().st_size,
        "aspect_ratio": body["parameters"]["aspectRatio"],
        "resolution": body["parameters"]["resolution"],
        "duration_seconds": body["parameters"]["durationSeconds"],
        "native_audio": True,
    }


def generate_google_imagen_image(
    prompt: str,
    api_key: str,
    output_png: Path,
    *,
    model: str = "imagen-3.0-generate-002",
    aspect_ratio: str = "16:9",
) -> dict[str, Any]:
    """Invoke official Gemini API Imagen `:predict` to render a cloud keyframe PNG."""
    headers = {"x-goog-api-key": api_key.strip(), "Content-Type": "application/json"}
    body = {
        "instances": [{"prompt": prompt}],
        "parameters": {"sampleCount": 1, "aspectRatio": aspect_ratio if aspect_ratio in {"16:9", "9:16", "1:1"} else "16:9"},
    }
    model_id = model.removeprefix("models/").strip() or "imagen-3.0-generate-002"
    with httpx.Client(timeout=90.0) as client:
        resp = client.post(f"{GEMINI_API_BASE}/models/{model_id}:predict", headers=headers, json=body)
        if resp.status_code == 429 or is_quota_error(resp.text):
            raise QuotaExhaustedError(f"Google Imagen 账号额度已满 ({resp.status_code})")
        if resp.status_code >= 400:
            raise RuntimeError(f"Google Imagen 调用失败 ({resp.status_code}): {resp.text[:280]}")
        preds = (resp.json().get("predictions") or [])
        if not preds or not preds[0].get("bytesBase64Encoded"):
            raise RuntimeError("Google Imagen 未返回图像字节")
        output_png.parent.mkdir(parents=True, exist_ok=True)
        output_png.write_bytes(base64.b64decode(preds[0]["bytesBase64Encoded"]))
    return {"engine": "google_imagen_official_api", "model": model_id, "output_path": str(output_png), "bytes": output_png.stat().st_size}


def build_google_flow_handoff(
    project_title: str,
    shot_title: str,
    shot_prompt: str,
    *,
    shot_id: str,
    camera: dict[str, Any] | None = None,
    aspect_ratio: str = "16:9",
    characters: list[dict[str, Any]] | None = None,
    active_account: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Build a ready-to-use Google Flow (`labs.google/fx/tools/flow`) creative handoff package."""
    cam_motion = (camera or {}).get("motion") or "smooth cinematic push-in"
    lens = (camera or {}).get("lens_mm") or 35
    char_notes = "; ".join(f"{c.get('name')} ({c.get('appearance', '')} {c.get('costume', '')})".strip() for c in (characters or [])[:3])
    flow_prompt = f"{shot_prompt}. Camera: {cam_motion}, {lens}mm cinematic lens, {aspect_ratio}."
    if char_notes:
        flow_prompt = f"{flow_prompt} Characters / Ingredients: {char_notes}."
    browser_profile = (active_account or {}).get("browser_profile") or ""
    account_label = (active_account or {}).get("label") or "当前 Google 账号"
    account_email = (active_account or {}).get("account_email") or ""
    return {
        "platform": "Google Flow (Google Labs)",
        "flow_url": GOOGLE_FLOW_URL,
        "shot_id": shot_id,
        "project_title": project_title,
        "shot_title": shot_title,
        "aspect_ratio": aspect_ratio,
        "recommended_mode": "Ingredients to Video / Frames to Video (Veo 3.1)",
        "copy_ready_prompt": flow_prompt,
        "ingredients_checklist": [
            {"name": c.get("name"), "appearance": c.get("appearance"), "costume": c.get("costume")}
            for c in (characters or [])
        ],
        "active_account": {"label": account_label, "email": account_email, "browser_profile": browser_profile},
        "import_endpoint": "/api/v2/cloud/google/flow-import",
        "instructions": (
            f"1. 使用【{account_label}】打开 {GOOGLE_FLOW_URL}（免费/Pro/Ultra 每月赠送 Flow 积分）；"
            "2. 复制下方优化后的导演提示词并上传角色参考图生成视频；"
            "3. 下载 MP4 后，点击本页「导入 Flow 成片到此镜头」，自动上轨并保留多 Take 版本。"
        ),
        "created_at": datetime.now(timezone.utc).isoformat(),
    }


def build_cloud_gpu_join_bundle(
    controller_url: str,
    pairing_code: str,
    *,
    account_label: str = "Google-Colab-GPU",
    account_email: str = "",
    gcp_project_id: str = "",
    execution_policy: str = "local_first",
) -> dict[str, Any]:
    """Generate 1-click Colab Ultra/Pro GPU & Google Cloud Shell Worker attach instructions."""
    clean_url = controller_url.rstrip("/")
    worker_id = f"cloud-{account_label.lower().replace(' ', '-')[:18]}-{pairing_code[-4:].lower()}"
    colab_cmd = (
        f"!python -m narralume_worker.worker_entry "
        f"--controller-url \"{clean_url}\" "
        f"--pairing-code \"{pairing_code}\" "
        f"--worker-id \"{worker_id}\""
    )
    return {
        "colab_notebook_url": COLAB_NOTEBOOK_URL,
        "google_flow_url": GOOGLE_FLOW_URL,
        "controller_url": clean_url,
        "pairing_code": pairing_code,
        "worker_id": worker_id,
        "account_label": account_label,
        "account_email": account_email,
        "gcp_project_id": gcp_project_id,
        "execution_policy": execution_policy,
        "colab_attach_cell": colab_cmd,
        "tunnel_hint": "若主控在家庭局域网内，可通过 Cloudflare Tunnel (`cloudflared tunnel --url http://127.0.0.1:8000`) 或 Tailscale Funnel 暴露安全 HTTPS 地址给 Colab 算力节点。",
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
