"""Real CLI runner for TMElyralab/MuseTalk lip-sync invoked inside isolated RTX 3050 venv."""
from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo-dir", required=True)
    ap.add_argument("--video", required=True)
    ap.add_argument("--audio", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    repo = Path(args.repo_dir)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    cfg = out.with_suffix(".yaml")
    cfg.write_text(f"task_0:\n  video_path: \"{Path(args.video).as_posix()}\"\n  audio_path: \"{Path(args.audio).as_posix()}\"\n", encoding="utf-8")
    res = subprocess.run(
        [sys.executable, "-m", "scripts.inference", "--inference_config", str(cfg), "--result_dir", str(out.parent)],
        cwd=str(repo),
        capture_output=True,
        text=True,
        check=False,
    )
    if res.returncode != 0:
        raise RuntimeError(f"MuseTalk inference failed ({res.returncode}): {(res.stderr or res.stdout)[-400:]}")
    mp4s = sorted(out.parent.rglob("*.mp4"), key=lambda p: p.stat().st_mtime, reverse=True)
    if not mp4s:
        raise RuntimeError("MuseTalk 未产出 MP4 文件")
    if mp4s[0] != out:
        out.write_bytes(mp4s[0].read_bytes())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
