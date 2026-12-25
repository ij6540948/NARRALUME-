"""Runtime settings for NARRALUME Master Controller."""
from __future__ import annotations

import json
import logging
import os
import secrets
import sys
from pathlib import Path
from urllib.parse import urlparse

import keyring
from adapters.local_database import USER, LocalDatabase, restrict_path_acl
from keyring.errors import KeyringError
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy import URL

from .paths import find_resource

log = logging.getLogger("narralume.config")
_KEYRING_SERVICE = "narralume-controller"
_KEYRING_PAIRING_KEY = "pairing-code"
_LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}


def _default_data_dir() -> Path:
    env = os.getenv("NARRALUME_DATA_DIR")
    if env:
        return Path(env)
    if getattr(sys, "frozen", False) and os.getenv("ProgramData"):
        return Path(os.environ["ProgramData"]) / "Narralume" / "data"
    return Path.home() / ".narralume" / "data"


def _is_lan_or_local(host: str) -> bool:
    low = host.strip().lower()
    if low in _LOCAL_HOSTS or low.endswith(".local"):
        return True
    parts = low.split(".")
    if len(parts) == 4 and all(p.isdigit() for p in parts):
        nums = [int(p) for p in parts]
        if nums[0] == 10 or (nums[0] == 172 and 16 <= nums[1] <= 31) or (nums[0] == 192 and nums[1] == 168):
            return True
    return False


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

    def resolved_secrets_dir(self) -> Path:
        """Restricted secrets directory (Admins/SYSTEM/current user ACL only)."""
        sec = self.resolved_data_dir().parent / "secrets"
        sec.mkdir(parents=True, exist_ok=True)
        restrict_path_acl(sec, allow_network_service=False)
        return sec

    def current_pairing_code(self, renew: bool = False) -> str:
        """这台主控自己的配对码：优先受保护凭据库 + 受限 secrets 目录存储。"""
        if self.pairing_code:
            return self.pairing_code
        secret_file = self.resolved_secrets_dir() / "pairing-code.txt"
        compat_file = self.resolved_data_dir() / "pairing-code.txt"
        stored: str | None = None
        if not renew:
            try:
                stored = keyring.get_password(_KEYRING_SERVICE, _KEYRING_PAIRING_KEY)
            except KeyringError as exc:
                log.debug("keyring read unavailable: %s", exc)
            if not stored and secret_file.is_file():
                stored = secret_file.read_text(encoding="utf-8").strip()
            if not stored and compat_file.is_file():
                stored = compat_file.read_text(encoding="utf-8").strip()
        if renew or not stored:
            stored = f"{secrets.token_hex(3)}-{secrets.token_hex(3)}".upper()
        try:
            keyring.set_password(_KEYRING_SERVICE, _KEYRING_PAIRING_KEY, stored)
        except KeyringError as exc:
            log.debug("keyring write unavailable: %s", exc)
        secret_file.write_text(stored, encoding="utf-8")
        restrict_path_acl(secret_file, allow_network_service=False)
        compat_file.write_text(stored, encoding="utf-8")
        restrict_path_acl(compat_file, allow_network_service=False)
        return stored

    def is_offline_mode(self) -> bool:
        """Return True when offline mode is enabled via env/settings or platform.json preference."""
        if self.offline_mode:
            return True
        pref = self.resolved_data_dir() / "preferences" / "platform.json"
        if pref.is_file():
            try:
                data = json.loads(pref.read_text(encoding="utf-8"))
                if "offline_mode" in data:
                    return bool(data["offline_mode"])
            except (OSError, ValueError) as exc:
                log.warning("Failed to read platform preference offline_mode: %s", exc)
        cfg = find_resource("config", "platform.json")
        if cfg and cfg.is_file():
            try:
                return bool(json.loads(cfg.read_text(encoding="utf-8")).get("offline_mode", False))
            except (OSError, ValueError) as exc:
                log.warning("Failed to read config/platform.json offline_mode: %s", exc)
        return False

    def offline_env_overrides(self) -> dict[str, str]:
        """Environment variables enforcing hard offline isolation for HF/UV/telemetry."""
        if not self.is_offline_mode():
            return {}
        return {
            "HF_HUB_OFFLINE": "1",
            "TRANSFORMERS_OFFLINE": "1",
            "UV_OFFLINE": "1",
            "DO_NOT_TRACK": "1",
            "NARRALUME_OFFLINE_MODE": "1",
        }

    def assert_outbound_allowed(self, url: str) -> None:
        """Block public internet requests when offline_mode is enabled while allowing localhost/LAN."""
        if not self.is_offline_mode():
            return
        host = urlparse(url).hostname or ""
        if not host or not _is_lan_or_local(host):
            from fastapi import HTTPException

            raise HTTPException(
                status_code=503,
                detail={
                    "code": "offline_mode_enabled",
                    "message": f"当前处于完全离线模式，已阻断访问公网地址 {url}；请使用离线导入包或关闭离线模式。",
                },
            )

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
