"""备份和恢复：数据库、素材、设置每天存到另一处，坏了能回到某一天，换一台电脑也能接着做。

存、去重、保留、校验、取回都由 restic 做；数据库导出导入用 PostgreSQL 自带的 pg_dump、pg_restore。
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import shutil
import subprocess
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import psycopg
from psycopg import sql
from sqlalchemy import select
from temporalio import activity

from adapters.local_database import USER

from . import db as dbm
from .config import settings
from .helpers import load_config
from .models import JobModel, WorkflowRunModel
from .paths import find_resource

KEPT = ("narralume", "flows")  # 调度自己的库不存：恢复后没做完的重新排
state: dict[str, Any] = {"doing": "", "error": ""}


class BackupError(RuntimeError):
    pass


def _run(exe: Path | str, *args: str, ok: tuple[int, ...] = (0,)) -> str:
    base = settings.database()
    env = {**os.environ, "PGPASSWORD": base.key_file.read_text(encoding="ascii"), "PGHOST": "127.0.0.1", "PGPORT": str(base.port), "PGUSER": USER}
    done = subprocess.run([str(exe), *args], cwd=base.root.parent, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace", creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    if done.returncode not in ok:
        raise BackupError((done.stderr or done.stdout).strip()[-600:])
    return done.stdout


def _pg(name: str, *args: str) -> str:
    return _run(settings.database().bin / name, *args)


def _restic(place: str, *args: str, ok: tuple[int, ...] = (0,)) -> str:
    exe = settings.restic or find_resource("restic", "restic.exe") or "restic"
    return _run(exe, "-r", place, "--insecure-no-password", "--json", *args, ok=ok)  # 不加密：主控坏了也能直接打开


def choose(place: str) -> None:
    """选好存到哪，当场试一下能不能存。"""
    if not Path(place).is_absolute():
        raise BackupError("要写完整的位置，例如 E:\\叙光备份 或 \\\\文件服务器\\叙光备份")
    if settings.resolved_data_dir().resolve() in [Path(place).resolve(), *Path(place).resolve().parents]:
        raise BackupError("不能存在叙光自己的数据文件夹里，那样坏了会一起没")
    if not Path(place, "config").is_file():
        _restic(place, "init")


def history(place: str) -> list[dict[str, Any]]:
    seen = json.loads(_restic(place, "snapshots") or "[]") or []
    return [{"id": s["id"], "at": s["time"], "bytes": s.get("summary", {}).get("total_bytes_processed"), "added": s.get("summary", {}).get("data_added")} for s in reversed(seen)]


def _digests(folder: Path) -> dict[str, str]:
    return {f"{n}.dump": hashlib.sha256((folder / f"{n}.dump").read_bytes()).hexdigest() for n in KEPT}


def make() -> None:
    cfg, root = load_config("backup.json"), settings.database().root.parent
    if not (place := cfg["place"]):
        return
    choose(place)
    dumps, again = root / "backup", root / "backup-check"
    dumps.mkdir(exist_ok=True)
    try:
        for name in KEPT:
            _pg("pg_dump", "-Fc", "-f", str(dumps / f"{name}.dump"), name)
        _restic(place, "backup", "backup", settings.resolved_data_dir().name, *(f"--exclude={root / s}" for s in cfg["skip"]))
        _restic(place, "forget", "--prune", "--group-by", "host", *(x for k, n in cfg["keep"].items() for x in (f"--keep-{k}", str(n))))
        _restic(place, "check", f"--read-data-subset={cfg['look_again']}")
        _restic(place, "restore", "latest", "--target", str(again), "--include", "/backup")  # 真取回来比一遍，才算备份好了
        if _digests(again / "backup") != _digests(dumps):
            raise BackupError("存进去再取回来对不上，这份备份不能用")
        for name in KEPT:
            _pg("pg_restore", "--list", str(again / "backup" / f"{name}.dump"))
    finally:
        shutil.rmtree(dumps, ignore_errors=True)
        shutil.rmtree(again, ignore_errors=True)


def busy() -> bool:
    from .production import ACTIVE_JOB_STATES, RUN_ENDED

    with dbm.SessionLocal() as db:
        return bool(db.scalar(select(JobModel.id).where(JobModel.state.in_(ACTIVE_JOB_STATES)).limit(1)) or db.scalar(select(WorkflowRunModel.id).where(WorkflowRunModel.state.not_in(RUN_ENDED)).limit(1)))


def _swap(name: str, dump: Path) -> None:
    """先完整装进一个新库，成了再换上；原来的留一份，换错了还能找回来。"""
    fresh, old = f"{name}_fresh", f"{name}_before"
    _pg("dropdb", "--if-exists", "--force", fresh)
    _pg("createdb", fresh)
    _pg("pg_restore", "--no-owner", "--exit-on-error", "-d", fresh, str(dump))
    _pg("dropdb", "--if-exists", "--force", old)
    with psycopg.connect(settings.resolved_db_url().set(drivername="postgresql", database="postgres").render_as_string(hide_password=False), autocommit=True) as c:
        for a, b in ((name, old), (fresh, name)):
            c.execute("select pg_terminate_backend(pid) from pg_stat_activity where datname = %s", (a,))
            c.execute(sql.SQL("alter database {} rename to {}").format(sql.Identifier(a), sql.Identifier(b)))


def restore(snapshot: str) -> None:
    """回到那一天。做到一半的任务标成没做完，由用户重新开始。"""
    from .production import ACTIVE_JOB_STATES, RUN_ENDED

    place, root = load_config("backup.json")["place"], settings.database().root.parent
    back = root / "backup-check"
    try:
        _restic(place, "restore", snapshot, "--target", str(back), "--include", "/backup")
        _restic(place, "restore", snapshot, "--target", str(root), "--include", f"/{settings.resolved_data_dir().name}", "--overwrite", "if-changed", ok=(0, 1, 3))  # 正开着的几个文件写不进去不算失败
        dbm.engine.dispose()
        for name in KEPT:
            _swap(name, back / "backup" / f"{name}.dump")
        dbm.init_db()
    finally:
        shutil.rmtree(back, ignore_errors=True)
    with dbm.SessionLocal() as db:
        for job in db.scalars(select(JobModel).where(JobModel.state.in_(ACTIVE_JOB_STATES))):
            job.state, job.wait_reason = "failed", "这是从备份恢复的，当时没做完，要重新开始"
        for run in db.scalars(select(WorkflowRunModel).where(WorkflowRunModel.state.not_in(RUN_ENDED))):
            run.state = "CANCELED"
        db.commit()


async def doing(what: str, work: Any, *args: Any) -> None:
    """在后台做，做到哪一步、错在哪，设置页看得到。"""
    state.update(doing=what, error="")
    try:
        await asyncio.to_thread(work, *args)
        state["done_at"] = datetime.now(timezone.utc).isoformat()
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
