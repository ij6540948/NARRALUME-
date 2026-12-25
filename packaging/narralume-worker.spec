# -*- mode: python ; coding: utf-8 -*-
# PyInstaller --onedir spec for NARRALUME GPU/Aux Worker (6x16GB RTX 50xx & RTX 3050 8GB)
from pathlib import Path
from PyInstaller.utils.hooks import collect_all

ROOT = Path(SPECPATH).parent
SCRIPTS_DIR = ROOT / "scripts"

datas = []
binaries = []
hiddenimports = [
    "temporalio",
    "pynvml",
    "psutil",
    "httpx",
    "huggingface_hub",
    "velopack",
    "adapters.gpu_discovery",
    "adapters.engine_bridge",
    "adapters.comfy_http",
    "adapters.comfy_runner",
    "adapters.comfy_advanced",
    "adapters.comfy_reinforce",
    "adapters.wangp_runner",
    "adapters.video_retake",
    "adapters.visual_enhance",
    "adapters.aux_engines",
    "adapters.aux_audio_vision",
    "adapters.pluggable_executor",
    "adapters.workflow_loader",
    "adapters.temporal_worker",
    "adapters.mlt_filters",
    "adapters.mlt_exporter",
    "adapters.timeline_compositor",
]

if SCRIPTS_DIR.is_dir():
    for ps1 in SCRIPTS_DIR.glob("install_*_engines.ps1"):
        datas.append((str(ps1), "scripts"))

RUNNERS_DIR = ROOT / "services" / "worker" / "engine_runners"
if RUNNERS_DIR.is_dir():
    datas.append((str(RUNNERS_DIR), "engine_runners"))

CTRL_ADAPTERS = ROOT / "services" / "controller" / "adapters"
for _mlt_py in ("mlt_filters.py", "mlt_exporter.py", "timeline_compositor.py"):
    _fp = CTRL_ADAPTERS / _mlt_py
    if _fp.is_file():
        datas.append((str(_fp), "controller_adapters"))

CONFIG_DIR = ROOT / "config"
if (CONFIG_DIR / "studio_settings.json").is_file():
    datas.append((str(CONFIG_DIR / "studio_settings.json"), "config"))
if (CONFIG_DIR / "workflow_templates").is_dir():
    datas.append((str(CONFIG_DIR / "workflow_templates"), "config/workflow_templates"))
if (CONFIG_DIR / "comfy_workflows").is_dir():
    datas.append((str(CONFIG_DIR / "comfy_workflows"), "config/comfy_workflows"))
if (CONFIG_DIR / "smart_editing_presets.json").is_file():
    datas.append((str(CONFIG_DIR / "smart_editing_presets.json"), "config"))

for pkg in ("temporalio", "certifi", "imageio_ffmpeg", "av", "PIL", "websockets"):
    try:
        p_datas, p_bins, p_hidden = collect_all(pkg)
        datas.extend(p_datas)
        binaries.extend(p_bins)
        hiddenimports.extend(p_hidden)
    except Exception:
        pass

a = Analysis(
    [str(ROOT / "services" / "worker" / "src" / "narralume_worker" / "worker_entry.py")],
    pathex=[str(ROOT / "services" / "worker" / "src"), str(ROOT / "services" / "worker"), str(ROOT / "services" / "controller")],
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
    [],
    exclude_binaries=True,
    name="NarralumeWorker",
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
    name="NarralumeWorker",
)
