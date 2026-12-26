"""Multimodal originality & anti-reskin audit adapter (TF-IDF + entity-masked skeleton + PyAV dHash + librosa BPM)."""
from __future__ import annotations

import re
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

from adapters.studio_config import load_studio_settings

_CORE_MATRIX_AXES = ("world_setting", "character_archetypes", "core_conflict_and_motif", "twist_mechanism")
_EN_KEEP_CAPS = frozenset({
    "A", "An", "The", "In", "On", "At", "To", "For", "From", "With", "By", "Of", "Into", "Over", "Under",
    "After", "Before", "When", "While", "Then", "Once", "Until", "Because", "Although", "If", "As", "And",
    "But", "Or", "So", "Yet", "This", "That", "These", "Those", "There", "Here", "Now", "Just", "Suddenly",
    "Meanwhile", "Inside", "Outside", "During", "Without", "Through", "Across", "Against",
})
_CN_SURNAMES = "林陈苏张王李刘杨黄赵周吴徐孙马朱胡郭何高罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤傅季霍纪"
_CN_TRANSLIT = "艾杰露迈汤约安凯索亚大玛彼莎克伊瑞丹维奥卢查莱莉乔爱诺利米佐布史罗威詹托亨卡贝格哈马内保菲塞西泰迪弗尼拉纳琳娜伦斯尔特森顿曼德萨巴梅塔蒂兰"
_CN_NON_NAME = "在把被将给对向从于与和的了着过是有一二三不没又也都就才却反立正突悄竟还已很更最要能会可去来回进出上下里外前中大"
_CN_TITLES = r"(?:未婚夫|未婚妻|闺蜜|总裁|老板|经理|教授|博士|警官|医生|律师|侦探|少爷|小姐|女士|先生|前夫|前妻|丈夫|妻子|男友|女友|助理|上司)"
_CN_NAME_RE = re.compile(rf"[{_CN_SURNAMES}][^\W\d_a-zA-Z{_CN_NON_NAME}]{{1,2}}")
_CN_TRANSLIT_RE = re.compile(rf"[{_CN_TRANSLIT}]{{2,4}}")
_CN_AFTER_TITLE_RE = re.compile(rf"({_CN_TITLES})([^\W\d_a-zA-Z{_CN_NON_NAME}]{{2,3}})")
_CN_HONORIFIC_RE = re.compile(r"(?:先生|女士|小姐|总裁|少爷|博士|教授|警官|医生|律师)")
_CN_PRONOUN_RE = re.compile(r"(?:他们|她们|它们|我们|你们|自己|对方|彼此|[她他它我你您])")
_EN_PRONOUN_RE = re.compile(r"\b(?:he|she|him|her|his|hers|they|them|their|theirs|mr|mrs|ms|miss|dr|sir|madam)\b", re.I)
_SPEAKER_RE = re.compile(r"(?:^|[\n\r])\s*[^\s:：，。！？,.!?]{1,14}\s*[:：]")
_QUOTED_RE = re.compile(r"[「『“\"《][^」』”\"》]{1,12}[」』”\"》]")
_PUNCT_RE = re.compile(r"[^\w\u4e00-\u9fff]+")


def _viral_policy() -> dict[str, Any]:
    return load_studio_settings().get("viral_adaptation_policy") or {}


def _extract_matrix_entities(matrix: dict[str, Any] | None) -> list[str]:
    if not isinstance(matrix, dict):
        return []
    names = [str(x).strip() for k in ("character_names", "entities") if isinstance(matrix.get(k), list) for x in matrix[k] if str(x or "").strip()]
    ca = matrix.get("character_archetypes")
    blob = " ".join(str(v) for v in ca.values()) if isinstance(ca, dict) else str(ca or "")
    names.extend(m[1:-1].strip() for m in _QUOTED_RE.findall(blob))
    return sorted({n for n in names if 2 <= len(n) <= 16}, key=len, reverse=True)


def _eval_reconstruction_matrix(matrix: dict[str, Any] | None) -> dict[str, Any]:
    if matrix is None:
        return {"checked": False, "valid": None, "covered_axes": [], "missing_or_weak_axes": []}
    if not isinstance(matrix, dict):
        return {"checked": True, "valid": False, "covered_axes": [], "missing_or_weak_axes": list(_CORE_MATRIX_AXES)}
    covered, weak, designs = [], [], []
    for axis in _CORE_MATRIX_AXES:
        val = matrix.get(axis)
        dna = str(val.get("borrowed_dna") or "").strip() if isinstance(val, dict) else ""
        new_d = str(val.get("new_design") or "").strip() if isinstance(val, dict) else str(val or "").strip()
        ok = len(new_d) >= 4 and (not dna or _PUNCT_RE.sub("", new_d.lower()) != _PUNCT_RE.sub("", dna.lower()))
        if ok:
            covered.append(axis)
            designs.append(_PUNCT_RE.sub("", new_d.lower()))
        else:
            weak.append(axis)
    return {"checked": True, "valid": bool(not weak and len(set(designs)) == len(designs)), "covered_axes": covered, "missing_or_weak_axes": weak}


def _mask_to_skeleton(text: str, extra_names: list[str]) -> str:
    s = _SPEAKER_RE.sub(" ", str(text or "").strip())
    for name in extra_names:
        s = s.replace(name, " ")
    for pat, repl in ((_QUOTED_RE, " "), (_CN_AFTER_TITLE_RE, r"\1 "), (_CN_NAME_RE, " "), (_CN_TRANSLIT_RE, " "), (_CN_HONORIFIC_RE, " "), (_CN_PRONOUN_RE, " ")):
        s = pat.sub(repl, s)
    parts = [" " if (m := re.fullmatch(r"([A-Z][a-z]{1,18})([.,!?;:'\"]*)", tok)) and m.group(1) not in _EN_KEEP_CAPS else tok for tok in re.split(r"(\s+)", s)]
    s = _EN_PRONOUN_RE.sub(" ", "".join(parts))
    return re.sub(r"\s+", " ", _PUNCT_RE.sub(" ", s.lower())).strip()


def detect_reskin_similarity(
    source_texts: list[str],
    adapted_texts: list[str],
    reconstruction_matrix: dict[str, Any] | None = None,
    *,
    skeleton_threshold: float | None = None,
) -> dict[str, Any]:
    """Mask proper nouns/names/pronouns/titles and measure structural event skeleton overlap to catch shallow reskinning."""
    thresh = float(skeleton_threshold) if skeleton_threshold is not None else float(_viral_policy().get("anti_reskin_skeleton_threshold") or 0.48)
    m_eval = _eval_reconstruction_matrix(reconstruction_matrix)
    src = [str(t).strip() for t in (source_texts or []) if str(t or "").strip()]
    adp = [str(t).strip() for t in (adapted_texts or []) if str(t or "").strip()]
    if not src or not adp:
        return {"status": "NOT_MEASURED", "skeleton_similarity": None, "reskin_risk": "unknown", "threshold": thresh, "reason": "缺少源文本或改编文本，未执行反换名骨架查重（严禁空数据假通过）", "matrix_audit": m_eval, "engine": "entity-mask+tfidf-skeleton+difflib"}
    extra_names = _extract_matrix_entities(reconstruction_matrix)
    src_s = [_mask_to_skeleton(t, extra_names) or t.lower() for t in src]
    adp_s = [_mask_to_skeleton(t, extra_names) or t.lower() for t in adp]
    src_pool = [*src_s, " ".join(src_s)] if len(src_s) > 1 else src_s
    adp_pool = [*adp_s, " ".join(adp_s)] if len(adp_s) > 1 else adp_s
    try:
        mat = TfidfVectorizer(analyzer="char", ngram_range=(2, 3)).fit_transform(src_pool + adp_pool)
        sims = cosine_similarity(mat[len(src_pool) :], mat[: len(src_pool)])
        tfidf_max = float(np.max(sims)) if sims.size else 0.0
    except ValueError:
        tfidf_max = 0.0
    seq_max = max((SequenceMatcher(None, s.replace(" ", ""), a.replace(" ", "")).ratio() for s in src_pool if len(s.replace(" ", "")) >= 6 for a in adp_pool if len(a.replace(" ", "")) >= 6), default=0.0)
    skel_sim = round(max(tfidf_max, 0.55 * tfidf_max + 0.45 * seq_max), 4)
    high = skel_sim >= thresh or (m_eval["checked"] and not m_eval["valid"] and skel_sim >= thresh * 0.72)
    if high:
        status, risk, reason = "WARN_RESKIN_DETECTED", "high", f"遮蔽人名/专有名词后动作事件骨架相似度 {skel_sim:.4f} >= 阈值 {thresh:.2f}（TF-IDF={tfidf_max:.4f}, 序列={seq_max:.4f}），疑似仅换名/换道具洗稿，必须彻底重构世界观、人物冲突与反转机制"
    elif skel_sim >= thresh * 0.75 or (m_eval["checked"] and not m_eval["valid"]):
        status, risk, reason = "PASS", "medium", "未触及高危换皮红线，但动作骨架存在局部接近或六维重构矩阵不完整，建议继续强化原创差异"
    else:
        status, risk, reason = "PASS", "low", "遮蔽人名与专有名词后的事件动作骨架差异充分，通过反换名洗稿检测"
    return {"status": status, "skeleton_similarity": skel_sim, "tfidf_skeleton_similarity": round(tfidf_max, 4), "sequence_skeleton_ratio": round(seq_max, 4), "reskin_risk": risk, "threshold": thresh, "reason": reason, "matrix_audit": m_eval, "engine": "entity-mask+tfidf-skeleton+difflib"}


def _frame_to_dhash(frame: Any) -> str:
    gray = frame.reformat(width=9, height=8, format="gray").to_ndarray()
    return f"{int(''.join('1' if b else '0' for b in (gray[:, 1:] > gray[:, :-1]).flatten()), 2):016x}"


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
            sampled = []
            for idx, frame in enumerate(c.decode(video=0)):
                if total > max_frames and idx % step != 0:
                    continue
                sampled.append(_frame_to_dhash(frame))
                if len(sampled) >= max_frames * 3:
                    break
            return sampled if len(sampled) <= max_frames else [sampled[int(i)] for i in np.linspace(0, len(sampled) - 1, max_frames, dtype=int)]
    except Exception:
        single = compute_image_dhash(media_path)
        return [single] if single else []


def _dhash_similarity(h1: str, h2: str) -> float:
    try:
        return round(1.0 - (int(h1, 16) ^ int(h2, 16)).bit_count() / 64.0, 4)
    except Exception:
        return 0.0


def check_originality_similarity(source_texts: list[str], adapted_texts: list[str]) -> dict[str, Any]:
    thresh = float(_viral_policy().get("anti_reskin_tfidf_threshold") or 0.35)
    src = [t.strip() for t in source_texts if t and t.strip()]
    adp = [t.strip() for t in adapted_texts if t and t.strip()]
    if not src or not adp:
        return {"max_similarity": None, "status": "NOT_MEASURED", "reason": "缺少源文本或改编文本，未执行文本相似度评测（严禁空数据假通过）", "threshold": thresh, "engine": "scikit-learn-tfidf"}
    mat = TfidfVectorizer(analyzer="char_wb", ngram_range=(2, 4)).fit_transform(src + adp)
    sims = cosine_similarity(mat[len(src) :], mat[: len(src)])
    max_sim = round(float(np.max(sims)), 4) if sims.size else 0.0
    return {"max_similarity": max_sim, "threshold": thresh, "status": "WARN_HIGH_OVERLAP" if max_sim > thresh else "PASS", "engine": "scikit-learn-tfidf"}


_BEAT_ROLE_ALIASES: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("hook", ("golden_3s_hook", "hook", "cold_open", "钩子", "冷开场", "前3秒")),
    ("setup", ("setup", "opening", "铺垫", "建置", "开场")),
    ("escalation", ("escalation", "beat_escalation", "conflict", "升级", "推进", "交锋")),
    ("reversal", ("plot_reversal", "reversal", "turning_point", "twist", "反转", "逆转", "转折")),
    ("climax", ("climax", "payoff", "高潮", "爆发", "兑现")),
    ("cta", ("climax_cta", "cta", "cliffhanger", "悬念", "转化", "追更", "收尾")),
)


def _extract_beat_roles(beats: list[str]) -> set[str]:
    roles: set[str] = set()
    for b in beats:
        low = str(b or "").lower()
        for canon, kws in _BEAT_ROLE_ALIASES:
            if any(k in low for k in kws):
                roles.add(canon)
    return roles


def _compute_plot_structure_similarity(source_beats: list[str] | None, adapted_beats: list[str] | None) -> tuple[float | None, str]:
    src = [str(b).strip() for b in (source_beats or []) if str(b or "").strip()]
    adp = [str(b).strip() for b in (adapted_beats or []) if str(b or "").strip()]
    if not src or not adp:
        return None, "NOT_MEASURED"
    src_pool = [*src, " ".join(src)] if len(src) > 1 else src
    adp_pool = [*adp, " ".join(adp)] if len(adp) > 1 else adp
    try:
        mat = TfidfVectorizer(analyzer="char_wb", ngram_range=(2, 3)).fit_transform(src_pool + adp_pool)
        sims = cosine_similarity(mat[len(src_pool) :], mat[: len(src_pool)])
        char_sim = float(np.max(sims)) if sims.size else 0.0
    except ValueError:
        char_sim = max((SequenceMatcher(None, s.lower(), a.lower()).ratio() for s in src_pool for a in adp_pool), default=0.0)
    sr, ar = _extract_beat_roles(src), _extract_beat_roles(adp)
    role_sim = (len(sr & ar) / max(1, len(sr | ar))) if (sr and ar) else None
    plot_sim = round(char_sim if role_sim is None else (0.75 * char_sim + 0.25 * role_sim), 4)
    return plot_sim, ("WARN_HIGH_OVERLAP" if plot_sim > 0.65 else "PASS")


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
    reconstruction_matrix: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Multimodal originality audit: text TF-IDF + anti-reskin skeleton + plot beats + multi-frame dHash + audio BPM."""
    text_res = check_originality_similarity(source_texts, adapted_texts)
    reskin_res = detect_reskin_similarity(source_texts, adapted_texts, reconstruction_matrix=reconstruction_matrix)
    plot_sim, plot_status = _compute_plot_structure_similarity(source_beats, adapted_beats)
    vis_sim = max(_dhash_similarity(h1, h2) for h1 in source_dhashes for h2 in adapted_dhashes) if (source_dhashes and adapted_dhashes) else None
    vis_status = ("WARN_HIGH_OVERLAP" if vis_sim > 0.85 else "PASS") if vis_sim is not None else "NOT_MEASURED"
    if source_audio and adapted_audio and source_audio.get("estimated_bpm") and adapted_audio.get("estimated_bpm"):
        b1, b2 = float(source_audio["estimated_bpm"]), float(adapted_audio["estimated_bpm"])
        bpm_sim = round(max(0.0, 1.0 - abs(b1 - b2) / max(b1, b2, 1.0)), 4)
        aud_status = "WARN_HIGH_OVERLAP" if bpm_sim > 0.96 else "PASS"
    else:
        bpm_sim, aud_status = None, "NOT_MEASURED"

    dim_statuses = {"text_tfidf": text_res["status"], "plot_structure": plot_status, "visual_dhash": vis_status, "audio_rhythm": aud_status}
    req_dims = tuple(required_dimensions) if required_dimensions is not None else ("text_tfidf", "plot_structure", "visual_dhash", "audio_rhythm")
    measured = [k for k, v in dim_statuses.items() if v != "NOT_MEASURED"]
    if reskin_res["status"] != "NOT_MEASURED":
        measured.append("anti_reskin")
    unmeasured = [k for k, v in dim_statuses.items() if v == "NOT_MEASURED"]
    missing_required = [k for k in req_dims if dim_statuses.get(k) == "NOT_MEASURED"]
    has_warn = any(v == "WARN_HIGH_OVERLAP" for v in dim_statuses.values()) or reskin_res["status"] == "WARN_RESKIN_DETECTED"
    overall_status = "WARN_HIGH_OVERLAP" if has_warn else ("INCOMPLETE_AUDIT" if (not measured or missing_required) else "PASS")
    return {
        "max_similarity": text_res["max_similarity"],
        "threshold": text_res["threshold"],
        "status": overall_status,
        "measured_dimensions": measured,
        "unmeasured_dimensions": unmeasured,
        "missing_required_dimensions": missing_required,
        "engine": "multimodal-tfidf+anti_reskin+beat+multiframe_dhash+librosa",
        "dimensions": {
            "text_tfidf": text_res,
            "anti_reskin": reskin_res,
            "plot_structure": {"similarity": plot_sim, "status": plot_status},
            "visual_dhash": {"max_similarity": vis_sim, "threshold": 0.85, "status": vis_status, "adapted_frames_checked": len(adapted_dhashes or [])},
            "audio_rhythm": {"bpm_similarity": bpm_sim, "threshold": 0.96, "status": aud_status},
        },
    }
