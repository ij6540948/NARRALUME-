"""无限画布和三维预演台：界面和编辑全是 Toonflow 自己的，这里只送项目内容进去、把改动和成品接回来、把生成交给主控排队。"""
from __future__ import annotations

import asyncio
import hashlib
import json
import mimetypes
import re
import shutil
import time
from pathlib import Path
from typing import Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from adapters.media_engine import probe_media

from .. import db as dbm
from .. import production
from ..config import settings
from ..db import get_db
from ..helpers import record_revision
from ..models import AssetModel, JobModel, ProjectModel, ShotModel, TakeModel
from ..paths import find_resource
from .core_v1 import _serialize_job, _vault

router = APIRouter(prefix="/api/v1", tags=["canvas"])
STAGE = "三维预演"
MEDIA = {"image": ("remote-imageNode", "image", "IMAGE"), "video": ("remote-videoNode", "video", "VIDEO"), "audio": ("remote-audioNode", "audio", "AUDIO")}


def _root() -> Path:
    return settings.resolved_data_dir() / "canvas"


def _models(cfg: dict[str, Any]) -> list[dict[str, Any]]:
    """画布里能选的模型，跟平台登记的一致；同一个模型的几份模板合成一条，能收几张参考图写清楚。"""
    flows = production.load_config("generation_workflows.json")
    found: dict[str, dict[str, Any]] = {}
    for cap, kind in cfg["capabilities"].items():
        for flow in flows["capabilities"].get(cap, []):
            if set(flow["inputs"]) - {"image"}:  # 画布的生成节点只送图，要视频和声音的做法在“处理”和预演台里
                continue
            item = found.setdefault(f"{cap}/{flow['model']}", {"label": flows["model_names"].get(flow["model"], flow["model"]), "type": kind, "refs": set()})
            item["refs"].add(flow.get("more_inputs", {}).get("image", {}).get("max") or len(flow["inputs"].get("image", [])))
    for extra in cfg["extra_models"]:
        found[f"{extra['capability']}/{extra['model']}"] = {"label": extra["label"], "type": cfg["capabilities"][extra["capability"]], "refs": {0}}
    ratios = list(production.load_config("platform.json")["aspects"])
    out = []
    for key, item in found.items():
        model = {"id": key, "label": item["label"], "type": item["type"]}
        many = max(item["refs"])
        if item["type"] == "image":
            model |= {"mode": [m for m, on in (("text", 0 in item["refs"]), ("singleImage", many > 0), ("multiReference", many > 1)) if on], "imageSizes": list(cfg["image_sizes"]), "imageRatios": ratios}
        if item["type"] == "video":
            model |= {
                "mode": [m for m, on in (("text", 0 in item["refs"]), ("singleImage", 1 in item["refs"]), ([f"imageReference:{many}"], many > 1)) if on],
                "durationResolutionMap": [{"duration": cfg["durations"], "resolution": list(cfg["resolutions"]), "ratio": ratios}],
            }
        out.append(model)
    return out


def _install_provider(cfg: dict[str, Any]) -> None:
    """把模型来源插件放进画布，模型有增减时跟着更新。"""
    text = find_resource("apps", "canvas", "provider.ts").read_text(encoding="utf-8")
    text = text.replace("'__LABEL__'", json.dumps(cfg["provider"]["label"], ensure_ascii=False)).replace("['__MODELS__']", json.dumps(_models(cfg), ensure_ascii=False))
    file = _root() / "providers" / f"{cfg['provider']['id']}.ts"
    file.parent.mkdir(parents=True, exist_ok=True)
    if not file.is_file() or file.read_text(encoding="utf-8") != text:
        file.write_text(text, encoding="utf-8", newline="\n")


class CanvasOpenReq(BaseModel):
    theme: str = "dark"
    asset_ids: list[str] = Field(default_factory=list, max_length=500)  # 要拿到画布上改的素材
    shot_id: str = ""  # 要改哪个镜头，打开就停在它那里


def _apply_settings(cfg: dict[str, Any], theme: str, api: str, project: ProjectModel | None = None, directory: Path | None = None) -> None:
    """画布自己的设置：配色跟平台走，不外传使用数据，模型来源指向主控。"""
    headers = {"x-toonflow-workspace": "1", "Origin": settings.canvas_url}
    try:
        with httpx.Client(base_url=settings.canvas_url, headers=headers, timeout=15, trust_env=False) as client:
            got = client.get("/api/settings/get").raise_for_status()
            now = got.json()["data"]
            stores = now.get("stores") or {}
            if project and directory:
                entry = {"directory": str(directory), "name": project.title, "lastOpenedAt": int(time.time() * 1000)}
                scene = {**entry, "directory": str(directory / STAGE)}  # 预演场景放在项目里自己的文件夹，画布先开分镜那张
                saved = stores.get("toonflow.projectList") or {}
                rest = {k: [p for p in saved.get(k) or [] if p["directory"] not in (entry["directory"], scene["directory"])] for k in ("projectList", "sceneList")}
                stores = {**stores, "toonflow.projectList": {"project": entry, "projectList": [entry, *rest["projectList"]], "sceneList": [scene, *rest["sceneList"]]}}
            providers = {**(now.get("mediaProviderConfigs") or {}), cfg["provider"]["id"]: {"api": api, "project": project.id if project else ""}}
            now |= {
                "helloCompleted": True,
                "privacy": {**(now.get("privacy") or {}), "dataCollectionEnabled": False},
                "ui": {"language": "zh-CN", "startupAnimation": False, **(now.get("ui") or {}), **cfg["look"][theme]},
                "mediaProviderConfigs": providers,
                "stores": stores,
            }
            client.put("/api/settings/save", json={"settings": now, "expectedRevision": int(got.headers["x-toonflow-settings-revision"])}).raise_for_status()
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=503, detail={"code": "canvas_offline", "message": "画布服务还没有启动，稍等片刻再打开"}) from exc


class Board:
    """一个项目在画布里的文件夹。节点编号带着镜头或设定的编号，改动才能对回来。"""

    def __init__(self, db: Session, project: ProjectModel, cfg: dict[str, Any]) -> None:
        self.db, self.project, self.cfg = db, project, cfg
        self.dir = _root() / "workspaces" / project.id
        self.file, self.base_file = self.dir / cfg["document"], self.dir / ".narralume.json"
        blank = {"toonflowCanvas": True, "nodes": [], "edges": [], "viewport": {"x": 120, "y": 600, "zoom": 0.6}}
        self.doc = json.loads(self.file.read_text(encoding="utf-8")) if self.file.is_file() else blank
        self.base = json.loads(self.base_file.read_text(encoding="utf-8")) if self.base_file.is_file() else {}
        self.shots = db.scalars(select(ShotModel).where(ShotModel.project_id == project.id).order_by(ShotModel.order_index)).all()
        self.sheets = {f"sheet-{hashlib.sha256(n.encode()).hexdigest()[:12]}": (n, s) for n, s in (project.script_data or {}).get("sheets", {}).items()}

    def node(self, node_id: str) -> dict[str, Any] | None:
        return next((n for n in self.doc["nodes"] if n["id"] == node_id), None)

    def first(self, capability: str) -> str:
        return f"{capability}/{production.load_config('generation_workflows.json')['capabilities'][capability][0]['model']}"

    def digest(self, node_id: str) -> str:
        node = self.node(node_id) or {}
        for out in (node.get("data", {}).get("outputs") or {}).values():
            if isinstance(out.get("value"), dict):
                path = (self.dir / out["value"]["url"]).resolve()
                if path.is_relative_to(self.dir.resolve()) and path.is_file():
                    return hashlib.sha256(path.read_bytes()).hexdigest()
        return ""

    def show(self, node_id: str, label: str, asset: AssetModel, x: float, y: float) -> None:
        """节点上放平台里选中的画面。用户在画布里挪过的位置不动。"""
        kind, handle, data_type = MEDIA[asset.mime.split("/")[0]]
        name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", asset.original_name)
        target = self.dir / "assets" / node_id / f"{asset.sha256[:8]}-{name}"
        target.parent.mkdir(parents=True, exist_ok=True)
        if not target.is_file():
            shutil.copyfile(_vault().object_path(asset.sha256), target)
        out = {handle: {"dataType": data_type, "value": {"url": target.relative_to(self.dir).as_posix(), "mimeType": asset.mime}}}
        old = self.node(node_id)
        self.doc["nodes"] = [n for n in self.doc["nodes"] if n["id"] != node_id]
        self.doc["nodes"].append({"id": node_id, "type": kind, "position": old["position"] if old else {"x": x, "y": y}, "data": {"label": label, "outputs": out}})

    def ask(self, node_id: str, kind: str, label: str, prompt: str, model: str, x: float, y: float, **rest: Any) -> None:
        """等着生成的节点，提示词和模型先填好，点一下就能做。"""
        lines = [[{"type": "Write", "text": line}] for line in prompt.split("\n")]
        key = json.dumps([self.cfg["provider"]["id"], model], separators=(",", ":"))
        self.doc["nodes"].append({"id": node_id, "type": kind, "position": {"x": x, "y": y}, "data": {"label": label, "prompt": prompt, "promptModel": lines, "model": key, **rest}})

    def link(self, source: str, handle: str, target: str) -> None:
        edge = f"{source}-{target}"
        if self.node(source) and self.node(target) and all(e["id"] != edge for e in self.doc["edges"]):
            self.doc["edges"].append({"id": edge, "source": source, "sourceHandle": handle, "target": target, "targetHandle": "in"})

    def fill(self) -> None:
        """平台里新增的镜头、换过的画面放进画布；画布里自己加的东西都不碰。"""
        at, known = self.cfg["layout"], {n["id"] for n in self.doc["nodes"]}
        aspect = production.project_setting(self.db, self.project.id, "aspect")
        for i, (node_id, (name, sheet)) in enumerate(self.sheets.items()):
            asset = self.db.get(AssetModel, sheet.get("asset_id")) if sheet.get("asset_id") else None
            if asset and self.base.get(node_id) != asset.sha256:
                self.show(node_id, name, asset, i * at["column"], at["sheet_row"])
                self.base[node_id] = asset.sha256
            elif not asset and node_id not in self.base:
                self.ask(node_id, "remote-imageGenerationNode", name, sheet["prompt"], self.first("image.generate"), i * at["column"], at["sheet_row"], ratio=production.load_config("platform.json")["sheet_aspect_ratio"], size=next(iter(self.cfg["image_sizes"])))
                self.base[node_id] = ""
        for i, shot in enumerate(self.shots):
            write, take = f"prompt-{shot.id}", f"take-{shot.id}"
            x = i * at["column"]
            if write not in self.base:
                spec = production.shot_models(self.project, shot)
                self.ask(
                    write, "remote-videoGenerationNode", shot.title, shot.prompt, self.first("video.generate") if spec == "default" else f"video.generate/{spec}", x, 0,
                    ratio=shot.camera.get("aspect_ratio") or aspect, resolution=next(reversed(self.cfg["resolutions"])),
                    duration=min(self.cfg["durations"], key=lambda d: abs(d - shot.duration_frames / production.project_fps(self.project))),
                )
                self.base[write] = shot.prompt
            elif self.base[write] != shot.prompt and self.node(write):
                self.node(write)["data"] |= {"prompt": shot.prompt, "promptModel": [[{"type": "Write", "text": line}] for line in shot.prompt.split("\n")]}
                self.base[write] = shot.prompt
            chosen = self.db.get(TakeModel, shot.selected_take_id) if shot.selected_take_id else None
            asset = self.db.get(AssetModel, chosen.output_asset_ids[0]) if chosen and chosen.output_asset_ids else None
            if asset and self.base.get(take) != asset.sha256:
                self.show(take, f"{shot.title}（选中的画面）", asset, x, at["row"])
                self.base[take] = asset.sha256
            for name in shot.camera.get("references", []):
                sheet_id = next((k for k, (n, _) in self.sheets.items() if n == name), "")
                if write not in known:
                    self.link(sheet_id, "image", write)

    def bring(self, asset_ids: list[str], shot_id: str) -> None:
        """把要改的素材放上画布，打开时正对着它。"""
        at, target = self.cfg["layout"], f"take-{shot_id}"
        for i, asset_id in enumerate(asset_ids):
            asset = self.db.get(AssetModel, asset_id)
            if asset is None or asset.mime.split("/")[0] not in MEDIA:
                raise HTTPException(status_code=404, detail={"code": "not_found", "message": "素材不存在，或者不是图片、视频、声音"})
            target = f"asset-{asset.id}"
            if not self.node(target):
                bottom = max((n["position"]["y"] for n in self.doc["nodes"]), default=-at["row"])
                self.show(target, asset.original_name, asset, i * at["column"], bottom + at["row"] * (2 if i == 0 else 0))
        node = self.node(target)
        if node:
            self.doc["nodes"] = [{**n, "selected": n is node} for n in self.doc["nodes"]]
            self.doc["viewport"] = {"x": 360 - node["position"]["x"], "y": 200 - node["position"]["y"], "zoom": 1}

    def after(self, node_id: str) -> list[str]:
        """从这个画面接着改出来的节点，一路往后都算。"""
        found = [node_id]
        for one in found:
            found += [e["target"] for e in self.doc["edges"] if e["source"] == one and e["target"] not in found]
        return found[1:]

    def save(self) -> None:
        (self.dir / STAGE).mkdir(parents=True, exist_ok=True)
        self.file.write_text(json.dumps(self.doc, ensure_ascii=False), encoding="utf-8")
        self.note()

    def note(self) -> None:
        """只记自己的账。画布文件这会儿归用户开着的画布管，不去碰。"""
        self.base_file.write_text(json.dumps(self.base, ensure_ascii=False), encoding="utf-8")

    def collect(self) -> dict[str, int]:
        """画布里新做出来的图、视频、声音收进项目素材；换了画面或改了提示词的镜头跟着更新。"""
        have = {a.sha256: a for a in self.db.scalars(select(AssetModel))}
        linked = list((self.project.settings or {}).get("linked_assets", []))
        added = 0
        for path in sorted(p for home in (self.dir, self.dir / STAGE) for p in (home / "assets").rglob("*")):
            mime = mimetypes.guess_type(path.name)[0] or ""
            if not path.is_file() or mime.split("/")[0] not in MEDIA:
                continue
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            asset = have.get(digest)
            if asset is None:
                stored, size, digest = _vault().store_bytes(path.read_bytes())
                info = {"bytes": size} if mime.startswith("image/") else probe_media(stored)
                asset = AssetModel(project_id=self.project.id, sha256=digest, size=size, mime=mime, media_info=info, source={"origin": "canvas"}, immutable=True, original_name=path.name)
                self.db.add(asset)
                self.db.flush()
                have[digest] = asset
                added += 1
            elif asset.project_id != self.project.id and asset.id not in linked:
                linked.append(asset.id)
                added += 1
        self.project.settings = {**(self.project.settings or {}), "linked_assets": linked}
        changed = 0
        for shot in self.shots:
            write, take = f"prompt-{shot.id}", f"take-{shot.id}"
            prompt = ((self.node(write) or {}).get("data") or {}).get("prompt")
            if prompt and prompt != self.base.get(write):
                shot.prompt = self.base[write] = prompt
                changed += 1
            for node_id in (write, take):
                digest = self.digest(node_id)
                if digest not in have or digest == self.base.get(f"done-{node_id}" if node_id == write else take):
                    continue
                new = TakeModel(shot_id=shot.id, job_id="", output_asset_ids=[have[digest].id], params={"source": "canvas"}, approved=True)
                self.db.add(new)
                self.db.flush()
                shot.selected_take_id = new.id
                production.show_on_shot(self.db, shot, have[digest].id)
                self.base[f"done-{node_id}" if node_id == write else take] = digest
                changed += 1
            for node_id in self.after(take):  # 在画布里改出来的，作为这个镜头的新版本留着给用户挑
                digest = self.digest(node_id)
                if digest in have and digest != self.base.get(f"made-{node_id}"):
                    self.db.add(TakeModel(shot_id=shot.id, job_id="", output_asset_ids=[have[digest].id], params={"source": "canvas"}))
                    self.base[f"made-{node_id}"] = digest
                    changed += 1
        for node_id, (name, _) in self.sheets.items():
            digest = self.digest(node_id)
            if digest in have and digest != self.base.get(node_id):
                production.set_sheet(self.db, self.project, name, have[digest].id)
                self.base[node_id] = digest
                changed += 1
        if changed:
            record_revision(self.db, self.project, "canvas.collect", {"changed": changed})
        return {"added": added, "changed": changed}


def _stage_folders(cfg: dict[str, Any]) -> dict[str, list[tuple[int, Path]]]:
    """预演台存进素材库的分镜包：哪个文件夹、里面有哪几镜。还在往里写的先不算。"""
    rule, home, found = cfg["stage_export"], _root() / "assets", {}
    for clip in home.rglob(f"{rule['video']}.*"):
        if number := re.match(rule["shot"], clip.parent.name):
            found.setdefault(clip.parent.parent.relative_to(home).as_posix(), []).append((int(number[1]), clip))
    return {k: sorted(v) for k, v in found.items() if time.time() - max(c.stat().st_mtime for _, c in v) > rule["settle_seconds"]}


def _keep(db: Session, project_id: str, path: Path, name: str) -> AssetModel:
    stored, size, digest = _vault().store_bytes(path.read_bytes())
    asset = db.scalar(select(AssetModel).where(AssetModel.sha256 == digest))
    if asset is None:
        mime = mimetypes.guess_type(path.name)[0]
        asset = AssetModel(project_id=project_id, sha256=digest, size=size, mime=mime, media_info={"bytes": size} if mime.startswith("image/") else probe_media(stored), source={"origin": "previz"}, immutable=True, original_name=name)
        db.add(asset)
        db.flush()
    return asset


def _board(db: Session, project_id: str) -> Board:
    project = db.get(ProjectModel, project_id)
    if not project:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    return Board(db, project, production.load_config("canvas.json"))


@router.post("/projects/{project_id}/canvas")
def open_canvas(project_id: str, req: CanvasOpenReq, request: Request, db: Session = Depends(get_db)):
    board = _board(db, project_id)
    if board.file.is_file():
        board.collect()
    board.fill()
    board.bring(req.asset_ids, req.shot_id)
    board.base["stage_known"] = list(_stage_folders(board.cfg))  # 打开之前就有的，不是这部片子刚做的
    board.save()
    db.commit()
    _install_provider(board.cfg)
    _apply_settings(board.cfg, req.theme, str(request.base_url).rstrip("/"), board.project, board.dir)
    return {"url": f"{settings.canvas_url}/narralume/", "directory": str(board.dir), "stage": str(board.dir / STAGE), "name": board.project.title}


@router.post("/projects/{project_id}/canvas/collect")
def collect_canvas(project_id: str, db: Session = Depends(get_db)):
    board = _board(db, project_id)
    result = board.collect()
    board.note()
    db.commit()
    return result


@router.post("/projects/{project_id}/stage/exports")
def stage_exports(project_id: str, db: Session = Depends(get_db)):
    """预演台打开期间新导出的分镜包，收成素材等用户对到镜头上。"""
    board = _board(db, project_id)
    folders = _stage_folders(board.cfg)
    waiting, known = board.base.setdefault("stage_waiting", []), board.base.setdefault("stage_known", [])
    waiting += [f for f in folders if f not in known]
    known += [f for f in folders if f not in known]
    items = []
    for folder in waiting:
        shots = [{"number": n, "asset": _keep(db, project_id, clip, f"预演 {Path(folder).name} 第{n}镜{clip.suffix}")} for n, clip in folders.get(folder, [])]
        items.append({"folder": folder, "shots": [{"number": s["number"], "asset_id": s["asset"].id, "seconds": s["asset"].media_info["duration_s"]} for s in shots]})
    db.commit()
    board.note()
    return {"items": [i for i in items if i["shots"]]}


class StageDoneReq(BaseModel):
    folder: str


@router.post("/projects/{project_id}/stage/done")
def stage_done(project_id: str, req: StageDoneReq, db: Session = Depends(get_db)):
    """这一包已经处理过了，不再问。"""
    board = _board(db, project_id)
    board.base["stage_waiting"] = [f for f in board.base.get("stage_waiting", []) if f != req.folder]
    board.note()
    return {"ok": True}


@router.put("/canvas/look")
def canvas_look(req: CanvasOpenReq, request: Request):
    _apply_settings(production.load_config("canvas.json"), req.theme, str(request.base_url).rstrip("/"))
    return {"theme": req.theme}


class CanvasJobReq(BaseModel):
    project_id: str
    model: str
    prompt: str = ""
    ratio: str = ""
    size: str = ""
    duration: float | None = None
    control: str = ""  # 声音怎么念、是什么样的人
    asset_ids: list[str] = Field(default_factory=list)
    share_key: str = ""  # 写了它，要的东西一样就接着用同一件活，不重做


@router.post("/canvas/jobs")
async def canvas_job(req: CanvasJobReq, db: Session = Depends(get_db)):
    """画布里点了生成：交给主控排队，和别处点的生成走同一条路。"""
    if req.project_id != "library" and not db.get(ProjectModel, req.project_id):
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    cfg = production.load_config("canvas.json")
    capability, _, model = req.model.partition("/")
    same = db.scalar(select(JobModel).where(JobModel.idempotency_key == req.share_key)) if req.share_key else None
    if same is not None:
        if same.state in {"failed", "cancelled"}:
            await production.redo_job(db, same)
            db.refresh(same)
        return _serialize_job(same)
    params: dict[str, Any] = {"text": req.prompt} if capability == "audio.tts" else {"prompt": req.prompt}
    if req.control:
        params["control"] = req.control
    if req.duration:
        params["duration_s"] = req.duration
    if req.ratio:
        mega = {**cfg["resolutions"], **cfg["image_sizes"], **production.load_config("hypit.json")["sizes"]}.get(req.size) or next(reversed(cfg["resolutions"].values()))
        params |= production.frame(req.ratio, mega)
    job = production.add_job(db, req.project_id, capability, params, asset_ids=req.asset_ids, model_ids=[model], idempotency_key=req.share_key or None, as_is=True)
    db.commit()
    await production.launch_job(db, job)
    return _serialize_job(job)


_waiting: dict[str, int] = {}
_checks: set[asyncio.Task[None]] = set()


async def _left(job_id: str) -> None:
    """画布不再等这个任务了：服务还开着就是用户点了停止，真的取消；服务自己重启，等它回来接着等。"""
    await asyncio.sleep(4)
    if _waiting.get(job_id):
        return
    try:
        async with httpx.AsyncClient(timeout=3, trust_env=False) as client:
            await client.get(settings.canvas_url)
    except httpx.HTTPError:
        return
    with dbm.SessionLocal() as db:
        job = db.get(JobModel, job_id)
        if job.state in production.ACTIVE_JOB_STATES:
            await production.cancel_job(db, job, "在画布里点了停止")
            db.commit()


@router.get("/canvas/jobs/{job_id}/wait")
async def wait_canvas_job(job_id: str, request: Request):
    """画布等结果。做完马上回；没做完最多等一阵回一次现状，画布会接着等。"""
    _waiting[job_id] = _waiting.get(job_id, 0) + 1
    try:
        for _ in range(50):
            with dbm.SessionLocal() as db:
                job = db.get(JobModel, job_id)
                if job is None:
                    raise HTTPException(status_code=404, detail={"code": "not_found", "message": "任务不存在"})
                if job.state not in production.ACTIVE_JOB_STATES:
                    return _serialize_job(job)
                now = _serialize_job(job)
            if await request.is_disconnected():
                break
            await asyncio.sleep(1)
    finally:
        _waiting[job_id] -= 1
        if not _waiting[job_id]:
            del _waiting[job_id]
    _checks.add(check := asyncio.create_task(_left(job_id)))
    check.add_done_callback(_checks.discard)
    return now


@router.post("/canvas/assets")
async def canvas_asset(request: Request, project_id: str, name: str, db: Session = Depends(get_db)):
    """画布里连上的参考图，生成前先进素材库；同一张不重复存。"""
    data = await request.body()
    _, size, digest = _vault().store_bytes(data)
    asset = db.scalar(select(AssetModel).where(AssetModel.sha256 == digest))
    if asset is None:
        asset = AssetModel(project_id=project_id, sha256=digest, size=size, mime=request.headers["content-type"], media_info={"bytes": size}, source={"origin": "canvas"}, immutable=True, original_name=Path(name).name)
        db.add(asset)
        db.commit()
    return {"id": asset.id}
