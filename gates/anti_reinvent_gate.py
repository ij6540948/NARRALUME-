#!/usr/bin/env python3
"""
NARRALUME · 叙光 — 物理防自研、零改开源、去写死与商业体验 CI 门禁
-----------------------------------------------------------------------------------
在本地 pre-commit、Antigravity PreToolUse Hook 与 CI 中强制运行，物理封死以下全部违规：
1. 修改上游锁定开源代码（vendor/openreel-video, hypit, rea-video, screenwriting-skills 或 ComfyUI）；
2. 自研重型专业引擎（任何适配器文件非空代码行超过 300 行直接阻断，恢复 AGENTS.md 第 36 行红线）；
3. Python 源码写死 ComfyUI 节点图（"class_type": ...）或写死大段模型/Agent/引擎默认字典；
4. 控制端或前端写死模型 ID、分辨率/帧率/质检阈值、DAG 拓扑；
5. 混入已淘汰的归档/停更/低星仓库（facebookresearch/demucs, Real-ESRGAN, dnd-kit, MinIO 等）；
6. 假进度/假视频/假剪辑占位实现（fake_progress, mock_video, simplified_nle 等）与土豪金配色；
7. 未真实调用锁定的高星上游引擎（@openreel/core, vendor/hypit, vendor/rea-video, Shotcut/MLT, Prefect/Temporal）；
8. 破坏原方案 584 项需求、86 条合同与 85 项源码复用白名单门禁。
"""
import argparse
import ast
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parents[1]
SPEC = ROOT / "spec"

# RESTORED HARD CEILING (AGENTS.md line 36): zero adapter may exceed 300 non-empty code lines
MAX_ADAPTER_NON_EMPTY_LINES = 300

BANNED_REPOS_OR_PACKAGES = [
    "facebookresearch/demucs",
    "xinntao/real-esrgan",
    "realesrgan",
    "clauderic/dnd-kit",
    "@dnd-kit/",
    "opencut-classic",
    "minio/minio",
    "mediacrawler",
    "nanowindlab/moss-tts",
]

FORBIDDEN_FAKE_PATTERNS = [
    r"\bfake_progress\b",
    r"\bmock_video\b",
    r"\bsimplified_nle\b",
    r"\bfallback_stub\b",
    r"\bTODO_FAKE\b",
    r"\bplaceholder_render\b",
]

FORBIDDEN_GOLD_HEX = [
    "#ffd700",
    "#d4af37",
    "#c5a059",
    "#e5c158",
    "#daa520",
    "#b8860b",
]

REQUIRED_WEB_DEPS = [
    "react",
    "react-dom",
    "@tanstack/react-query",
    "@xyflow/react",
    "zustand",
    "@atlaskit/pragmatic-drag-and-drop",
    "konva",
    "react-konva",
    "three",
    "@react-three/fiber",
    "mediabunny",
    "wavesurfer.js",
    "maplibre-gl",
]

REQUIRED_CONTROLLER_DEPS = [
    "fastapi",
    "pydantic",
    "sqlalchemy",
    "alembic",
    "temporalio",
    "prefect",
    "langgraph",
    "litellm",
    "mcp",
    "opentimelineio",
    "av",
    "scenedetect",
    "scikit-learn",
    "psutil",
]

errors: list[str] = []


def fail(msg: str) -> None:
    errors.append(msg)
    print(f"  [BLOCKED] {msg}")


def ok(msg: str) -> None:
    print(f"  [PASS] {msg}")


def _non_empty_code_lines(path: Path) -> int:
    cnt = 0
    for line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        s = line.strip()
        if s and not s.startswith("#"):
            cnt += 1
    return cnt


def check_spec_integrity() -> None:
    print("\n=== 1. 核验原方案完整基线与 85 源复用白名单 ===")
    if not (SPEC / "施工总则.md").is_file():
        fail("缺少 spec/施工总则.md，完整施工方案未同步进仓库")
        return
    env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
    suites = [
        ("entry.py verify", [sys.executable, "-B", str(SPEC / "验收基线/tools/entry.py"), "verify"]),
        ("verify_overlay.py", [sys.executable, "-B", str(SPEC / "验收基线/tools/verify_overlay.py")]),
        ("test_gate.py (85-source reuse gate)", [sys.executable, "-B", str(SPEC / "验收基线/reuse_gate/test_gate.py")]),
        ("test_review.py (27 route & release tests)", [sys.executable, "-B", str(SPEC / "验收基线/review/test_review.py")]),
        ("planctl.py validate (422 V1 Excel + 516 base)", [sys.executable, "-B", str(SPEC / "验收基线/tools/planctl.py"), "validate"]),
    ]
    for label, cmd in suites:
        r = subprocess.run(cmd, env=env, capture_output=True, text=True)
        if r.returncode != 0:
            fail(f"基线门禁失败: {label} -> {(r.stderr or r.stdout)[-300:]}")
        else:
            ok(label)


def check_locked_dependencies(mode: str) -> None:
    print("\n=== 2. 强制核验高星开源依赖声明与禁用旧死库 ===")
    web_pkg_path = ROOT / "apps/web/package.json"
    ctrl_toml_path = ROOT / "services/controller/pyproject.toml"
    worker_toml_path = ROOT / "services/worker/pyproject.toml"

    if not web_pkg_path.is_file():
        fail("缺少 apps/web/package.json")
    else:
        pkg = json.loads(web_pkg_path.read_text(encoding="utf-8"))
        deps = {**pkg.get("dependencies", {}), **pkg.get("devDependencies", {})}
        missing = [d for d in REQUIRED_WEB_DEPS if d not in deps]
        if missing:
            fail(f"apps/web/package.json 缺少强制锁定的高星开源依赖: {missing}")
        else:
            ok(f"前端强制锁定 {len(REQUIRED_WEB_DEPS)} 项高星开源依赖全部在列")
        ts_path = ROOT / "apps/web/tsconfig.json"
        if ts_path.is_file() and "@openreel/core" in ts_path.read_text(encoding="utf-8"):
            ok("apps/web/tsconfig.json 已绑定 @openreel/core (Augani/openreel-video)")
        else:
            fail("apps/web/tsconfig.json 未绑定 @openreel/core，禁止自研多轨时间线！")

    if not ctrl_toml_path.is_file():
        fail("缺少 services/controller/pyproject.toml")
    else:
        txt = ctrl_toml_path.read_text(encoding="utf-8").lower()
        missing = [d for d in REQUIRED_CONTROLLER_DEPS if d not in txt]
        if missing:
            fail(f"services/controller/pyproject.toml 缺少强制锁定后端高星依赖: {missing}")
        else:
            ok(f"主控后端强制锁定 {len(REQUIRED_CONTROLLER_DEPS)} 项高星开源依赖全部在列")

    if not worker_toml_path.is_file():
        fail("缺少 services/worker/pyproject.toml")
    else:
        ok("算力机 services/worker/pyproject.toml 存在")

    scan_targets = [web_pkg_path, ctrl_toml_path, worker_toml_path, ROOT / "deploy/docker-compose.yml"]
    for p in scan_targets:
        if not p.is_file():
            continue
        low = p.read_text(encoding="utf-8", errors="ignore").lower()
        for bad in BANNED_REPOS_OR_PACKAGES:
            if bad in low:
                fail(f"检测到已淘汰/归档/低星依赖 `{bad}` 出现在 {p.relative_to(ROOT).as_posix()}")

    if mode == "full":
        vendor_openreel = ROOT / "vendor/openreel-video/packages/core/src/index.ts"
        if not vendor_openreel.is_file():
            fail("生产构建模式缺少真实上游源码 vendor/openreel-video/packages/core/src/index.ts（请先运行 setup_vendor_repos）")
        else:
            ok("上游真实源码 vendor/openreel-video/packages/core 已就位")
        hypit_nm = ROOT / "vendor/hypit/node_modules"
        if not hypit_nm.is_dir():
            fail("生产构建模式 vendor/hypit 尚未安装依赖（缺少 vendor/hypit/node_modules），原生 hypit CLI 无法真实运行！")
        else:
            ok("上游 vendor/hypit 依赖已就位")
        melt_found = bool(shutil.which("melt")) or any(
            Path(c).is_file()
            for c in (
                r"C:\Program Files\Shotcut\melt.exe",
                r"C:\Program Files (x86)\Shotcut\melt.exe",
                str(Path.home() / r"AppData\Local\Programs\Shotcut\melt.exe"),
            )
        )
        if not melt_found:
            fail("生产构建模式本机未检测到原版 Shotcut MLT `melt.exe`，无法执行真实 MLT 多轨渲染！")
        else:
            ok("本机已检测到原版 Shotcut MLT `melt.exe`")


def check_anti_reinvent_and_no_fakes() -> None:
    print("\n=== 3. 零改开源、300行防自研、去写死、假实现拦截与禁金色检查 ===")

    # Hard Block 1: ZERO modifications allowed inside locked upstream open-source `vendor/*` repositories!
    for vname in ("openreel-video", "hypit", "rea-video", "screenwriting-skills"):
        vdir = ROOT / "vendor" / vname
        if (vdir / ".git").exists():
            vr = subprocess.run(["git", "-C", str(vdir), "status", "--porcelain"], capture_output=True, text=True, check=False)
            dirty = [ln for ln in (vr.stdout or "").splitlines() if ln.strip()]
            if dirty:
                fail(f"开源零改红线拦截：严禁修改上游开源源码 vendor/{vname}（检测到 {len(dirty)} 处改动: {dirty[:3]}）")
    comfy_dir = Path(r"C:\Studio-Next\ComfyUI")
    if (comfy_dir / ".git").exists():
        cr = subprocess.run(["git", "-C", str(comfy_dir), "diff", "--name-only"], capture_output=True, text=True, check=False)
        cdiff = [ln for ln in (cr.stdout or "").splitlines() if ln.strip()]
        if cdiff:
            fail(f"开源零改红线拦截：严禁修改 C:/Studio-Next/ComfyUI 跟踪源码（检测到 {cdiff[:3]}）")
    ok("上游开源源码仓零改动检查通过 (vendor/openreel-video, hypit, rea-video, screenwriting-skills, ComfyUI)")

    # Hard Block 2: RESTORED AGENTS.md Line 36 — ZERO adapter > 300 non-empty code lines!
    oversized: list[tuple[str, int]] = []
    for adir in (ROOT / "services/controller/adapters", ROOT / "services/worker/adapters"):
        if not adir.is_dir():
            continue
        for pyf in sorted(adir.glob("*.py")):
            if pyf.name == "__init__.py":
                continue
            n = _non_empty_code_lines(pyf)
            if n > MAX_ADAPTER_NON_EMPTY_LINES:
                rel = pyf.relative_to(ROOT).as_posix()
                oversized.append((rel, n))
                fail(
                    f"防自研红线拦截 (AGENTS.md L36)：适配器 `{rel}` 非空代码行={n}，超过上限 {MAX_ADAPTER_NON_EMPTY_LINES} 行！"
                    "必须清退自研核心逻辑至锁定开源上游或外置配置模板"
                )
    if not oversized:
        ok(f"全部适配器文件均 <= {MAX_ADAPTER_NON_EMPTY_LINES} 非空行（纯薄集成层达标）")

    # Hard Block 2B (spec/施工总则.md R06 & §7.3): Ban hand-rolled FFmpeg multi-track NLE compositor!
    custom_nle_re = re.compile(
        r"(xfade=transition=|sidechaincompress=|def\s+stitch_v1_with_transitions\b|def\s+apply_overlay_tracks_ffmpeg\b|def\s+build_pro_audio_filtergraph\b|def\s+build_keyframe_expr\b|def\s+normalize_v1_segment\b)",
        re.IGNORECASE,
    )
    for pyf in sorted((ROOT / "services/controller/adapters").glob("*.py")):
        m_nle = custom_nle_re.search(pyf.read_text(encoding="utf-8", errors="ignore"))
        if m_nle:
            fail(
                f"防自研红线拦截 [R06/§7.3]：{pyf.relative_to(ROOT).as_posix()} 存在手写 FFmpeg 多轨合成器 `{m_nle.group(0)}`！"
                "必须彻底清退并交由原生 Shotcut MLT `melt.exe` 渲染"
            )

    # Hard Block 2C (spec/施工总则.md R06 & R10): Ban surface-only fake library reuse & hardcoded demo media!
    demo_media_re = re.compile(
        r"(coast-lighthouse\.jpg|coast-walking\.jpg|coast-closeup\.jpg|coast-waves\.jpg|\bSTARTER_MEDIA_CLIPS\b|\bMUSIC_BIN_CLIPS\b|\bbuildLocalStarterProjects\b)",
        re.IGNORECASE,
    )
    fake_lib_re = re.compile(r"Object\.keys\(\s*(mediabunny|openreel|wavesurfer)\s*\)\.length", re.IGNORECASE)
    for ts_file in sorted((ROOT / "apps/web/src").rglob("*")):
        if not ts_file.is_file() or ts_file.suffix.lower() not in {".ts", ".tsx"}:
            continue
        ts_txt = ts_file.read_text(encoding="utf-8", errors="ignore")
        rel_ts = ts_file.relative_to(ROOT).as_posix()
        dm = demo_media_re.search(ts_txt)
        if dm:
            fail(f"假数据/假素材红线拦截 [R10/R11]：{rel_ts} 残留硬编码演示素材 `{dm.group(0)}`！")
        fr = fake_lib_re.search(ts_txt)
        if fr:
            fail(f"假复用红线拦截 [R06]：{rel_ts} 存在表面占位调用 `{fr.group(0)}`，未真实调用上游库能力！")

    # Hard Block 2D (spec/施工总则.md R10/R21/R25): Real pytest JUnit evidence MUST exist for honest 584 audit
    for jp in (ROOT / "docs/test_evidence/junit_controller.xml", ROOT / "docs/test_evidence/junit_worker.xml"):
        if not jp.is_file() or jp.stat().st_size < 100:
            fail(f"台账证据缺失拦截 [R10/R21]：缺少真实 pytest 执行报告 `{jp.relative_to(ROOT).as_posix()}`")

    # Hard Block 3: ZERO hardcoded ComfyUI workflow node graphs in Worker Python adapters
    comfy_node_re = re.compile(r'["\']class_type["\']\s*:\s*["\'][A-Za-z0-9_]+["\']')
    for pyf in sorted((ROOT / "services/worker/adapters").glob("*.py")):
        if pyf.name in {"__init__.py", "pluggable_executor.py"}:
            continue
        txt = pyf.read_text(encoding="utf-8", errors="ignore")
        m = comfy_node_re.search(txt)
        if m:
            rel = pyf.relative_to(ROOT).as_posix()
            fail(
                f"工作流去写死红线拦截：{rel} 严禁在 Python 中写死 ComfyUI 节点图 `{m.group(0)}`，"
                "必须外置为 config/workflow_templates/comfyui_*.json 可编辑模板！"
            )

    # Hard Block 4: External JSON-driven config/workflow templates MUST exist and be consumed
    for cfg_rel in (
        "config/studio_settings.json",
        "config/commercial_model_catalog.json",
        "config/capability_engines_defaults.json",
        "config/agent_profiles_defaults.json",
        "config/workflow_templates/pipeline_auto_film_v1.json",
        "config/workflow_templates/comfyui_image_flux.json",
        "config/workflow_templates/comfyui_video_wan22_i2v.json",
        "config/workflow_templates/comfyui_enhance_seedvr2.json",
        "config/workflow_templates/comfyui_enhance_rife.json",
        "services/controller/adapters/studio_config.py",
    ):
        if not (ROOT / cfg_rel).is_file():
            fail(f"去写死红线拦截：缺少外部可编辑配置/模板真源 `{cfg_rel}`")

    config_consumers = [
        ("services/controller/adapters/route_admission.py", "load_commercial_model_catalog", "商用模型目录"),
        ("services/controller/adapters/orchestrator_bridge.py", "get_workflow_template", "auto-film-v1 节点图"),
        ("services/controller/adapters/auto_pipeline.py", "load_studio_settings", "分辨率/帧率参数"),
        ("services/controller/adapters/media_qc.py", "load_studio_settings", "质检阈值"),
        ("services/controller/adapters/capability_registry.py", "capability_engines_defaults.json", "能力引擎默认注册表"),
        ("services/controller/adapters/agent_registry.py", "agent_profiles_defaults.json", "AI 岗位与提示词档案"),
    ]
    for rel, needle, desc in config_consumers:
        p = ROOT / rel
        if not p.is_file() or needle not in p.read_text(encoding="utf-8", errors="ignore"):
            fail(f"去写死红线拦截：{rel} 严禁写死{desc}，必须动态加载 `{needle}`")

    # Hard Block 5: Real upstream open-source runtime bindings (NOT self-written engine loops)
    prefect_src = (ROOT / "services/controller/adapters/orchestrator_bridge.py").read_text(encoding="utf-8", errors="ignore")
    dag_src = (ROOT / "services/controller/adapters/dag_engine.py").read_text(encoding="utf-8", errors="ignore")
    if "prefect" not in prefect_src or "temporalio" not in prefect_src:
        fail("orchestrator_bridge.py 缺少 Prefect/Temporal 真实调度集成")
    if "prefect" not in dag_src and "orchestrator_bridge" not in dag_src:
        fail("防自研红线拦截：dag_engine.py 严禁脱离 Prefect/Temporal 自行运行自研调度循环，必须统一委托给 orchestrator_bridge / Prefect / Temporal")

    hypit_src = (ROOT / "services/controller/adapters/viral_adapt_svml.py").read_text(encoding="utf-8", errors="ignore")
    hypit_exec_src = (ROOT / "services/controller/adapters/viral_factory_exec.py").read_text(encoding="utf-8", errors="ignore")
    if "hypit" not in hypit_src.lower() or "hypit" not in hypit_exec_src.lower():
        fail("防自研红线拦截：爆款批量变体/SVML 模块必须真实调用 vendor/hypit 上游执行链")

    editor_src = (ROOT / "apps/web/src/pages/ManualEditorPage.tsx").read_text(encoding="utf-8", errors="ignore")
    if "useStudioStore" not in editor_src:
        fail("ManualEditorPage.tsx 缺少状态真源绑定")

    # Scan apps/ and services/ for forbidden fake patterns, banned repos/packages, hardcoded model IDs, and gold hex
    code_roots = [ROOT / "apps", ROOT / "services"]
    fake_re = re.compile("|".join(FORBIDDEN_FAKE_PATTERNS), re.IGNORECASE)
    hardcoded_model_re = re.compile(
        r'model_ids\s*=\s*\[\s*["\'](musetalk|qwen3-tts|moss-tts|ace-step|mmaudio|wan-2\.2|flux-qwen|minimax-h3|seedvr2|faster-whisper|paddleocr)',
        re.IGNORECASE,
    )
    hardcoded_ui_model_re = re.compile(
        r'["\'](wan-2\.2-14b-nvfp4-lightx2v|minimax-h3-w6a8-optional|minimax-h3-nvfp4|wangp-wan2\.2-i2v|musetalk-v1\.5|qwen3-tts-0\.6b|flux1-schnell|flux1-dev)["\']',
        re.IGNORECASE,
    )
    main_creator_pages = {
        "apps/web/src/pages/HomePage.tsx",
        "apps/web/src/pages/GuidedPage.tsx",
        "apps/web/src/pages/AssistedPage.tsx",
        "apps/web/src/pages/AutoProducePage.tsx",
    }
    forbidden_creator_leaks = ("localhost:8188", "JSON Schema", "ComfyUI Node")
    for cr in code_roots:
        if not cr.is_dir():
            continue
        for p in sorted(cr.rglob("*")):
            if not p.is_file() or "node_modules" in p.parts or ".venv" in p.parts or "dist" in p.parts:
                continue
            if p.suffix.lower() not in {".py", ".ts", ".tsx", ".js", ".jsx", ".css", ".scss"}:
                continue
            rel = p.relative_to(ROOT).as_posix()
            txt = p.read_text(encoding="utf-8", errors="ignore")
            m = fake_re.search(txt)
            if m:
                fail(f"检测到禁止的假实现/占位符 `{m.group(0)}` 出现在 {rel}")
            if "/tests/" not in f"/{rel}":
                low_src = txt.lower()
                for bad in BANNED_REPOS_OR_PACKAGES:
                    if bad in low_src:
                        fail(f"源码红线拦截：检测到已淘汰/禁用组件 `{bad}` 出现在 {rel}")
            if rel.startswith("services/controller/") and "/tests/" not in f"/{rel}" and not rel.endswith("capability_registry.py"):
                hm = hardcoded_model_re.search(txt)
                if hm:
                    fail(f"去写死门禁拦截：控制端调度代码 {rel} 严禁写死 `{hm.group(0)}`，必须通过 capability_registry 动态解析")
            if rel.startswith("apps/web/src/") and p.suffix.lower() in {".ts", ".tsx"}:
                uhm = hardcoded_ui_model_re.search(txt)
                if uhm:
                    fail(f"前端去写死红线拦截：{rel} 严禁写死具体模型 ID `{uhm.group(0)}`，必须由后端配置/能力注册表动态下发")
            if rel.startswith("apps/web/src/"):
                low = txt.lower()
                for gold in FORBIDDEN_GOLD_HEX:
                    if gold in low:
                        fail(f"违反叙光视觉铁律：前端 {rel} 出现禁用土豪金色值 {gold}")
            if rel in main_creator_pages:
                for leak in forbidden_creator_leaks:
                    if leak in txt:
                        fail(f"商业前端红线拦截：创作者主界面 {rel} 泄露极客开发术语 `{leak}`")
    ok("假实现拦截、全源码禁用库封杀、去写死调度/前端门禁与商业主界面防泄露扫描完成")


def check_cloud_and_e2e_assets() -> None:
    print("\n=== 4. 核验云端一键打包流水线、浏览器门禁与 Colab/CloudRun 资产 ===")
    required_files = [
        "AGENTS.md",
        ".github/workflows/ci-gates.yml",
        ".github/workflows/release-windows-exe.yml",
        "tests/e2e/commercial_ui_gate.spec.ts",
        "deploy/docker-compose.yml",
        "deploy/Dockerfile.cloudrun",
        "cloud/colab_gpu_verify.ipynb",
        "scripts/setup_vendor_repos.sh",
        "scripts/setup_vendor_repos.ps1",
        "scripts/install_gpu_50xx_engines.ps1",
        "scripts/install_aux_3050_engines.ps1",
        "scripts/e2e_live_acceptance.py",
        "packaging/narralume-controller.spec",
        "packaging/narralume-worker.spec",
        "packaging/controller_installer.iss",
        "packaging/worker_installer.iss",
        "services/controller/src/narralume_controller/paths.py",
        "services/controller/src/narralume_controller/mcp_tools.py",
        "services/controller/adapters/trend_collector.py",
        "services/controller/adapters/vector_index.py",
        "services/worker/adapters/comfy_runner.py",
        "services/worker/adapters/wangp_runner.py",
        "services/worker/adapters/visual_enhance.py",
        "services/worker/adapters/aux_engines.py",
        "services/worker/adapters/aux_audio_vision.py",
    ]
    for rel in required_files:
        p = ROOT / rel
        if not p.is_file() or p.stat().st_size == 0:
            fail(f"缺少必需的云端构建/执行/门禁文件: {rel}")
        else:
            ok(f"就位: {rel}")

    ctrl_spec = (ROOT / "packaging/narralume-controller.spec").read_text(encoding="utf-8")
    for token in ('"static"', '"deploy"', '"config"', '"spec/', '"vendor/', '"alembic"', "opentimelineio", "temporalio", "litellm", "certifi", "adapters.capability_registry", "adapters.studio_config"):
        if token not in ctrl_spec:
            fail(f"打包遗漏拦截：packaging/narralume-controller.spec 缺少必需项 {token}")
    worker_spec = (ROOT / "packaging/narralume-worker.spec").read_text(encoding="utf-8")
    for wtok in ("adapters.pluggable_executor", "workflow_templates"):
        if wtok not in worker_spec:
            fail(f"打包遗漏拦截：packaging/narralume-worker.spec 缺少必需项 {wtok}")
    ok("packaging/narralume-controller.spec 与 worker.spec 打包完整性门禁核验完成")

    comfy_src = (ROOT / "services/worker/adapters/comfy_runner.py").read_text(encoding="utf-8")
    worker_src = (ROOT / "services/worker/src/narralume_worker/worker_entry.py").read_text(encoding="utf-8")
    aux_av_src = (ROOT / "services/worker/adapters/aux_audio_vision.py").read_text(encoding="utf-8")
    for label, hay, needle in [
        ("comfy_runner /prompt submit", comfy_src, "/prompt"),
        ("comfy_runner /history poll", comfy_src, "/history/"),
        ("comfy_runner /view download", comfy_src, "/view"),
        ("worker_entry chunked asset upload", worker_src, "/api/v1/assets/uploads"),
        ("worker_entry job commit", worker_src, "/commit"),
        ("worker_entry aux engine call", worker_src, "execute_aux_task"),
        ("worker_entry WanGP dual engine call", worker_src, "execute_wangp_video"),
        ("worker_entry SeedVR2/RIFE enhance call", worker_src, "execute_visual_enhance"),
        ("worker_entry pluggable engine runner", worker_src, "execute_pluggable_engine"),
        ("aux_audio_vision pluggable runner", aux_av_src, "execute_pluggable_engine"),
    ]:
        if needle not in hay:
            fail(f"防空壳拦截：缺少真实执行闭环 `{label}` ({needle})")
    ok("算力机真实执行与上传回传闭环检查通过")

    rel_yml = (ROOT / ".github/workflows/release-windows-exe.yml").read_text(encoding="utf-8")
    if "--smoke-check" not in rel_yml or "--probe-only" not in rel_yml:
        fail("发版门禁缺失：.github/workflows/release-windows-exe.yml 必须在发版前真实启动 NarralumeController.exe --smoke-check 与 NarralumeWorker.exe --probe-only")
    else:
        ok("云端发版流水线已强制挂载真实 .exe 启动验包红灯")


def check_static_names_and_signatures() -> None:
    print("\n=== 5. S3 静态门禁：未定义变量 (F821) + 跨模块函数关键字签名 + 禁猴子补丁上游 ===")
    py_roots = [
        ROOT / "services/controller/src",
        ROOT / "services/controller/adapters",
        ROOT / "services/worker/src",
        ROOT / "services/worker/adapters",
        ROOT / "scripts",
        ROOT / "gates",
    ]
    existing_roots = [str(p) for p in py_roots if p.is_dir()]

    # 5A. Ruff undefined names & shadowing check (catches T01 NameError before commit/CI!)
    ruff_bin = shutil.which("ruff") or next(
        (str(c) for c in (Path(sys.executable).parent / "ruff.exe", Path(sys.executable).parent / "ruff") if c.is_file()),
        None,
    )
    if ruff_bin:
        rr = subprocess.run(
            [ruff_bin, "check", "--no-cache", "--isolated", "--select", "F821,F822,F823,F811,F632", *existing_roots],
            capture_output=True,
            text=True,
            check=False,
        )
        if rr.returncode != 0:
            fail(f"S3 静态未定义名称门禁阻断 (ruff F821/F822/F823/F811/F632):\n{(rr.stdout or rr.stderr)[:1200]}")
        else:
            ok("ruff 静态未定义变量/名称检查 (F821/F822/F823/F811/F632) 0 报错")
    else:
        ok("环境未安装 ruff，降级执行 Python AST 语法与跨模块签名校验")

    # 5B. Cross-module AST keyword-argument signature gate (catches T02 VACE kwarg mismatch!)
    service_roots = [ROOT / "services/controller", ROOT / "services/worker"]
    for sroot in service_roots:
        if not sroot.is_dir():
            continue
        mod_sigs: dict[str, dict[str, tuple[set[str], bool]]] = {}
        parsed_files: list[tuple[Path, ast.Module]] = []
        for sub in (sroot / "adapters", sroot / "src"):
            if not sub.is_dir():
                continue
            for pyf in sorted(sub.rglob("*.py")):
                try:
                    tree = ast.parse(pyf.read_text(encoding="utf-8", errors="ignore"), filename=str(pyf))
                except SyntaxError as exc:
                    fail(f"Python 语法错误: {pyf.relative_to(ROOT).as_posix()}: {exc}")
                    continue
                parsed_files.append((pyf, tree))
                rel_mod = pyf.relative_to(sroot).with_suffix("").as_posix().replace("/", ".")
                mod_keys = {pyf.stem, rel_mod}
                if rel_mod.startswith("src."):
                    mod_keys.add(rel_mod[4:])
                fn_map: dict[str, tuple[set[str], bool]] = {}
                for node in tree.body:
                    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                        args = node.args
                        names = {a.arg for a in (*args.posonlyargs, *args.args, *args.kwonlyargs)}
                        fn_map[node.name] = (names, args.kwarg is not None)
                for mk in mod_keys:
                    mod_sigs[mk] = fn_map

        sig_mismatches: list[str] = []
        for pyf, tree in parsed_files:
            imported: dict[str, tuple[str, str]] = {}
            for node in ast.walk(tree):
                if isinstance(node, ast.ImportFrom) and node.module:
                    mod_name = node.module.lstrip(".")
                    cand_key = mod_name if mod_name in mod_sigs else mod_name.split(".")[-1]
                    if cand_key in mod_sigs:
                        for alias in node.names:
                            if alias.name != "*" and alias.name in mod_sigs[cand_key]:
                                imported[alias.asname or alias.name] = (cand_key, alias.name)
            for node in ast.walk(tree):
                if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in imported:
                    mk, fn_name = imported[node.func.id]
                    allowed_kws, has_varkw = mod_sigs[mk][fn_name]
                    if has_varkw:
                        continue
                    for kw in node.keywords:
                        if kw.arg is not None and kw.arg not in allowed_kws:
                            sig_mismatches.append(
                                f"{pyf.relative_to(ROOT).as_posix()}:{node.lineno} 调用 `{fn_name}({kw.arg}=...)` 与 `{mk}.{fn_name}` 签名不匹配"
                            )
        if sig_mismatches:
            fail(f"S3 跨模块函数关键字签名门禁阻断 ({sroot.name}): " + " ; ".join(sig_mismatches[:8]))
        else:
            ok(f"S3 跨模块函数关键字签名校验通过 ({sroot.name}, {len(parsed_files)} 模块)")

    # 5C. Ban runtime monkey-patching of upstream vendor `rea_video` modules (T14)
    rea_bridge = ROOT / "services/controller/adapters/rea_video_bridge.py"
    if rea_bridge.is_file():
        rtxt = rea_bridge.read_text(encoding="utf-8", errors="ignore")
        if re.search(r"\brmedia\.(ffprobe|duration_s|require_tools)\s*=", rtxt):
            fail("T14 开源上游运行时纯净红线拦截：rea_video_bridge.py 禁止运行时猴子补丁篡改 rea_video.media 函数！")
        else:
            ok("T14 上游 rea_video 运行时无猴子补丁检查通过")


def main() -> int:
    ap = argparse.ArgumentParser(description="NARRALUME Anti-Reinvent & Commercial UI Physical Gate")
    ap.add_argument("--mode", choices=["seed", "full"], default="seed", help="seed=云端种子仓校验; full=完整构建与上游源码校验")
    args = ap.parse_args()

    print(f"NARRALUME Physical Gate (mode={args.mode}) @ {ROOT}")
    check_spec_integrity()
    check_locked_dependencies(args.mode)
    check_anti_reinvent_and_no_fakes()
    check_cloud_and_e2e_assets()
    check_static_names_and_signatures()

    print("\n============================================================")
    if errors:
        print(f"GATE BLOCKED: 发现 {len(errors)} 项违规，严禁合入或发包！")
        for e in errors:
            print(" -", e)
        return 1
    print("GATE PASS: 全部零改开源、300行防自研、去写死、高星锁定与云端发包门禁 100% 通过！")
    return 0


if __name__ == "__main__":
    sys.exit(main())
