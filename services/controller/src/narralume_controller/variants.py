"""爆款批量变体：稿子由外接 AI 按 Hypit 的官方写法写，查错、列活、复用和合成都是 Hypit 自己做，这里只送稿、收单、登记。"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from fastapi import HTTPException
from sqlalchemy.orm import Session

from adapters.ai_director import Director

from . import production
from .config import settings
from .helpers import canonical_sha256
from .models import ProjectModel, WorkflowRunModel
from .paths import find_resource

WORKFLOW = "hypit"
RUN = '<?svml using="@hypit/markup/run@1"?>\n\n<svrun version="1">\n  <author source="./{name}.svml"/>\n  <target output="final.video"/>\n</svrun>\n'


def _hypit(*args: str, cwd: Path) -> subprocess.CompletedProcess[str]:
    kit = find_resource("hypit", "node_modules") or find_resource("apps", "hypit", "node_modules")
    node = find_resource("node", "node.exe") or shutil.which("node")
    if kit is None or node is None:
        raise HTTPException(status_code=503, detail={"code": "hypit_missing", "message": "批量变体的程序没有装好，重新运行一次安装包"})
    return subprocess.run([str(node), str(kit / "@hypit" / "hypit" / "bin" / "hypit.mjs"), *args], cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace", stdin=subprocess.DEVNULL, timeout=180)


def folder(plan_id: str) -> Path:
    return settings.resolved_data_dir() / "variants" / plan_id


def _profile(root: Path, project_id: str, api: str, source: str = "") -> None:
    """一个版本一个文件夹：它自己的运行配置，生成交回主控排队。稿子没用到的本机工具不带，省得开工前白下载。"""
    cfg = production.load_config("hypit.json")
    wires = [{k: v for k, v in w.items() if k != "label"} for w in cfg["wires"]]
    endpoints = {"cards.local": {"use": "@narralume/hypit-provider", "config": {"api": api, "project": project_id, "wires": wires}}, **{k: v for k, v in cfg["local"].items() if not source or k in cfg["always_local"] or k.split(".")[0] in source}}
    engines = os.getenv("NARRALUME_ENGINES_DIR") or os.path.expandvars("%ProgramData%/Narralume/engines")
    endpoints["html.local"]["config"]["browserCacheDirectory"] = Path(engines, "hypit-browser").as_posix()  # 合成用的浏览器只下一次
    root.mkdir(parents=True, exist_ok=True)
    (root / "package.json").write_text(json.dumps({"name": "variant", "private": True, "type": "module", "hypit": {"project": True}}), encoding="utf-8")
    (root / "hypit.runtime.json").write_text(json.dumps({"format": "hypit.runtime-local@1", "dataRoot": ".hypit/runtimes/local", "endpoints": endpoints}, ensure_ascii=False), encoding="utf-8")


def _keep(root: Path, answer: dict[str, Any], names: list[str]) -> str:
    """稿子存下来，用 Hypit 自己的检查过一遍，返回它报的错。"""
    for f in answer["files"]:
        (root / f["name"]).write_text(f["body"], encoding="utf-8", newline="\n")
    wrong = []
    for name in names:
        if not (root / f"{name}.svml").is_file():
            wrong.append(f"{name}.svml 没有写")
            continue
        (root / f"{name}.svrun").write_text(RUN.format(name=name), encoding="utf-8", newline="\n")
        done = _hypit("check", f"{name}.svrun", cwd=root)
        if done.returncode:
            wrong.append(f"{name}.svml：\n{(done.stdout + done.stderr).strip()[-2500:]}")
    return "\n\n".join(wrong)


def _words(root: Path) -> str:
    """能用的元素和写法，由装好的 Hypit 自己列。"""
    names = production.load_config("hypit.json")["vocabulary"]
    version = json.loads((find_resource("apps", "hypit", "package.json") or find_resource("hypit", "package.json")).read_text(encoding="utf-8"))["dependencies"]["@hypit/hypit"]
    file = settings.resolved_data_dir() / "variants" / f"vocabulary-{canonical_sha256([version, names])[:12]}.txt"
    if not file.is_file():
        file.parent.mkdir(parents=True, exist_ok=True)
        with ThreadPoolExecutor(4) as pool:
            parts = list(pool.map(lambda name: _hypit("vocabulary", name, cwd=root).stdout, names))
        file.write_text("\n".join(parts), encoding="utf-8")
    return file.read_text(encoding="utf-8")


def question(d: Director, plan_id: str, variants: list[dict[str, Any]], brief: dict[str, Any], references: list[str], api: str) -> str:
    """写稿要问的完整内容。自己的 AI 写和用户拿去别处问，是同一份。"""
    root, names = folder(plan_id), [v["variant_id"] for v in variants]
    _profile(root, "library", api)
    return d.question("hypit_write", {"brief": brief, "references": references, "variants": variants}, "把这几个版本写成稿子", names="、".join(f"{n}.svml" for n in names), words=_words(root))


def write(d: Director, plan_id: str, names: list[str], prompt: str, answer: str = "") -> Path:
    """让 AI 把几个版本写成能直接开做的稿子，查出错就让它照着改。用户从别处拿回来的回答，只查不改。"""
    root = folder(plan_id)
    wrong = _keep(root, d.read_answer("hypit_write", answer) if answer else d.consult("hypit_write", prompt, root), names)
    for _ in range(0 if answer else d.cfg["repair_rounds"]):
        if not wrong:
            break
        now = {f.name: f.read_text(encoding="utf-8") for f in [*root.glob("*.svml"), *root.glob("*.svs")]}
        wrong = _keep(root, d.consult("hypit_write", f"{prompt}\n\n你上一次写的稿子：\n{json.dumps(now, ensure_ascii=False)}\n\n检查出来的问题，只改有问题的文件，改好后整份交回：\n{wrong}", root), names)
    if wrong:
        raise HTTPException(status_code=422, detail={"code": "source_invalid", "message": f"稿子还有写错的地方，再写一次试试：{wrong[:600]}"})
    return root


def _needs(plan: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """这一版要做的活。要的东西一样、参考也一样，就是同一件；和接入点交活时认的是同一个道理。"""
    part = lambda step: step.rsplit(":", 1)[0]  # noqa: E731
    by_part = {part(n["step"]): n for n in plan["needs"]}

    def sign(need: dict[str, Any]) -> str:
        waits = [sign(by_part[part(w["sourceStep"])]) if part(w["sourceStep"]) in by_part else w["sourceStep"].rsplit("%3A", 1)[-1] for w in need["pending"]]
        return canonical_sha256({"what": need["capability"], "fields": need["summary"].get("fields"), "waits": waits})

    return {sign(n): n for n in plan["needs"] if n.get("endpoint") == "cards.local"}


def estimate(root: Path, names: list[str]) -> dict[str, Any]:
    """开工前先列清楚要做多少：几个版本共用的只算一次，超过上限不开工。"""
    cfg = production.load_config("hypit.json")
    labels = {f"{(m := w['capability']['module'])['name']}@{m['version']}#{w['capability']['name']}": w["label"] for w in cfg["wires"]}
    each: dict[str, dict[str, dict[str, Any]]] = {}
    for name in names:
        done = _hypit("plan", f"{name}.svrun", "--runtime", "./hypit.runtime.json", "--json", cwd=root)
        plan = json.loads(done.stdout) if done.stdout.strip().startswith("{") else {}
        if "needs" not in plan:
            raise HTTPException(status_code=422, detail={"code": "plan_failed", "message": f"{name} 算不出要做多少：{(done.stdout + done.stderr).strip()[-400:]}"})
        each[name] = _needs(plan)
    every = {k: n for needs in each.values() for k, n in needs.items()}
    seconds = lambda needs: sum(float((n["summary"].get("fields") or {}).get("duration") or 0) for n in needs.values())  # noqa: E731
    kinds: dict[str, int] = {}
    for n in every.values():
        label = labels.get(n["capability"], n["capability"])
        kinds[label] = kinds.get(label, 0) + 1
    asked = sum(len(n) for n in each.values())
    out = {"variant_count": len(names), "requests": len(every), "shared": asked - len(every), "video_seconds": seconds(every), "video_seconds_without_sharing": sum(seconds(n) for n in each.values()), "kinds": kinds, "limits": cfg["limits"]}
    out["over"] = out["video_seconds"] > cfg["limits"]["video_seconds"] or out["requests"] > cfg["limits"]["requests"]
    return out


def launch(
    db: Session,
    plan_id: str,
    project: ProjectModel,
    name: str,
    run_id: str,
    api: str,
    *,
    series_id: str | None = None,
    episode_number: int | None = None,
) -> WorkflowRunModel:
    """一个版本开成一部项目，自己一条流程；稿子各放各的，几个版本同时做也不打架。支持按需作为剧集分集子任务调用。"""
    base = folder(plan_id)
    root = base / name
    src_svml = base / f"{name}.svml" if (base / f"{name}.svml").is_file() else root / f"{name}.svml"
    _profile(root, project.id, api, src_svml.read_text(encoding="utf-8") if src_svml.is_file() else "")
    for f in [*base.glob("*.svs"), base / f"{name}.svml", base / f"{name}.svrun"]:
        if f.is_file():
            dst = root / f.name
            if f.resolve() != dst.resolve():
                shutil.copy(f, dst)
    resolved_series = series_id if series_id is not None else project.series_id
    resolved_episode = episode_number if episode_number is not None else (int(project.episode_number) if resolved_series else None)
    if resolved_series and not project.series_id:
        project.series_id = resolved_series
    if episode_number is not None:
        project.episode_number = int(episode_number)
    hypit_meta = {
        **(project.settings or {}).get("hypit", {}),
        "editing_authority": "hypit_program",
        "plan_id": plan_id,
        "variant_id": name,
        "svml_folder": root.as_posix(),
        **({"series_id": resolved_series} if resolved_series else {}),
        **({"episode_number": resolved_episode} if resolved_episode is not None else {}),
    }
    project.settings = {**(project.settings or {}), "hypit": hypit_meta}
    run_inputs: dict[str, Any] = {"mode": "auto", "production_run_id": run_id, "folder": root.as_posix(), "variant": name}
    if resolved_series:
        run_inputs["series_id"] = resolved_series
    if resolved_episode is not None:
        run_inputs["episode_number"] = resolved_episode
    return production.open_run(db, project, run_inputs, workflow_id=WORKFLOW)


def job(run: WorkflowRunModel) -> dict[str, Any]:
    return {"folder": run.inputs["folder"], "variant": run.inputs["variant"]}

