"""OpenCV Zoo YuNet (`FaceDetectorYN`) + SFace 128-D (`FaceRecognizerSF`) + PyAV frame sampler bridge.

Model URLs and SHA-256 digests are read dynamically from `config/studio_settings.json` (`face_identity_models`).
"""
from __future__ import annotations

import hashlib
import urllib.request
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from adapters.studio_config import load_studio_settings
from narralume_controller.config import settings

_FACE_MODELS: dict[str, Any] = {}


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _ensure_onnx(models_dir: Path, filename: str, url: str, expected_sha: str | None = None) -> Path | None:
    p = models_dir / filename
    if p.is_file() and p.stat().st_size > 10_000 and (not expected_sha or _sha256_file(p) == expected_sha):
        return p
    if not url or settings.offline_mode:
        return None
    models_dir.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".part")
    try:
        urllib.request.urlretrieve(url, str(tmp))
        if expected_sha and _sha256_file(tmp) != expected_sha:
            tmp.unlink(missing_ok=True)
            return None
        tmp.replace(p)
        return p
    except Exception:
        tmp.unlink(missing_ok=True)
        return None


def load_face_engines() -> tuple[Any | None, Any | None, str]:
    if "loaded" in _FACE_MODELS:
        return _FACE_MODELS["det"], _FACE_MODELS["rec"], _FACE_MODELS["engine"]
    models_cfg = load_studio_settings().get("face_identity_models") or {}
    yn_cfg, sf_cfg = models_cfg.get("yunet") or {}, models_cfg.get("sface") or {}
    models_dir = settings.resolved_data_dir() / "models" / "face"
    det, rec, engine = None, None, "costume_only"
    if hasattr(cv2, "FaceDetectorYN") and yn_cfg.get("file"):
        if (yn := _ensure_onnx(models_dir, str(yn_cfg["file"]), str(yn_cfg.get("url") or ""), yn_cfg.get("sha256"))):
            try:
                det = cv2.FaceDetectorYN.create(str(yn), "", (320, 320), 0.55, 0.3, 50)
                engine = "opencv_yunet"
            except Exception:
                det = None
    if det is not None and hasattr(cv2, "FaceRecognizerSF") and sf_cfg.get("file"):
        if (sf := _ensure_onnx(models_dir, str(sf_cfg["file"]), str(sf_cfg.get("url") or ""), sf_cfg.get("sha256"))):
            try:
                rec = cv2.FaceRecognizerSF.create(str(sf), "")
                engine = "opencv_yunet+sface_128d"
            except Exception:
                rec = None
    if det is None and hasattr(cv2, "CascadeClassifier"):
        try:
            hc = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_alt2.xml")  # type: ignore[attr-defined]
            if not hc.empty():
                det, engine = ("haar", hc), "opencv_haar_fallback"
        except Exception:
            pass
    _FACE_MODELS.update({"loaded": True, "det": det, "rec": rec, "engine": engine})
    return det, rec, engine


def sample_bgr_frames(media_path: Path, max_frames: int = 5) -> list[np.ndarray]:
    try:
        import av

        with av.open(str(media_path)) as c:
            if not c.streams.video:
                return []
            total = c.streams.video[0].frames or 0
            step = max(1, total // max(1, max_frames)) if total > max_frames else 1
            all_f: list[np.ndarray] = []
            for idx, frame in enumerate(c.decode(video=0)):
                if total > max_frames and idx % step != 0:
                    continue
                all_f.append(frame.to_ndarray(format="bgr24"))
                if len(all_f) >= max_frames * 2:
                    break
            if not all_f:
                return []
            return all_f if len(all_f) <= max_frames else [all_f[int(i)] for i in np.linspace(0, len(all_f) - 1, max_frames, dtype=int)]
    except Exception:
        img = cv2.imread(str(media_path))
        return [img] if img is not None else []


def _costume_lab_hist(bgr: np.ndarray) -> np.ndarray:
    lab = cv2.cvtColor(cv2.resize(bgr, (160, 160), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2LAB)
    vec = np.concatenate([cv2.calcHist([lab], [0], None, [16], [0, 256]).ravel(), cv2.calcHist([lab], [1], None, [24], [0, 256]).ravel(), cv2.calcHist([lab], [2], None, [24], [0, 256]).ravel()]).astype(np.float32)
    n = float(np.linalg.norm(vec))
    return vec / n if n > 1e-6 else vec


def _stylized_head_edge_descriptor(bgr: np.ndarray) -> np.ndarray:
    h, w = bgr.shape[:2]
    roi = cv2.resize(bgr[int(h * 0.05) : max(16, int(h * 0.55)), int(w * 0.2) : max(16, int(w * 0.8))], (96, 96), interpolation=cv2.INTER_AREA)
    hsv = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV)
    gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY).astype(np.float32)
    mag, ang = cv2.cartToPolar(cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3), cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3), angleInDegrees=True)
    ori_hist, _ = np.histogram(ang, bins=12, range=(0, 360), weights=mag)
    vec = np.concatenate([cv2.calcHist([hsv], [0], None, [18], [0, 180]).ravel(), cv2.calcHist([hsv], [1], None, [12], [0, 256]).ravel(), ori_hist]).astype(np.float32)
    n = float(np.linalg.norm(vec))
    return vec / n if n > 1e-6 else vec


def extract_face_descriptors(frames: list[np.ndarray]) -> dict[str, Any]:
    from adapters.motion_qc import extract_body_proportion_vector

    det, rec, engine = load_face_engines()
    face_vecs, costume_vecs, body_vecs, stylized_vecs, face_boxes = [], [], [], [], 0
    for bgr in frames:
        costume_vecs.append(_costume_lab_hist(bgr))
        body_vecs.append(extract_body_proportion_vector(bgr))
        stylized_vecs.append(_stylized_head_edge_descriptor(bgr))
        h, w = bgr.shape[:2]
        if det is None:
            continue
        if isinstance(det, tuple) and det[0] == "haar":
            boxes = det[1].detectMultiScale(cv2.equalizeHist(cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)), scaleFactor=1.12, minNeighbors=4, minSize=(32, 32))
            if len(boxes) > 0:
                x, y, fw, fh = max(boxes, key=lambda b: b[2] * b[3])
                face_boxes += 1
                face_vecs.append(_costume_lab_hist(cv2.resize(bgr[max(0, y) : min(h, y + fh), max(0, x) : min(w, x + fw)], (112, 112))))
        else:
            det.setInputSize((w, h))
            _, faces = det.detect(bgr)
            if faces is not None and len(faces) > 0:
                best = max(faces, key=lambda f: float(f[2] * f[3]))
                face_boxes += 1
                if rec is not None:
                    feat = rec.feature(rec.alignCrop(bgr, best)).ravel().astype(np.float32)
                    n = float(np.linalg.norm(feat))
                    face_vecs.append(feat / n if n > 1e-6 else feat)
                else:
                    x, y, fw, fh = int(best[0]), int(best[1]), max(16, int(best[2])), max(16, int(best[3]))
                    face_vecs.append(_costume_lab_hist(cv2.resize(bgr[max(0, y) : min(h, y + fh), max(0, x) : min(w, x + fw)], (112, 112))))

    def _mean_norm(vs: list[np.ndarray]) -> np.ndarray | None:
        if not vs:
            return None
        m = np.mean(vs, axis=0)
        n = float(np.linalg.norm(m))
        return m / n if n > 1e-6 else m

    return {"engine": engine, "frames_sampled": len(frames), "faces_detected": face_boxes, "face_vecs": face_vecs, "costume_vec": _mean_norm(costume_vecs), "body_vec": _mean_norm(body_vecs), "stylized_vec": _mean_norm(stylized_vecs)}


def score_descriptor_pair(ref_desc: dict[str, Any], shot_desc: dict[str, Any]) -> dict[str, Any]:
    _cos = lambda a, b: float(np.clip(np.dot(a, b), -1.0, 1.0))
    costume_sim = round(max(0.0, _cos(ref_desc["costume_vec"], shot_desc["costume_vec"])), 4) if (ref_desc["costume_vec"] is not None and shot_desc["costume_vec"] is not None) else 0.0
    body_sim = round(max(0.0, _cos(ref_desc["body_vec"], shot_desc["body_vec"])), 4) if (ref_desc.get("body_vec") is not None and shot_desc.get("body_vec") is not None) else 0.0
    stylized_sim = round(max(0.0, _cos(ref_desc["stylized_vec"], shot_desc["stylized_vec"])), 4) if (ref_desc.get("stylized_vec") is not None and shot_desc.get("stylized_vec") is not None) else 0.0
    face_sim: float | None = None
    if ref_desc["face_vecs"] and shot_desc["face_vecs"] and ref_desc["face_vecs"][0].shape == shot_desc["face_vecs"][0].shape:
        best_cos = max(_cos(rv, sv) for rv in ref_desc["face_vecs"] for sv in shot_desc["face_vecs"])
        face_sim = round(float(np.clip((best_cos + 0.1) / 0.85, 0.0, 1.0)), 4) if ref_desc["engine"] == "opencv_yunet+sface_128d" else round(max(0.0, best_cos), 4)
    verified_biometric = bool(face_sim is not None and ref_desc.get("engine") == "opencv_yunet+sface_128d")
    if face_sim is not None:
        combined, basis = round(0.62 * face_sim + 0.18 * costume_sim + 0.10 * body_sim + 0.10 * stylized_sim, 4), f"face({ref_desc['engine']})+costume_lab+body_silhouette+stylized_roi"
    else:
        combined, basis = round(0.45 * stylized_sim + 0.35 * costume_sim + 0.20 * body_sim, 4), "anime_stylized_roi+costume_lab+body_silhouette(no_photoreal_face)"
    return {"score": combined, "face_identity_score": face_sim, "stylized_anime_score": stylized_sim, "costume_score": costume_sim, "body_proportion_score": body_sim, "basis": basis, "identity_verification_complete": verified_biometric, "identity_status": "VERIFIED_SFACE_128D" if verified_biometric else "INCOMPLETE_IDENTITY_CHECK"}
