"""用户自己的画风、人物模型（LoRA）：从模型站的链接或本机文件导入，存进工具箱，出图出片时跟着用。

名字、底子模型、触发词、校验值都来自模型站的官方接口。下载、接进工作流由 comfy-cli 和 WanGP 做。
"""
from __future__ import annotations

import re
from pathlib import PurePosixPath
from typing import Any
from urllib.parse import parse_qs, quote, urlparse

import httpx
from sqlalchemy.orm import Session

from . import toolbox
from .helpers import load_config
from .models import AssetModel, ToolboxItemModel

SAFE = ".safetensors"  # 别的格式打开时能夹带程序，不收


def rules() -> dict[str, Any]:
    return load_config("generation_workflows.json")["loras"]


def _get(url: str) -> dict[str, Any]:
    try:
        r = httpx.get(url, timeout=20, follow_redirects=True)
    except httpx.TransportError as exc:
        raise toolbox._refuse("offline", "连不上这个模型站，检查一下网络", 503) from exc
    if r.status_code in {401, 403}:
        raise toolbox._refuse("private", "这个模型要登录才能下。先在浏览器里下好，再从本机选文件")
    if not r.is_success:
        raise toolbox._refuse("not_found", "这个链接里没找到模型", 404)
    return r.json()


def _family(said: str) -> str:
    """它是在哪个底子模型上练出来的。认不出就空着，让用户自己选。"""
    return next((f["id"] for f in rules()["families"] if any(w in said.lower() for w in f["base"])), "")


def _hugging_face(path: list[str]) -> dict[str, Any]:
    repo = "/".join(path[:2])
    if not re.fullmatch(r"\w[\w.-]*/\w[\w.-]*", repo):
        raise toolbox._refuse("not_found", "这个链接里没找到模型", 404)
    pointed = path[2:3] in (["blob"], ["resolve"]) and "/".join(path[4:])
    d = _get(f"https://huggingface.co/api/models/{repo}?blobs=true")
    card = d.get("cardData") or {}
    base = card.get("base_model") or ""
    base = "、".join(base) if isinstance(base, list) else str(base)
    files = [
        {"filename": PurePosixPath(s["rfilename"]).name, "url": f"https://huggingface.co/{repo}/resolve/{d['sha']}/{quote(s['rfilename'])}", "sha256": s["lfs"]["sha256"], "size": s["size"]}
        for s in d["siblings"]
        if s["rfilename"].endswith(SAFE) and s.get("lfs") and pointed in (False, "", s["rfilename"])
    ]
    return {"name": repo.split("/")[1], "base": base, "words": str(card.get("instance_prompt") or ""), "files": files}


def _civitai(path: list[str], query: dict[str, list[str]]) -> dict[str, Any]:
    version = next(iter(query.get("modelVersionId", [])), "") or (path[-1] if path[:3] == ["api", "download", "models"] else "")
    if not version and path[:1] == ["models"] and len(path) > 1 and path[1].isdigit():
        version = str(_get(f"https://civitai.com/api/v1/models/{path[1]}")["modelVersions"][0]["id"])
    if not version.isdigit():
        raise toolbox._refuse("not_found", "这个链接里没找到模型", 404)
    d = _get(f"https://civitai.com/api/v1/model-versions/{version}")
    if d["model"]["type"] not in rules()["types"]:
        raise toolbox._refuse("not_a_lora", "这是一整套底子模型，不是画风或人物模型")
    files = [{"filename": f["name"], "url": f["downloadUrl"], "sha256": f["hashes"]["SHA256"].lower(), "size": round(f["sizeKB"] * 1024)} for f in d["files"] if f["name"].endswith(SAFE) and f.get("hashes", {}).get("SHA256")]
    return {"name": d["model"]["name"], "base": d["baseModel"], "words": "，".join(d.get("trainedWords") or []), "files": files}


def look_up(link: str) -> dict[str, Any]:
    """看看链接里是什么：名字、底子模型、触发词、能下的文件。"""
    u = urlparse(link.strip())
    path = [p for p in u.path.split("/") if p]
    site = {"huggingface.co": lambda: _hugging_face(path), "civitai.com": lambda: _civitai(path, parse_qs(u.query))}.get((u.hostname or "").removeprefix("www."))
    if u.scheme != "https" or site is None:
        raise toolbox._refuse("unknown_site", "现在能认 huggingface.co 和 civitai.com 的链接，别处的请先下到本机再选文件")
    found = site()
    small = [f for f in found["files"] if f["size"] <= rules()["max_gb"] * 1024**3]
    if not small:
        raise toolbox._refuse("no_file", "这里没有能用的画风或人物模型文件")
    return {**found, "files": small, "page": link.strip(), "family": _family(f"{found['base']} {found['name']}")}


def _suits(family: str) -> set[str]:
    return next((set(f["models"]) for f in rules()["families"] if f["id"] == family), set())


def bring_in(db: Session, stage_id: str, *, family: str, name: str, words: str, strength: float, link: str = "", sha256: str = "", asset_id: str = "") -> ToolboxItemModel:
    if not _suits(family):
        raise toolbox._refuse("no_family", "先选它是给哪个模型用的")
    if asset_id:
        asset = db.get(AssetModel, asset_id)
        if asset is None or not (asset.original_name or "").endswith(SAFE):
            raise toolbox._refuse("wrong_file", f"只收 {SAFE} 格式的文件")
        file, page = {"filename": asset.original_name, "asset_id": asset.id, "sha256": asset.sha256, "size": asset.size}, ""
    else:
        found = look_up(link)
        file, page = next((f for f in found["files"] if f["sha256"] == sha256), found["files"][0]), found["page"]
    body = {**file, "page": page, "family": family, "words": words.strip(), "strength": strength}
    return toolbox.add(db, stage_id, "lora", name, body, "导入")


def items(db: Session, stage_id: str) -> list[ToolboxItemModel]:
    """存在哪个环节都一样，只要这个环节的模型用得上就列出来。"""
    here = {e["model"] for e in toolbox.flows(stage_id)}
    return [i for i in toolbox.of_kind(db, "lora") if _suits(toolbox.now(i)["body"]["family"]) & here]


def wear(db: Session, capability: str, picked: dict[str, Any], params: dict[str, Any], model_ids: list[str]) -> tuple[dict[str, Any], list[str]]:
    """把选用的带上，触发词写进描述。没指定模型就用它对应的那个；指定的模型用不上它，就不带。"""
    if params.get("loras") or not picked.get("loras"):
        return params, model_ids
    mine = [toolbox.now(i)["body"] for w in picked["loras"] if (i := db.get(ToolboxItemModel, w))]
    name = model_ids[0].partition("@")[0]
    if name == "default":
        name = next((e["model"] for x in mine for e in toolbox.flows(capability) if e["model"] in _suits(x["family"])), name)
        model_ids = [name]
    fits = [x for x in mine if name in _suits(x["family"])]
    if not fits:
        return params, model_ids
    words = "，".join(x["words"] for x in fits if x["words"] and x["words"] not in params.get("prompt", ""))
    worn = [{k: x[k] for k in ("filename", "url", "asset_id", "sha256", "strength") if k in x} for x in fits]
    return {**params, "loras": worn, **({"prompt": f"{params['prompt']}\n{words}"} if words and params.get("prompt") else {})}, model_ids
