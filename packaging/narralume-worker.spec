# -*- mode: python ; coding: utf-8 -*-
# PyInstaller --onedir spec for NARRALUME Lightweight GPU/Aux Worker (6x50xx & 3050)
from pathlib import Path

ROOT = Path(SPECPATH).parent

a = Analysis(
    [str(ROOT / "services" / "worker" / "src" / "narralume_worker" / "worker_entry.py")],
    pathex=[str(ROOT / "services" / "worker" / "src"), str(ROOT / "services" / "worker")],
    binaries=[],
    datas=[],
    hiddenimports=[
        "temporalio",
        "pynvml",
        "psutil",
        "httpx",
        "huggingface_hub",
        "velopack",
        "adapters.gpu_discovery",
        "adapters.engine_bridge",
        "adapters.temporal_worker",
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
    name="NarralumeWorker",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,
)
coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    name="NarralumeWorker",
)
