"""Cross-project semantic & multimodal vector index adapter.

Integrates locked high-star libraries:
- Uses `faiss` + `sentence-transformers` / `open_clip` when optional `[vector]` extra is installed;
- Provides an always-available persistent `scikit-learn` TF-IDF cosine vector index out of the box
  so cross-project asset, shot, and trend search works immediately without waiting for CLIP weights.
"""
from __future__ import annotations

import importlib.util
import json
import threading
from pathlib import Path
from typing import Any

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

_ST_MODEL_CACHE: dict[str, Any] = {}
_ST_MODEL_LOCK = threading.Lock()


def _get_sentence_transformer(model_name: str = "all-MiniLM-L6-v2") -> Any:
    cached = _ST_MODEL_CACHE.get(model_name)
    if cached is not None:
        return cached
    with _ST_MODEL_LOCK:
        cached = _ST_MODEL_CACHE.get(model_name)
        if cached is None:
            from sentence_transformers import SentenceTransformer  # type: ignore

            cached = SentenceTransformer(model_name)
            _ST_MODEL_CACHE[model_name] = cached
        return cached


def vector_backend_status() -> dict[str, Any]:
    out: dict[str, Any] = {"sklearn_cosine_ready": True}
    for mod in ("faiss", "sentence_transformers", "open_clip", "pgvector"):
        out[f"{mod}_ready"] = importlib.util.find_spec(mod) is not None
    return out


class SemanticVectorIndex:
    def __init__(self, store_path: Path) -> None:
        self.store_path = store_path
        self.store_path.parent.mkdir(parents=True, exist_ok=True)
        self.records: list[dict[str, Any]] = []
        if self.store_path.is_file():
            try:
                self.records = json.loads(self.store_path.read_text(encoding="utf-8"))
            except Exception:
                self.records = []

    def save(self) -> None:
        self.store_path.write_text(json.dumps(self.records, ensure_ascii=False, indent=2), encoding="utf-8")

    def upsert(
        self,
        item_id: str,
        kind: str,
        text: str,
        metadata: dict[str, Any] | None = None,
        *,
        defer_save: bool = False,
    ) -> dict[str, Any]:
        rec = {"id": item_id, "kind": kind, "text": text.strip(), "metadata": metadata or {}}
        self.records = [r for r in self.records if r.get("id") != item_id]
        self.records.append(rec)
        if not defer_save:
            self.save()
        return rec

    def delete(self, item_id: str, *, defer_save: bool = False) -> bool:
        target = str(item_id or "").strip()
        if not target:
            return False
        alt_asset_key = target if target.startswith("asset:") else f"asset:{target}"
        raw_asset_id = target[6:] if target.startswith("asset:") else target
        before = len(self.records)
        self.records = [
            r for r in self.records
            if r.get("id") not in {target, alt_asset_key}
            and str((r.get("metadata") or {}).get("asset_id") or "") != raw_asset_id
        ]
        removed = len(self.records) != before
        if removed and not defer_save:
            self.save()
        return removed

    def search(
        self,
        query: str,
        top_k: int = 10,
        kind: str | None = None,
        project_id: str | None = None,
    ) -> list[dict[str, Any]]:
        pool = [
            r for r in self.records
            if (not kind or r.get("kind") == kind)
            and (not project_id or str((r.get("metadata") or {}).get("project_id") or "") == project_id)
            and r.get("text")
        ]
        if not pool or not query.strip():
            return []
        corpus = [r["text"] for r in pool]
        # Prefer sentence-transformers + faiss if installed
        try:
            import faiss  # type: ignore

            model = _get_sentence_transformer("all-MiniLM-L6-v2")
            embs = np.asarray(model.encode(corpus, normalize_embeddings=True), dtype="float32")
            q_emb = np.asarray(model.encode([query], normalize_embeddings=True), dtype="float32")
            idx = faiss.IndexFlatIP(embs.shape[1])
            idx.add(embs)
            scores, inds = idx.search(q_emb, min(top_k, len(pool)))
            return [
                {**pool[int(i)], "score": round(float(s), 4), "engine": "faiss+sentence-transformers"}
                for s, i in zip(scores[0], inds[0])
                if i >= 0
            ]
        except Exception:
            pass

        vec = TfidfVectorizer(analyzer="char_wb", ngram_range=(2, 4))
        mat = vec.fit_transform([*corpus, query])
        sims = cosine_similarity(mat[-1], mat[:-1]).ravel()
        order = np.argsort(-sims)[:top_k]
        return [
            {**pool[int(i)], "score": round(float(sims[int(i)]), 4), "engine": "scikit-learn-tfidf-cosine"}
            for i in order
            if sims[int(i)] > 0.0
        ]
