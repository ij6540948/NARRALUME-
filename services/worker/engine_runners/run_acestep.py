"""Real CLI runner for ACE-Step 1.5 music generation invoked inside isolated RTX 3050 venv."""
from __future__ import annotations

import argparse
from pathlib import Path


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--prompt", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--duration", type=float, default=30.0)
    ap.add_argument("--lyrics", default="[instrumental]")
    args = ap.parse_args()

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    from acestep.pipeline_ace_step import ACEStepPipeline  # type: ignore

    pipe = ACEStepPipeline()
    pipe(
        audio_duration=float(args.duration),
        prompt=args.prompt,
        lyrics=args.lyrics,
        save_path=str(out),
    )
    if not out.is_file():
        raise RuntimeError(f"ACE-Step 1.5 未在目标路径生成音频：{out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
