# -*- mode: python ; coding: utf-8 -*-
# PyInstaller --onedir spec for NARRALUME Master Controller (Windows One-Click Installer)
# Bundles COMPLETE runtime assets: frontend dist, deploy/, spec/ policies & schemas,
# upstream vendor/ repos, alembic migrations, engine setup scripts, and OTIO/Temporal/LiteLLM data.
from pathlib import Path
from PyInstaller.utils.hooks import collect_all, collect_data_files, collect_dynamic_libs, collect_submodules

ROOT = Path(SPECPATH).parent
WEB_DIST = ROOT / "apps" / "web" / "dist"
DEPLOY_DIR = ROOT / "deploy"
SPEC_DIR = ROOT / "spec"
VENDOR_DIR = ROOT / "vendor"
ALEMBIC_DIR = ROOT / "services" / "controller" / "alembic"

datas = [
    (str(p), "config")
    for p in sorted(
        [*(ROOT / "config").glob("*.json"), *(ROOT / "config").glob("*.yaml")],
        key=lambda x: x.name,
    )
]
binaries = []
hiddenimports = [
    "keyring.backends.Windows",
    "uvicorn.logging",
    "uvicorn.loops.auto",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.lifespan.on",
    "fastapi",
    "sqlalchemy.dialects.postgresql",
    "psycopg",
    "temporalio",
    "opentimelineio",
    "markitdown",
    "magika",
    "pdfminer",
    "yaml",
    "jwt",
    "jmespath",
    "json_repair",
    "rapidfuzz",
    "jinja2",
    "tenacity",
    "slugify",
    "cachetools",
    "deepdiff",
    "structlog",
    "PyOpenColorIO",
    "croniter",
    # Controller core & business modules
    "narralume_controller.activity",
    "narralume_controller.backup",
    "narralume_controller.casting",
    "narralume_controller.config",
    "narralume_controller.db",
    "narralume_controller.desktop_entry",
    "narralume_controller.diagnostics",
    "narralume_controller.edited",
    "narralume_controller.flow_ops",
    "narralume_controller.helpers",
    "narralume_controller.hypit_authority",
    "narralume_controller.inbox_watch",
    "narralume_controller.lineage",
    "narralume_controller.live",
    "narralume_controller.loras",
    "narralume_controller.main",
    "narralume_controller.model_library",
    "narralume_controller.models",
    "narralume_controller.one_scene",
    "narralume_controller.part",
    "narralume_controller.paths",
    "narralume_controller.plugins",
    "narralume_controller.production",
    "narralume_controller.quality",
    "narralume_controller.quant_policy",
    "narralume_controller.recipe_feedback",
    "narralume_controller.release_bundle",
    "narralume_controller.review",
    "narralume_controller.rights",
    "narralume_controller.scheduling",
    "narralume_controller.series_activities",
    "narralume_controller.series_commercial",
    "narralume_controller.series_ledger",
    "narralume_controller.sound",
    "narralume_controller.storage_gc",
    "narralume_controller.studio_ops",
    "narralume_controller.studio_schemas",
    "narralume_controller.toolbox",
    "narralume_controller.variants",
    "narralume_controller.viral",
    "narralume_controller.viral_adaptation",
    "narralume_controller.worker_auth",
    # Controller API routers (complete inventory)
    "narralume_controller.routers.assist",
    "narralume_controller.routers.backup",
    "narralume_controller.routers.blind",
    "narralume_controller.routers.canvas",
    "narralume_controller.routers.cast",
    "narralume_controller.routers.chapters",
    "narralume_controller.routers.clips",
    "narralume_controller.routers.color_motion",
    "narralume_controller.routers.continuity",
    "narralume_controller.routers.core_v1",
    "narralume_controller.routers.desk",
    "narralume_controller.routers.flows",
    "narralume_controller.routers.hypit_ops",
    "narralume_controller.routers.library",
    "narralume_controller.routers.models_ops",
    "narralume_controller.routers.ops",
    "narralume_controller.routers.publish",
    "narralume_controller.routers.rough",
    "narralume_controller.routers.s3_commercial",
    "narralume_controller.routers.series_ops",
    "narralume_controller.routers.shelf",
    "narralume_controller.routers.sound",
    "narralume_controller.routers.stock",
    "narralume_controller.routers.studio_ext",
    "narralume_controller.routers.toolbox",
    "narralume_controller.routers.touchup",
    "narralume_controller.routers.tus_upload",
    "narralume_controller.routers.v3_cluster_cognition",
    "narralume_controller.routers.v3_viral_factory",
    "narralume_controller.routers.voice",
    "narralume_controller.routers.wave3_ops",
    # Controller adapters (complete inventory)
    "adapters.agent_tools",
    "adapters.ai_client",
    "adapters.ai_director",
    "adapters.asset_vault",
    "adapters.color_ocio",
    "adapters.director_output",
    "adapters.hyperframes_bridge",
    "adapters.jianying_draft",
    "adapters.local_database",
    "adapters.media_engine",
    "adapters.mlt_project",
    "adapters.orchestrator_bridge",
    "adapters.production_workflows",
    "adapters.project_bundle",
    "adapters.quality",
    "adapters.route_admission",
    "adapters.script_runner",
    "adapters.series_workflows",
    "adapters.temporal_tokens",
    "adapters.timeline_exchange",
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
for vname in ("shuohao-skills", "adcraft", "drama-skills", "oh-story", "prompt-optimizer", "screenwriting-skills", "rea-video", "hypit"):
    vp = VENDOR_DIR / vname
    if vp.is_dir():
        datas.append((str(vp), f"vendor/{vname}"))
for sub in ("pipeline_defs", "skills", "schemas", "lib", "tools"):  # OpenMontage 完整带入流程、方法、格式、库与工具（含 AutoReframe）
    vp = VENDOR_DIR / "openmontage" / sub
    if vp.is_dir():
        datas.append((str(vp), f"vendor/openmontage/{sub}"))
        if sub in ("pipeline_defs", "schemas"):  # 它的程序打进安装包以后，在自己旁边找这两样
            datas.append((str(vp), sub))
hiddenimports += ["lib.pipeline_loader", "lib.shot_prompt_builder"]
datas.append((str(ROOT / "apps" / "canvas" / "provider.ts"), "apps/canvas"))
datas += [(str(ROOT / "runtime" / n), f"runtime/{n}") for n in ("voice", "voice_pause")]  # 口述用的听写模型
datas.append((str(ROOT / "services" / "controller" / "adapters" / "character_refs.mjs"), "services/controller/adapters"))

# 5. Alembic DB migrations & engine bootstrap scripts
if ALEMBIC_DIR.is_dir():
    datas.append((str(ALEMBIC_DIR), "alembic"))

# 6. Collect native binaries, lazy submodules & package metadata/plugins required in frozen builds
for pkg in (
    "opentimelineio",
    "temporalio",
    "certifi",
    "imageio_ffmpeg",
    "av",
    "jsonschema",
    "jsonschema_specifications",
    "referencing",
    "pysubs2",
    "librosa",
    "sklearn",
    "pyJianYingDraft",
    "sherpa_onnx",
    "pymediainfo",
    "playwright",
    "budoux",
    "diskcache",
    "packaging",
    "watchfiles",
    "zeroconf",
    "modelscan",
    "safetensors",
    "networkx",
    "pluggy",
    "PyOpenColorIO",
    "jinja2",
    "rapidfuzz",
    "croniter",
    "deepdiff",
    "structlog",
    "cachetools",
    "tenacity",
    "slugify",
):
    d = collect_data_files(pkg, include_py_files=True)
    b = collect_dynamic_libs(pkg)
    h = collect_submodules(pkg, on_error="ignore")
    print(f"[SPEC] collected {pkg}: datas={len(d)} bins={len(b)} hidden={len(h)}")
    datas.extend(d)
    binaries.extend(b)
    hiddenimports.extend(h)

for pkg in ("uvicorn.protocols", "uvicorn.loops", "sqlalchemy.dialects"):
    hiddenimports.extend(collect_submodules(pkg, on_error="ignore"))

a = Analysis(
    [str(ROOT / "services" / "controller" / "src" / "narralume_controller" / "desktop_entry.py")],
    pathex=[str(ROOT / "services" / "controller" / "src"), str(ROOT / "services" / "controller"), str(VENDOR_DIR / "openmontage")],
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
