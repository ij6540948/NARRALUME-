"""Thin 4-dimension multimodal originality audit adapter (scikit-learn TF-IDF + PyAV dHash + librosa BPM)."""
from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity


def _frame_to_dhash(frame: Any) -> str:
    gray = frame.reformat(width=9, height=8, format="gray").to_ndarray()
    bits = "".join("1" if b else "0" for b in (gray[:, 1:] > gray[:, :-1]).flatten())
    return f"{int(bits, 2):016x}"


def compute_image_dhash(image_path: Path) -> str | None:
    try:
        import av

        with av.open(str(image_path)) as c:
            return _frame_to_dhash(next(c.decode(video=0)))
    except Exception:
        return None


def compute_video_multiframe_dhashes(media_path: Path, max_frames: int = 5) -> list[str]:
    try:
        import av

        with av.open(str(media_path)) as c:
            if not c.streams.video:
                return []
            total = int(c.streams.video[0].frames or 0)
            step = max(1, total // max(1, max_frames)) if total > max_frames else 1
            sampled: list[str] = []
            for idx, frame in enumerate(c.decode(video=0)):
                if total > max_frames and idx % step != 0:
                    continue
                sampled.append(_frame_to_dhash(frame))
                if len(sampled) >= max_frames * 3:
                    break
            if not sampled:
                return []
            if len(sampled) <= max_frames:
                return sampled
            return [sampled[int(i)] for i in np.linspace(0, len(sampled) - 1, max_frames, dtype=int)]
    except Exception:
        single = compute_image_dhash(media_path)
        return [single] if single else []


def _dhash_similarity(h1: str, h2: str) -> float:
    try:
        return round(1.0 - (int(h1, 16) ^ int(h2, 16)).bit_count() / 64.0, 4)
    except Exception:
        return 0.0


def check_originality_similarity(source_texts: list[str], adapted_texts: list[str]) -> dict[str, Any]:
    src = [t.strip() for t in source_texts if t and t.strip()]
    adp = [t.strip() for t in adapted_texts if t and t.strip()]
    if not src or not adp:
        return {"max_similarity": None, "status": "NOT_MEASURED", "reason": "缺少源文本或改编文本，未执行文本相似度评测（严禁空数据假通过）", "threshold": 0.35, "engine": "scikit-learn-tfidf"}
    vec = TfidfVectorizer(analyzer="char_wb", ngram_range=(2, 4))
    mat = vec.fit_transform(src + adp)
    sims = cosine_similarity(mat[len(src) :], mat[: len(src)])
    max_sim = round(float(np.max(sims)), 4) if sims.size else 0.0
    return {"max_similarity": max_sim, "threshold": 0.35, "status": "WARN_HIGH_OVERLAP" if max_sim > 0.35 else "PASS", "engine": "scikit-learn-tfidf"}


def check_multimodal_originality(
    source_texts: list[str],
    adapted_texts: list[str],
    *,
    source_beats: list[str] | None = None,
    adapted_beats: list[str] | None = None,
    source_dhashes: list[str] | None = None,
    adapted_dhashes: list[str] | None = None,
    source_audio: dict[str, Any] | None = None,
    adapted_audio: dict[str, Any] | None = None,
    required_dimensions: tuple[str, ...] | None = None,
) -> dict[str, Any]:
    """Four-dimension originality audit: text TF-IDF + plot beat overlap + multi-frame visual dHash + audio rhythm."""
    text_res = check_originality_similarity(source_texts, adapted_texts)
    sb = {b.strip().lower() for b in (source_beats or []) if b and b.strip()}
    ab = {b.strip().lower() for b in (adapted_beats or []) if b and b.strip()}
    if sb and ab:
        plot_sim = round(len(sb & ab) / max(1, len(sb | ab)), 4)
        plot_status = "WARN_HIGH_OVERLAP" if plot_sim > 0.65 else "PASS"
    else:
        plot_sim, plot_status = None, "NOT_MEASURED"

    if source_dhashes and adapted_dhashes:
        vis_sim = max(_dhash_similarity(h1, h2) for h1 in source_dhashes for h2 in adapted_dhashes)
        vis_status = "WARN_HIGH_OVERLAP" if vis_sim > 0.85 else "PASS"
    else:
        vis_sim, vis_status = None, "NOT_MEASURED"

    if source_audio and adapted_audio and source_audio.get("estimated_bpm") and adapted_audio.get("estimated_bpm"):
        b1, b2 = float(source_audio["estimated_bpm"]), float(adapted_audio["estimated_bpm"])
        bpm_sim = round(max(0.0, 1.0 - abs(b1 - b2) / max(b1, b2, 1.0)), 4)
        aud_status = "WARN_HIGH_OVERLAP" if bpm_sim > 0.96 else "PASS"
    else:
        bpm_sim, aud_status = None, "NOT_MEASURED"

    dim_statuses = {"text_tfidf": text_res["status"], "plot_structure": plot_status, "visual_dhash": vis_status, "audio_rhythm": aud_status}
    req_dims = tuple(required_dimensions) if required_dimensions is not None else ("text_tfidf", "plot_structure", "visual_dhash", "audio_rhythm")
    measured = [k for k, v in dim_statuses.items() if v != "NOT_MEASURED"]
    unmeasured = [k for k, v in dim_statuses.items() if v == "NOT_MEASURED"]
    missing_required = [k for k in req_dims if dim_statuses.get(k) == "NOT_MEASURED"]
    overall_status = "WARN_HIGH_OVERLAP" if any(v == "WARN_HIGH_OVERLAP" for v in dim_statuses.values()) else ("INCOMPLETE_AUDIT" if (not measured or missing_required) else "PASS")
    return {
        "max_similarity": text_res["max_similarity"],
        "threshold": text_res["threshold"],
        "status": overall_status,
        "measured_dimensions": measured,
        "unmeasured_dimensions": unmeasured,
        "missing_required_dimensions": missing_required,
        "engine": "multimodal-tfidf+beat+multiframe_dhash+librosa",
        "dimensions": {
            "text_tfidf": text_res,
            "plot_structure": {"similarity": plot_sim, "status": plot_status},
            "visual_dhash": {"max_similarity": vis_sim, "threshold": 0.85, "status": vis_status, "adapted_frames_checked": len(adapted_dhashes or [])},
            "audio_rhythm": {"bpm_similarity": bpm_sim, "threshold": 0.96, "status": aud_status},
        },
    }
