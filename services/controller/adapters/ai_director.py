"""AI 导演：把创意和锁定的开源导演方法交给用户自己订阅的官方客户端，内容由它写，验收用方法库自带脚本。

AI 没有任何文件和命令权限；客户端、步骤、提示词都在 config/director.json。客户端不可用就如实报错，没有代写后备。
"""
from __future__ import annotations

import json
import shutil
import subprocess
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import jsonschema


class DirectorError(RuntimeError):
    pass


def _run(cmd: list[str], cwd: Path, stdin: str, timeout: float, stop: threading.Event | None = None) -> subprocess.CompletedProcess[str]:
    proc = subprocess.Popen(cmd, cwd=cwd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace")
    payload: str | None = stdin
    waited = 0
    while True:
        try:
            out, err = proc.communicate(payload, timeout=1)
            return subprocess.CompletedProcess(cmd, proc.returncode, out, err)
        except subprocess.TimeoutExpired:
            payload, waited = None, waited + 1
            stopped = stop is not None and stop.is_set()
            if stopped or waited > timeout:
                proc.kill()
                proc.communicate()
                raise DirectorError("已停止" if stopped else f"超过 {timeout:.0f} 秒没有完成") from None


def _json_part(text: str) -> str:
    if "{" not in text:
        raise DirectorError(f"AI 没有按要求给出 JSON：{text[:300]}")
    return text[text.index("{") : text.rindex("}") + 1]


class Director:
    def __init__(self, config: dict[str, Any], skills: Path, styles: Path) -> None:
        self.cfg, self.skills, self.style_dir = config, skills, styles
        self.client = config["clients"][config["active"]]

    def _ask(self, prompt: str, cwd: Path, stop: threading.Event | None = None) -> str:
        exe = shutil.which(self.client["command"][0])
        if not exe:
            raise DirectorError(f"主控电脑还没有装好 {self.client['name']}。{self.client['login_help']}")
        res = _run([exe, *self.client["command"][1:]], cwd, prompt, self.cfg["call_timeout_seconds"], stop)
        if res.returncode != 0:
            raise DirectorError(f"{self.client['name']} 没有完成：{(res.stderr or res.stdout)[-500:]}。{self.client['login_help']}")
        field = self.client.get("result_field")
        return str(json.loads(res.stdout)[field]) if field else res.stdout

    def _tool(self, skill: str, args: list[str], cwd: Path) -> subprocess.CompletedProcess[str]:
        node = shutil.which("node")
        if not node:
            raise DirectorError("主控电脑没有 Node.js，方法库的检查脚本跑不了")
        return _run([node, str(self.skills / skill / "scripts" / f"{skill}.mjs"), *args], cwd, "", 120)

    def _methods(self, spec: dict[str, Any]) -> str:
        return "\n\n".join(f"【方法 {name}】\n{(self.skills / spec['skill'] / name).read_text(encoding='utf-8')}" for name in spec["methods"])

    def styles(self) -> list[dict[str, Any]]:
        """AdCraft 自带的成片风格清单。"""
        catalog = json.loads((self.style_dir / "catalog.json").read_text(encoding="utf-8"))
        return [json.loads((self.style_dir / s["skill_id"] / s["version"] / "manifest.json").read_text(encoding="utf-8")) for s in catalog["skills"]]

    def _style_guide(self, stage: dict[str, Any], cwd: Path) -> str:
        chosen = json.loads((cwd / "style.json").read_text(encoding="utf-8"))["skill_id"]
        style = next(s for s in self.styles() if s["skill_id"] == chosen)
        files = ["SKILL.md", *(style["role_guidance"][r] for r in stage["style_roles"] if r in style["role_guidance"])]
        root = self.style_dir / chosen / style["version"]
        return self.cfg["styles"]["guide"] + "".join(f"\n\n【风格 {style['display_name']} {f}】\n{(root / f).read_text(encoding='utf-8')}" for f in files)

    def problems(self, name: str, cwd: Path) -> str:
        """方法库脚本的检查结果；通过为空串。"""
        stage = self.cfg["stages"][name]
        if stage.get("choices"):
            chosen = json.loads((cwd / stage["output"]).read_text(encoding="utf-8")).get("skill_id")
            return "" if chosen in {s["skill_id"] for s in self.styles()} else f"没有这个风格：{chosen}"
        if "validate" not in stage:
            return ""
        res = self._tool(stage["skill"], stage["validate"], cwd)
        return "" if res.returncode == 0 else (res.stdout + res.stderr).strip()

    def run_stage(self, name: str, cwd: Path, stop: threading.Event | None = None) -> None:
        stage = self.cfg["stages"][name]
        parts = [self.cfg["common"], *(f"【{f}】\n{(cwd / f).read_text(encoding='utf-8')}" for f in stage["inputs"]), self._methods(stage)]
        if stage.get("choices"):
            fields = ("skill_id", "display_name", "description", "supported_use_cases")
            parts.append("【可选风格】\n" + "\n".join(json.dumps({k: s[k] for k in fields}, ensure_ascii=False) for s in self.styles()))
        if "style_roles" in stage:
            parts.append(self._style_guide(stage, cwd))
        if "seed" in stage:
            parts.append("【底稿】\n" + self._tool(stage["skill"], stage["seed"], cwd).stdout)
        text_only = stage.get("format") == "text"
        parts += ["【任务】\n" + stage["prompt"], "" if text_only else self.cfg["json_rule"]]
        base = "\n\n".join(p for p in parts if p)
        prompt, output = base, cwd / stage["output"]
        for _ in range(self.cfg["repair_rounds"] + 1):
            answer = self._ask(prompt, cwd, stop)
            output.write_text(answer.strip() if text_only else _json_part(answer), encoding="utf-8")
            problems = self.problems(name, cwd)
            if not problems:
                return
            prompt = base + "\n\n" + self.cfg["repair"].replace("{problems}", problems[:8000]).replace("{previous}", output.read_text(encoding="utf-8"))
        raise DirectorError(f"{stage['title']}没有通过方法库检查：{problems[:1200]}")

    def shots(self, cwd: Path) -> list[dict[str, Any]]:
        """把验收过的分镜读成镜头：提示词、时长、参考图顺序（取自方法库导出的投产清单）、逐句字幕。"""
        res = self._tool(self.cfg["stages"]["storyboard"]["skill"], self.cfg["export"], cwd)
        if res.returncode != 0:
            raise DirectorError(res.stdout + res.stderr)
        refs = {m["segment"]: [a["label"] for a in m["attachments"]] for m in json.loads((cwd / "manifest.json").read_text(encoding="utf-8"))}
        board, script = (json.loads((cwd / f).read_text(encoding="utf-8")) for f in ("storyboard.json", "script.json"))
        scenes = {e["ep"]: e["scenes"] for e in script["episodes"]}
        shots = []
        for episode in board["episodes"]:
            for seg in episode["segments"]:
                flow = scenes[episode["ep"]][seg["sceneIndex"] - 1]["flow"]
                lines, at = [], 0.0
                for cut in seg["cuts"]:
                    spoken = [b["line"] for b in flow[cut["beats"][0] - 1 : cut["beats"][1]] if b.get("line")]
                    share = cut["seconds"] / max(1, len(spoken))
                    lines += [{"at": at + i * share, "seconds": share, "text": text} for i, text in enumerate(spoken)]
                    at += cut["seconds"]
                shots.append({"id": seg["id"], "scene": f"E{episode['ep']:02d}-S{seg['sceneIndex']:02d}", "seconds": at, "prompt": seg["h3Prompt"], "summary": seg["cuts"][0]["frame"], "cuts": seg["cuts"], "references": refs[seg["id"]], "lines": lines, "aspect_ratio": board.get("aspectRatio", "16:9")})
        return shots

    def sheets(self, cwd: Path) -> dict[str, dict[str, str]]:
        """角色、场景、道具设定图的提示词，名字与分镜引用一致。"""
        cast, art = (json.loads((cwd / f).read_text(encoding="utf-8")) for f in ("cast.json", "art.json"))
        groups = (("character", cast["characters"]), ("scene", art["scenes"]), ("prop", art["props"]))
        return {x["name"]: {"kind": kind, "prompt": f"{x['image']['prompt']}\n\n{x['image']['sheet']}"} for kind, items in groups for x in items}

    def assist(self, context: dict[str, Any], message: str, cwd: Path) -> dict[str, Any]:
        spec = self.cfg["assist"]
        schema = json.dumps(spec["schema"], ensure_ascii=False)
        task = spec["prompt"].replace("{context}", json.dumps(context, ensure_ascii=False)).replace("{message}", message)
        answer = json.loads(_json_part(self._ask("\n\n".join([self.cfg["common"], self._methods(spec), task, self.cfg["json_rule"], schema]), cwd)))
        jsonschema.validate(answer, spec["schema"])
        return answer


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
