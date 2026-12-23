"""本机数据库：官方 PostgreSQL，主控、任务调度和工作流各用一个库。

建库、起停、装成系统服务用 PostgreSQL 自带命令；调度要的表用 Temporal 自带的 temporal-sql-tool。每一步都能重复做，升级时再跑一遍即可。
"""
from __future__ import annotations

import os
import secrets
import subprocess
from pathlib import Path

USER = "narralume"
DATABASES = {"narralume": "", "flows": "", "temporal": "postgresql/v12/temporal", "temporal_visibility": "postgresql/v12/visibility"}
SERVICE = "NarralumeDatabase"
_EXE = ".exe" if os.name == "nt" else ""


class LocalDatabase:
    def __init__(self, root: Path, bin_dir: Path, temporal_tool: Path, port: int) -> None:
        self.root, self.data, self.key_file, self.bin, self.tool, self.port = root, root / "data", root / "key", bin_dir, temporal_tool, port

    def _run(self, exe: Path, *args: str, env: dict[str, str] | None = None) -> None:
        log = self.root / "setup.log"  # 不接管道：数据库会继承它，接了就一直等不到结束
        with log.open("w", encoding="utf-8") as out:
            code = subprocess.run([str(exe), *args], stdout=out, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, env={**os.environ, **(env or {})}, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).returncode
        if code:
            raise RuntimeError(f"数据库没有准备好（{exe.name} {args[0]}）：{log.read_text(encoding='utf-8', errors='replace')[-800:]}")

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
            return
        if not self.key_file.is_file():
            self.key_file.write_text(secrets.token_urlsafe(24), encoding="ascii")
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
                for left in range(9, -1, -1):  # 它的升级记录按时刻排，Windows 时钟粗，两步撞在同一刻会停下；再叫一次就从停的地方接着升
                    try:
                        self._run(self.tool, "--db", name, "update-schema", "--schema-name", schema, env=env)
                        break
                    except RuntimeError as exc:
                        if not left or "schema_update_history_pkey" not in str(exc):
                            raise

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
            except RuntimeError:
                pass  # 本来就没装过，或者没在跑
