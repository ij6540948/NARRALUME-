# -*- mode: python ; coding: utf-8 -*-
# 叙光算力机的打包配方（PyInstaller 文件夹模式）
from pathlib import Path
from PyInstaller.utils.hooks import collect_all

ROOT = Path(SPECPATH).parent
VENDOR_DIR = ROOT / "vendor"

datas = [
    (str(ROOT / "config" / n), "config")
    for n in (
        "generation_workflows.json",
        "device_pools.json",
        "tools.json",
        "trendradar.yaml",
        "storage.json",
        "custom_nodes_lock.json",
        "platform.json",
        "model_manifest.json",
    )
]
for sub in ("tools", "lib"):
    vp = VENDOR_DIR / "openmontage" / sub
    if vp.is_dir():
        datas.append((str(vp), f"vendor/openmontage/{sub}"))
if (VENDOR_DIR / "rea-video" / "rea_video").is_dir():
    datas.append((str(VENDOR_DIR / "rea-video" / "rea_video"), "vendor/rea-video/rea_video"))
if (VENDOR_DIR / "rea-video" / "pyproject.toml").is_file():
    datas.append((str(VENDOR_DIR / "rea-video" / "pyproject.toml"), "vendor/rea-video"))
binaries = []
from uv import find_uv_bin

binaries.append((find_uv_bin(), "bin"))
if (ROOT / "runtime/sevenzip/7zr.exe").is_file():  # 解开 ComfyUI 官方便携包用
    binaries.append((str(ROOT / "runtime/sevenzip/7zr.exe"), "bin"))
hiddenimports = [
    "uv",
    "temporalio",
    "pynvml",
    "psutil",
    "httpx",
    "huggingface_hub",
    "yaml",
    "diskcache",
    "packaging",
    "zeroconf",
    "modelscan",
    "safetensors",
    "narralume_worker.worker_entry",
    "adapters.gpu_discovery",
    "adapters.comfy_cli_bridge",
    "adapters.mlt_render",
    "adapters.tool_runner",
    "adapters.temporal_worker",
    "adapters.local_engine",
    "adapters.model_trust",
    "adapters.model_cache",
    "adapters.net_bench",
    "adapters.wangp.bridge",
    "keyring.backends.Windows",
]

for pkg in ("temporalio", "certifi", "mcp", "diskcache", "modelscan", "safetensors", "zeroconf", "packaging"):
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
