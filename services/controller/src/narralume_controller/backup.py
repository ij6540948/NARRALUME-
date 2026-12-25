"""备份和恢复：restic 去重备份 + pg_dump/pg_restore + SHA-256 校验 + 安全任务真续跑（F14 / A26-16）。"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import secrets
import shutil
import subprocess
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import keyring
import psycopg
from adapters.local_database import USER
from fastapi import HTTPException
from keyring.errors import KeyringError
from psycopg import sql
from sqlalchemy import select
from sqlalchemy.orm import Session
from temporalio import activity

from . import db as dbm
from .config import settings
from .helpers import (
    enforce_idempotent_human_action,
    load_config,
    record_human_action_result,
)
from .models import AssetModel, JobModel, WorkflowRunModel
from .paths import find_resource

log = logging.getLogger("narralume.backup")
_KEYRING_RESTIC_SERVICE = "narralume-restic-repo"
KEPT = ("narralume", "flows")
SIDE_EFFECT_KINDS = {"publish.video", "cognition.handoff"}
WAITING_HUMAN_VERIFY = "WAITING_HUMAN_VERIFY"
state: dict[str, Any] = {"doing": "", "error": "", "last_verify_seconds": None, "last_restore_summary": None}


class BackupError(RuntimeError):
    pass


def _run(exe: Path | str, *args: str, ok: tuple[int, ...] = (0,), extra_env: dict[str, str] | None = None) -> str:
    base = settings.database()
    env = {**os.environ, "PGPASSWORD": base.key_file.read_text(encoding="ascii") if base.key_file.is_file() else "", "PGHOST": "127.0.0.1", "PGPORT": str(base.port), "PGUSER": USER, **(extra_env or {})}
    done = subprocess.run([str(exe), *args], check=False, cwd=base.root.parent, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace", creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    if done.returncode not in ok:
        raise BackupError((done.stderr or done.stdout).strip()[-600:])
    return done.stdout


def _pg(name: str, *args: str) -> str:
    return _run(settings.database().bin / name, *args)


def _restic_repo_key(place: str) -> str:
    return f"repo:{hashlib.sha256(str(Path(place).resolve()).lower().encode('utf-8')).hexdigest()[:32]}"


def _restic_password(place: str, *, create_if_missing: bool = False) -> str | None:
    """Resolve managed restic repository password from OS keyring; fallback to None only in legacy/no-keyring mode."""
    if os.getenv("NARRALUME_RESTIC_INSECURE_NO_PASSWORD") == "1":
        return None
    account = _restic_repo_key(place)
    try:
        pwd = keyring.get_password(_KEYRING_RESTIC_SERVICE, account)
        if pwd:
            return pwd
        if create_if_missing:
            pwd = secrets.token_urlsafe(32)
            keyring.set_password(_KEYRING_RESTIC_SERVICE, account, pwd)
            return pwd
    except KeyringError as exc:
        log.warning("keyring unavailable for restic repo password, falling back to legacy mode: %s", exc)
    return None


def _restic(place: str, *args: str, ok: tuple[int, ...] = (0,), create_password: bool = False) -> str:
    exe = settings.restic or find_resource("restic", "restic.exe") or "restic"
    pwd = _restic_password(place, create_if_missing=create_password)
    if pwd:
        return _run(exe, "-r", place, "--json", *args, ok=ok, extra_env={"RESTIC_PASSWORD": pwd})
    return _run(exe, "-r", place, "--insecure-no-password", "--json", *args, ok=ok)


def choose(place: str) -> None:
    if not Path(place).is_absolute():
        raise BackupError("要写完整的位置（完整绝对路径，例如独立磁盘或文件服务器共享文件夹）")
    if settings.resolved_data_dir().resolve() in [Path(place).resolve(), *Path(place).resolve().parents]:
        raise BackupError("不能存在叙光自己的数据文件夹里，那样坏了会一起没")
    if not Path(place, "config").is_file():
        _restic(place, "init", create_password=True)


def history(place: str) -> list[dict[str, Any]]:
    seen = json.loads(_restic(place, "snapshots") or "[]") or []
    return [{"id": s["id"], "at": s["time"], "bytes": s.get("summary", {}).get("total_bytes_processed"), "added": s.get("summary", {}).get("data_added")} for s in reversed(seen)]


def read_verify_log() -> dict[str, Any]:
    path = settings.resolved_data_dir() / "backup-verify-log.json"
    if path.is_file():
        return json.loads(path.read_text(encoding="utf-8"))
    return {"verified_at": None, "verify_seconds": state.get("last_verify_seconds"), "assets_checked": 0, "ok": False}


def _file_sha256(path: Path) -> str:
    with path.open("rb") as fh:
        return hashlib.file_digest(fh, "sha256").hexdigest()


def verify_restored_assets(db: Session, vault_root: Path, manifest_path: Path | None = None) -> dict[str, Any]:
    """Verify backed-up on-disk assets exist in restored vault with exact SHA-256 (F14 / A26-16)."""
    expected_on_disk: set[str] | None = None
    if manifest_path is not None and manifest_path.is_file():
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        expected_on_disk = {
            str(entry.get("sha256") or "").lower()
            for entry in manifest.get("assets") or []
            if entry.get("on_disk", True) and entry.get("sha256")
        }
    checked, missing, corrupted, seen = 0, [], [], set()
    for asset in db.scalars(select(AssetModel)):
        sha = (asset.sha256 or "").lower()
        if not sha or sha in seen:
            continue
        if expected_on_disk is not None and sha not in expected_on_disk:
            continue
        seen.add(sha)
        obj = vault_root / "objects" / sha[:2] / sha
        if not obj.is_file():
            missing.append(sha)
            continue
        checked += 1
        if _file_sha256(obj) != sha:
            corrupted.append(sha)
    return {"ok": not missing and not corrupted, "checked": checked, "missing": missing, "corrupted": corrupted}


def make() -> None:
    cfg, root = load_config("backup.json"), settings.database().root.parent
    if not (place := cfg["place"]):
        return
    choose(place)
    dumps, again, started = root / "backup", root / "backup-check", time.monotonic()
    dumps.mkdir(exist_ok=True)
    try:
        for name in KEPT:
            _pg("pg_dump", "-Fc", "-f", str(dumps / f"{name}.dump"), name)
        vault_objects = settings.resolved_data_dir() / "vault" / "objects"
        with dbm.SessionLocal() as db:
            assets = [
                {
                    "id": a.id,
                    "sha256": a.sha256,
                    "size": int(a.size or 0),
                    "on_disk": bool(a.sha256 and (vault_objects / a.sha256[:2] / a.sha256).is_file()),
                }
                for a in db.scalars(select(AssetModel))
            ]
        manifest = {"created_at": datetime.now(UTC).isoformat(), "alembic_revision": dbm.current_revision(), "asset_count": len(assets), "assets": assets}
        (dumps / "backup_manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
        _restic(place, "backup", "backup", settings.resolved_data_dir().name, *(f"--exclude={root / s}" for s in cfg["skip"]))
        _restic(place, "forget", "--prune", "--group-by", "host", *(x for k, n in cfg["keep"].items() for x in (f"--keep-{k}", str(n))))
        _restic(place, "check", f"--read-data-subset={cfg['look_again']}")
        vt0 = time.monotonic()
        _restic(place, "restore", "latest", "--verify", "--target", str(again), "--include", "/backup")
        if {f"{n}.dump": _file_sha256(again / "backup" / f"{n}.dump") for n in KEPT} != {f"{n}.dump": _file_sha256(dumps / f"{n}.dump") for n in KEPT}:
            raise BackupError("存进去再取回来对不上，这份备份不能用")
        for name in KEPT:
            _pg("pg_restore", "--list", str(again / "backup" / f"{name}.dump"))
        verify_s = round(time.monotonic() - vt0, 3)
        state["last_verify_seconds"] = verify_s
        (settings.resolved_data_dir() / "backup-verify-log.json").write_text(
            json.dumps({"verified_at": datetime.now(UTC).isoformat(), "verify_seconds": verify_s, "total_seconds": round(time.monotonic() - started, 3), "alembic_revision": manifest["alembic_revision"], "assets_checked": len(assets), "ok": True}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
    finally:
        shutil.rmtree(dumps, ignore_errors=True)
        shutil.rmtree(again, ignore_errors=True)


def busy() -> bool:
    with dbm.SessionLocal() as db:
        return bool(db.scalar(select(JobModel.id).where(JobModel.state.in_(("leased", "running"))).limit(1)) or db.scalar(select(WorkflowRunModel.id).where(WorkflowRunModel.state == "RUNNING").limit(1)))


def _swap(name: str, dump: Path) -> None:
    fresh, old = f"{name}_fresh", f"{name}_before"
    _pg("dropdb", "--if-exists", "--force", fresh)
    _pg("createdb", fresh)
    _pg("pg_restore", "--no-owner", "--exit-on-error", "-d", fresh, str(dump))
    _pg("dropdb", "--if-exists", "--force", old)
    with psycopg.connect(settings.resolved_db_url().set(drivername="postgresql", database="postgres").render_as_string(hide_password=False), autocommit=True) as c:
        for a, b in ((name, old), (fresh, name)):
            c.execute("select pg_terminate_backend(pid) from pg_stat_activity where datname = %s", (a,))
            c.execute(sql.SQL("alter database {} rename to {}").format(sql.Identifier(a), sql.Identifier(b)))


def _rollback_swap(name: str) -> None:
    old = f"{name}_before"
    with psycopg.connect(settings.resolved_db_url().set(drivername="postgresql", database="postgres").render_as_string(hide_password=False), autocommit=True) as c:
        if not c.execute("select 1 from pg_database where datname = %s", (old,)).fetchone():
            return
        for db_name in (name, old):
            c.execute("select pg_terminate_backend(pid) from pg_stat_activity where datname = %s", (db_name,))
        c.execute(sql.SQL("drop database if exists {}").format(sql.Identifier(f"{name}_failed_restore")))
        c.execute(sql.SQL("alter database {} rename to {}").format(sql.Identifier(name), sql.Identifier(f"{name}_failed_restore")))
        c.execute(sql.SQL("alter database {} rename to {}").format(sql.Identifier(old), sql.Identifier(name)))


def reconcile_after_restore(db: Session) -> dict[str, Any]:
    """Bump fence on restored jobs, re-queue safe compute jobs/runs, hold side-effect tasks (F14)."""
    from .production import ACTIVE_JOB_STATES, RUN_ENDED

    non_replayable = SIDE_EFFECT_KINDS | set(load_config("platform.json").get("non_replayable_actions") or [])
    resumed_jobs, resumed_runs, needs_human_verify, fenced_jobs = [], [], [], []
    now_iso = datetime.now(UTC).isoformat()
    for job in db.scalars(select(JobModel).where(JobModel.state.in_(ACTIVE_JOB_STATES))):
        job.fence, job.attempt_id, job.worker_id = (job.fence or 0) + 1, None, None
        fenced_jobs.append(job.id)
        if job.kind in non_replayable:
            job.state = WAITING_HUMAN_VERIFY
            job.wait_reason = "从备份恢复时该外部/人工任务结果不确定，请核实后决定跳过或带新凭证重执行"
            job.events = [*(job.events or []), {"seq": len(job.events or []), "state": WAITING_HUMAN_VERIFY, "ts": now_iso, "detail": job.wait_reason}]
            needs_human_verify.append({"type": "job", "id": job.id, "kind": job.kind, "reason": job.wait_reason})
        else:
            job.state, job.wait_reason = "queued", None
            job.events = [*(job.events or []), {"seq": len(job.events or []), "state": "queued", "ts": now_iso, "detail": "备份恢复后已提升 fence 并重新入队续跑"}]
            resumed_jobs.append(job.id)
    for run in db.scalars(select(WorkflowRunModel).where(WorkflowRunModel.state.not_in(RUN_ENDED))):
        steps = list(run.steps or [])
        if any(s.get("state") == "WAITING_APPROVAL" for s in steps):
            run.state = WAITING_HUMAN_VERIFY
            needs_human_verify.append({"type": "run", "id": run.id, "reason": "恢复时流程处于人工审批门禁，需核实后继续"})
            continue
        run.steps = [{**s, "state": "QUEUED"} if s.get("state") in {"RUNNING", "QUEUED"} else s for s in steps]
        run.state = "QUEUED"
        resumed_runs.append(run.id)
    db.commit()
    return {"resumed_runs": resumed_runs, "resumed_jobs": resumed_jobs, "needs_human_verify": needs_human_verify, "fenced_jobs": fenced_jobs}


def confirm_after_restore(db: Session, job_id: str, decision: str, confirmation_token: str) -> dict[str, Any]:
    """Unlock a WAITING_HUMAN_VERIFY job using a one-time confirmation token (A26-11 / F14)."""
    if decision not in {"skip", "rerun"}:
        raise HTTPException(status_code=422, detail={"code": "invalid_decision", "message": "decision 必须为 skip 或 rerun"})
    job = db.get(JobModel, job_id)
    if job is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "任务不存在"})
    payload, action_key = {"job_id": job_id, "decision": decision}, f"restore_confirm:{job_id}"
    if (cached := enforce_idempotent_human_action(db, action_key, confirmation_token, payload, require_token=True)) is not None:
        return cached
    if job.state != WAITING_HUMAN_VERIFY:
        raise HTTPException(status_code=409, detail={"code": "invalid_state", "message": f"任务当前状态为 {job.state}，无需恢复核实解锁"})
    job.state, job.wait_reason = ("cancelled", "恢复后人工核实已跳过") if decision == "skip" else ("queued", None)
    if decision == "rerun":
        job.fence = (job.fence or 0) + 1
    job.events = [*(job.events or []), {"seq": len(job.events or []), "state": job.state, "ts": datetime.now(UTC).isoformat(), "detail": f"人工恢复确认：{decision}"}]
    resp = {"job_id": job.id, "decision": decision, "state": job.state, "fence": job.fence}
    record_human_action_result(db, action_key, confirmation_token, payload, resp)
    db.commit()
    return resp


def restore(snapshot: str) -> dict[str, Any]:
    """核对备份 SHA-256 并换库恢复；推进 fence，安全任务续跑，外部副作用任务挂起核实。"""
    from . import production

    place, root, data_name, t0 = load_config("backup.json")["place"], settings.database().root.parent, settings.resolved_data_dir().name, time.monotonic()
    stage = root / "backup-restore-stage"
    with dbm.SessionLocal() as db:
        prior = [
            *db.scalars(select(JobModel.id).where(JobModel.state.in_(production.ACTIVE_JOB_STATES))),
            *(production.run_workflow_id(r) for r in db.scalars(select(WorkflowRunModel).where(WorkflowRunModel.state.not_in(production.RUN_ENDED)))),
        ]
    if prior and production.orchestrator._client is not None:
        asyncio.run(production.orchestrator.suspend_workflows_for_restore(prior))
    shutil.rmtree(stage, ignore_errors=True)
    try:
        _restic(place, "restore", snapshot, "--verify", "--target", str(stage), "--include", "/backup", "--include", f"/{data_name}")
        dbm.engine.dispose()
        for name in KEPT:
            _swap(name, stage / "backup" / f"{name}.dump")
        try:
            dbm.init_db()
            with dbm.SessionLocal() as db:
                check = verify_restored_assets(db, stage / data_name / "vault", stage / "backup" / "backup_manifest.json")
            if not check["ok"]:
                raise BackupError(f"恢复素材校验失败：缺失 {len(check['missing'])} 个，损坏 {len(check['corrupted'])} 个")
            shutil.copytree(stage / data_name, settings.resolved_data_dir(), dirs_exist_ok=True)
        except Exception:
            dbm.engine.dispose()
            for name in KEPT:
                _rollback_swap(name)
            raise
    finally:
        shutil.rmtree(stage, ignore_errors=True)
    with dbm.SessionLocal() as db:
        summary = reconcile_after_restore(db)
    if production.orchestrator._client is not None:
        async def _resume() -> None:
            with dbm.SessionLocal() as db:
                run_jobs_set: set[str] = set()
                for rid in summary["resumed_runs"]:
                    if (run := db.get(WorkflowRunModel, rid)) is not None and run.orchestrator_meta:
                        await production.orchestrator.start_production(run.id, run.steps, workflow_id=production.run_workflow_id(run))
                        run_jobs_set.update(j.id for j in production.run_jobs(db, run.id))
                for jid in summary["resumed_jobs"]:
                    if jid not in run_jobs_set and (job := db.get(JobModel, jid)) is not None:
                        await production.orchestrator.start_job(production.job_spec(db, job))
        asyncio.run(_resume())
    summary["restore_seconds"] = round(time.monotonic() - t0, 3)
    state.update(last_verify_seconds=summary["restore_seconds"], last_restore_summary=summary)
    (settings.resolved_data_dir() / "backup-verify-log.json").write_text(json.dumps({"verified_at": datetime.now(UTC).isoformat(), "verify_seconds": summary["restore_seconds"], "snapshot": snapshot, "ok": True, **summary}, ensure_ascii=False, indent=2), encoding="utf-8")
    return summary


async def doing(what: str, work: Any, *args: Any) -> Any:
    state.update(doing=what, error="")
    try:
        res = await asyncio.to_thread(work, *args)
        state["done_at"] = datetime.now(UTC).isoformat()
        return res
    except Exception as exc:
        state["error"] = str(exc)
        raise
    finally:
        state["doing"] = ""


@activity.defn(name="make_backup")
async def make_backup() -> None:
    task = asyncio.create_task(doing("正在备份", make))
    while not (await asyncio.wait({task}, timeout=5))[0]:
        activity.heartbeat()
    task.result()
