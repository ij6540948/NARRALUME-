#!/usr/bin/env python3
"""NARRALUME pre-release read-only audit & release manifest generator (A30-09~A30-14 / A24-11 / R3-A)."""
from __future__ import annotations

import argparse
import ast
import csv
import hashlib
import json
import re
import subprocess
import sys
from collections import Counter, defaultdict
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

ADAPTER_MAX_LINES = 300
_OPEN_STATUSES = {"待做", "施工中", "待复查"}
_STEP9_HINTS = ("真机", "外网", "人工", "收尾", "点验", "真浏览器", "多机", "显卡", "5080", "3050", "压力", "长稳", "盲测", "联调", "安装器", "实测", "订阅", "10gbe")
_SHA40_RE, _SHA64_RE = re.compile(r"^[0-9a-f]{40}$", re.I), re.compile(r"^[0-9a-f]{64}$", re.I)
_FRONTEND_ROUTE_DIRS = ("apps/web/src", "apps/editor/src", "apps/flows/nodes")
_WEB_STATIC_CHECKS: dict[str, re.Pattern[str]] = {
    "fake_buttons": re.compile(r"onClick\s*=\s*\{\s*\(\s*\)\s*=>\s*(?:\{\s*\}|undefined|null)\s*\}", re.S),
    "todos": re.compile(r"\b(?:TODO|FIXME|TODO_FAKE)\b"),
    "window_confirm": re.compile(r"\bwindow\.confirm\s*\("),
    "exec_command": re.compile(r"\bdocument\.execCommand\s*\("),
    "bare_select": re.compile(r"<select(?:\s|>|/)", re.S),
    "bare_range_input": re.compile(r"""<input\b[^>]*\btype\s*=\s*["']range["']""", re.S),
    "bare_audio_controls": re.compile(r"<audio\b[^>]*\bcontrols(?:\s|=|>|/)", re.S),
    "bare_tab_button": re.compile(r"""<button\b[^>]*\brole\s*=\s*["']tab["']""", re.S),
}
# Explicit non-UI machine/worker/internal-protocol/dynamic-download route whitelist only.
# User-level routes MUST NEVER be added here; unwired user routes must fail route_wiring["ok"].
_NON_UI_ROUTE_WHITELIST: dict[tuple[str, str], tuple[str, str]] = {
    # Worker communication (8 routes)
    ("POST", "/api/v1/pairing/redeem"): ("worker_communication", "算力机凭一次性配对码换取令牌（worker_entry.py）"),
    ("POST", "/api/v1/workers/register"): ("worker_communication", "算力机注册设备规格与能力清单（tags=[WORKER]）"),
    ("POST", "/api/v1/workers/{worker_id}/heartbeat"): ("worker_communication", "算力机心跳与 model_dirs 同步（tags=[WORKER]）"),
    ("POST", "/api/v1/workers/{worker_id}/lease"): ("worker_communication", "算力机租约领取计算任务（tags=[WORKER]）"),
    ("POST", "/api/v1/workers/{worker_id}/watch"): ("worker_communication", "算力机向调度器询问守候队列（tags=[WORKER]）"),
    ("POST", "/api/v1/workers/{worker_id}/jobs/{job_id}/events"): ("worker_communication", "算力机流式回传进度/耗时/日志（tags=[WORKER]）"),
    ("POST", "/api/v1/workers/{worker_id}/jobs/{job_id}/commit"): ("worker_communication", "算力机提交任务产物（tags=[WORKER]）"),
    ("POST", "/api/v3/cluster/qualifications"): ("worker_communication", "算力机上报硬件能力资格证明（tags=[WORKER]）"),
    # Internal protocol / shutdown / OpenAI-compatible callbacks (4 routes)
    ("GET", "/api/v1/auth/jwks.json"): ("internal_protocol_shutdown_callback", "Temporal Server JWT 验签 JWKS 协议端点"),
    ("POST", "/api/v1/platform/shutdown"): ("internal_protocol_shutdown_callback", "desktop_entry.py 与安装包 --stop-graceful 内部停机端点"),
    ("POST", "/api/v1/jobs/{job_id}/eyes/chat/completions"): ("internal_protocol_shutdown_callback", "算力机拉片视觉分析 OpenAI 兼容内部回调"),
    ("POST", "/api/v1/rough/{project_id}/chat/completions"): ("internal_protocol_shutdown_callback", "剪辑台 AI 粗剪回调（由 /rough/{id}/connection 动态下发）"),
    # Dynamic download_url routes returned by POST endpoints (2 routes)
    ("GET", "/api/v1/projects/{project_id}/bundle/{bundle_id}"): ("dynamic_download_url", "由 POST /projects/{id}/bundle 动态返回 download_url"),
    ("GET", "/api/v1/projects/{project_id}/exports/{fmt}"): ("dynamic_download_url", "由 POST /projects/{id}/exports 动态返回 download_url"),
}


def _sha256_file(path: Path) -> str:
    if not path.is_file():
        return ""
    with path.open("rb") as fh:
        return hashlib.file_digest(fh, "sha256").hexdigest()


def _git_cmd(repo: Path, *args: str) -> str:
    res = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, check=False)
    return res.stdout.strip() if res.returncode == 0 else ""


def _audit_locks(repo: Path) -> dict[str, Any]:
    issues, vendor_n, runtime_n, csv_n = [], 0, 0, 0
    vp, rp, cp = repo / "locks/vendor-commits.json", repo / "locks/runtime-binaries.json", repo / "spec/规范/源码锁定表.csv"
    if vp.is_file():
        vdata = json.loads(vp.read_text(encoding="utf-8")); vendor_n = len(vdata)
        issues += [f"vendor `{k}` unpinned" for k, v in vdata.items() if not _SHA40_RE.fullmatch(str((v or {}).get("commit") or ""))]
    else: issues.append("missing locks/vendor-commits.json")
    if rp.is_file():
        rdata = json.loads(rp.read_text(encoding="utf-8")); runtime_n = len(rdata)
        issues += [f"runtime `{k}.{p}` missing sha256" for k, s in rdata.items() for p in ("windows", "linux") if p in s and not _SHA64_RE.fullmatch(str((s[p] or {}).get("sha256") or ""))]
    else: issues.append("missing locks/runtime-binaries.json")
    if cp.is_file():
        with cp.open(encoding="utf-8-sig", newline="") as fh: rows = list(csv.DictReader(fh))
        csv_n = len(rows)
        issues += [f"源码锁定表 row {i} incomplete" for i, r in enumerate(rows, 2) if not (r.get("仓库") and r.get("锁定提交号"))]
    else: issues.append("missing spec/规范/源码锁定表.csv")
    deps = ("pnpm-lock.yaml", "services/controller/pyproject.toml", "services/worker/pyproject.toml", "locks/runtime-binaries.json", "locks/vendor-commits.json", "spec/规范/源码锁定表.csv", "config/custom_nodes_lock.json", "config/model_manifest.json", "config/quant_loaders.json")
    hashes = {rel: {"exists": (fp := repo / rel).is_file(), "sha256": _sha256_file(fp), "size_bytes": fp.stat().st_size if fp.is_file() else 0} for rel in deps}
    issues += [f"missing lock/manifest: {rel}" for rel, info in hashes.items() if not info["exists"]]
    return {"ok": not issues, "vendor_commits_count": vendor_n, "runtime_binaries_count": runtime_n, "source_lock_rows": csv_n, "files": hashes, "issues": issues}


def _audit_checklist_csv(repo: Path) -> dict[str, Any]:
    csv_p = repo / "spec/施工清单.csv"
    if not csv_p.is_file(): return {"ok": False, "error": "missing spec/施工清单.csv"}
    with csv_p.open(encoding="utf-8-sig", newline="") as fh: rows = list(csv.DictReader(fh))
    step9, local = [], []
    for r in rows:
        if (st := r.get("状态", "")) in _OPEN_STATUSES:
            blob = " ".join(r.get(k, "") for k in ("现在", "要做到", "施工块", "类别", "事项")).lower()
            is_s9 = st == "待复查" or r.get("施工块") == "收尾集中验收" or any(h in blob for h in _STEP9_HINTS)
            (step9 if is_s9 else local).append({"id": r.get("编号", ""), "status": st, "block": r.get("施工块", ""), "item": r.get("事项", ""), "classification": "step9_hardware_network_or_human" if is_s9 else "local_closable"})
    return {"ok": True, "sha256": _sha256_file(csv_p), "total_rows": len(rows), "status_counts": dict(Counter(r.get("状态", "") for r in rows)), "open_count": len(step9) + len(local), "step9_hardware_network_or_human_count": len(step9), "local_closable_count": len(local), "step9_items": step9, "local_closable_items": local}


def _scan_web_fake_buttons(repo: Path) -> dict[str, Any]:
    web_src, hits, scanned = repo / "apps/web/src", {k: [] for k in _WEB_STATIC_CHECKS}, 0
    for fp in (sorted(web_src.rglob("*")) if web_src.is_dir() else ()):
        if fp.suffix.lower() in {".ts", ".tsx", ".js", ".jsx"} and fp.is_file():
            scanned += 1; rel, text = fp.relative_to(repo).as_posix(), fp.read_text(encoding="utf-8", errors="ignore")
            for key, pat in _WEB_STATIC_CHECKS.items():
                hits[key].extend({"file": rel, "line": text.count("\n", 0, m.start()) + 1, "snippet": " ".join(m.group(0).split())[:120]} for m in pat.finditer(text))
    total = sum(len(v) for v in hits.values())
    return {"ok": total == 0, "files_scanned": scanned, "violations_count": total, **hits}


def _extract_routes(repo: Path) -> list[dict[str, Any]]:
    rdir, routes = repo / "services/controller/src/narralume_controller/routers", []
    for fp in (sorted(rdir.glob("*.py")) if rdir.is_dir() else ()):
        if fp.name == "__init__.py": continue
        tree, prefixes, in_schema = ast.parse(fp.read_text(encoding="utf-8"), filename=str(fp)), {}, {}
        for node in tree.body:
            if isinstance(node, ast.Assign) and isinstance(node.value, ast.Call) and ((node.value.func.id if isinstance(node.value.func, ast.Name) else getattr(node.value.func, "attr", "")) == "APIRouter"):
                pref = next((kw.value.value for kw in node.value.keywords if kw.arg == "prefix" and isinstance(kw.value, ast.Constant) and isinstance(kw.value.value, str)), "")
                inc = next((kw.value.value for kw in node.value.keywords if kw.arg == "include_in_schema" and isinstance(kw.value, ast.Constant)), True)
                for tgt in node.targets:
                    if isinstance(tgt, ast.Name): prefixes[tgt.id], in_schema[tgt.id] = pref, bool(inc)
        for node in ast.walk(tree):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                for dec in node.decorator_list:
                    if isinstance(dec, ast.Call) and isinstance(dec.func, ast.Attribute) and dec.args and isinstance(dec.args[0], ast.Constant) and isinstance(dec.args[0].value, str) and (method := dec.func.attr.upper()) in {"GET", "POST", "PUT", "DELETE", "PATCH"}:
                        rname = dec.func.value.id if isinstance(dec.func.value, ast.Name) else "router"
                        inc = in_schema.get(rname, True) and not any(kw.arg == "include_in_schema" and isinstance(kw.value, ast.Constant) and kw.value.value is False for kw in dec.keywords)
                        routes.append({"method": method, "path": f"{prefixes.get(rname, '')}{dec.args[0].value}", "router": fp.name, "handler": node.name, "include_in_schema": inc})
    return sorted(routes, key=lambda r: (r["path"], r["method"]))


def _iter_fe_api_paths(text: str) -> list[tuple[int, str]]:
    clean, out = re.sub(r"/\*[\s\S]*?\*/|(?<!:)//[^\n]*", lambda m: "\n" * m.group(0).count("\n"), text), []
    for m in re.finditer(r"/api/", clean):
        i, n, buf, depth = m.start(), len(clean), [], 0
        while i < n:
            if clean[i : i + 2] == "${":
                if depth == 0 and buf and buf[-1] != "/": break
                depth, i = depth + 1, i + 2; buf.append("${")
            elif clean[i] in "{}" and depth > 0:
                depth += 1 if clean[i] == "{" else -1; buf.append(clean[i]); i += 1
            elif depth == 0 and clean[i] in "'\"`? \t\r\n,)];#": break
            else: buf.append(clean[i]); i += 1
        out.append((clean.count("\n", 0, m.start()) + 1, "".join(buf).rstrip("/") or "/"))
    return out


def _audit_route_wiring(repo: Path, routes: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """Cross-verify all schema backend routes against frontend URL/template invocations."""
    all_routes = routes if routes is not None else _extract_routes(repo)
    skipped, schema_routes = [r for r in all_routes if not r.get("include_in_schema", True)], [r for r in all_routes if r.get("include_in_schema", True)]
    fe_scanned, fe_calls = 0, []
    for rel_dir in _FRONTEND_ROUTE_DIRS:
        for fp in (sorted((repo / rel_dir).rglob("*")) if (repo / rel_dir).is_dir() else ()):
            if not fp.is_file() or fp.suffix.lower() not in {".ts", ".tsx", ".js", ".jsx"}: continue
            fe_scanned += 1; rel_p, text = fp.relative_to(repo).as_posix(), fp.read_text(encoding="utf-8", errors="ignore"); lines = text.splitlines()
            for lineno, path_tpl in _iter_fe_api_paths(text):
                stmt = lines[lineno - 1]
                for nxt in lines[lineno : lineno + 3]:
                    if "/api/" in nxt: break
                    stmt += " " + nxt
                methods = set(re.findall(r"""method\s*:\s*['"]([A-Z]+)['"]""", stmt)) | set(re.findall(r"""call\(\s*(?:this|ctx)\s*,\s*['"]([A-Z]+)['"]""", stmt)) or {"GET"}
                if "? { method: 'POST' } : undefined" in stmt or '? { method: "POST" } : undefined' in stmt: methods.add("GET")
                fe_calls.append((path_tpl, methods, f"{rel_p}:{lineno}"))
                ctx = "\n".join(lines[max(0, lineno - 4) : lineno + 1])
                for var in re.findall(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}", path_tpl):
                    if um := re.search(rf"\b{re.escape(var)}\s*:\s*((?:['\"][a-zA-Z0-9_-]+['\"]\s*\|\s*)+['\"][a-zA-Z0-9_-]+['\"])", ctx):
                        fe_calls.extend((path_tpl.replace("${" + var + "}", val), methods, f"{rel_p}:{lineno}(union:{var}={val})") for val in re.findall(r"['\"]([a-zA-Z0-9_-]+)['\"]", um.group(1)))
    by_path: dict[str, set[str]] = defaultdict(set)
    for r in schema_routes: by_path[r["path"]].add(r["method"])
    wired, whitelisted, orphans = [], [], []
    for r in schema_routes:
        rx = re.compile("^" + "".join((r"(?:\$\{[^}]+\}|[^?#]+)" if ":path" in p else r"(?:\$\{[^}]+\}|[^/?#]+)") if p.startswith("{") else re.escape(p) for p in re.split(r"(\{[^}]+\})", r["path"].rstrip("/") or "/")) + "$")
        hits = [(ms, loc) for norm, ms, loc in fe_calls if rx.match(norm)]
        refs = [loc for ms, loc in hits if r["method"] in ms] if len(by_path[r["path"]]) > 1 else [loc for _, loc in hits]
        if refs: wired.append({**r, "frontend_refs": refs[:3]})
        elif (wl := _NON_UI_ROUTE_WHITELIST.get((r["method"], r["path"]))) is not None: whitelisted.append({**r, "category": wl[0], "reason": wl[1]})
        else: orphans.append(r)
    return {"ok": not orphans, "total_routes": len(all_routes), "schema_routes_count": len(schema_routes), "skipped_compat_count": len(skipped), "skipped_compat_routes": skipped, "frontend_files_scanned": fe_scanned, "wired_routes_count": len(wired), "whitelisted_count": len(whitelisted), "whitelisted_by_category": dict(Counter(w["category"] for w in whitelisted)), "whitelisted_routes": whitelisted, "orphan_user_routes_count": len(orphans), "orphan_user_routes": orphans}


def _dotted(node: ast.AST) -> str:
    return node.id if isinstance(node, ast.Name) else (f"{p}.{node.attr}" if (p := _dotted(node.value)) else node.attr) if isinstance(node, ast.Attribute) else ""


def _calls(node: ast.AST) -> list[str]:
    return [n for sub in ast.walk(node) if isinstance(sub, ast.Call) and (n := _dotted(sub.func))]


def _fn(tree: ast.Module | None, name: str) -> ast.FunctionDef | ast.AsyncFunctionDef | None:
    return None if tree is None else next((n for n in tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name == name), None)


def _audit_runtime_wiring(repo: Path) -> dict[str, Any]:
    """AST-verify lifespan background tasks, pre-persist redaction, quant/egress guards & ClusterPolicyModel reads."""
    ctrl, issues = repo / "services/controller/src/narralume_controller", []
    parse = lambda rel: ast.parse((ctrl / rel).read_text(encoding="utf-8"), filename=rel) if (ctrl / rel).is_file() else (issues.append(f"missing {rel}"), None)[1]  # noqa: E731
    main_t, helpers_t, sched_t, prod_t, v3_t = (parse(p) for p in ("main.py", "helpers.py", "scheduling.py", "production.py", "routers/v3_cluster_cognition.py"))
    lf = _fn(main_t, "lifespan")
    spawned = [_dotted(s.args[0].func) for s in (ast.walk(lf) if lf else ()) if isinstance(s, ast.Call) and _dotted(s.func) == "asyncio.create_task" and s.args and isinstance(s.args[0], ast.Call)]
    inbox_ok = any(t.endswith("inbox_watch.collect_stable_inbox_events") for t in spawned)
    gc_ok = any(t.endswith("storage_gc.run_periodic_disk_check") or ((h := _fn(main_t, t)) is not None and any(c.endswith("storage_gc.run_periodic_disk_check") for c in _calls(h))) for t in spawned)
    cleanup_ok = bool(lf and any(isinstance(s, ast.Try) and s.finalbody and any(c.endswith(".cancel") for st in s.finalbody for c in _calls(st)) for s in ast.walk(lf)))
    c_life = {"ok": inbox_ok and gc_ok and cleanup_ok, "inbox_watch_task": inbox_ok, "storage_gc_task": gc_ok, "finally_cleanup": cleanup_ok, "spawned_tasks": spawned}

    ee, red_vars, red_i, add_i, uses_red = _fn(helpers_t, "emit_event"), set(), None, None, False
    for idx, stmt in enumerate(ee.body if ee else ()):
        for sub in ast.walk(stmt):
            if isinstance(sub, ast.Assign) and isinstance(sub.value, ast.Call) and _dotted(sub.value.func).endswith("quant_policy.redact_sensitive"):
                red_i = idx if red_i is None else red_i; red_vars.update(t.id for t in sub.targets if isinstance(t, ast.Name))
            if isinstance(sub, ast.Call) and _dotted(sub.func) == "EventLogModel":
                for kw in sub.keywords:
                    if kw.arg == "payload" and ((isinstance(kw.value, ast.Name) and kw.value.id in red_vars) or (isinstance(kw.value, ast.Call) and _dotted(kw.value.func).endswith("quant_policy.redact_sensitive"))):
                        red_i, uses_red = (idx if red_i is None else red_i), True
            if isinstance(sub, ast.Call) and _dotted(sub.func) == "db.add": add_i = idx if add_i is None else add_i
    c_redact = {"ok": red_i is not None and add_i is not None and red_i <= add_i and uses_red, "redacted_before_add": red_i is not None and add_i is not None and red_i <= add_i, "event_model_uses_redacted": uses_red}

    q_sched = bool(sched_t and any(c.endswith("quant_policy.validate_quant_loader") for c in _calls(sched_t)))
    q_add = bool((aj := _fn(prod_t, "add_job")) is not None and any(c.endswith(("validate_quant_loader_for_dispatch", "validate_quant_loader")) for c in _calls(aj)))
    eg_callers = [f.name for f in (prod_t.body if prod_t else ()) if isinstance(f, (ast.FunctionDef, ast.AsyncFunctionDef)) and f.name != "egress_allowed" and any(c.endswith("egress_allowed") for c in _calls(f))] if _fn(prod_t, "egress_allowed") else []
    eg_v3 = bool((ct := _fn(v3_t, "create_cognition_task")) is not None and any(c.endswith("egress_allowed") for c in _calls(ct)))
    c_guard = {"ok": q_sched and q_add and len(eg_callers) >= 2 and eg_v3, "validate_quant_loader_in_scheduling": q_sched, "validate_quant_loader_in_production_add_job": q_add, "egress_allowed_production_callers": eg_callers, "egress_allowed_in_v3_cognition": eg_v3}

    p_sched = bool((acp := _fn(sched_t, "applied_cluster_policy")) is not None and any(isinstance(s, ast.Call) and _dotted(s.func) == "select" and s.args and _dotted(s.args[0]) == "ClusterPolicyModel" for s in ast.walk(acp)))
    p_nq = bool((nq := _fn(sched_t, "next_queue")) is not None and any(c.endswith("max_parallel_per_gpu") for c in _calls(nq)))
    p_v3 = bool((gp := _fn(v3_t, "get_cluster_pools")) is not None and any(c.endswith("applied_cluster_policy") for c in _calls(gp)) and any(c.endswith("max_parallel_per_gpu") for c in _calls(gp)))
    c_pol = {"ok": p_sched and p_nq and p_v3, "scheduling_queries_cluster_policy": p_sched, "scheduling_next_queue_enforces_policy": p_nq, "v3_cluster_pools_reads_policy": p_v3}

    checks = {"lifespan_background_tasks": c_life, "emit_event_redacts_before_persist": c_redact, "quant_and_egress_enforced": c_guard, "cluster_policy_read_at_runtime": c_pol}
    issues += [f"runtime_wiring check failed: {k}" for k, v in checks.items() if not v["ok"]]
    return {"ok": all(v["ok"] for v in checks.values()), "checks": checks, "issues": issues}


def _audit_adapters(repo: Path) -> dict[str, Any]:
    items = [{"path": fp.relative_to(repo).as_posix(), "nonempty_lines": (n := sum(1 for ln in fp.read_text(encoding="utf-8", errors="ignore").splitlines() if ln.strip() and not ln.strip().startswith("#"))), "within_limit": n <= ADAPTER_MAX_LINES} for rel in ("services/controller/adapters", "services/worker/adapters") for fp in (sorted((repo / rel).rglob("*.py")) if (repo / rel).is_dir() else ())]
    over = [r for r in items if not r["within_limit"]]
    return {"ok": not over, "max_lines": ADAPTER_MAX_LINES, "count": len(items), "over_limit": over, "adapters": items}


def build_release_audit(repo_root: Path | None = None) -> dict[str, Any]:
    """Assemble full machine-readable pre-release verification report."""
    repo = (repo_root or Path(__file__).resolve().parents[1]).resolve()
    locks, checklist, web_scan, routes, adapters = _audit_locks(repo), _audit_checklist_csv(repo), _scan_web_fake_buttons(repo), _extract_routes(repo), _audit_adapters(repo)
    route_wiring, runtime_wiring = _audit_route_wiring(repo, routes), _audit_runtime_wiring(repo)
    mp = repo / "config/model_manifest.json"
    tp = json.loads(mp.read_text(encoding="utf-8")).get("trust_policy") or {} if mp.is_file() else {}
    trust_ok = tp.get("allow_trust_remote_code") is False and tp.get("block_symlinks") is True
    redact_mod = (repo / "services/controller/src/narralume_controller/quant_policy.py").is_file()
    redact_ok = redact_mod and runtime_wiring["checks"]["emit_event_redacts_before_persist"]["ok"]
    report: dict[str, Any] = {
        "generated_at": datetime.now(UTC).isoformat(), "git_branch": _git_cmd(repo, "rev-parse", "--abbrev-ref", "HEAD"), "git_commit": _git_cmd(repo, "rev-parse", "HEAD"),
        "ok": locks["ok"] and checklist.get("ok", False) and web_scan["ok"] and adapters["ok"] and trust_ok and redact_ok and route_wiring["ok"] and runtime_wiring["ok"],
        "locks": locks, "checklist": checklist, "web_fake_button_scan": web_scan, "routes": {"count": len(routes), "items": routes},
        "route_wiring": route_wiring, "runtime_wiring": runtime_wiring, "adapters": adapters,
        "privacy_and_trust": {"model_trust_policy_ok": trust_ok, "redaction_module_present": redact_mod, "emit_event_redacts_before_persist": runtime_wiring["checks"]["emit_event_redacts_before_persist"]["ok"]},
    }
    report["manifest_sha256"] = hashlib.sha256(json.dumps(report, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()
    return report


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"): sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description="NARRALUME pre-release read-only audit & manifest generator")
    ap.add_argument("--json-out", type=str, default="", help="Optional path to write full JSON release manifest")
    args = ap.parse_args()
    report = build_release_audit()
    if args.json_out:
        out_p = Path(args.json_out); out_p.parent.mkdir(parents=True, exist_ok=True); out_p.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    cl, ws, rw, rt = report["checklist"], report["web_fake_button_scan"], report["route_wiring"], report["runtime_wiring"]
    print(f"NARRALUME Release Audit @ {report['git_branch']} ({report['git_commit'][:12] or 'no-git'})")
    print(f"  Locks OK        : {report['locks']['ok']} (vendor={report['locks']['vendor_commits_count']}, binaries={report['locks']['runtime_binaries_count']}, csv={report['locks']['source_lock_rows']})")
    print(f"  Checklist CSV   : total={cl.get('total_rows')} status={cl.get('status_counts')} | open={cl.get('open_count')} (Step9={cl.get('step9_hardware_network_or_human_count')}, local={cl.get('local_closable_count')})")
    print(f"  Web Static Scan : ok={ws['ok']} (scanned={ws['files_scanned']}, fake={len(ws['fake_buttons'])}, todos={len(ws['todos'])}, confirm={len(ws['window_confirm'])}, execCmd={len(ws['exec_command'])}, select={len(ws['bare_select'])}, range={len(ws['bare_range_input'])}, audio={len(ws['bare_audio_controls'])}, tab={len(ws['bare_tab_button'])})")
    print(f"  Route Wiring    : ok={rw['ok']} (total={rw['total_routes']}, schema={rw['schema_routes_count']}, skipped_compat={rw['skipped_compat_count']}, wired={rw['wired_routes_count']}, whitelisted={rw['whitelisted_count']} {rw['whitelisted_by_category']}, orphan_user={rw['orphan_user_routes_count']})")
    for orphan in rw["orphan_user_routes"]:
        print(f"    [ORPHAN USER ROUTE] {orphan['method']} {orphan['path']} ({orphan['router']}:{orphan['handler']})")
    print("  Runtime Wiring  : ok=" + str(rt["ok"]) + " (" + ", ".join(f"{k}={v['ok']}" for k, v in rt["checks"].items()) + ")")
    print(f"  Adapters        : count={report['adapters']['count']} (max<={report['adapters']['max_lines']}, ok={report['adapters']['ok']}) | Manifest={report['manifest_sha256'][:16]}...")
    print(f"  VERDICT         : {'PASS' if report['ok'] else 'BLOCKED'}")
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
