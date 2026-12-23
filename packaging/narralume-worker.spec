# -*- mode: python ; coding: utf-8 -*-
# PyInstaller --onedir spec for NARRALUME GPU/Aux Worker (6x16GB RTX 50xx & RTX 3050 8GB)
from pathlib import Path
from PyInstaller.utils.hooks import collect_all

ROOT = Path(SPECPATH).parent
SCRIPTS_DIR = ROOT / "scripts"

datas = [(str(ROOT / "config" / n), "config") for n in ("generation_workflows.json", "device_pools.json", "tools.json", "trendradar.yaml")]
binaries = []
from uv import find_uv_bin

binaries.append((find_uv_bin(), "bin"))
hiddenimports = [
    "uv",
    "temporalio",
    "pynvml",
    "psutil",
    "httpx",
    "huggingface_hub",
    "adapters.gpu_discovery",
    "adapters.comfy_cli_bridge",
    "adapters.mlt_render",
    "adapters.tool_runner",
    "adapters.temporal_worker",
]

if SCRIPTS_DIR.is_dir():
    for ps1 in SCRIPTS_DIR.glob("install_*_engines.ps1"):
        datas.append((str(ps1), "scripts"))

for pkg in ("temporalio", "certifi"):
    try:
        p_datas, p_bins, p_hidden = collect_all(pkg)
        datas.extend(p_datas)
        binaries.extend(p_bins)
        hiddenimports.extend(p_hidden)
    except Exception:
        pass

a = Analysis(
    [str(ROOT / "services" / "worker" / "src" / "narralume_worker" / "worker_entry.py")],
    pathex=[str(ROOT / "services" / "worker" / "src"), str(ROOT / "services" / "worker")],
    binaries=binaries,
    datas=datas,
    hiddenimports=sorted(set(hiddenimports)),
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
    [('X utf8=1', None, 'OPTION')],  # 中文 Windows 默认按 GBK 读文件，统一成 UTF-8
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
