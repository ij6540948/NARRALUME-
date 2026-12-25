"""把 AI 导演写好的成果读成平台用的样子：剧本、镜头、设定图。只做字段对应，不改内容。"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from .ai_client import DirectorError


def _shot_title(frame: str, first: bool) -> str:
    """分镜描述的开头就是景别和地点，拿来当镜头名字，比编号好认。"""
    parts = [p for p in re.split(r"[，。,.；;]", frame) if p.strip()]
    size, rest = (parts[0], parts[1:]) if len(parts) > 1 and len(parts[0]) <= 4 else ("", parts)
    return "，".join(x for x in ("开场" if first else "", rest[0].strip()[:18], size) if x)


class DirectorOutput:
    """给 Director 用；配置、步骤和上游检查都来自它。"""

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
        """用户改过的词句写回剧本，过方法库自带检查才算数；仅标脏受影响场次而非粗暴删除整份分镜。"""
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
        dirty_scenes = self._mark_dirty_scenes(cwd, doc, list(edits))
        for stage in self.stages(cwd).values():
            if "script.json" not in stage["inputs"]:
                continue
            target = cwd / stage["output"]
            if stage["output"] == "storyboard.json" and target.is_file() and dirty_scenes:
                self._dirty_storyboard(target, dirty_scenes)
            else:
                target.unlink(missing_ok=True)

    def _mark_dirty_scenes(self, cwd: Path, doc: dict[str, Any], keys: list[str]) -> list[str]:
        dirty: list[str] = []
        episodes = doc.get("episodes") if isinstance(doc, dict) else None
        if isinstance(episodes, list):
            for key in keys:
                parts = key.split("/")
                if len(parts) >= 4 and parts[0] == "episodes" and parts[1].isdigit() and parts[2] == "scenes" and parts[3].isdigit():
                    ep_idx, sc_idx = int(parts[1]), int(parts[3])
                    if ep_idx < len(episodes):
                        ep_num = int(episodes[ep_idx].get("ep", ep_idx + 1))
                        sid = f"E{ep_num:02d}-S{sc_idx + 1:02d}"
                        if sid not in dirty:
                            dirty.append(sid)
        if dirty:
            (cwd / "dirty_scenes.json").write_text(json.dumps({"dirty_scenes": dirty, "edited_keys": keys}, ensure_ascii=False, indent=1), encoding="utf-8")
        return dirty

    def _dirty_storyboard(self, path: Path, dirty_scenes: list[str]) -> None:
        try:
            board = json.loads(path.read_text(encoding="utf-8"))
        except ValueError:
            path.unlink(missing_ok=True)
            return
        dirty_set = set(dirty_scenes)
        for ep in board.get("episodes") or []:
            ep_num = int(ep.get("ep", 1))
            for seg in ep.get("segments") or []:
                sid = f"E{ep_num:02d}-S{int(seg.get('sceneIndex', 1)):02d}"
                if sid in dirty_set:
                    seg["dirty"] = True
        board["dirty_scenes"] = sorted(set(board.get("dirty_scenes") or []) | dirty_set)
        path.write_text(json.dumps(board, ensure_ascii=False, indent=1), encoding="utf-8")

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
