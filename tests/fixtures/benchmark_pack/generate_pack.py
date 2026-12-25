#!/usr/bin/env python3
"""Deterministic, zero-copyright multimodal benchmark fixture generator (A24-01).

Uses locked FFmpeg + Pillow + Python stdlib (`wave`, `math`, `hashlib`) to reproduce
standard test fixtures for motion video, portrait, product, 48kHz dialogue audio,
and binary inpaint mask, writing `manifest.json` with verified SHA-256 digests.
"""
from __future__ import annotations

import hashlib
import json
import math
import shutil
import struct
import subprocess
import wave
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw

DATASET_VERSION = "narralume-bench-v1.0.0"
PACK_DIR = Path(__file__).resolve().parent
REPO_ROOT = PACK_DIR.parents[2]


def _locate_ffmpeg() -> str:
    for cand in (
        REPO_ROOT / "runtime" / "shotcut" / "Shotcut" / "ffmpeg.exe",
        REPO_ROOT / "runtime" / "shotcut" / "Shotcut" / "ffmpeg",
    ):
        if cand.is_file():
            return str(cand)
    found = shutil.which("ffmpeg")
    if not found:
        raise RuntimeError("FFmpeg binary not found in bundled runtime or PATH")
    return found


def _sha256(path: Path) -> str:
    with path.open("rb") as fh:
        return hashlib.file_digest(fh, "sha256").hexdigest()


def _make_portrait(dest: Path) -> dict[str, Any]:
    w, h = 512, 768
    img = Image.new("RGB", (w, h), (26, 32, 46))
    draw = ImageDraw.Draw(img)
    for y in range(h):
        shade = int(24 + (y / h) * 34)
        draw.line([(0, y), (w, y)], fill=(shade, shade + 6, shade + 18))
    # Studio key light halo
    draw.ellipse((116, 86, 396, 366), fill=(48, 56, 76))
    # Deterministic stylized portrait silhouette + facial anchor markers
    draw.rounded_rectangle((136, 430, 376, 768), radius=76, fill=(58, 72, 98))
    draw.rectangle((224, 372, 288, 456), fill=(214, 174, 146))
    draw.ellipse((174, 154, 338, 382), fill=(226, 188, 160), outline=(170, 134, 110), width=3)
    draw.pieslice((168, 138, 344, 286), start=180, end=360, fill=(44, 38, 46))
    draw.ellipse((208, 242, 236, 260), fill=(32, 34, 42))
    draw.ellipse((276, 242, 304, 260), fill=(32, 34, 42))
    draw.arc((224, 304, 288, 338), start=10, end=170, fill=(148, 86, 82), width=4)
    # Reference neutral skin/gray calibration strip at bottom
    swatches = [(30, 30, 30), (128, 128, 128), (225, 225, 225), (226, 188, 160), (74, 116, 168), (186, 88, 74)]
    for idx, col in enumerate(swatches):
        x0 = 40 + idx * 72
        draw.rectangle((x0, 718, x0 + 60, 752), fill=col, outline=(240, 240, 240), width=1)
    img.save(dest, format="PNG", optimize=False, compress_level=6)
    return {"width": w, "height": h, "mime": "image/png", "category": "portrait"}


def _make_product(dest: Path) -> dict[str, Any]:
    w, h = 768, 768
    img = Image.new("RGB", (w, h), (236, 239, 244))
    draw = ImageDraw.Draw(img)
    for y in range(520):
        v = int(244 - (y / 520) * 26)
        draw.line([(0, y), (w, y)], fill=(v, v + 1, v + 4))
    draw.rectangle((0, 520, w, h), fill=(208, 213, 222))
    # Pedestal + reflective studio bottle fixture with high-contrast label
    draw.ellipse((190, 560, 578, 650), fill=(176, 182, 194))
    draw.rounded_rectangle((284, 224, 484, 594), radius=34, fill=(42, 92, 118), outline=(24, 56, 74), width=4)
    draw.rectangle((344, 146, 424, 230), fill=(54, 62, 74), outline=(28, 32, 40), width=3)
    draw.rectangle((312, 250, 336, 562), fill=(98, 152, 178))  # Specular highlight bar
    draw.rounded_rectangle((306, 338, 462, 486), radius=12, fill=(246, 247, 249), outline=(194, 200, 210), width=2)
    draw.rectangle((330, 372, 438, 396), fill=(36, 44, 58))
    draw.rectangle((348, 414, 420, 428), fill=(112, 124, 142))
    draw.rectangle((338, 444, 430, 456), fill=(168, 176, 188))
    img.save(dest, format="PNG", optimize=False, compress_level=6)
    return {"width": w, "height": h, "mime": "image/png", "category": "product"}


def _make_binary_mask(dest: Path) -> dict[str, Any]:
    w, h = 640, 360
    img = Image.new("L", (w, h), 0)
    draw = ImageDraw.Draw(img)
    # Strictly binary 0 / 255 mask: white editable region in center-right, black protected background
    draw.rounded_rectangle((360, 96, 560, 276), radius=24, fill=255)
    img.save(dest, format="PNG", optimize=False, compress_level=6)
    return {"width": w, "height": h, "mime": "image/png", "category": "binary_mask", "binary_values": [0, 255]}


def _make_dialogue_wav(dest: Path) -> dict[str, Any]:
    sr = 48_000
    duration_s = 4.0
    total = int(sr * duration_s)
    # Two deterministic speech-cadence vocal bursts (0.4-1.7s, 2.2-3.5s) separated by silence
    bursts = ((0.4, 1.7, 210.0, 420.0), (2.2, 3.5, 245.0, 490.0))
    frames = bytearray()
    for i in range(total):
        t = i / sr
        sample = 0.0
        for s0, s1, f1, f2 in bursts:
            if s0 <= t <= s1:
                env = min(1.0, (t - s0) / 0.05, (s1 - t) / 0.05)
                syllable = 0.55 + 0.45 * math.sin(2.0 * math.pi * 4.5 * (t - s0))
                wave_val = 0.55 * math.sin(2.0 * math.pi * f1 * t) + 0.30 * math.sin(2.0 * math.pi * f2 * t)
                sample = 0.45 * env * syllable * wave_val
                break
        pcm = max(-32767, min(32767, round(sample * 32767.0)))
        frames.extend(struct.pack("<h", pcm))
    with wave.open(str(dest), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(bytes(frames))
    return {"sample_rate_hz": sr, "channels": 1, "duration_s": duration_s, "mime": "audio/wav", "category": "dialogue_audio"}


def _make_motion_video(ffmpeg: str, dest: Path, *, width: int, height: int, fps: int, duration_s: float, variant: str) -> dict[str, Any]:
    vf = (
        f"testsrc2=size={width}x{height}:rate={fps}:duration={duration_s}"
        if variant == "pan"
        else f"mandelbrot=size={width}x{height}:rate={fps}:maxiter=64"
    )
    cmd = [
        ffmpeg,
        "-y",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        vf,
        "-f",
        "lavfi",
        "-i",
        f"sine=frequency={440 if variant == 'pan' else 520}:sample_rate=48000:duration={duration_s}",
        "-t",
        f"{duration_s}",
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-crf",
        "20",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-movflags",
        "+faststart",
        "-fflags",
        "+bitexact",
        "-flags:v",
        "+bitexact",
        "-flags:a",
        "+bitexact",
        str(dest),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", check=False, timeout=120)
    if res.returncode != 0:
        raise RuntimeError(f"FFmpeg failed creating {dest.name}: {res.stderr[-400:]}")
    return {"width": width, "height": height, "fps": fps, "duration_s": duration_s, "mime": "video/mp4", "category": f"motion_video_{variant}"}


def generate_benchmark_pack(out_dir: Path | None = None) -> dict[str, Any]:
    target = out_dir or PACK_DIR
    target.mkdir(parents=True, exist_ok=True)
    ffmpeg = _locate_ffmpeg()
    specs = [
        ("motion_pan_720p_24fps.mp4", lambda p: _make_motion_video(ffmpeg, p, width=640, height=360, fps=24, duration_s=3.0, variant="pan")),
        ("motion_action_480p_24fps.mp4", lambda p: _make_motion_video(ffmpeg, p, width=480, height=270, fps=24, duration_s=2.5, variant="action")),
        ("portrait_anchor.png", _make_portrait),
        ("product_studio.png", _make_product),
        ("dialogue_48khz.wav", _make_dialogue_wav),
        ("inpaint_mask_binary.png", _make_binary_mask),
    ]
    assets: list[dict[str, Any]] = []
    for filename, builder in specs:
        fp = target / filename
        meta = builder(fp)
        assets.append({"filename": filename, "relpath": filename, "size_bytes": fp.stat().st_size, "sha256": _sha256(fp), **meta})
    manifest = {
        "dataset_version": DATASET_VERSION,
        "license": "CC0-1.0 (synthetic deterministic fixtures)",
        "copyright_risk": "none",
        "generator": "tests/fixtures/benchmark_pack/generate_pack.py",
        "coverage": ["motion_video", "portrait", "product", "dialogue_audio", "binary_mask"],
        "assets": assets,
    }
    (target / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return manifest


if __name__ == "__main__":
    m = generate_benchmark_pack()
    print(f"Generated {len(m['assets'])} fixtures in {PACK_DIR} ({m['dataset_version']})")
