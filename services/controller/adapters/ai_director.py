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
import sys
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

import jsonschema

from .ai_client import DirectorError, ask
from .script_runner import script_runner


def _json_part(text: str) -> str:
    if "{" not in text:
        raise DirectorError(f"AI 没有按要求给出 JSON：{text[:300]}")
    return text[text.index("{") : text.rindex("}") + 1]


def _shot_title(frame: str, first: bool) -> str:
    """分镜描述的开头就是景别和地点，拿来当镜头名字，比编号好认。"""
    parts = [p for p in re.split(r"[，。,.；;]", frame) if p.strip()]
    size, rest = (parts[0], parts[1:]) if len(parts) > 1 and len(parts[0]) <= 4 else ("", parts)
    return "，".join(x for x in ("开场" if first else "", rest[0].strip()[:18], size) if x)


class Director:
    def __init__(self, config: dict[str, Any], skills: Path, styles: Path, montage: Path, watch: Callable[[str, str | None], None]) -> None:
        self.cfg, self.skills, self.style_dir, self.montage = config, skills, styles, montage
        self.watch = watch
        if str(montage) not in sys.path:  # 直接用 OpenMontage 自带的流程读取、格式校验和提示词生成
            sys.path.append(str(montage))
        self.client = config["clients"][config["active"]]

    def _ask(self, prompt: str, cwd: Path, stop: threading.Event | None = None, title: str = "", model: str = "", pictures: list[Path] | None = None) -> str:
        return ask({**self.client, "model": model or self.client.get("model", "")}, self.cfg["call_timeout_seconds"], self.watch, prompt, cwd, stop, title, pictures)

    def _tool(self, skill: str, args: list[str], cwd: Path) -> subprocess.CompletedProcess[str]:
        return subprocess.run([script_runner(), str(self.skills / skill / "scripts" / f"{skill}.mjs"), *args], cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace", stdin=subprocess.DEVNULL, timeout=120)

    def _methods(self, spec: dict[str, Any]) -> str:
        root = self.montage / "skills" if "artifact" in spec else self.skills / spec.get("skill", "")
        own = [] if spec.get("only_mine") else [f"【方法 {name}】\n{(root / name).read_text(encoding='utf-8')}" for name in spec["methods"]]
        return "\n\n".join([*own, *(f"【用户自己的技能 {name}】\n{body}" for name, body in spec.get("my_skills", []))])

    def methods_of(self, path: str) -> list[dict[str, str]]:
        """某个写作环节自带的方法，给用户看。"""
        node = self.cfg
        for part in path.split("."):
            node = node[part]
        docs = {m: (self.skills / node["skill"] / m).read_text(encoding="utf-8") for m in node.get("methods", []) if node.get("skill")}
        titles = {m: re.search(r"^# (.+)$", body, re.M) for m, body in docs.items()}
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
                    prompt += cfg["scene_prompt"].replace("{max_seconds}", str(cfg["max_shot_seconds"]))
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

    def prompt(self, name: str, cwd: Path) -> str:
        """这一步要交给 AI 的全部内容；自动跑和用户自己拿去别处问，用的是同一份。"""
        stage = self.stages(cwd)[name]
        parts = [self.cfg["common"], *(f"【{f}】\n{(cwd / f).read_text(encoding='utf-8')}" for f in stage["inputs"]), self._methods(stage)]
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
        for _ in range(self.cfg["repair_rounds"] + 1):
            problems = self.accept(name, cwd, self._ask(prompt, cwd, stop, stage["title"], stage.get("model", "")))
            if not problems:
                return
            prompt = self.repair(name, cwd, problems)
        raise DirectorError(f"{stage['title']}没有通过方法库检查：{problems[:1200]}")

    def result(self, cwd: Path) -> dict[str, Any]:
        """导演成果统一成一种样子交给平台，不管走的是哪条流程。"""
        read = lambda f: json.loads((cwd / f).read_text(encoding="utf-8")) if (cwd / f).is_file() else {}  # noqa: E731
        if self.production_type(cwd)["pipeline"] != "shuohao":
            plan, script = read("scene_plan.json"), read("script.json")
            brief = read("brief.json") or read("proposal_packet.json").get("selected_concept", {})
            sections = script.get("sections", [])
            outline = [{"scene_id": s["id"], "title": s.get("label", ""), "summary": s["text"]} for s in sections]
            return {"logline": brief.get("hook") or brief.get("title") or "", "outline": outline, "characters": [], "sheets": {}, "shots": self._montage_shots(plan["scenes"], sections)}
        outline = read("outline.json")
        return {
            "logline": outline.get("adaptation", {}).get("core", ""),
            "outline": [{"scene_id": f"E{e['ep']:02d}", "title": e.get("hook", ""), "summary": e["synopsis"]} for e in outline["episodes"]],
            "characters": [{"name": c["name"], "role": c["importance"], "appearance": c["persona"]["appearance"], "voice_profile": {**c["voice"], "say": "，".join(c["voice"][k] for k in ("timbre", "pace", "accent", "emotion") if c["voice"].get(k))}} for c in read("cast.json")["characters"]],
            "sheets": self.sheets(cwd),
            "shots": self.shots(cwd),
        }

    def script(self, cwd: Path) -> list[dict[str, Any]]:
        """剧本按场次给用户看和改。key 是这句话在剧本文件里的位置。"""
        if not (cwd / "script.json").is_file():
            return []
        doc = json.loads((cwd / "script.json").read_text(encoding="utf-8"))
        if self.production_type(cwd)["pipeline"] != "shuohao":
            return [
                {"id": s["id"], "title": s.get("label", ""), "blocks": [{"key": f"sections/{i}/text", "kind": "line", "speaker": "旁白", "text": s["text"]}]}
                for i, s in enumerate(doc["sections"])
            ]
        outline, art = (json.loads((cwd / f).read_text(encoding="utf-8")) for f in ("outline.json", "art.json"))
        names = {x["id"]: x["name"] for x in (*outline["characters"], *art["scenes"])}
        out = []
        for e, episode in enumerate(doc["episodes"]):
            for n, scene in enumerate(episode["scenes"]):
                blocks = []
                for b, beat in enumerate(scene["flow"]):
                    kind = "line" if beat.get("line") else "action"
                    blocks.append({"key": f"episodes/{e}/scenes/{n}/flow/{b}/{kind}", "kind": kind, "speaker": names.get(beat.get("speaker"), beat.get("speaker") or ""), "text": beat[kind]})
                out.append({"id": f"E{episode['ep']:02d}-S{n + 1:02d}", "title": f"第 {episode['ep']} 集第 {n + 1} 场，{names.get(scene['sceneId'], '')}，{scene.get('lighting', '')}", "blocks": blocks})
        return out

    def edit_script(self, cwd: Path, edits: dict[str, str]) -> None:
        """用户改过的词句写回剧本，过方法库自带检查才算数；按旧剧本写的分镜作废。"""
        known = {b["key"] for s in self.script(cwd) for b in s["blocks"]}
        if not set(edits) <= known:
            raise DirectorError("剧本已经更新过，请刷新后再改")
        path = cwd / "script.json"
        before = path.read_text(encoding="utf-8")
        doc = json.loads(before)
        for key, text in edits.items():
            *parents, last = key.split("/")
            node = doc
            for part in parents:
                node = node[int(part)] if part.isdigit() else node[part]
            node[last] = text
        path.write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding="utf-8")
        problems = self.problems("script", cwd)
        if problems:
            path.write_text(before, encoding="utf-8")
            raise DirectorError(f"这样改没有通过剧本检查：{problems[:800]}")
        for stage in self.stages(cwd).values():
            if "script.json" in stage["inputs"]:
                (cwd / stage["output"]).unlink(missing_ok=True)

    def choices(self, cwd: Path) -> dict[str, str]:
        """已经定下来的影片类型和成片风格的名字。"""
        out = {}
        for name, stage in self.cfg["common_stages"].items():
            if (cwd / stage["output"]).is_file():
                chosen = json.loads((cwd / stage["output"]).read_text(encoding="utf-8")).get("id")
                out[name] = next((o["name"] for o in getattr(self, stage["choices"])() if o["id"] == chosen), "")
        return out

    def _montage_shots(self, scenes: list[dict[str, Any]], sections: list[dict[str, Any]]) -> list[dict[str, Any]]:
        from lib.shot_prompt_builder import build_shot_prompt

        shots = []
        for s in scenes:
            start, end = s["start_seconds"], s["end_seconds"]
            lines = [{"at": x["start_seconds"] - start, "seconds": x["end_seconds"] - x["start_seconds"], "text": x["text"]} for x in sections if start <= x["start_seconds"] < end]
            given = any(a["source"] in ("provided", "record") for a in s.get("required_assets", []))
            source = "own" if given else self.cfg["montage"]["scene_sources"][s["type"]]
            shots.append({"id": s["id"], "scene": s.get("script_section_id", ""), "seconds": end - start, "title": _shot_title(s["description"], not shots), "place": next((x.get("label", "") for x in sections if x["id"] == s.get("script_section_id")), ""), "people": [], "prompt": build_shot_prompt(s), "summary": s["description"], "cuts": [s], "references": [], "lines": lines, "source": source})
        return shots

    def shots(self, cwd: Path) -> list[dict[str, Any]]:
        """把验收过的分镜读成镜头：提示词、时长、参考图顺序（取自方法库导出的投产清单）、逐句字幕。"""
        res = self._tool(self.cfg["stages"]["storyboard"]["skill"], self.cfg["export"], cwd)
        if res.returncode != 0:
            raise DirectorError(res.stdout + res.stderr)
        refs = {m["segment"]: [a["label"] for a in m["attachments"]] for m in json.loads((cwd / "manifest.json").read_text(encoding="utf-8"))}
        board, script = (json.loads((cwd / f).read_text(encoding="utf-8")) for f in ("storyboard.json", "script.json"))
        scenes = {e["ep"]: e["scenes"] for e in script["episodes"]}
        outline, art = (json.loads((cwd / f).read_text(encoding="utf-8")) for f in ("outline.json", "art.json"))
        names = {x["id"]: x["name"] for x in (*outline["characters"], *art["scenes"])}
        shots = []
        for episode in board["episodes"]:
            for seg in episode["segments"]:
                flow = scenes[episode["ep"]][seg["sceneIndex"] - 1]["flow"]
                lines, at = [], 0.0
                for cut in seg["cuts"]:
                    spoken = [b for b in flow[cut["beats"][0] - 1 : cut["beats"][1]] if b.get("line")]
                    share = cut["seconds"] / max(1, len(spoken))
                    lines += [{"at": at + i * share, "seconds": share, "text": b["line"], "who": names.get(b.get("speaker"), ""), "how": b.get("delivery", "")} for i, b in enumerate(spoken)]
                    at += cut["seconds"]
                shots.append({"id": seg["id"], "scene": f"E{episode['ep']:02d}-S{seg['sceneIndex']:02d}", "seconds": at, "prompt": seg["h3Prompt"], "title": _shot_title(seg["cuts"][0]["frame"], not shots), "place": names.get(scenes[episode["ep"]][seg["sceneIndex"] - 1]["sceneId"], ""), "people": list(dict.fromkeys(names[c] for cut in seg["cuts"] for c in cut["characters"] if c in names)), "summary": seg["cuts"][0]["frame"], "cuts": seg["cuts"], "references": refs[seg["id"]], "lines": lines, "source": "generate", "aspect_ratio": board.get("aspectRatio")})
        return shots

    def sheets(self, cwd: Path) -> dict[str, dict[str, str]]:
        """角色、场景、道具设定图的提示词，名字与分镜引用一致。"""
        cast, art = (json.loads((cwd / f).read_text(encoding="utf-8")) for f in ("cast.json", "art.json"))
        groups = (("character", cast["characters"]), ("scene", art["scenes"]), ("prop", art["props"]))
        return {x["name"]: {"kind": kind, "prompt": f"{x['image']['prompt']}\n\n{x['image']['sheet']}"} for kind, items in groups for x in items}

    def question(self, name: str, context: dict[str, Any], message: str, **fields: str) -> str:
        """要问 AI 的完整内容。交给主控上的客户端和让用户自己拿去问，用的是同一份。"""
        spec = self.cfg[name]
        values = {**fields, "context": json.dumps(context, ensure_ascii=False), "message": message}
        task = re.sub(r"\{(\w+)\}", lambda m: values.get(m[1], m[0]), spec["prompt"])
        return "\n\n".join([self.cfg["common"], self._methods(spec), task, self.cfg["json_rule"], json.dumps(spec["schema"], ensure_ascii=False)])

    def read_answer(self, name: str, text: str) -> dict[str, Any]:
        answer = json.loads(_json_part(text))
        jsonschema.validate(answer, self.cfg[name]["schema"])
        return answer

    def consult(self, name: str, prompt: str, cwd: Path, pictures: list[Path] | None = None, stop: threading.Event | None = None) -> dict[str, Any]:
        return self.read_answer(name, self._ask(prompt, cwd, stop, self.cfg[name]["title"], self.cfg[name].get("model", ""), pictures))


def look(director: Director, content: list[dict[str, Any]], title: str) -> str:
    """按通用的看图问法（文字和 data 图片）问当前登录的订阅客户端。"""
    with tempfile.TemporaryDirectory(prefix="narralume-eyes-") as tmp:
        pictures = []
        for part in content:
            if part["type"] == "image_url":
                head, data = part["image_url"]["url"].split(",", 1)
                pictures.append(Path(tmp) / f"{len(pictures) + 1:02d}{mimetypes.guess_extension(head[5:].split(';')[0]) or '.jpg'}")
                pictures[-1].write_bytes(base64.b64decode(data))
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
