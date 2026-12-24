"""LLM-driven Natural-Language-to-DAG compiler + persistent Cron & File-Watch workflow triggers."""
from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from adapters.cognition_router import invoke_cognition_json
from adapters.dag_engine import validate_and_toposort_dag
from narralume_controller.config import settings


def _triggers_file() -> Path:
    p = settings.resolved_data_dir() / "workflows" / "triggers.json"
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


def _load_triggers() -> list[dict[str, Any]]:
    fp = _triggers_file()
    return json.loads(fp.read_text(encoding="utf-8")) if fp.is_file() else []


def _save_triggers(items: list[dict[str, Any]]) -> None:
    _triggers_file().write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")


def _cron_field_matches(field: str, value: int) -> bool:
    field = field.strip()
    if field == "*":
        return True
    for part in field.split(","):
        if "/" in part:
            base, step_s = part.split("/", 1)
            step = max(1, int(step_s))
            if base == "*":
                if value % step == 0:
                    return True
            elif "-" in base:
                lo, hi = map(int, base.split("-", 1))
                if lo <= value <= hi and (value - lo) % step == 0:
                    return True
        elif "-" in part:
            lo, hi = map(int, part.split("-", 1))
            if lo <= value <= hi:
                return True
        else:
            if int(part) == value:
                return True
    return False


def cron_matches(expr: str, dt: datetime | None = None) -> bool:
    """Evaluate standard 5-field cron expression (`min hour dom month dow`) against UTC datetime."""
    parts = (expr or "").strip().split()
    if len(parts) != 5:
        return False
    now = dt or datetime.now(timezone.utc)
    # Python weekday(): Mon=0..Sun=6 -> cron dow: Sun=0, Mon=1..Sat=6
    cron_dow = (now.weekday() + 1) % 7
    try:
        return (
            _cron_field_matches(parts[0], now.minute)
            and _cron_field_matches(parts[1], now.hour)
            and _cron_field_matches(parts[2], now.day)
            and _cron_field_matches(parts[3], now.month)
            and _cron_field_matches(parts[4], cron_dow)
        )
    except Exception:
        return False


def register_workflow_trigger(
    workflow_id: str,
    project_id: str,
    trigger_type: str,
    config: dict[str, Any],
) -> dict[str, Any]:
    """Persist a cron or file_watch trigger bound to a WorkflowDefModel."""
    if trigger_type not in {"cron", "file_watch"}:
        raise ValueError("trigger_type 必须为 cron 或 file_watch")
    if trigger_type == "cron" and len(str(config.get("cron", "")).split()) != 5:
        raise ValueError("cron 触发器需要标准 5 字段表达式（如 `*/15 * * * *`）")
    if trigger_type == "file_watch" and not config.get("watch_dir"):
        raise ValueError("file_watch 触发器需要指定 watch_dir 目录")
    trig = {
        "id": f"trg-{uuid.uuid4().hex[:10]}",
        "workflow_id": workflow_id,
        "project_id": project_id,
        "trigger_type": trigger_type,
        "config": config,
        "enabled": True,
        "seen_files": {},
        "last_fired_minute": None,
        "fire_count": 0,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    items = _load_triggers()
    items.append(trig)
    _save_triggers(items)
    return trig


def list_workflow_triggers() -> list[dict[str, Any]]:
    return _load_triggers()


def evaluate_due_triggers(now: datetime | None = None) -> list[dict[str, Any]]:
    """Scan all enabled cron & file_watch triggers and return due firing specs with matched inputs."""
    ts = now or datetime.now(timezone.utc)
    minute_key = ts.strftime("%Y-%m-%dT%H:%M")
    items = _load_triggers()
    fired: list[dict[str, Any]] = []
    dirty = False

    for t in items:
        if not t.get("enabled"):
            continue
        if t["trigger_type"] == "cron":
            if t.get("last_fired_minute") != minute_key and cron_matches(str((t.get("config") or {}).get("cron", "")), ts):
                t["last_fired_minute"] = minute_key
                t["fire_count"] = int(t.get("fire_count", 0)) + 1
                fired.append({"trigger_id": t["id"], "workflow_id": t["workflow_id"], "project_id": t["project_id"], "inputs": {"trigger_type": "cron", "fired_at": ts.isoformat(), **((t.get("config") or {}).get("inputs") or {})}})
                dirty = True
        elif t["trigger_type"] == "file_watch":
            wdir = Path(str((t.get("config") or {}).get("watch_dir", "")))
            pattern = str((t.get("config") or {}).get("glob", "*"))
            if wdir.is_dir():
                seen = dict(t.get("seen_files") or {})
                new_files: list[str] = []
                for f in sorted(wdir.glob(pattern)):
                    if not f.is_file():
                        continue
                    sig = f"{f.stat().st_size}:{f.stat().st_mtime_ns}"
                    if seen.get(str(f)) != sig:
                        seen[str(f)] = sig
                        new_files.append(str(f))
                if new_files:
                    t["seen_files"] = seen
                    t["fire_count"] = int(t.get("fire_count", 0)) + 1
                    fired.append({"trigger_id": t["id"], "workflow_id": t["workflow_id"], "project_id": t["project_id"], "inputs": {"trigger_type": "file_watch", "files": new_files, "items": new_files}})
                    dirty = True

    if dirty:
        _save_triggers(items)
    return fired


def compile_nl_to_dag(prompt: str, active_provider: dict[str, Any] | None = None) -> dict[str, Any]:
    """Compile natural language workflow intent into a validated acyclic executable DAG via workflow_architect Agent."""
    from adapters.agent_registry import run_specialist_agent

    def _check_acyclic(d: dict[str, Any]) -> list[str]:
        if not isinstance(d.get("nodes"), list) or not d["nodes"]:
            return ["nodes 必须为非空数组"]
        validate_and_toposort_dag(d)
        return []

    res = run_specialist_agent(
        "workflow_architect",
        f"请为以下生产需求编排全新可执行工作流 DAG：{prompt}",
        active_provider=active_provider,
        required_keys=["nodes"],
        validator=_check_acyclic,
    )
    if res["ok"] and isinstance(res["data"], dict) and res["data"].get("nodes"):
        try:
            validate_and_toposort_dag(res["data"])
            return {**res["data"], "prompt": prompt, "route_source": res["route_source"], "loaded_skills": res.get("loaded_skills") or [], "acyclic_verified": True}
        except Exception:
            pass

    # Deterministic structured compiler parsing real branches, loops, enhance & approvals from prompt
    low = prompt.lower()
    nodes: list[dict[str, Any]] = [
        {"id": "idea", "kind": "idea", "title": "创意解析", "depends_on": []},
        {"id": "script", "kind": "script", "title": "AI 剧本生成", "depends_on": ["idea"]},
        {"id": "storyboard", "kind": "storyboard", "title": "分镜拆解", "depends_on": ["script"]},
    ]
    edges: list[dict[str, Any]] = []
    prev_nodes = ["storyboard"]
    if any(k in low for k in ("审批", "人工", "确认", "approve")):
        nodes.append({"id": "approval", "kind": "approval", "title": "分镜人工门禁", "depends_on": list(prev_nodes)})
        prev_nodes = ["approval"]
    if any(k in low for k in ("如果", "条件", "判断", "分支", "if")):
        nodes.append({"id": "branch_check", "kind": "condition", "title": "条件路由判断", "depends_on": list(prev_nodes), "config": {"expression": "inputs.enable_hd == True"}})
        nodes.append({"id": "video_hd", "kind": "video_gen", "title": "高清视频分支", "depends_on": []})
        nodes.append({"id": "video_fast", "kind": "video_gen", "title": "快速预览分支", "depends_on": []})
        edges.extend([
            {"from": "branch_check", "to": "video_hd", "when": "nodes.branch_check.matched == True"},
            {"from": "branch_check", "to": "video_fast", "when": "nodes.branch_check.matched == False"},
        ])
        prev_nodes = ["video_hd", "video_fast"]
    else:
        nodes.append({"id": "video_gen", "kind": "video_gen", "title": "GPU 视频生成", "depends_on": list(prev_nodes)})
        prev_nodes = ["video_gen"]
    if any(k in low for k in ("多语言", "循环", "批量", "遍历", "loop")):
        nodes.append({"id": "lang_loop", "kind": "loop", "title": "多语言/批量循环扇出", "depends_on": list(prev_nodes), "config": {"over": "inputs.languages"}})
        prev_nodes = ["lang_loop"]
    if any(k in low for k in ("超分", "增强", "补帧", "4k", "enhance")):
        nodes.append({"id": "enhance", "kind": "enhance", "title": "AI 画质超分/补帧", "depends_on": list(prev_nodes), "config": {"mode": "upscale", "target_height": 1080}})
        prev_nodes = ["enhance"]
    nodes.append({"id": "qc", "kind": "qc", "title": "自动质量审核", "depends_on": list(prev_nodes)})
    nodes.append({"id": "export", "kind": "export", "title": "多轨母版导出", "depends_on": ["qc"]})

    dag = {"name": f"自定义 DAG · {prompt[:20]}", "prompt": prompt, "nodes": nodes, "edges": edges, "route_source": res["route_source"], "acyclic_verified": True}
    validate_and_toposort_dag(dag)
    return dag
