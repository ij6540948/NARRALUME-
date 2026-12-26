"""Single-source backend NLE edit bridge delegating 100% to unmodified `vendor/openreel-video/packages/core`.

STRICT ZERO SELF-REINVENTION (`spec/施工总则.md` R06 & R12):
- ZERO Python fallback split/delete/ripple math!
- Executes unmodified upstream `@openreel/core` (`prepareClipSplit`, `planRippleDelete`, `applyTimelineToolEdits`)
  via pre-bundled pure-ESM `scripts/openreel_edit_bridge.bundle.mjs` (or `tsx` + `scripts/openreel_edit_bridge.mjs`)
  using bundled `bin/node.exe` or system Node.js so Frontend UI and Backend API/AI Director share ONE NLE core.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

from adapters.playbook_loader import repo_root


class OpenReelRuntimeError(RuntimeError):
    """Structured OpenReel Node runtime / bridge failure mapped cleanly to HTTP 503."""

    def __init__(self, message: str, *, code: str = "OPENREEL_NODE_RUNTIME_REQUIRED", status_code: int = 503) -> None:
        super().__init__(message)
        self.code = code
        self.status_code = status_code


def _find_node_and_tsx() -> tuple[str | None, Path | None]:
    root = repo_root()
    env_node = os.getenv("NARRALUME_NODE_BIN", "").strip()
    frozen_node: list[str] = []
    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        mp = Path(str(getattr(sys, "_MEIPASS")))
        frozen_node = [str(mp / "bin" / "node.exe"), str(mp / "node.exe")]
    local_app = os.getenv("LOCALAPPDATA", "").strip()
    prog_files = os.getenv("ProgramFiles", r"C:\Program Files").strip()
    prog_files_x86 = os.getenv("ProgramFiles(x86)", r"C:\Program Files (x86)").strip()
    win_nodes = [
        str(Path(local_app) / "Narralume" / "Controller" / "_internal" / "bin" / "node.exe") if local_app else None,
        str(Path(local_app) / "Programs" / "nodejs" / "node.exe") if local_app else None,
        str(Path(prog_files) / "nodejs" / "node.exe") if prog_files else None,
        str(Path(prog_files_x86) / "nodejs" / "node.exe") if prog_files_x86 else None,
    ]
    node_candidates = [
        env_node if env_node else None,
        *frozen_node,
        shutil.which("node"),
        shutil.which("node.exe"),
        *win_nodes,
    ]
    node_exe = next((p for p in node_candidates if p and Path(p).is_file()), None)
    tsx_candidates = [
        root / "vendor" / "hypit" / "node_modules" / "tsx" / "dist" / "cli.mjs",
        root / "apps" / "web" / "node_modules" / "tsx" / "dist" / "cli.mjs",
        root / "node_modules" / "tsx" / "dist" / "cli.mjs",
    ]
    tsx_cli = next((p for p in tsx_candidates if p.is_file()), None)
    return node_exe, tsx_cli


def apply_openreel_timeline_command(
    command: str,
    tracks: list[dict[str, Any]],
    payload: dict[str, Any],
    *,
    fps: float = 24.0,
) -> tuple[list[dict[str, Any]], str]:
    """Execute timeline edit command (`split_clip`, `delete_clip`) strictly via upstream `@openreel/core`."""
    root = repo_root()
    bundle = root / "scripts" / "openreel_edit_bridge.bundle.mjs"
    bridge = root / "scripts" / "openreel_edit_bridge.mjs"
    openreel_src = root / "vendor" / "openreel-video" / "packages" / "core" / "src" / "editing" / "clip-fragments.ts"
    node_exe, tsx_cli = _find_node_and_tsx()

    cmd: list[str] | None = None
    prefer_src_bridge = (
        bool(node_exe and tsx_cli and bridge.is_file() and openreel_src.is_file())
        and (not bundle.is_file() or bridge.stat().st_mtime > bundle.stat().st_mtime)
    )
    if prefer_src_bridge and node_exe and tsx_cli:
        cmd = [node_exe, str(tsx_cli), str(bridge)]
    elif node_exe and bundle.is_file():
        cmd = [node_exe, str(bundle)]
    elif node_exe and tsx_cli and bridge.is_file() and openreel_src.is_file():
        cmd = [node_exe, str(tsx_cli), str(bridge)]

    if cmd is None:
        raise OpenReelRuntimeError(
            "OPENREEL_NODE_RUNTIME_REQUIRED: 专业剪辑核心严格委托上游 @openreel/core 执行，禁止 Python 自研回退；"
            "请确认 Node.js 运行时可用或设置 NARRALUME_NODE_BIN。",
            code="OPENREEL_NODE_RUNTIME_REQUIRED",
            status_code=503,
        )

    req_json = json.dumps({"command": command, "tracks": tracks, "fps": fps, "payload": payload}, ensure_ascii=False)
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
    res = subprocess.run(
        cmd,
        input=req_json,
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=15,
        check=False,
        creationflags=creationflags,
    )
    if res.returncode != 0 or not res.stdout.strip():
        raise OpenReelRuntimeError(
            f"OPENREEL_CORE_EXEC_FAILED (rc={res.returncode}): {(res.stderr or res.stdout)[:300]}",
            code="OPENREEL_CORE_EXEC_FAILED",
            status_code=503,
        )
    parsed = json.loads(res.stdout.strip())
    if not parsed.get("ok") or not isinstance(parsed.get("tracks"), list):
        raise OpenReelRuntimeError(
            f"OPENREEL_CORE_INVALID_RESPONSE: {res.stdout[:300]}",
            code="OPENREEL_CORE_INVALID_RESPONSE",
            status_code=503,
        )
    return parsed["tracks"], str(parsed.get("engine") or "@openreel/core")


__all__ = ["OpenReelRuntimeError", "apply_openreel_timeline_command"]
