"""Real CLI runner for Qwen3-TTS (`qwen-tts`) invoked inside isolated RTX 3050 venv."""
from __future__ import annotations

import argparse
from pathlib import Path


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--text", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--language", default="Chinese")
    ap.add_argument("--speaker", default="Vivian")
    ap.add_argument("--ref-audio", default="")
    ap.add_argument("--model", default="Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice")
    args = ap.parse_args()

    import soundfile as sf  # type: ignore
    import torch  # type: ignore
    from qwen_tts import Qwen3TTSModel  # type: ignore

    device = "cuda:0" if torch.cuda.is_available() else "cpu"
    dtype = torch.bfloat16 if device.startswith("cuda") else torch.float32
    model = Qwen3TTSModel.from_pretrained(args.model, device_map=device, dtype=dtype)
    if args.ref_audio and Path(args.ref_audio).is_file() and hasattr(model, "generate_voice_clone"):
        wavs, sr = model.generate_voice_clone(text=args.text, language=args.language, ref_audio=args.ref_audio)
    else:
        wavs, sr = model.generate_custom_voice(text=args.text, language=args.language, speaker=args.speaker)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(out), wavs[0], sr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
