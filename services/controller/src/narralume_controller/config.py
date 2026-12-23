"""Runtime settings for NARRALUME Master Controller."""
from __future__ import annotations

import os
import secrets
import sys
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy import URL

from adapters.local_database import USER, LocalDatabase

from .paths import find_resource


def _default_data_dir() -> Path:
    env = os.getenv("NARRALUME_DATA_DIR")
    if env:
        return Path(env)
    if getattr(sys, "frozen", False) and os.getenv("ProgramData"):
        return Path(os.environ["ProgramData"]) / "Narralume" / "data"
    return Path.home() / ".narralume" / "data"


class ControllerSettings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="NARRALUME_", extra="ignore")

    host: str = "0.0.0.0"
    port: int = 8000
    database_port: int = 17432
    postgres_bin: str = ""
    temporal_sql_tool: str = ""
    restic: str = ""
    data_dir: str = str(_default_data_dir())
    static_dir: str = ""
    mode: str = "local"
    offline_mode: bool = False
    schema_version: str = "1.0.0"
    controller_fingerprint: str = "narralume-ctrl-v1"
    lease_seconds: int = 60
    temporal_address: str = "127.0.0.1:17233"
    temporal_namespace: str = "narralume"
    canvas_url: str = "http://127.0.0.1:8010"
    flows_url: str = "http://127.0.0.1:8011"
    job_timeout_seconds: int = 7200
    pairing_code: str = ""

    def resolved_data_dir(self) -> Path:
        p = Path(self.data_dir)
        p.mkdir(parents=True, exist_ok=True)
        return p

    def current_pairing_code(self, renew: bool = False) -> str:
        """这台主控自己的配对码，第一次用时随机生成并存在数据目录。"""
        if self.pairing_code:
            return self.pairing_code
        file = self.resolved_data_dir() / "pairing-code.txt"
        if renew or not file.is_file():
            file.write_text(f"{secrets.token_hex(3)}-{secrets.token_hex(3)}".upper(), encoding="utf-8")
        return file.read_text(encoding="utf-8").strip()

    def database(self) -> LocalDatabase:
        """这台主控的数据库，放在数据目录旁边；程序随安装包带。"""
        exe = ".exe" if os.name == "nt" else ""
        programs = self.postgres_bin or find_resource("postgres", "bin") or find_resource("runtime", "postgres", "pgsql", "bin") or "postgres-bin"
        tool = self.temporal_sql_tool or find_resource("temporal", f"temporal-sql-tool{exe}") or find_resource("runtime", "temporal", f"temporal-sql-tool{exe}") or "temporal-sql-tool"
        return LocalDatabase(self.resolved_data_dir().parent / "postgres", Path(programs), Path(tool), self.database_port)

    def resolved_db_url(self) -> URL:
        key = self.database().key_file
        return URL.create("postgresql+psycopg", USER, key.read_text(encoding="ascii") if key.is_file() else None, "127.0.0.1", self.database_port, "narralume")


settings = ControllerSettings()
