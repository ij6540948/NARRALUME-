"""AI 导演：把创意和锁定的开源导演方法交给用户自己订阅的官方客户端，内容由它写，验收用方法库自带脚本。

AI 没有任何文件和命令权限；客户端、步骤、提示词都在 config/director.json。客户端不可用就如实报错，没有代写后备。
"""
from __future__ import annotations

import tempfile
import mimetypes
import base64
import json
import re
import shutil
import subprocess
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

import jsonschema
from tenacity import Retrying, retry_if_exception_type, stop_after_attempt

from .ai_client import AIQuotaError, DirectorError, ask, resolve_provider_slot
from .director_output import DirectorOutput
from .script_runner import script_runner


class _StageValidationFailed(DirectorError):
    pass


def _json_part(text: str) -> str:
    if "{" not in text:
        raise DirectorError(f"AI 没有按要求给出 JSON：{text[:300]}")
    return text[text.index("{") : text.rindex("}") + 1]


class Director(DirectorOutput):
    def __init__(self, config: dict[str, Any], skills: Path, styles: Path, montage: Path, watch: Callable[[str, str | None], None]) -> None:
        self.cfg, self.skills, self.style_dir, self.montage = config, skills, styles, montage
        self.watch = watch

    @property
    def client(self) -> dict[str, Any]:
        return self.cfg["clients"][self.cfg["active"]]

    @client.setter
    def client(self, value: dict[str, Any]) -> None:
        self.cfg["clients"][self.cfg["active"]] = value

    def _ask(self, prompt: str, cwd: Path, stop: threading.Event | None = None, title: str = "", model: str = "", pictures: list[Path] | None = None, *, role: str = "", session_id: str = "") -> str:
        eff_role = role or "director"
        need_pic = bool(pictures)
        tried: set[tuple[str, str]] = set()
        while True:
            pid, slot, stickiness, chosen = resolve_provider_slot(self.cfg, eff_role, session_id=session_id, requires_pictures=need_pic)
            if (pid, slot) in tried:
                raise AIQuotaError(f"{chosen['name']}（槽位 {slot}）命中限流冷却且无其他健康客户端", provider_id=pid, account_slot=slot, session_id=session_id, stickiness=stickiness)
            tried.add((pid, slot))
            use_model = (model if len(tried) == 1 else "") or chosen.get("model", "")
            try:
                return ask(
                    {**chosen, "model": use_model},
                    self.cfg["call_timeout_seconds"],
                    self.watch,
                    prompt,
                    cwd,
                    stop,
                    title,
                    pictures,
                    provider_id=pid,
                    account_slot=slot,
                    session_id=session_id,
                    max_concurrency=int(self.cfg.get("max_concurrency_per_provider") or 2),
                    quota_patterns=self.cfg.get("quota_error_patterns"),
                    cooldown_seconds=float(self.cfg.get("quota_cooldown_seconds") or 60.0),
                    stickiness=stickiness,
                )
            except AIQuotaError:
                if stickiness == "context_sticky":
                    raise

    def _tool(self, skill: str, args: list[str], cwd: Path) -> subprocess.CompletedProcess[str]:
        return subprocess.run([script_runner(), str(self.skills / skill / "scripts" / f"{skill}.mjs"), *args], cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace", stdin=subprocess.DEVNULL, timeout=120)

    def _methods(self, spec: dict[str, Any], extra_skills: list[str] | None = None) -> str:
        root = self.montage / "skills" if "artifact" in spec else self.skills / spec.get("skill", "")
        names = list(dict.fromkeys([*spec["methods"], *(extra_skills or [])]))
        own = [] if spec.get("only_mine") else [f"【方法 {name}】\n{(root / name).read_text(encoding='utf-8')}" for name in names]
        return "\n\n".join([*own, *(f"【用户自己的技能 {name}】\n{body}" for name, body in spec.get("my_skills", []))])

    def methods_of(self, path: str) -> list[dict[str, str]]:
        """某个写作环节自带的方法，给用户看。"""
        node = self.cfg
        for part in path.split("."):
            node = node[part]
        docs = {m: (self.skills / node["skill"] / m).read_text(encoding="utf-8") for m in node.get("methods", []) if node.get("skill")}
        titles = {m: re.search(r"^(?:# |  name: ')(.+?)(?:',)?$", body, re.M) for m, body in docs.items()}
        return [{"name": titles[m][1] if titles[m] else m, "body": body} for m, body in docs.items()]

    def production_types(self) -> list[dict[str, Any]]:
        return self.cfg["production_types"]

    def production_type(self, cwd: Path) -> dict[str, Any]:
        chosen = json.loads((cwd / "production.json").read_text(encoding="utf-8"))["id"]
        return next(t for t in self.production_types() if t["id"] == chosen)

    def stages(self, cwd: Path) -> dict[str, dict[str, Any]]:
        """这个项目要走的导演步骤。影片类型定下来之前只有公共步骤。"""
        common = self.cfg["common_stages"]
        if not (cwd / "production.json").is_file() or self.problems("production", cwd):
            return common
        pipeline = self.production_type(cwd)["pipeline"]
        return {**common, **(self.cfg["stages"] if pipeline == "shuohao" else self._montage_stages(pipeline))}

    def _montage_stages(self, pipeline: str) -> dict[str, dict[str, Any]]:
        from lib.pipeline_loader import load_pipeline

        cfg, stages = self.cfg["montage"], {}
        for stage in load_pipeline(pipeline)["stages"]:
            for artifact in stage["produces"]:
                if artifact in cfg["skip_artifacts"]:
                    continue
                needs = [*(stage.get("required_artifacts_in") or []), *(stage.get("optional_artifacts_in") or [])]
                prompt = cfg["prompt"].replace("{artifact}", artifact)
                if artifact == cfg["last_stage"]:
                    prompt += cfg["scene_prompt"]
                stages[artifact] = {
                    "title": cfg["titles"][artifact], "step": cfg["steps"][stage["name"]], "output": f"{artifact}.json", "artifact": artifact,
                    "inputs": ["request.json", *(s["output"] for a, s in stages.items() if a in needs)],
                    "methods": [f"{stage['skill']}.md"], "style_roles": cfg["style_roles"].get(artifact, []), "prompt": prompt,
                    **{k: cfg[k] for k in ("model", "my_skills", "only_mine") if k in cfg},
                }
            if stage["name"] == cfg["last_stage"]:
                break
        return stages

    def styles(self) -> list[dict[str, Any]]:
        """AdCraft 自带的成片风格清单。"""
        catalog = json.loads((self.style_dir / "catalog.json").read_text(encoding="utf-8"))
        manifests = (json.loads((self.style_dir / s["skill_id"] / s["version"] / "manifest.json").read_text(encoding="utf-8")) for s in catalog["skills"])
        return [{**m, "id": m["skill_id"], "name": m["display_name"]} for m in manifests]

    def _style_guide(self, stage: dict[str, Any], cwd: Path) -> str:
        chosen = json.loads((cwd / "style.json").read_text(encoding="utf-8"))["id"]
        style = next(s for s in self.styles() if s["id"] == chosen)
        files = ["SKILL.md", *(style["role_guidance"][r] for r in stage["style_roles"] if r in style["role_guidance"])]
        root = self.style_dir / chosen / style["version"]
        return self.cfg["styles"]["guide"] + "".join(f"\n\n【风格 {style['name']} {f}】\n{(root / f).read_text(encoding='utf-8')}" for f in files)

    def problems(self, name: str, cwd: Path) -> str:
        """上游自带检查的结果；通过为空串。"""
        stage = self.cfg["common_stages"].get(name) or self.stages(cwd)[name]
        try:
            if stage.get("choices"):
                chosen = json.loads((cwd / stage["output"]).read_text(encoding="utf-8")).get("id")
                return "" if chosen in {o["id"] for o in getattr(self, stage["choices"])()} else f"没有这个选项：{chosen}"
            if "artifact" in stage:
                from schemas.artifacts import validate_artifact

                validate_artifact(stage["artifact"], json.loads((cwd / stage["output"]).read_text(encoding="utf-8")))
                return ""
        except json.JSONDecodeError as exc:
            return f"不是完整的 JSON：{exc}"
        except jsonschema.ValidationError as exc:
            return f"{exc.json_path}：{exc.message}"
        if "validate" not in stage:
            return ""
        res = self._tool(stage["skill"], stage["validate"], cwd)
        return "" if res.returncode == 0 else (res.stdout + res.stderr).strip()

    def clients(self) -> list[dict[str, Any]]:
        return [{"id": k, "name": c["name"], "installed": shutil.which(c["command"][0]) is not None, "login_help": c["login_help"], "model": c.get("model", ""), "active": k == self.cfg["active"]} for k, c in self.cfg["clients"].items()]

    def check(self, cwd: Path) -> str:
        """用户点“试一下”时，真问一句，看登录和额度是不是正常。"""
        return self._ask(self.cfg["check"], cwd).strip()[:200]

    def prompt(self, name: str, cwd: Path, extra_skills: list[str] | None = None) -> str:
        """这一步要交给 AI 的全部内容；自动跑和用户自己拿去别处问，用的是同一份。"""
        stage = self.stages(cwd)[name]
        parts = [self.cfg["common"], *(f"【{f}】\n{(cwd / f).read_text(encoding='utf-8')}" for f in stage["inputs"]), self._methods(stage, extra_skills)]
        if (cwd / "series_bible.json").is_file():
            parts.append(f"【剧集设定与状态账本】\n{(cwd / 'series_bible.json').read_text(encoding='utf-8')}")
        if (cwd / "adaptation_contract.json").is_file():
            parts.append(f"【改编契约与反回流约束】\n{(cwd / 'adaptation_contract.json').read_text(encoding='utf-8')}")
        if (cwd / "reference.md").is_file():
            parts.append(f"【参考片】\n{self.cfg['reference_guide']}\n\n{(cwd / 'reference.md').read_text(encoding='utf-8')}")
        if stage.get("choices"):
            fields = ("id", "name", "description", "supported_use_cases")
            parts.append("【可选项】\n" + "\n".join(json.dumps({k: o[k] for k in fields if k in o}, ensure_ascii=False) for o in getattr(self, stage["choices"])()))
        if "artifact" in stage:
            from schemas.artifacts import load_schema

            parts.append("【格式】\n" + json.dumps(load_schema(stage["artifact"]), ensure_ascii=False))
        if stage.get("style_roles"):
            parts.append(self._style_guide(stage, cwd))
        if (back := cwd / f"{name}.back.md").is_file():
            parts.append("【总导演退回】\n" + back.read_text(encoding="utf-8"))
        if "seed" in stage:
            parts.append("【底稿】\n" + self._tool(stage["skill"], stage["seed"], cwd).stdout)
        parts += ["【任务】\n" + stage["prompt"], "" if stage.get("format") == "text" else self.cfg["json_rule"]]
        return "\n\n".join(p for p in parts if p)

    def accept(self, name: str, cwd: Path, answer: str) -> str:
        """收下一份回答并过方法库检查；有问题返回要改的地方。"""
        stage = self.stages(cwd)[name]
        (cwd / stage["output"]).write_text(answer.strip() if stage.get("format") == "text" else _json_part(answer), encoding="utf-8")
        return self.problems(name, cwd)

    def repair(self, name: str, cwd: Path, problems: str) -> str:
        previous = (cwd / self.stages(cwd)[name]["output"]).read_text(encoding="utf-8")
        return self.prompt(name, cwd) + "\n\n" + self.cfg["repair"].replace("{problems}", problems[:8000]).replace("{previous}", previous)

    def run_stage(self, name: str, cwd: Path, stop: threading.Event | None = None) -> None:
        stage, prompt = self.stages(cwd)[name], self.prompt(name, cwd)
        retrying = Retrying(
            stop=stop_after_attempt(int(self.cfg["repair_rounds"]) + 1),
            retry=retry_if_exception_type(_StageValidationFailed),
            reraise=True,
        )
        for attempt in retrying:
            with attempt:
                problems = self.accept(name, cwd, self._ask(prompt, cwd, stop, stage["title"], stage.get("model", ""), role=name, session_id=str(cwd)))
                if problems:
                    prompt = self.repair(name, cwd, problems)
                    raise _StageValidationFailed(f"{stage['title']}没有通过方法库检查：{problems[:1200]}")
                (cwd / f"{name}.back.md").unlink(missing_ok=True)

    def chief(self, step: str, wrote: list[str], said: list[dict[str, Any]], cwd: Path, pictures: list[Path] | None = None, stop: threading.Event | None = None, facts: list[str] | None = None) -> dict[str, Any]:
        """总导演对照用户最初的要求验收这一关。wrote 是这一轮 AI 写的、可以退回重写的岗位。"""
        stages, read = self.stages(cwd), lambda f: (cwd / f).read_text(encoding="utf-8")
        context = {
            "request": json.loads(read("request.json")), "gate": self.cfg["chief"]["gates"][step], "positions": {n: stages[n]["title"] for n in stages if n in wrote},
            "work": {s["title"]: read(s["output"]) for s in stages.values() if (cwd / s["output"]).is_file()}, "earlier": said, "found_by_tools": facts or [],
            **({"adaptation_contract": json.loads(read("adaptation_contract.json"))} if (cwd / "adaptation_contract.json").is_file() else {}),
        }
        return self.consult("chief", self.question("chief", context, ""), cwd, pictures, stop)

    def send_back(self, name: str, change: str, wrote: list[str], cwd: Path) -> list[str]:
        """把一个岗位的成果退回，它后面的跟着重写。后面有用户自己写的或改过的就不动，返回空。"""
        stages = self.stages(cwd)
        after = [n for n in list(stages)[list(stages).index(name) :] if (cwd / stages[n]["output"]).is_file()]
        if not set(after) <= set(wrote):
            return []
        previous = (cwd / stages[name]["output"]).read_text(encoding="utf-8")
        (cwd / f"{name}.back.md").write_text(self.cfg["chief"]["back"].replace("{change}", change).replace("{previous}", previous), encoding="utf-8")
        for n in after:
            (cwd / stages[n]["output"]).unlink()
        return after

    def question(self, name: str, context: dict[str, Any], message: str, *, extra_skills: list[str] | None = None, **fields: str) -> str:
        """要问 AI 的完整内容。交给主控上的客户端和让用户自己拿去问，用的是同一份。"""
        spec = self.cfg[name]
        values = {**fields, "context": json.dumps(context, ensure_ascii=False), "message": message}
        task = re.sub(r"\{(\w+)\}", lambda m: values.get(m[1], m[0]), spec["prompt"])
        return "\n\n".join([self.cfg["common"], self._methods(spec, extra_skills), task, self.cfg["json_rule"], json.dumps(spec["schema"], ensure_ascii=False)])

    def read_answer(self, name: str, text: str) -> dict[str, Any]:
        answer = json.loads(_json_part(text))
        jsonschema.validate(answer, self.cfg[name]["schema"])
        return answer

    def consult(self, name: str, prompt: str, cwd: Path, pictures: list[Path] | None = None, stop: threading.Event | None = None) -> dict[str, Any]:
        return self.read_answer(name, self._ask(prompt, cwd, stop, self.cfg[name]["title"], self.cfg[name].get("model", ""), pictures, role=name, session_id=str(cwd)))


def pictures_in(content: list[dict[str, Any]], home: Path) -> list[Path]:
    """通用问法里带的 data 图片，存成文件交给订阅客户端看。"""
    pictures: list[Path] = []
    for part in content:
        if part["type"] == "image_url":
            head, data = part["image_url"]["url"].split(",", 1)
            pictures.append(home / f"{len(pictures) + 1:02d}{mimetypes.guess_extension(head[5:].split(';')[0]) or '.jpg'}")
            pictures[-1].write_bytes(base64.b64decode(data))
    return pictures


def look(director: Director, content: list[dict[str, Any]], title: str) -> str:
    """按通用的看图问法（文字和 data 图片）问当前登录的订阅客户端。"""
    with tempfile.TemporaryDirectory(prefix="narralume-eyes-") as tmp:
        pictures = pictures_in(content, Path(tmp))
        return director._ask("\n".join(p["text"] for p in content if p["type"] == "text"), Path(tmp), title=title, pictures=pictures)


def build_handoff_envelope(task_id: str, role: str, schema_id: str, prompt: str, input_asset_ids: list[str]) -> dict[str, Any]:
    """用户主动交接用的 handoff_envelope.v1。"""
    return {
        "envelope_version": "handoff_envelope.v1",
        "task_id": task_id,
        "role": role,
        "expected_schema_id": schema_id,
        "input_asset_ids": input_asset_ids,
        "prompt": prompt,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "instructions": "把本交接包贴到你已登录的 AI 客户端，再把完整 JSON 结果传回来，系统校验通过后继续。",
    }
