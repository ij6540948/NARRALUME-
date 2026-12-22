# -*- mode: python ; coding: utf-8 -*-
# PyInstaller --onedir spec for NARRALUME Master Controller (Windows One-Click Installer)
# Built automatically on GitHub Actions windows-latest and wrapped by Velopack / Inno Setup.
from pathlib import Path

ROOT = Path(SPECPATH).parent
WEB_DIST = ROOT / "apps" / "web" / "dist"
DEPLOY_DIR = ROOT / "deploy"

datas = []
if WEB_DIST.is_dir():
    datas.append((str(WEB_DIST), "static"))
if DEPLOY_DIR.is_dir():
    datas.append((str(DEPLOY_DIR), "deploy"))

a = Analysis(
    [str(ROOT / "services" / "controller" / "src" / "narralume_controller" / "desktop_entry.py")],
    pathex=[str(ROOT / "services" / "controller" / "src")],
    binaries=[],
    datas=datas,
    hiddenimports=[
        "uvicorn.logging",
        "uvicorn.loops.auto",
        "uvicorn.protocols.http.auto",
        "uvicorn.protocols.websockets.auto",
        "uvicorn.lifespan.on",
        "fastapi",
        "sqlalchemy.dialects.sqlite",
        "sqlalchemy.dialects.postgresql",
        "temporalio",
        "prefect",
        "langgraph",
        "litellm",
        "opentimelineio",
        "velopack",
    ],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="NarralumeController",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
)
coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    name="NarralumeController",
)
