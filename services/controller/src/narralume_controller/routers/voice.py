"""口述变文字：断句和识别都是 sherpa-onnx 自己的，这里只管把浏览器录的声音解开交给它。"""
from __future__ import annotations

import io
import re
import threading
from pathlib import Path

import av
import numpy as np
import sherpa_onnx
from fastapi import APIRouter, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from ..helpers import load_config
from ..paths import find_resource

router = APIRouter(prefix="/api/v1/voice", tags=["voice"])
RATE = 16000
_busy = threading.Lock()
_ears: list[sherpa_onnx.OfflineRecognizer] = []
_rest: threading.Timer | None = None


def _samples(sound: bytes) -> np.ndarray:
    resampler = av.AudioResampler(format="flt", layout="mono", rate=RATE)
    with av.open(io.BytesIO(sound)) as box:
        frames = [f for frame in box.decode(audio=0) for f in resampler.resample(frame)]
    return np.concatenate([f.to_ndarray().ravel() for f in [*frames, *resampler.resample(None)]] or [np.zeros(0)]).astype(np.float32)


def _place(parts: list[str]) -> Path:
    found = find_resource(*parts)
    if found is None:
        raise HTTPException(status_code=503, detail={"code": "voice_not_ready", "message": f"口述要用的语音包没装好（缺 {parts[-1]}），重新装一遍叙光就有了。现在可以先打字"})
    return found


def hear(sound: bytes) -> str:
    global _rest
    cfg = load_config("voice.json")
    samples = _samples(sound)
    with _busy:
        if _rest:
            _rest.cancel()
        if not _ears:
            home = _place(cfg["model"])
            _ears.append(sherpa_onnx.OfflineRecognizer.from_sense_voice(model=str(home / "model.int8.onnx"), tokens=str(home / "tokens.txt"), **cfg["recognizer"]))
        listen = sherpa_onnx.VadModelConfig()
        listen.sample_rate = RATE
        for k, v in {**cfg["pause"], "model": str(_place(cfg["pause"]["model"]))}.items():
            setattr(listen.silero_vad, k, v)
        vad = sherpa_onnx.VoiceActivityDetector(listen, buffer_size_in_seconds=len(samples) / RATE + 10)
        step = listen.silero_vad.window_size
        for i in range(0, len(samples), step):
            vad.accept_waveform(samples[i : i + step])
        vad.flush()
        said = []
        while not vad.empty():
            stream = _ears[0].create_stream()
            stream.accept_waveform(RATE, vad.front.samples)
            _ears[0].decode_stream(stream)
            said.append(stream.result.text.strip())
            vad.pop()
        _rest = threading.Timer(cfg["rest_minutes"] * 60, _ears.clear)  # 一阵子没人说话，就把内存还回去
        _rest.daemon = True
        _rest.start()
    return re.sub(r"(?<=[!-~]) ?\n", " ", "\n".join(said)).replace("\n", "")  # 英文句子之间留空格，中文不留


@router.post("/text")
async def voice_text(request: Request):
    sound = await request.body()
    try:
        return {"text": await run_in_threadpool(hear, sound)}
    except (av.error.FFmpegError, IndexError) as exc:
        raise HTTPException(status_code=422, detail={"code": "bad_sound", "message": "这段录音打不开，再说一遍试试"}) from exc
