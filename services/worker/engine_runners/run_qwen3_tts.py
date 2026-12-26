"""Real CLI runner for Qwen3-TTS (`qwen-tts`) invoked inside isolated RTX 3050 venv."""
from __future__ import annotations

import argparse
import os
from pathlib import Path


def main() -> int:
    default_custom = os.getenv("NARRALUME_QWEN3_TTS_MODEL", "Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice")
    default_base = os.getenv("NARRALUME_QWEN3_TTS_BASE_MODEL", "Qwen/Qwen3-TTS-12Hz-0.6B-Base")
    ap = argparse.ArgumentParser()
    ap.add_argument("--text", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--language", default="Chinese")
    ap.add_argument("--speaker", default="Vivian")
    ap.add_argument("--emotion", default="")
    ap.add_argument("--instruct", default="")
    ap.add_argument("--ref-audio", default="")
    ap.add_argument("--model", default=default_custom)
    ap.add_argument("--base-model", default=default_base)
    args = ap.parse_args()

    import soundfile as sf  # type: ignore
    import torch  # type: ignore
    from qwen_tts import Qwen3TTSModel  # type: ignore

    use_clone = bool(args.ref_audio and Path(args.ref_audio).is_file())
    chosen_model = args.base_model if (use_clone and "customvoice" in str(args.model or "").lower()) else args.model
    device = "cuda:0" if torch.cuda.is_available() else "cpu"
    dtype = torch.bfloat16 if device.startswith("cuda") else torch.float32
    model = Qwen3TTSModel.from_pretrained(chosen_model, device_map=device, dtype=dtype)
    eff_instruct = (args.instruct or "").strip()
    if (emo := (args.emotion or "").strip()):
        eff_instruct = f"{eff_instruct}, {emo}" if (eff_instruct and emo.lower() not in eff_instruct.lower()) else (eff_instruct or emo)
    if use_clone and hasattr(model, "generate_voice_clone"):
        wavs, sr = model.generate_voice_clone(
            text=args.text,
            language=args.language,
            ref_audio=args.ref_audio,
            x_vector_only_mode=True,
        )
    else:
        cv_kwargs: dict[str, object] = {"text": args.text, "language": args.language, "speaker": args.speaker}
        if eff_instruct:
            cv_kwargs["instruct"] = eff_instruct
        wavs, sr = model.generate_custom_voice(**cv_kwargs)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(out), wavs[0], sr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
