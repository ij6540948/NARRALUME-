# -*- mode: python ; coding: utf-8 -*-
# PyInstaller --onedir spec for NARRALUME Master Controller (Windows One-Click Installer)
# Bundles COMPLETE runtime assets: frontend dist, deploy/, spec/ policies & schemas,
# upstream vendor/ repos, alembic migrations, engine setup scripts, and OTIO/Temporal/LiteLLM data.
from pathlib import Path
from PyInstaller.utils.hooks import collect_all, collect_data_files, collect_submodules

ROOT = Path(SPECPATH).parent
WEB_DIST = ROOT / "apps" / "web" / "dist"
DEPLOY_DIR = ROOT / "deploy"
SPEC_DIR = ROOT / "spec"
VENDOR_DIR = ROOT / "vendor"
ALEMBIC_DIR = ROOT / "services" / "controller" / "alembic"
ALEMBIC_INI = ROOT / "services" / "controller" / "alembic.ini"
SCRIPTS_DIR = ROOT / "scripts"

datas = []
binaries = []
hiddenimports = [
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
    "narralume_controller.main",
    "narralume_controller.paths",
    "narralume_controller.routers.core_v1",
    "narralume_controller.routers.v3_cluster_cognition",
    "narralume_controller.routers.v3_viral_factory",
    "adapters.asset_vault",
    "adapters.director_graph",
    "adapters.media_engine",
    "adapters.orchestrator_bridge",
    "adapters.route_admission",
    "adapters.timeline_exchange",
    "adapters.trend_collector",
    "adapters.viral_breakdown",
]

# 1. Built commercial frontend SPA
if WEB_DIST.is_dir():
    datas.append((str(WEB_DIST), "static"))

# 2. Docker Compose / Cloud deployment manifests
if DEPLOY_DIR.is_dir():
    datas.append((str(DEPLOY_DIR), "deploy"))

# 3. Runtime spec policies, hardware route_guard.py, domain.schema.json & model_matrix.json
for sub in ("验收基线", "规范"):
    p = SPEC_DIR / sub
    if p.is_dir():
        datas.append((str(p), f"spec/{sub}"))
if (SPEC_DIR / "施工总则.md").is_file():
    datas.append((str(SPEC_DIR / "施工总则.md"), "spec"))

# 4. Locked upstream vendor repositories used at runtime
for vname in ("screenwriting-skills", "rea-video", "hypit"):
    vp = VENDOR_DIR / vname
    if vp.is_dir():
        datas.append((str(vp), f"vendor/{vname}"))
openreel_core = VENDOR_DIR / "openreel-video" / "packages" / "core" / "src"
if openreel_core.is_dir():
    datas.append((str(openreel_core), "vendor/openreel-video/packages/core/src"))

# 5. Alembic DB migrations & engine bootstrap scripts
if ALEMBIC_DIR.is_dir():
    datas.append((str(ALEMBIC_DIR), "alembic"))
if ALEMBIC_INI.is_file():
    datas.append((str(ALEMBIC_INI), "."))
if SCRIPTS_DIR.is_dir():
    for ps1 in SCRIPTS_DIR.glob("install_*_engines.ps1"):
        datas.append((str(ps1), "scripts"))

# 6. Collect native binaries & package metadata/plugins required at runtime in frozen builds
for pkg in ("opentimelineio", "temporalio", "certifi", "imageio_ffmpeg"):
    try:
        p_datas, p_bins, p_hidden = collect_all(pkg)
        datas.extend(p_datas)
        binaries.extend(p_bins)
        hiddenimports.extend(p_hidden)
    except Exception:
        pass

for pkg in ("litellm", "scenedetect", "librosa"):
    try:
        datas.extend(collect_data_files(pkg))
    except Exception:
        pass

for pkg in ("opentimelineio.adapters", "uvicorn.protocols", "uvicorn.loops"):
    try:
        hiddenimports.extend(collect_submodules(pkg))
    except Exception:
        pass

a = Analysis(
    [str(ROOT / "services" / "controller" / "src" / "narralume_controller" / "desktop_entry.py")],
    pathex=[str(ROOT / "services" / "controller" / "src"), str(ROOT / "services" / "controller")],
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
