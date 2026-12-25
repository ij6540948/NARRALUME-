"""Frozen-aware resource path resolver for NARRALUME Master Controller.

Works identically across:
1. PyInstaller --onedir / --onefile frozen executables (`sys._MEIPASS`, `<exe_dir>/_internal`, `<exe_dir>`)
2. Development / editable installs inside the monorepo (`services/controller/...`)
3. Explicit `NARRALUME_APP_ROOT` environment overrides.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path


def candidate_roots() -> list[Path]:
    """Return ordered list of existing candidate root directories without risking IndexError."""
    roots: list[Path] = []
    seen: set[str] = set()

    def _add(p: Path | None) -> None:
        if p is None:
            return
        try:
            rp = p.resolve()
        except Exception:
            rp = p
        key = str(rp).lower()
        if key not in seen and rp.is_dir():
            seen.add(key)
            roots.append(rp)

    env_root = os.getenv("NARRALUME_APP_ROOT")
    if env_root:
        _add(Path(env_root))

    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        mp = Path(meipass)
        _add(mp)
        _add(mp.parent)

    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).resolve().parent
        _add(exe_dir)
        _add(exe_dir / "_internal")

    here = Path(__file__).resolve()
    for parent in here.parents:
        _add(parent)

    _add(Path.cwd())
    return roots


def find_resource(*rel_parts: str) -> Path | None:
    """Locate a bundled or source-tree file/directory across all candidate roots."""
    for root in candidate_roots():
        cand = root.joinpath(*rel_parts)
        if cand.exists():
            return cand
    return None


def find_spec_file(*rel_parts: str) -> Path | None:
    """Locate a file under `spec/` (both frozen `_MEIPASS/spec/...` and repo `spec/...`)."""
    return find_resource("spec", *rel_parts)


def find_vendor_dir(name: str) -> Path | None:
    """Locate an upstream locked vendor directory under `vendor/<name>`."""
    p = find_resource("vendor", name)
    return p if (p and p.is_dir()) else None


def find_static_dir() -> Path | None:
    """Locate built frontend SPA directory (`static/index.html` or `apps/web/dist/index.html`)."""
    env_dir = os.getenv("NARRALUME_STATIC_DIR")
    if env_dir:
        p = Path(env_dir)
        if (p / "index.html").is_file():
            return p
    for rel in (("static",), ("apps", "web", "dist")):
        p = find_resource(*rel)
        if p and (p / "index.html").is_file():
            return p
    return None


def find_openreel_static_dir() -> Path | None:
    """Locate unmodified built OpenReel Web NLE static bundle (`openreel_studio/` or `vendor/openreel-video/apps/web/dist`)."""
    env_dir = os.getenv("NARRALUME_OPENREEL_DIR")
    if env_dir:
        p = Path(env_dir)
        if (p / "index.html").is_file():
            return p
    for rel in (("openreel_studio",), ("vendor", "openreel-video", "apps", "web", "dist")):
        p = find_resource(*rel)
        if p and (p / "index.html").is_file():
            return p
    return None


def find_deploy_dir() -> Path | None:
    p = find_resource("deploy")
    return p if (p and p.is_dir()) else None


def find_agent_skills_dir() -> Path | None:
    """Locate bundled specialist Agent SKILL.md playbooks (`agents/skills`)."""
    p = find_resource("agents", "skills")
    return p if (p and p.is_dir()) else None


def find_config_dir() -> Path | None:
    """Locate bundled editable configuration directory (`config/`)."""
    p = find_resource("config")
    return p if (p and p.is_dir()) else None


def find_alembic_dir() -> Path | None:
    for rel in (("alembic",), ("services", "controller", "alembic")):
        p = find_resource(*rel)
        if p and p.is_dir():
            return p
    return None
