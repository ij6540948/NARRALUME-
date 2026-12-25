#!/usr/bin/env python3
"""NARRALUME pre-release read-only audit & release manifest generator (A30-09~A30-14 / A24-11)."""
from __future__ import annotations

import argparse
import ast
import csv
import hashlib
import json
import re
import subprocess
import sys
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

ADAPTER_MAX_LINES = 300
_OPEN_STATUSES = {"待做", "施工中", "待复查"}
_STEP9_HINTS = (
    "真机", "外网", "人工", "收尾", "点验", "真浏览器", "多机", "显卡",
    "5080", "3050", "压力", "长稳", "盲测", "联调", "安装器", "实测", "订阅", "10gbe",
)
_FAKE_BUTTON_RE = re.compile(r"onClick\s*=\s*\{\s*\(\s*\)\s*=>\s*(?:\{\s*\}|undefined|null)\s*\}")
_TODO_RE = re.compile(r"\b(?:TODO|FIXME|TODO_FAKE)\b")
_SHA40_RE = re.compile(r"^[0-9a-f]{40}$", re.I)
_SHA64_RE = re.compile(r"^[0-9a-f]{64}$", re.I)


def _sha256_file(path: Path) -> str:
    if not path.is_file():
        return ""
    with path.open("rb") as fh:
        return hashlib.file_digest(fh, "sha256").hexdigest()


def _git_cmd(repo: Path, *args: str) -> str:
    res = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, check=False)
    return res.stdout.strip() if res.returncode == 0 else ""


def _audit_locks(repo: Path) -> dict[str, Any]:
    issues: list[str] = []
    vendor_p, runtime_p = repo / "locks" / "vendor-commits.json", repo / "locks" / "runtime-binaries.json"
    source_csv_p = repo / "spec" / "规范" / "源码锁定表.csv"
    vendor_n = runtime_n = csv_n = 0
    if vendor_p.is_file():
        vdata = json.loads(vendor_p.read_text(encoding="utf-8"))
        vendor_n = len(vdata)
        issues += [f"vendor `{k}` unpinned" for k, v in vdata.items() if not _SHA40_RE.fullmatch(str((v or {}).get("commit") or ""))]
    else:
        issues.append("missing locks/vendor-commits.json")
    if runtime_p.is_file():
        rdata = json.loads(runtime_p.read_text(encoding="utf-8"))
        runtime_n = len(rdata)
        for k, spec in rdata.items():
            for plat in ("windows", "linux"):
                if plat in spec and not _SHA64_RE.fullmatch(str((spec[plat] or {}).get("sha256") or "")):
                    issues.append(f"runtime `{k}.{plat}` missing sha256")
    else:
        issues.append("missing locks/runtime-binaries.json")
    if source_csv_p.is_file():
        with source_csv_p.open(encoding="utf-8-sig", newline="") as fh:
            rows = list(csv.DictReader(fh))
        csv_n = len(rows)
        issues += [f"源码锁定表 row {i} incomplete" for i, r in enumerate(rows, 2) if not (r.get("仓库") and r.get("锁定提交号"))]
    else:
        issues.append("missing spec/规范/源码锁定表.csv")

    dep_files = (
        "pnpm-lock.yaml", "services/controller/pyproject.toml", "services/worker/pyproject.toml",
        "locks/runtime-binaries.json", "locks/vendor-commits.json", "spec/规范/源码锁定表.csv",
        "config/custom_nodes_lock.json", "config/model_manifest.json", "config/quant_loaders.json",
    )
    hashes: dict[str, dict[str, Any]] = {}
    for rel in dep_files:
        fp = repo / rel
        ok = fp.is_file()
        if not ok:
            issues.append(f"missing lock/manifest: {rel}")
        hashes[rel] = {"exists": ok, "sha256": _sha256_file(fp), "size_bytes": fp.stat().st_size if ok else 0}
    return {"ok": not issues, "vendor_commits_count": vendor_n, "runtime_binaries_count": runtime_n, "source_lock_rows": csv_n, "files": hashes, "issues": issues}


def _audit_checklist_csv(repo: Path) -> dict[str, Any]:
    csv_p = repo / "spec" / "施工清单.csv"
    if not csv_p.is_file():
        return {"ok": False, "error": "missing spec/施工清单.csv"}
    with csv_p.open(encoding="utf-8-sig", newline="") as fh:
        rows = list(csv.DictReader(fh))
    counts = dict(Counter(r.get("状态", "") for r in rows))
    step9, local = [], []
    for r in rows:
        st = r.get("状态", "")
        if st not in _OPEN_STATUSES:
            continue
        blob = " ".join(r.get(k, "") for k in ("现在", "要做到", "施工块", "类别", "事项")).lower()
        is_s9 = st == "待复查" or r.get("施工块") == "收尾集中验收" or any(h in blob for h in _STEP9_HINTS)
        entry = {"id": r.get("编号", ""), "status": st, "block": r.get("施工块", ""), "item": r.get("事项", ""), "classification": "step9_hardware_network_or_human" if is_s9 else "local_closable"}
        (step9 if is_s9 else local).append(entry)
    return {
        "ok": True, "sha256": _sha256_file(csv_p), "total_rows": len(rows), "status_counts": counts,
        "open_count": len(step9) + len(local), "step9_hardware_network_or_human_count": len(step9),
        "local_closable_count": len(local), "step9_items": step9, "local_closable_items": local,
    }


def _scan_web_fake_buttons(repo: Path) -> dict[str, Any]:
    web_src, fake_hits, todo_hits, scanned = repo / "apps" / "web" / "src", [], [], 0
    if web_src.is_dir():
        for fp in sorted(web_src.rglob("*")):
            if fp.suffix.lower() not in {".ts", ".tsx", ".js", ".jsx"} or not fp.is_file():
                continue
            scanned += 1
            rel = fp.relative_to(repo).as_posix()
            for lineno, line in enumerate(fp.read_text(encoding="utf-8", errors="ignore").splitlines(), 1):
                if _FAKE_BUTTON_RE.search(line):
                    fake_hits.append({"file": rel, "line": lineno, "snippet": line.strip()[:120]})
                if _TODO_RE.search(line):
                    todo_hits.append({"file": rel, "line": lineno, "snippet": line.strip()[:120]})
    return {"ok": not fake_hits and not todo_hits, "files_scanned": scanned, "fake_buttons": fake_hits, "todos": todo_hits}


def _extract_routes(repo: Path) -> list[dict[str, str]]:
    rdir, routes = repo / "services" / "controller" / "src" / "narralume_controller" / "routers", []
    if not rdir.is_dir():
        return routes
    for fp in sorted(rdir.glob("*.py")):
        if fp.name == "__init__.py":
            continue
        tree = ast.parse(fp.read_text(encoding="utf-8"), filename=str(fp))
        prefixes: dict[str, str] = {}
        for node in tree.body:
            if isinstance(node, ast.Assign) and isinstance(node.value, ast.Call):
                fn = node.value.func
                if (fn.id if isinstance(fn, ast.Name) else getattr(fn, "attr", "")) == "APIRouter":
                    pref = next((kw.value.value for kw in node.value.keywords if kw.arg == "prefix" and isinstance(kw.value, ast.Constant) and isinstance(kw.value.value, str)), "")
                    for tgt in node.targets:
                        if isinstance(tgt, ast.Name):
                            prefixes[tgt.id] = pref
        for node in ast.walk(tree):
            if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            for dec in node.decorator_list:
                if isinstance(dec, ast.Call) and isinstance(dec.func, ast.Attribute) and dec.args and isinstance(dec.args[0], ast.Constant) and isinstance(dec.args[0].value, str):
                    method = dec.func.attr.upper()
                    if method in {"GET", "POST", "PUT", "DELETE", "PATCH"}:
                        rname = dec.func.value.id if isinstance(dec.func.value, ast.Name) else "router"
                        routes.append({"method": method, "path": f"{prefixes.get(rname, '')}{dec.args[0].value}", "router": fp.name, "handler": node.name})
    return sorted(routes, key=lambda r: (r["path"], r["method"]))


def _audit_adapters(repo: Path) -> dict[str, Any]:
    items, over_limit = [], []
    for rel_dir in ("services/controller/adapters", "services/worker/adapters"):
        adir = repo / rel_dir
        if not adir.is_dir():
            continue
        for fp in sorted(adir.rglob("*.py")):
            lines = [ln for ln in fp.read_text(encoding="utf-8", errors="ignore").splitlines() if ln.strip() and not ln.strip().startswith("#")]
            rec = {"path": fp.relative_to(repo).as_posix(), "nonempty_lines": len(lines), "within_limit": len(lines) <= ADAPTER_MAX_LINES}
            items.append(rec)
            if not rec["within_limit"]:
                over_limit.append(rec)
    return {"ok": not over_limit, "max_lines": ADAPTER_MAX_LINES, "count": len(items), "over_limit": over_limit, "adapters": items}


def build_release_audit(repo_root: Path | None = None) -> dict[str, Any]:
    """Assemble full machine-readable pre-release verification report."""
    repo = (repo_root or Path(__file__).resolve().parents[1]).resolve()
    locks, checklist, web_scan, routes, adapters = _audit_locks(repo), _audit_checklist_csv(repo), _scan_web_fake_buttons(repo), _extract_routes(repo), _audit_adapters(repo)
    mp = repo / "config" / "model_manifest.json"
    tp = json.loads(mp.read_text(encoding="utf-8")).get("trust_policy") or {} if mp.is_file() else {}
    trust_ok = tp.get("allow_trust_remote_code") is False and tp.get("block_symlinks") is True
    redact_ok = (repo / "services/controller/src/narralume_controller/quant_policy.py").is_file()
    report: dict[str, Any] = {
        "generated_at": datetime.now(UTC).isoformat(),
        "git_branch": _git_cmd(repo, "rev-parse", "--abbrev-ref", "HEAD"),
        "git_commit": _git_cmd(repo, "rev-parse", "HEAD"),
        "ok": locks["ok"] and checklist.get("ok", False) and web_scan["ok"] and adapters["ok"] and trust_ok and redact_ok,
        "locks": locks, "checklist": checklist, "web_fake_button_scan": web_scan,
        "routes": {"count": len(routes), "items": routes}, "adapters": adapters,
        "privacy_and_trust": {"model_trust_policy_ok": trust_ok, "redaction_module_present": redact_ok},
    }
    report["manifest_sha256"] = hashlib.sha256(json.dumps(report, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()
    return report


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description="NARRALUME pre-release read-only audit & manifest generator")
    ap.add_argument("--json-out", type=str, default="", help="Optional path to write full JSON release manifest")
    args = ap.parse_args()
    report = build_release_audit()
    if args.json_out:
        out_p = Path(args.json_out)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        out_p.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    cl = report["checklist"]
    print(f"NARRALUME Release Audit @ {report['git_branch']} ({report['git_commit'][:12] or 'no-git'})")
    print(f"  Locks OK        : {report['locks']['ok']} (vendor={report['locks']['vendor_commits_count']}, binaries={report['locks']['runtime_binaries_count']}, csv={report['locks']['source_lock_rows']})")
    print(f"  Checklist CSV   : total={cl.get('total_rows')} status={cl.get('status_counts')}")
    print(f"  Open Breakdown  : open={cl.get('open_count')} (Step9={cl.get('step9_hardware_network_or_human_count')}, local={cl.get('local_closable_count')})")
    print(f"  Web Fake Buttons: ok={report['web_fake_button_scan']['ok']} (scanned={report['web_fake_button_scan']['files_scanned']}, fake={len(report['web_fake_button_scan']['fake_buttons'])}, todos={len(report['web_fake_button_scan']['todos'])})")
    print(f"  Routes/Adapters : routes={report['routes']['count']}, adapters={report['adapters']['count']} (max<={report['adapters']['max_lines']}, ok={report['adapters']['ok']})")
    print(f"  Manifest SHA256 : {report['manifest_sha256']}")
    print(f"  VERDICT         : {'PASS' if report['ok'] else 'BLOCKED'}")
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
