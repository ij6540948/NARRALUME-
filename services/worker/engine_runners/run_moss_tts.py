"""Real CLI runner for OpenMOSS MOSS-TTS invoked inside isolated RTX 3050 venv."""
from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path


def _script_supports(script: Path, flag: str) -> bool:
    try:
        return flag in script.read_text(encoding="utf-8", errors="ignore")
    except Exception:
        return False


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo-dir", required=True)
    ap.add_argument("--text", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--speaker", default="")
    ap.add_argument("--emotion", default="")
    ap.add_argument("--instruct", default="")
    ap.add_argument("--ref-audio", default="")
    args = ap.parse_args()

    repo = Path(args.repo_dir)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    # Try upstream official inference entrypoint if present in OpenMOSS/MOSS-TTS
    for cand in ("inference.py", "infer.py", "demo.py", "scripts/inference.py"):
        script = repo / cand
        if script.is_file():
            cmd = [sys.executable, str(script), "--text", args.text, "--output", str(out)]
            if (spk := (args.speaker or "").strip()):
                for flg in ("--speaker", "--voice"):
                    if _script_supports(script, flg):
                        cmd.extend([flg, spk])
                        break
            if args.ref_audio and Path(args.ref_audio).is_file():
                for flg in ("--ref-audio", "--ref_audio", "--prompt-audio", "--prompt_audio", "--reference-audio", "--reference_audio"):
                    if _script_supports(script, flg):
                        cmd.extend([flg, args.ref_audio])
                        break
            emo_added = False
            if (emo := (args.emotion or "").strip()) and _script_supports(script, "--emotion"):
                cmd.extend(["--emotion", emo])
                emo_added = True
            eff_inst = (args.instruct or ("" if emo_added else args.emotion) or "").strip()
            if eff_inst:
                for flg in ("--instruct", "--style", "--prompt-text"):
                    if _script_supports(script, flg):
                        cmd.extend([flg, eff_inst])
                        break
            res = subprocess.run(cmd, cwd=str(repo), capture_output=True, text=True, check=False)
            if res.returncode == 0 and out.is_file():
                return 0
            raise RuntimeError(f"MOSS-TTS {cand} failed ({res.returncode}): {(res.stderr or res.stdout)[-400:]}")
    raise FileNotFoundError(f"OpenMOSS/MOSS-TTS 仓库目录 {repo} 缺少官方推理入口脚本，请运行 scripts/install_aux_3050_engines.ps1 -AllOptional")


if __name__ == "__main__":
    raise SystemExit(main())
