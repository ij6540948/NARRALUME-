"""Real CLI runner for OpenMOSS MOSS-TTS invoked inside isolated RTX 3050 venv."""
from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo-dir", required=True)
    ap.add_argument("--text", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    repo = Path(args.repo_dir)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    # Try upstream official inference entrypoint if present in OpenMOSS/MOSS-TTS
    for cand in ("inference.py", "infer.py", "demo.py", "scripts/inference.py"):
        script = repo / cand
        if script.is_file():
            res = subprocess.run([sys.executable, str(script), "--text", args.text, "--output", str(out)], cwd=str(repo), capture_output=True, text=True, check=False)
            if res.returncode == 0 and out.is_file():
                return 0
            raise RuntimeError(f"MOSS-TTS {cand} failed ({res.returncode}): {(res.stderr or res.stdout)[-400:]}")
    raise FileNotFoundError(f"OpenMOSS/MOSS-TTS 仓库目录 {repo} 缺少官方推理入口脚本，请运行 scripts/install_aux_3050_engines.ps1 -AllOptional")


if __name__ == "__main__":
    raise SystemExit(main())
