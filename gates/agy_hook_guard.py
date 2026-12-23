#!/usr/bin/env python3
"""
NARRALUME Antigravity PreToolUse Physical Guard (Strictly Aligned to AGENTS.md & spec/施工总则.md)
------------------------------------------------------------------------------------------------
Enforces ONLY the user's frozen plan rules (ZERO self-invented rules):
  1. Zero modification of upstream open-source code (`vendor/*`, `C:/Studio-Next/ComfyUI`) or frozen `spec/*`, `AGENTS.md`.
  2. Zero self-reinvention:
     - Bans archived/legacy libraries, fake/stub patterns, hardcoded fake demo media, and surface-only `Object.keys(lib).length` reuse.
     - Bans hand-rolled FFmpeg multi-track NLE compositor primitives (delegate to locked Shotcut MLT `melt.exe`).
     - Enforces `AGENTS.md` line 36: every adapter under `services/*/adapters/*.py` <= 300 non-empty code lines.
  3. Zero hardcoding of models, settings, or ComfyUI node workflows in code; forbidden gold hex in frontend.
"""
from __future__ import annotations

import datetime as dt
import json
import re
import sys
from pathlib import Path
from typing import Any

REPO_ROOT = Path(r"C:\Users\eggda\.gemini\antigravity\scratch\narralume").resolve()
AUDIT_LOG = REPO_ROOT / "gates" / ".hook_audit.log"

BANNED_PATTERNS = [
    "facebookresearch/demucs",
    "xinntao/real-esrgan",
    "realesrgan",
    "clauderic/dnd-kit",
    "@dnd-kit/",
    "opencut-classic",
    "minio/minio",
    "mediacrawler",
    "nanowindlab/moss-tts",
]

FORBIDDEN_FAKE_RE = re.compile(
    r"\b(fake_progress|mock_video|simplified_nle|fallback_stub|TODO_FAKE|placeholder_render)\b",
    re.IGNORECASE,
)

FORBIDDEN_DEMO_MEDIA_RE = re.compile(
    r"(coast-lighthouse\.jpg|coast-walking\.jpg|coast-closeup\.jpg|coast-waves\.jpg|\bSTARTER_MEDIA_CLIPS\b|\bMUSIC_BIN_CLIPS\b|\bbuildLocalStarterProjects\b)",
    re.IGNORECASE,
)

FAKE_LIB_REUSE_RE = re.compile(
    r"Object\.keys\(\s*(mediabunny|openreel|wavesurfer)\s*\)\.length",
    re.IGNORECASE,
)

FORBIDDEN_CUSTOM_NLE_ENGINE_RE = re.compile(
    r"(xfade=transition=|sidechaincompress=|def\s+stitch_v1_with_transitions\b|def\s+apply_overlay_tracks_ffmpeg\b|def\s+build_pro_audio_filtergraph\b|def\s+build_keyframe_expr\b|def\s+normalize_v1_segment\b)",
    re.IGNORECASE,
)

FORBIDDEN_GOLD_HEX = ("#ffd700", "#d4af37", "#c5a059", "#e5c158", "#daa520", "#b8860b")

HARDCODED_CTRL_MODEL_RE = re.compile(
    r'model_ids\s*=\s*\[\s*["\'](musetalk|qwen3-tts|moss-tts|ace-step|mmaudio|wan-2\.2|flux-qwen|minimax-h3|seedvr2|faster-whisper|paddleocr)',
    re.IGNORECASE,
)

HARDCODED_UI_MODEL_RE = re.compile(
    r'["\'](wan-2\.2-14b-nvfp4-lightx2v|minimax-h3-w6a8-optional|minimax-h3-nvfp4|wangp-wan2\.2-i2v|musetalk-v1\.5|qwen3-tts-0\.6b|flux1-schnell|flux1-dev)["\']',
    re.IGNORECASE,
)

HARDCODED_COMFY_NODE_RE = re.compile(r'["\']class_type["\']\s*:\s*["\'][A-Za-z0-9_]+["\']')

PROTECTED_HOOK_FILES = {
    "gates/agy_hook_guard.py",
    ".agents/hooks.json",
    ".git/hooks/pre-commit",
}

# Frozen AGENTS.md line 36
MAX_ADAPTER_NON_EMPTY_LINES = 300


def _norm_posix(p: str) -> str:
    return p.replace("\\", "/").strip()


def _rel_to_repo(raw_path: str) -> str | None:
    if not raw_path:
        return None
    try:
        resolved = Path(raw_path).resolve()
        return resolved.relative_to(REPO_ROOT).as_posix()
    except Exception:
        norm = _norm_posix(raw_path)
        repo_norm = _norm_posix(str(REPO_ROOT)).lower()
        if norm.lower().startswith(repo_norm + "/"):
            return norm[len(repo_norm) + 1 :]
        return None


def _count_non_empty_code_lines(text: str) -> int:
    count = 0
    for line in text.splitlines():
        s = line.strip()
        if s and not s.startswith("#"):
            count += 1
    return count


def _simulate_new_content(tool_name: str, args: dict[str, Any], target_path: Path) -> str | None:
    if "Content" in args and isinstance(args["Content"], str):
        if args.get("Append") and target_path.is_file():
            return target_path.read_text(encoding="utf-8", errors="ignore") + args["Content"]
        return args["Content"]
    if "CodeContent" in args and isinstance(args["CodeContent"], str):
        return args["CodeContent"]

    if not target_path.is_file():
        return None
    orig = target_path.read_text(encoding="utf-8", errors="ignore")

    if isinstance(args.get("Edits"), list):
        cur = orig
        for item in args["Edits"]:
            if isinstance(item, dict) and isinstance(item.get("Target"), str) and isinstance(item.get("Replacement"), str):
                cur = cur.replace(item["Target"], item["Replacement"])
        return cur
    if isinstance(args.get("Target"), str) and isinstance(args.get("Replacement"), str):
        return orig.replace(args["Target"], args["Replacement"])
    if isinstance(args.get("TargetContent"), str) and isinstance(args.get("ReplacementContent"), str):
        return orig.replace(args["TargetContent"], args["ReplacementContent"])
    if isinstance(args.get("ReplacementChunks"), list):
        cur = orig
        for ch in args["ReplacementChunks"]:
            if isinstance(ch, dict) and isinstance(ch.get("TargetContent"), str) and isinstance(ch.get("ReplacementContent"), str):
                cur = cur.replace(ch["TargetContent"], ch["ReplacementContent"])
        return cur
    return None


def _log(event: str, tool_name: str, decision: str, detail: str) -> None:
    try:
        AUDIT_LOG.parent.mkdir(parents=True, exist_ok=True)
        ts = dt.datetime.now(dt.timezone.utc).isoformat()
        with AUDIT_LOG.open("a", encoding="utf-8") as fh:
            fh.write(f"{ts} | {event} | {tool_name} | {decision} | {detail}\n")
    except Exception:
        pass


def _deny(tool_name: str, reason: str) -> dict[str, Any]:
    _log("PreToolUse", tool_name, "DENY", reason)
    return {"decision": "deny", "reason": reason}


def _allow(tool_name: str, detail: str = "ok") -> dict[str, Any]:
    _log("PreToolUse", tool_name, "ALLOW", detail)
    return {"decision": "allow"}


def check_command(tool_name: str, cmd: str) -> dict[str, Any]:
    low = cmd.lower()
    if "--no-verify" in low or (" -n " in low and "git commit" in low):
        return _deny(tool_name, "HARD BLOCK [HOOK PROTECTION]: --no-verify is strictly forbidden; commits must pass physical gate.")
    for hp in ("hooks.json", "agy_hook_guard.py", ".git/hooks/pre-commit", ".git\\hooks\\pre-commit"):
        if hp in low and any(op in low for op in ("remove-item", " rm ", "del ", "erase ", "set-content", "out-file", "> ", "truncate", "mv ", "move-item", "rename-item")):
            return _deny(tool_name, f"HARD BLOCK [HOOK PROTECTION]: Shell mutation of protection hook `{hp}` is forbidden.")
    mutating_ops = ("set-content", "add-content", "out-file", "remove-item", "sed -i", "git apply", "git checkout --", "patch ", ">>", " > ")
    upstream_targets = (
        "vendor/openreel-video", "vendor\\openreel-video",
        "vendor/hypit", "vendor\\hypit",
        "vendor/rea-video", "vendor\\rea-video",
        "vendor/screenwriting-skills", "vendor\\screenwriting-skills",
        "studio-next/comfyui", "studio-next\\comfyui",
    )
    for ut in upstream_targets:
        if ut in low and any(op in low for op in mutating_ops):
            return _deny(tool_name, f"HARD BLOCK [IRON LAW 1]: Shell modification of upstream open-source repo `{ut}` is strictly forbidden.")
    return _allow(tool_name, "command_checked")


def check_file_mutation(tool_name: str, args: dict[str, Any]) -> dict[str, Any]:
    raw_path = str(args.get("Path") or args.get("TargetFile") or "")
    if not raw_path:
        return _allow(tool_name, "no_path")

    norm = _norm_posix(raw_path)
    norm_low = norm.lower()

    if "studio-next/comfyui" in norm_low:
        return _deny(tool_name, f"HARD BLOCK [IRON LAW 1]: Modifying C:/Studio-Next/ComfyUI is strictly forbidden ({raw_path}).")

    rel = _rel_to_repo(raw_path)
    if rel is None:
        if norm_low.endswith("/.gemini/config/hooks.json"):
            content = str(args.get("Content") or args.get("Replacement") or "")
            if '"enabled": false' in content.lower() or '"enabled":false' in content.lower():
                return _deny(tool_name, "HARD BLOCK [HOOK PROTECTION]: Disabling global ~/.gemini/config/hooks.json is forbidden.")
        return _allow(tool_name, f"outside_repo:{norm}")

    if rel.startswith("vendor/"):
        return _deny(tool_name, f"HARD BLOCK [IRON LAW 1]: Modifying upstream open-source code `{rel}` is strictly forbidden (zero-edit rule).")
    if rel.startswith("spec/") or rel == "AGENTS.md":
        return _deny(tool_name, f"HARD BLOCK [SPEC INTEGRITY]: Modifying user's frozen plan/rules `{rel}` is strictly forbidden.")

    if rel in PROTECTED_HOOK_FILES:
        new_txt = _simulate_new_content(tool_name, args, REPO_ROOT / rel) or ""
        if rel.endswith("hooks.json") and ('"enabled": false' in new_txt.lower() or '"enabled":false' in new_txt.lower()):
            return _deny(tool_name, f"HARD BLOCK [HOOK PROTECTION]: Disabling `{rel}` is forbidden.")
        return _allow(tool_name, f"hook_file:{rel}")

    if not (rel.startswith("services/") or rel.startswith("apps/")):
        return _allow(tool_name, f"non_prod_path:{rel}")

    if "/tests/" in f"/{rel}":
        return _allow(tool_name, f"test_file:{rel}")

    target_file = REPO_ROOT / rel
    new_text = _simulate_new_content(tool_name, args, target_file)
    if new_text is None:
        return _allow(tool_name, f"unsimulated:{rel}")

    low_new = new_text.lower()

    for bad in BANNED_PATTERNS:
        if bad in low_new:
            return _deny(tool_name, f"HARD BLOCK [AGENTS.md]: Banned archived/legacy library `{bad}` detected in `{rel}`.")

    fm = FORBIDDEN_FAKE_RE.search(new_text)
    if fm:
        return _deny(tool_name, f"HARD BLOCK [AGENTS.md]: Forbidden fake/stub pattern `{fm.group(0)}` detected in `{rel}`.")

    if rel.startswith("apps/web/src/"):
        for ghex in FORBIDDEN_GOLD_HEX:
            if ghex in low_new:
                return _deny(tool_name, f"HARD BLOCK [AGENTS.md]: Forbidden gold color `{ghex}` detected in `{rel}`.")
        uhm = HARDCODED_UI_MODEL_RE.search(new_text)
        if uhm:
            return _deny(tool_name, f"HARD BLOCK [ZERO HARDCODE]: Hardcoded model ID `{uhm.group(0)}` forbidden in frontend `{rel}`.")
        dm = FORBIDDEN_DEMO_MEDIA_RE.search(new_text)
        if dm:
            return _deny(tool_name, f"HARD BLOCK [R10/R11]: Hardcoded demo media `{dm.group(0)}` forbidden in `{rel}`.")
        fr = FAKE_LIB_REUSE_RE.search(new_text)
        if fr:
            return _deny(tool_name, f"HARD BLOCK [R06]: Surface-only library reference `{fr.group(0)}` forbidden in `{rel}`. Invoke real upstream APIs!")

    if rel.startswith("services/controller/") and not rel.endswith("capability_registry.py"):
        hm = HARDCODED_CTRL_MODEL_RE.search(new_text)
        if hm:
            return _deny(tool_name, f"HARD BLOCK [ZERO HARDCODE]: Hardcoded controller `{hm.group(0)}` forbidden in `{rel}`.")

    if rel.startswith("services/controller/adapters/") and rel.endswith(".py"):
        cm_nle = FORBIDDEN_CUSTOM_NLE_ENGINE_RE.search(new_text)
        if cm_nle:
            return _deny(
                tool_name,
                f"HARD BLOCK [R06/§7.3]: Hand-rolled FFmpeg NLE compositor `{cm_nle.group(0)}` forbidden in `{rel}`. "
                "Delegate multi-track rendering to locked Shotcut MLT `melt.exe`!",
            )

    if rel.startswith("services/worker/adapters/") and rel.endswith(".py") and not rel.endswith("pluggable_executor.py"):
        cm = HARDCODED_COMFY_NODE_RE.search(new_text)
        if cm:
            return _deny(
                tool_name,
                f"HARD BLOCK [ZERO HARDCODE]: Hardcoded ComfyUI node dict `{cm.group(0)}` forbidden in `{rel}`. "
                "Externalize workflow JSON to config/workflow_templates/comfyui_*.json!",
            )

    is_adapter = (
        (rel.startswith("services/controller/adapters/") or rel.startswith("services/worker/adapters/"))
        and rel.endswith(".py")
        and not rel.endswith("__init__.py")
    )
    if is_adapter:
        new_lines = _count_non_empty_code_lines(new_text)
        old_lines = _count_non_empty_code_lines(target_file.read_text(encoding="utf-8", errors="ignore")) if target_file.is_file() else 0
        if new_lines > MAX_ADAPTER_NON_EMPTY_LINES:
            if old_lines == 0 or new_lines >= old_lines:
                return _deny(
                    tool_name,
                    f"HARD BLOCK [AGENTS.md L36]: Adapter `{rel}` has {new_lines} non-empty lines (limit {MAX_ADAPTER_NON_EMPTY_LINES}, previous {old_lines}).",
                )

    return _allow(tool_name, f"checked:{rel}")


def main() -> int:
    raw = sys.stdin.buffer.read().decode("utf-8", errors="replace")
    try:
        payload = json.loads(raw) if raw.strip() else {}
    except Exception:
        print(json.dumps({"decision": "allow"}))
        return 0

    event = str(payload.get("hookEventName") or "PreToolUse")
    if event != "PreToolUse":
        _log(event, "-", "PASS", f"invocationNum={payload.get('invocationNum')}")
        print(json.dumps({}))
        return 0

    tc = payload.get("toolCall") or {}
    tool_name = str(tc.get("name") or "").lower()
    args = tc.get("args") or {}
    if not isinstance(args, dict):
        args = {}

    if "CommandLine" in args or "command" in args or tool_name in {"run_command", "run_shell_command"}:
        result = check_command(tool_name, str(args.get("CommandLine") or args.get("command") or ""))
    elif any(k in args for k in ("Content", "Replacement", "Edits", "CodeContent", "ReplacementContent", "ReplacementChunks")) or tool_name in {"write_file", "edit_file", "write_to_file", "replace_file_content", "multi_replace_file_content"}:
        result = check_file_mutation(tool_name, args)
    else:
        result = _allow(tool_name, "passthrough")

    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
