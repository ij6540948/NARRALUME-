"""本机数据库：官方 PostgreSQL，主控、任务调度和工作流各用一个库。

建库、起停、装成系统服务用 PostgreSQL 自带命令；调度要的表用 Temporal 自带的 temporal-sql-tool。每一步都能重复做，升级时再跑一遍即可。
"""
from __future__ import annotations

import getpass
import logging
import os
import secrets
import subprocess
from pathlib import Path

from tenacity import Retrying, retry_if_exception, stop_after_attempt, wait_fixed

log = logging.getLogger("narralume.database")

USER = "narralume"
DATABASES = {"narralume": "", "flows": "", "temporal": "postgresql/v12/temporal", "temporal_visibility": "postgresql/v12/visibility"}
SERVICE = "NarralumeDatabase"
_EXE = ".exe" if os.name == "nt" else ""


def restrict_path_acl(path: Path, *, allow_network_service: bool = False) -> bool:
    """Restrict filesystem ACLs on secret files/directories (Admins + SYSTEM + current user only)."""
    if not path.exists():
        return False
    if os.name != "nt":
        os.chmod(path, 0o700 if path.is_dir() else 0o600)
        return True
    icacls = Path(os.environ.get("SystemRoot", "Windows"), "System32", "icacls.exe")
    if not icacls.is_file():
        return False
    inherit = "(OI)(CI)" if path.is_dir() else ""
    grants = [f"*S-1-5-32-544:{inherit}F", f"*S-1-5-18:{inherit}F"]
    user = getpass.getuser()
    if user:
        grants.append(f"{user}:{inherit}F")
    if allow_network_service:
        grants.append(f"NT AUTHORITY\\NetworkService:{inherit}F")
    cmd = [str(icacls), str(path), "/inheritance:r", "/grant:r", *grants]
    done = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", check=False, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    if done.returncode != 0:
        log.warning("icacls failed for %s: %s", path, (done.stderr or done.stdout).strip()[:200])
        return False
    return True


class LocalDatabase:
    def __init__(self, root: Path, bin_dir: Path, temporal_tool: Path, port: int) -> None:
        self.root, self.data, self.key_file, self.bin, self.tool, self.port = root, root / "data", root / "key", bin_dir, temporal_tool, port

    def _run(self, exe: Path, *args: str, env: dict[str, str] | None = None) -> None:
        log_path = self.root / "setup.log"  # 不接管道：数据库会继承它，接了就一直等不到结束
        with log_path.open("w", encoding="utf-8") as out:
            code = subprocess.run([str(exe), *args], check=False, stdout=out, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, env={**os.environ, **(env or {})}, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).returncode
        if code:
            raise RuntimeError(f"数据库没有准备好（{exe.name} {args[0]}）：{log_path.read_text(encoding='utf-8', errors='replace')[-800:]}")

    def _pg(self, name: str, *args: str) -> None:
        self._run(self.bin / f"{name}{_EXE}", *args)

    def running(self) -> bool:
        try:
            self._pg("pg_ctl", "status", "-D", str(self.data))
        except RuntimeError:
            return False
        return True

    def create(self) -> None:
        self.root.mkdir(parents=True, exist_ok=True)
        if (self.data / "PG_VERSION").is_file():
            if self.key_file.is_file():
                restrict_path_acl(self.key_file, allow_network_service=True)
            return
        if not self.key_file.is_file():
            self.key_file.write_text(secrets.token_urlsafe(24), encoding="ascii")
        restrict_path_acl(self.key_file, allow_network_service=True)
        told = {"listen_addresses": "127.0.0.1", "port": self.port, "unix_socket_directories": "", "max_connections": 300, "shared_buffers": "512MB", "timezone": "UTC", "log_timezone": "UTC", "logging_collector": "on", "log_filename": "database-%a.log", "log_truncate_on_rotation": "on", "log_rotation_age": "1d"}
        self._pg("initdb", "-D", str(self.data), "-U", USER, "-A", "scram-sha-256", f"--pwfile={self.key_file}", "-E", "UTF8", "--locale=C", "--locale-provider=builtin", "--builtin-locale=C.UTF-8", "--data-checksums", *(x for k, v in told.items() for x in ("-c", f"{k}={v}")))

    def start(self) -> None:
        if not self.running():
            self._pg("pg_ctl", "start", "-w", "-D", str(self.data), "-l", str(self.root / "start.log"))

    def stop(self) -> None:
        if self.running():
            self._pg("pg_ctl", "stop", "-w", "-t", "180", "-m", "fast", "-D", str(self.data))

    def tables(self) -> None:
        env = {"SQL_PLUGIN": "postgres12", "SQL_HOST": "127.0.0.1", "SQL_PORT": str(self.port), "SQL_USER": USER, "SQL_PASSWORD": self.key_file.read_text(encoding="ascii")}
        for name, schema in DATABASES.items():
            self._run(self.tool, "--db", name, "create-database", env=env)
            if schema:
                self._run(self.tool, "--db", name, "setup-schema", "-v", "0.0", env=env)
                retrying = Retrying(
                    stop=stop_after_attempt(10),
                    wait=wait_fixed(0.05),
                    retry=retry_if_exception(lambda exc: isinstance(exc, RuntimeError) and "schema_update_history_pkey" in str(exc)),
                    reraise=True,
                )
                for attempt in retrying:
                    with attempt:
                        self._run(self.tool, "--db", name, "update-schema", "--schema-name", schema, env=env)

    def up(self) -> None:
        self.create()
        self.start()
        self.tables()

    def install(self) -> None:
        """建好库，交给 Windows 当系统服务，开机自己起来；升级时再跑一遍，只补新的表。"""
        self.create()
        self.uninstall()
        self._pg("pg_ctl", "register", "-N", SERVICE, "-U", "NT AUTHORITY\\NetworkService", "-D", str(self.data), "-S", "auto", "-w")
        self._run(Path(os.environ["SystemRoot"], "System32/net.exe"), "start", SERVICE)
        self.tables()

    def uninstall(self) -> None:
        for exe, *args in ((Path(os.environ["SystemRoot"], "System32/net.exe"), "stop", SERVICE), (self.bin / "pg_ctl.exe", "unregister", "-N", SERVICE)):
            try:
                self._run(exe, *args)
            except RuntimeError as exc:
                log.debug("uninstall step ignored (%s %s): %s", exe.name, args[0], exc)
