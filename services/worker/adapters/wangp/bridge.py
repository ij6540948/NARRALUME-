"""第二个本地视频引擎 WanGP：提交官方配方、看进度、取消、取成品，全走它自带的服务。推理和排队都在上游。"""
from __future__ import annotations

import asyncio
import hashlib
import json
import re
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
from mcp import Client

from adapters import model_trust
from adapters.local_engine import EngineError, LocalEngine, OnEvent


def settings_for(entry: dict[str, Any], params: dict[str, Any], media: dict[str, list[Path]]) -> dict[str, Any]:
    """把平台的参数和素材，按配置里写的对应关系填进官方配方。"""
    out: dict[str, Any] = {"template" if "/" in entry["template"] else "model_type": entry["template"], **entry.get("set", {})}
    given = {k: v for k, v in params.items() if v not in (None, "")}
    out |= {key: given[name] for name, key in entry["slots"].items() if name in given}
    weave, said = entry.get("weave", {}), str(given.get("prompt", ""))
    woven = bool(weave) and all(mark in said for mark in weave)  # 导演写的是分段格式，把这种做法要交代的话放进对应的段里
    for mark, words in weave.items() if woven else ():
        said = said.replace(mark, mark + words, 1)
    if woven:
        out["prompt"] = said
    for key, words in entry.get("forms", {}).items():
        if (key != "prompt" or not woven) and set(re.findall(r"\{(\w+)", words)) <= given.keys():
            out[key] = words.format(**given)
    for kind, keys in entry["inputs"].items():
        files = [str(p) for p in media[kind]]
        if len(files) > len(keys) and not keys[-1].endswith("[]"):
            raise EngineError(f"这种做法最多接受 {len(keys)} 个{kind}素材，现在有 {len(files)} 个")
        for i, key in enumerate(keys):
            out[key.removesuffix("[]")] = files[i:] if key.endswith("[]") else files[i]
    if worn := [x for x in params.get("loras", []) if _lora_source(x)]:
        out |= {"activated_loras": [_lora_source(x) for x in worn], "loras_multipliers": " ".join(str(x.get("strength", 1.0)) for x in worn)}
    return out


def _lora_source(lora: dict[str, Any]) -> str:
    """Resolve remote URL or local/staged .safetensors path accepted by WanGP."""
    for key in ("local_path", "path"):
        val = str(lora.get(key) or "").strip()
        if val.lower().endswith(".safetensors"):
            return val
    url = str(lora.get("url") or "").strip()
    if url.lower().endswith(".safetensors"):
        return url
    return ""


def _takes(lora: dict[str, Any]) -> bool:
    """支持远端直链、本地/工作目录 .safetensors 路径以及可从主控拉取的上传/自训 LoRA。"""
    if _lora_source(lora):
        return True
    return bool(lora.get("asset_id")) and str(lora.get("filename") or "").lower().endswith(".safetensors")


class WanGP(LocalEngine):
    idle: threading.Timer | None = None

    def close(self) -> None:
        if self.idle:
            self.idle.cancel()
        super().close()

    def _stage_loras(self, params: dict[str, Any], work_dir: Path, bring: Callable[[str, Path], None] | None, on_event: OnEvent) -> dict[str, Any]:
        raw_loras = params.get("loras") or []
        if not raw_loras:
            return params
        staged: list[dict[str, Any]] = []
        loras_dir = work_dir / "loras"
        for lora in raw_loras:
            if not isinstance(lora, dict) or not _takes(lora):
                on_event(None, f"第二引擎不支持 {lora.get('filename', '未知 LoRA') if isinstance(lora, dict) else lora}，这次没用上它")
                continue
            src = _lora_source(lora)
            if src:
                local_file = Path(src)
                if not src.lower().startswith(("http://", "https://")) and local_file.is_file():
                    model_trust.verify_model_trust(local_file, expected_sha256=str(lora.get("sha256") or ""))
                staged.append(lora)
            elif bring is not None and lora.get("asset_id"):
                loras_dir.mkdir(parents=True, exist_ok=True)
                dest = loras_dir / Path(str(lora["filename"])).name
                bring(str(lora["asset_id"]), dest)
                model_trust.verify_model_trust(dest, expected_sha256=str(lora.get("sha256") or ""), allowed_roots=[loras_dir])
                staged.append({**lora, "local_path": dest.as_posix()})
            else:
                on_event(None, f"第二引擎缺少本地拉取通道，未能加载 {lora.get('filename', '')}")
        return {**params, "loras": staged}

    def run(self, entry: dict[str, Any], params: dict[str, Any], media: dict[str, list[Path]], work_dir: Path, request_id: str, on_event: OnEvent, stop: threading.Event, bring: Callable[[str, Path], None] | None = None) -> list[Path]:
        if self.idle:
            self.idle.cancel()
        on_event(None, "正在启动第二引擎")
        self.start(stop)
        prepared = self._stage_loras(params, work_dir, bring, on_event)
        try:
            made = asyncio.run(self._make(settings_for(entry, prepared, media), work_dir, request_id, on_event, stop))
        finally:
            self.idle = threading.Timer(self.spec["keep_minutes"] * 60, self.close)  # 连着做的镜头不用重新装模型
            self.idle.daemon = True
            self.idle.start()
        if isinstance(made, str):
            raise EngineError(f"第二引擎没做成：{made}")
        return made

    async def _make(self, settings: dict[str, Any], work_dir: Path, request_id: str, on_event: OnEvent, stop: threading.Event) -> list[Path] | str:
        """交回成品；提交前先调原生 wangp_validate 预检分辨率/参数，下载产物强制校验 SHA-256。"""
        async with Client(f"{self.url}/mcp", read_timeout_seconds=600) as client:

            async def ask(tool: str, **arguments: Any) -> dict[str, Any]:
                answer = await client.call_tool(tool, arguments)
                if answer.is_error:
                    raise RuntimeError(answer.content[0].text)
                return answer.structured_content or json.loads(answer.content[0].text)

            report = await ask("wangp_validate", settings=settings, detail="summary")
            if isinstance(report, dict) and report.get("valid") is False:
                issues = report.get("errors") or report.get("issues") or report.get("message") or report
                return f"预检拦截（wangp_validate）：{json.dumps(issues, ensure_ascii=False)}"[:1500]

            job = await ask("wangp_generate", settings=settings, wait=False, request_id=request_id)
            asked, shown = False, None
            while not job["done"]:
                if stop.is_set() and not asked:
                    asked = True
                    await ask("wangp_session", action="cancel_job", arguments={"job_id": job["job_id"]})
                now = job.get("progress") or {}
                if now and (now.get("progress"), now.get("status")) != shown:
                    shown = (now.get("progress"), now.get("status"))
                    on_event((now.get("progress") or 0) / 100, now.get("status") or "")
                job = await ask("wangp_session", action="get_job", arguments={"job_id": job["job_id"], "wait_s": 2})
            result = job["result"]
            made = [g for g in result.get("gallery_items", []) if g.get("role", "final") == "final"]
            if not result.get("success") or not made:  # 它有时没做成也报成功，真正的原因写在过程里
                past = await ask("wangp_session", action="get_job", arguments={"job_id": job["job_id"], "event_limit": 20})
                said = [str(e["data"]) for e in past.get("events", []) if e["kind"] in {"info", "error"}]
                return "；".join(said or [json.dumps(result.get("errors"), ensure_ascii=False)])[:1500]
            outputs = []
            for i, item in enumerate(made):
                link = await ask("wangp_session", action="create_file_download", arguments={"source": item["media_id"], "include_sha256": True})
                dest = work_dir / f"out_{i}_{Path(link['filename']).name}"
                hasher = hashlib.sha256()
                with httpx.stream("GET", f"{self.url}{link['download_url']}", timeout=300) as r:
                    r.raise_for_status()
                    with dest.open("wb") as f:
                        for chunk in r.iter_bytes():
                            hasher.update(chunk)
                            f.write(chunk)
                if (expected := str(link.get("sha256") or "").lower()) and hasher.hexdigest() != expected:
                    dest.unlink(missing_ok=True)
                    return f"下载产物 {dest.name} SHA-256 校验失败，已删除"
                outputs.append(dest)
            return outputs

    def model_availability(self) -> dict[str, Any]:
        """Query local WanGP model availability via native MCP `wangp_models`."""
        if not self.alive():
            return {"total_bytes": 0, "models": []}

        async def _query() -> dict[str, Any]:
            async with Client(f"{self.url}/mcp", read_timeout_seconds=30) as client:
                ans = await client.call_tool("wangp_models", {"action": "availability"})
                if ans.is_error:
                    return {"total_bytes": 0, "models": []}
                data = ans.structured_content or json.loads(ans.content[0].text)
                return data if isinstance(data, dict) else {"total_bytes": 0, "models": data}

        return asyncio.run(_query())
