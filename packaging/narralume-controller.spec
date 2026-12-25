# -*- mode: python ; coding: utf-8 -*-
# PyInstaller --onedir spec for NARRALUME Master Controller (Windows One-Click Installer)
# Bundles COMPLETE runtime assets: frontend dist, deploy/, spec/ policies & schemas,
# upstream vendor/ repos, alembic migrations, engine setup scripts, and OTIO/Temporal/LiteLLM data.
from pathlib import Path
from PyInstaller.utils.hooks import collect_all, collect_data_files, collect_dynamic_libs, collect_submodules, copy_metadata

ROOT = Path(SPECPATH).parent
WEB_DIST = ROOT / "apps" / "web" / "dist"
DEPLOY_DIR = ROOT / "deploy"
SPEC_DIR = ROOT / "spec"
VENDOR_DIR = ROOT / "vendor"
ALEMBIC_DIR = ROOT / "services" / "controller" / "alembic"
ALEMBIC_INI = ROOT / "services" / "controller" / "alembic.ini"
SCRIPTS_DIR = ROOT / "scripts"
AGENTS_SKILLS_DIR = ROOT / "agents" / "skills"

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
    "sqlalchemy.ext.asyncio",
    "aiosqlite",
    "greenlet",
    "temporalio",
    "prefect",
    "prefect.main",
    "prefect.flows",
    "prefect.tasks",
    "prefect.server.api.server",
    "alembic",
    "amplitude",
    "annotated_doc",
    "asyncpg",
    "beartype",
    "burner_redis",
    "cachetools",
    "cronsim",
    "exceptiongroup",
    "h2",
    "hpack",
    "httptools",
    "hyperframe",
    "jinja2_humanize_extension",
    "jsonpointer",
    "key_value",
    "mako",
    "dateparser",
    "whenever",
    "ruamel.yaml",
    "readchar",
    "semver",
    "cyclopts",
    "jsonpatch",
    "pluggy",
    "python_multipart",
    "redis",
    "rfc3339_validator",
    "opentelemetry",
    "prometheus_client",
    "pathspec",
    "graphviz",
    "pydantic_extra_types",
    "uncalled_for",
    "watchfiles",
    "xxhash",
    "coolname",
    "griffe",
    "cloudpickle",
    "pendulum",
    "humanize",
    "asgi_lifespan",
    "fsspec",
    "slugify",
    "toml",
    "tzdata",
    "zstandard",
    "cv2",
    "PIL",
    "langgraph",
    "litellm",
    "opentimelineio",
    "velopack",
    "narralume_controller.main",
    "narralume_controller.paths",
    "narralume_controller.mcp_tools",
    "narralume_controller.routers.accounts_cloud_v2",
    "narralume_controller.routers.brand_pro_v3",
    "narralume_controller.routers.core_v1",
    "narralume_controller.routers.lineage_export_ops_v3",
    "narralume_controller.routers.nle_models_v4",
    "narralume_controller.routers.ops_autonomous_v4",
    "narralume_controller.routers.series_automation_v5",
    "narralume_controller.routers.studio_ai_v2",
    "narralume_controller.routers.studio_media_v3",
    "narralume_controller.routers.system_viral_v3",
    "narralume_controller.routers.v3_cluster_cognition",
    "narralume_controller.routers.v3_viral_factory",
    "narralume_controller.routers.workbench_v3",
    "narralume_controller.routers.reinforce_v6",
    "narralume_controller.routers.previs_reinforce_v6",
    "adapters.account_vault",
    "adapters.agent_registry",
    "adapters.agent_runner",
    "adapters.ai_qc_triage",
    "adapters.asset_vault",
    "adapters.auto_audio_dispatch",
    "adapters.auto_pipeline",
    "adapters.auto_quality_post",
    "adapters.brand_motion",
    "adapters.capability_registry",
    "adapters.character_consistency",
    "adapters.cluster_ops",
    "adapters.cognition_router",
    "adapters.dag_engine",
    "adapters.dag_graph",
    "adapters.dag_triggers",
    "adapters.director_graph",
    "adapters.director_proposals",
    "adapters.dpapi_vault",
    "adapters.face_identity_bridge",
    "adapters.google_cloud_bridge",
    "adapters.media_engine",
    "adapters.media_qc",
    "adapters.mlt_exporter",
    "adapters.mlt_filters",
    "adapters.model_registry",
    "adapters.motion_qc",
    "adapters.openreel_bridge",
    "adapters.orchestrator_bridge",
    "adapters.originality_audit",
    "adapters.playbook_loader",
    "adapters.prefect_bridge",
    "adapters.publish_monitor",
    "adapters.rea_video_bridge",
    "adapters.route_admission",
    "adapters.run_progression",
    "adapters.script_ingest_planner",
    "adapters.script_storyboard",
    "adapters.series_continuity",
    "adapters.smart_reframe",
    "adapters.studio_config",
    "adapters.temporal_activities",
    "adapters.temporal_dag_helpers",
    "adapters.temporal_facade",
    "adapters.temporal_queue_dag_workflows",
    "adapters.temporal_workflows",
    "adapters.timeline_compositor",
    "adapters.timeline_exchange",
    "adapters.trend_collector",
    "adapters.vector_index",
    "adapters.viral_adapt_svml",
    "adapters.viral_breakdown",
    "adapters.viral_cohorts_io",
    "adapters.viral_deep_adapt",
    "adapters.viral_factory_exec",
    "adapters.viral_master_compiler",
    "adapters.viral_series_breakdown",
    "adapters.jianying_exporter",
    "adapters.transcript_clip_editor",
    "adapters.smart_rough_cut",
    "adapters.long_to_shorts",
    "adapters.toonflow_previs_bridge",
    "adapters.voice_dictation",
    "adapters.workbench_library",
    "pyJianYingDraft",
    "docx",
    "pypdf",
    "screenplain",
    "screenplain.parsers.fountain",
]

# 1. Built commercial frontend SPA
if WEB_DIST.is_dir():
    datas.append((str(WEB_DIST), "static"))

# 2. Docker Compose / Cloud deployment manifests & External Editable Studio Config / Workflow Templates
if DEPLOY_DIR.is_dir():
    datas.append((str(DEPLOY_DIR), "deploy"))
CONFIG_DIR = ROOT / "config"
if CONFIG_DIR.is_dir():
    datas.append((str(CONFIG_DIR), "config"))

# 3. Runtime spec policies, hardware route_guard.py, domain.schema.json & model_matrix.json
for sub in ("验收基线", "规范"):
    p = SPEC_DIR / sub
    if p.is_dir():
        datas.append((str(p), f"spec/{sub}"))
if (SPEC_DIR / "施工总则.md").is_file():
    datas.append((str(SPEC_DIR / "施工总则.md"), "spec"))

# 4. Locked upstream vendor repositories used at runtime (prune .git/node_modules/caches via os.walk!)
import os as _os
_VENDOR_SKIP_DIRS = {".git", "node_modules", "__pycache__", ".venv", "dist", "build", ".svml-cache"}
for vname in ("screenwriting-skills", "rea-video", "hypit"):
    vp = VENDOR_DIR / vname
    if vp.is_dir():
        for dirpath, dirnames, filenames in _os.walk(vp, followlinks=False):
            dirnames[:] = [d for d in dirnames if d not in _VENDOR_SKIP_DIRS]
            rel_dir = Path(dirpath).relative_to(vp).as_posix()
            dst_dir = f"vendor/{vname}" if rel_dir == "." else f"vendor/{vname}/{rel_dir}"
            for fname in filenames:
                fp = Path(dirpath) / fname
                if fp.is_file():
                    datas.append((str(fp), dst_dir))
openreel_core = VENDOR_DIR / "openreel-video" / "packages" / "core" / "src"
if openreel_core.is_dir():
    datas.append((str(openreel_core), "vendor/openreel-video/packages/core/src"))
openreel_web_dist = VENDOR_DIR / "openreel-video" / "apps" / "web" / "dist"
if (openreel_web_dist / "index.html").is_file():
    datas.append((str(openreel_web_dist), "openreel_studio"))
    print(f"[SPEC] bundled unmodified OpenReel Web NLE static app: {openreel_web_dist} -> openreel_studio/")

# 5. Alembic DB migrations & engine bootstrap scripts
if ALEMBIC_DIR.is_dir():
    datas.append((str(ALEMBIC_DIR), "alembic"))
if ALEMBIC_INI.is_file():
    datas.append((str(ALEMBIC_INI), "."))
if SCRIPTS_DIR.is_dir():
    for ps1 in SCRIPTS_DIR.glob("install_*_engines.ps1"):
        datas.append((str(ps1), "scripts"))
    for helper_ps1 in ("setup_master_temporal_wsl.ps1", "sync_models_10gbe.ps1"):
        if (SCRIPTS_DIR / helper_ps1).is_file():
            datas.append((str(SCRIPTS_DIR / helper_ps1), "scripts"))
    for mjs in ("openreel_edit_bridge.mjs", "openreel_edit_bridge.bundle.mjs"):
        if (SCRIPTS_DIR / mjs).is_file():
            datas.append((str(SCRIPTS_DIR / mjs), "scripts"))
if AGENTS_SKILLS_DIR.is_dir():
    datas.append((str(AGENTS_SKILLS_DIR), "agents/skills"))

# Bundle official Temporal Server CLI binary AND portable Node.js binary when available so frozen .exe runs
# Temporal + pure-ESM @openreel/core + vendor/hypit 100% self-contained without external host dependencies!
import shutil as _shutil
import tempfile as _tempfile
for _tcli in sorted(Path(_tempfile.gettempdir()).glob("temporal-sdk-python-*.exe"), reverse=True):
    if _tcli.is_file():
        binaries.append((str(_tcli), "bin"))
        print(f"[SPEC] bundled Temporal Server binary: {_tcli.name} -> bin/")
        break
_node_src = _os.getenv("NARRALUME_NODE_BIN", "").strip() or _shutil.which("node.exe") or _shutil.which("node")
if _node_src and Path(_node_src).is_file():
    binaries.append((str(_node_src), "bin"))
    print(f"[SPEC] bundled Node.js runtime: {Path(_node_src).name} -> bin/")

# 6. Collect native binaries, lazy submodules & package metadata/plugins required in frozen builds
for pkg in (
    "litellm",
    "tiktoken",
    "tiktoken_ext",
    "prefect",
    "alembic",
    "mako",
    "jinja2_humanize_extension",
    "dateparser",
    "whenever",
    "docket",
    "key_value",
    "burner_redis",
    "cronsim",
    "uncalled_for",
    "beartype",
    "redis",
    "apprise",
    "humanize",
    "pytz",
    "dateutil",
    "coolname",
    "griffe",
    "pendulum",
    "tzdata",
    "aiosqlite",
    "rich",
    "cv2",
    "mcp",
    "langgraph",
    "langchain_core",
    "opentimelineio",
    "temporalio",
    "certifi",
    "imageio_ffmpeg",
    "av",
    "jsonschema",
    "jsonschema_specifications",
    "referencing",
    "scenedetect",
    "librosa",
    "sklearn",
    "videomd",
    "onnxruntime",
    "yt_dlp",
    "faster_whisper",
    "ctranslate2",
    "docx",
    "pypdf",
    "screenplain",
    "pyJianYingDraft",
):
    try:
        d = collect_data_files(pkg, include_py_files=True)
        if pkg == "prefect":
            # Keep SQLite migrations for native frozen Prefect 3 DB init; exclude PostgreSQL migrations for Windows MAX_PATH safety.
            d = [item for item in d if "_migrations/versions/postgresql" not in str(item[1]).replace("\\", "/")]
        b = collect_dynamic_libs(pkg)
        h = collect_submodules(pkg, on_error="ignore")
        if pkg == "prefect":
            h = [m for m in h if "._migrations.versions.postgresql" not in m]
        print(f"[SPEC] collected {pkg}: datas={len(d)} bins={len(b)} hidden={len(h)}")
        datas.extend(d)
        binaries.extend(b)
        hiddenimports.extend(h)
    except Exception as _exc:
        print(f"[SPEC] skipped optional {pkg}: {_exc}")

for meta_pkg in ("prefect", "pydocket", "litellm", "opentimelineio", "temporalio", "fastmcp"):
    try:
        datas.extend(copy_metadata(meta_pkg))
    except Exception:
        pass

for pkg in ("uvicorn.protocols", "uvicorn.loops", "sqlalchemy.dialects"):
    hiddenimports.extend(collect_submodules(pkg, on_error="ignore"))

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
