"""Runtime settings for NARRALUME Master Controller."""
from __future__ import annotations

import os
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


def _default_data_dir() -> Path:
    env = os.getenv("NARRALUME_DATA_DIR")
    if env:
        return Path(env)
    return Path.home() / ".narralume" / "data"


class ControllerSettings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="NARRALUME_", extra="ignore")

    host: str = "0.0.0.0"
    port: int = 8000
    db_url: str = ""
    data_dir: str = str(_default_data_dir())
    static_dir: str = ""
    mode: str = "local"
    offline_mode: bool = False
    schema_version: str = "1.0.0"
    controller_fingerprint: str = "narralume-ctrl-v1"
    lease_seconds: int = 30
    default_pairing_code: str = "NARRALUME-LOCAL-PAIR"

    def resolved_data_dir(self) -> Path:
        env = os.getenv("NARRALUME_DATA_DIR")
        p = Path(env) if env else Path(self.data_dir)
        p.mkdir(parents=True, exist_ok=True)
        return p

    def resolved_db_url(self) -> str:
        env_db = os.getenv("NARRALUME_DB_URL")
        if env_db:
            return env_db
        if self.db_url:
            return self.db_url
        db_file = self.resolved_data_dir() / "narralume.db"
        return f"sqlite:///{db_file.as_posix()}"


settings = ControllerSettings()
