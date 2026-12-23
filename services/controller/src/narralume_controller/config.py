"""Runtime settings for NARRALUME Master Controller."""
from __future__ import annotations

import os
import sys
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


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
    db_url: str = ""
    data_dir: str = str(_default_data_dir())
    static_dir: str = ""
    mode: str = "local"
    offline_mode: bool = False
    schema_version: str = "1.0.0"
    controller_fingerprint: str = "narralume-ctrl-v1"
    lease_seconds: int = 60
    temporal_address: str = "127.0.0.1:17233"
    temporal_namespace: str = "narralume"
    job_timeout_seconds: int = 7200
    default_pairing_code: str = "NARRALUME-LOCAL-PAIR"

    def resolved_data_dir(self) -> Path:
        p = Path(self.data_dir)
        p.mkdir(parents=True, exist_ok=True)
        return p

    def resolved_db_url(self) -> str:
        if self.db_url:
            return self.db_url
        db_file = self.resolved_data_dir() / "narralume.db"
        return f"sqlite:///{db_file.as_posix()}"


settings = ControllerSettings()
