"""Runtime settings for NARRALUME Master Controller."""
from __future__ import annotations

import os
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


def _norm_path_key(p: Path) -> str:
    try:
        return os.path.normcase(str(p.resolve()))
    except OSError:
        return os.path.normcase(os.path.abspath(str(p)))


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
        if not p.is_dir():
            p.mkdir(parents=True, exist_ok=True)
        return p

    def _read_storage_cfg(self) -> dict[str, object]:
        import json

        data_dir = self.resolved_data_dir()
        default_home = Path.home() / ".narralume" / "data"
        if (os.getenv("NARRALUME_TEST_MODE") == "1" or os.getenv("PYTEST_CURRENT_TEST")) and _norm_path_key(data_dir) == _norm_path_key(default_home):
            return {}
        try:
            fp = data_dir / "config" / "studio_settings.json"
            if fp.is_file():
                data = json.loads(fp.read_text(encoding="utf-8"))
                st = data.get("storage")
                if isinstance(st, dict):
                    return st
        except Exception:
            pass
        return {}

    def resolved_vault_dir(self) -> Path:
        """Resolve media AssetVault root (supports external LAN file server while keeping narralume.db strictly on local SSD)."""
        env_v = (os.getenv("NARRALUME_VAULT_DIR") or "").strip()
        cfg_v = env_v or str(self._read_storage_cfg().get("vault_dir") or "").strip()
        if cfg_v:
            p = Path(cfg_v)
            try:
                if not p.is_dir():
                    p.mkdir(parents=True, exist_ok=True)
            except OSError as exc:
                raise RuntimeError(f"VAULT_UNAVAILABLE: 独立文件服务器素材库不可访问 ({p})") from exc
            return p
        p = self.resolved_data_dir() / "vault"
        if not p.is_dir():
            p.mkdir(parents=True, exist_ok=True)
        return p

    def resolved_thumbs_dir(self) -> Path:
        """Keep fast UI thumbnails on Master local SSD when vault_dir points to an external/HDD file server."""
        st = self._read_storage_cfg()
        keep_local = bool(st.get("keep_thumbs_local", True))
        vault_root = self.resolved_vault_dir()
        local_default = self.resolved_data_dir() / "vault"
        if keep_local and _norm_path_key(vault_root) != _norm_path_key(local_default):
            p = self.resolved_data_dir() / "vault_thumbs_local"
            if not p.is_dir():
                p.mkdir(parents=True, exist_ok=True)
            return p
        p = vault_root / "thumbs"
        if not p.is_dir():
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
