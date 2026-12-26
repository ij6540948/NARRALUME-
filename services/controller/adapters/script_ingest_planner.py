"""Lossless multi-episode script ingestion (python-docx/pypdf/screenplain/FDX/EPUB) & strict AI progressive series planner."""
from __future__ import annotations

import importlib.util, io, json, os, posixpath, re, subprocess, tempfile, xml.etree.ElementTree as ET, zipfile
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from typing import Any
from urllib.parse import unquote

import screenplain.parsers.fountain as fountain_parser
from docx import Document
from pypdf import PdfReader
from sqlalchemy import select
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from adapters.cognition_router import invoke_cognition_json
from adapters.playbook_loader import load_stage_playbooks, normalize_dialogues
from adapters.studio_config import load_studio_settings
from narralume_controller.models import CharacterBibleModel, SeriesModel

_ORIG_INVOKER = invoke_cognition_json

_EP_RE = re.compile(r"^(?:#+\s*)?(?:第\s*([0-9零一二两三四五六七八九十百千万]+)\s*[集章回部话]|(?:Episode|Ep\.?|Chapter|Ch\.?)\s*(\d+))\s*[:：\-—\s]*(.*)$", re.IGNORECASE)
_SC_RE = re.compile(r"^(?:#+\s*)?(?:\.[内外]|(?:第\s*[0-9零一二两三四五六七八九十百]+\s*场)|(?:INT\.|EXT\.|INT/EXT\.|INT\./EXT\.|I/E\b|场景|场次|内景|外景)\s*[:：\-—]?\s*)(.*)$", re.IGNORECASE)
_DLG_RE = re.compile(r"^([^\s：:（）()，。！？,.]{1,20}(?:\s+[^\s：:（）()，。！？,.]{1,16})?)(?:\s*[（(]([^）)]{1,24})[）)])?\s*[：:]\s*(.+)$")
_STAGE_ALIASES = {"story_bible": "series_bible", "sample_scripts": "episode_script"}
_FALLBACK_STAGES: dict[str, dict[str, Any]] = {k: {"role": r, "required": [req], "schema": f'{{"{req}":[]}}'} for k, r, req in (("concepts", "creative_ideator", "concepts"), ("series_bible", "story_bible_architect", "worldview"), ("series_outline", "scriptwriter", "episode_outlines"), ("episode_script", "scriptwriter", "episodes"), ("continuity_audit", "consistency_auditor", "issues"), ("format_adapt", "adaptation", "adapted_script"))}


class _HTMLTextExtractor(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.parts, self.skip = [], False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in {"script", "style"}:
            self.skip = True
        elif tag in {"p", "div", "br", "h1", "h2", "h3", "h4", "li", "tr"}:
            self.parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        self.skip = False if tag in {"script", "style"} else self.skip

    def handle_data(self, data: str) -> None:
        self.parts.append(data) if (not self.skip and data) else None


def _fmt_fountain_dlg(dlg: Any) -> str:
    spk = str(dlg.character).strip()
    parens = [str(b).strip().strip("()") for is_p, b in dlg.blocks if is_p and str(b).strip()]
    lines = [str(b).strip() for is_p, b in dlg.blocks if not is_p and str(b).strip()]
    ptag = f"（{' '.join(parens)}）" if parens else ""
    return f"{spk}{ptag}：{' '.join(lines)}" if lines else f"{spk}{ptag}"


def _extract_fountain(raw_text: str) -> str:
    out: list[str] = []
    for p in fountain_parser.parse(io.StringIO(raw_text)).paragraphs:
        if isinstance(p, fountain_parser.Section):
            out.append(f"{'#' * max(1, int(p.level or 1))} {str(p.text).strip()}")
        elif isinstance(p, (fountain_parser.Slug, fountain_parser.Transition)):
            out.append(str(p.line).strip())
        elif isinstance(p, fountain_parser.Action):
            out.extend(str(ln).rstrip() for ln in p.lines if str(ln).strip())
        elif isinstance(p, (fountain_parser.Dialog, fountain_parser.DualDialog)):
            out.extend([_fmt_fountain_dlg(p.left), _fmt_fountain_dlg(p.right)] if isinstance(p, fountain_parser.DualDialog) else [_fmt_fountain_dlg(p)])
    return "\n".join(x for x in out if x).strip()


def _decode_bytes(raw_bytes: bytes) -> str:
    for enc in ("utf-8-sig", "utf-8", "gb18030"):
        try:
            return raw_bytes.decode(enc)
        except UnicodeDecodeError:
            pass
    return raw_bytes.decode("utf-8", errors="replace")


def _extract_fdx(raw_bytes: bytes) -> str:
    lines, spk, paren = [], "", ""
    for para in (el for el in ET.fromstring(raw_bytes).iter() if el.tag.split("}")[-1] == "Paragraph"):
        ptype, txt = (para.attrib.get("Type") or "").strip().lower(), "".join(t.text or "" for t in para.iter() if t.tag.split("}")[-1] == "Text").strip()
        if not txt:
            continue
        if ptype == "character":
            spk, paren = txt, ""
        elif ptype == "parenthetical":
            paren = txt.strip("()")
        elif ptype == "dialogue":
            lines.append(f"{spk}{f'（{paren}）' if paren else ''}：{txt}" if spk else txt)
            paren = ""
        else:
            spk, paren = "", ""
            lines.append(txt)
    return "\n".join(lines).strip()


def _extract_epub(raw_bytes: bytes) -> str:
    chunks: list[str] = []
    with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
        names, ordered = zf.namelist(), []
        name_set = set(names)
        if (opf := next((n for n in names if n.lower().endswith(".opf")), None)):
            try:
                base, oroot = (opf.rsplit("/", 1)[0] if "/" in opf else ""), ET.fromstring(zf.read(opf))
                def _norm_href(href: str) -> str:
                    rel = unquote(href.split("#", 1)[0])
                    cand = posixpath.normpath(f"{base}/{rel}" if base else rel).lstrip("./")
                    return cand if cand in name_set else posixpath.normpath(f"{base}/{href.split('#', 1)[0]}" if base else href.split("#", 1)[0]).lstrip("./")
                mf = {el.attrib["id"]: _norm_href(el.attrib["href"]) for el in oroot.iter() if el.tag.split("}")[-1] == "item" and "id" in el.attrib and "href" in el.attrib}
                ordered = [mf[el.attrib["idref"]] for el in oroot.iter() if el.tag.split("}")[-1] == "itemref" and el.attrib.get("idref") in mf and mf[el.attrib["idref"]] in name_set]
            except Exception:
                ordered = []
        for name in ordered or sorted(n for n in names if n.lower().endswith((".xhtml", ".html", ".htm"))):
            hp = _HTMLTextExtractor()
            hp.feed(_decode_bytes(zf.read(name)))
            if (plain := re.sub(r"\n{3,}", "\n\n", "".join(hp.parts)).strip()):
                chunks.append(plain)
    return "\n\n".join(chunks).strip()


def _extract_docx(raw_bytes: bytes) -> str:
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    doc, blocks = Document(io.BytesIO(raw_bytes)), []
    for child in doc.element.body.iterchildren():
        tag = child.tag.split("}")[-1]
        if tag == "p":
            if (txt := Paragraph(child, doc).text.strip()):
                blocks.append(txt)
        elif tag == "tbl":
            for r in Table(child, doc).rows:
                if (cells := [c.text.strip() for c in r.cells if c.text and c.text.strip()]):
                    blocks.append(" | ".join(cells))
    return "\n\n".join(blocks)


def _try_ocr_scanned_pdf(reader: PdfReader) -> tuple[str, str | None]:
    blobs = [bytes(img.data) for pg in reader.pages for img in (getattr(pg, "images", None) or []) if getattr(img, "data", None)]
    if not blobs:
        return "", None
    if importlib.util.find_spec("rapidocr_onnxruntime"):
        from rapidocr_onnxruntime import RapidOCR

        ocr = RapidOCR()
        lines = [str(it[1]).strip() for b in blobs for it in (ocr(b)[0] or []) if len(it) >= 2 and str(it[1]).strip()]
        return ("\n".join(lines).strip(), "rapidocr_onnxruntime") if lines else ("", None)
    if (ocr_py := os.getenv("NARRALUME_OCR_PYTHON", "").strip()) and Path(ocr_py).is_file():
        lines, code = [], "import sys; from paddleocr import PaddleOCR; r=PaddleOCR(use_angle_cls=True,lang='ch').ocr(sys.argv[1]); print('\\n'.join(l[1][0] for p in (r or []) for l in (p or []) if l and len(l)>1))"
        with tempfile.TemporaryDirectory() as td:
            for idx, b in enumerate(blobs):
                fp = Path(td) / f"p{idx}.png"
                fp.write_bytes(b)
                res = subprocess.run([ocr_py, "-c", code, str(fp)], capture_output=True, text=True, timeout=60, check=False)
                if res.returncode == 0 and res.stdout.strip():
                    lines.append(res.stdout.strip())
        return ("\n\n".join(lines).strip(), "paddleocr_aux") if lines else ("", None)
    return "", None


def extract_document_payload(filename: str, raw_bytes: bytes) -> dict[str, Any]:
    """Extract document text via python-docx/pypdf/screenplain/stdlib XML with explicit scanned-PDF OCR detection."""
    ext = (filename or "").rsplit(".", 1)[-1].lower() if "." in (filename or "") else "txt"
    meta: dict[str, Any] = {"filename": filename, "format": ext, "text": "", "page_count": None, "scanned_pdf_ocr_required": False, "ocr_engine": None, "warnings": []}
    if ext == "docx":
        meta["text"] = _extract_docx(raw_bytes)
    elif ext == "pdf":
        reader = PdfReader(io.BytesIO(raw_bytes))
        meta["page_count"] = len(reader.pages)
        if (joined := "\n\n".join(t for p in reader.pages if (t := (p.extract_text() or "").strip())).strip()):
            meta["text"] = joined
        elif reader.pages:
            ocr_txt, ocr_eng = _try_ocr_scanned_pdf(reader)
            if ocr_txt:
                meta["text"], meta["ocr_engine"] = ocr_txt, ocr_eng
            else:
                meta["scanned_pdf_ocr_required"] = True
                meta["warnings"].append("检测到扫描版 PDF（无文字层），需启用 OCR 提取，严禁伪造文本。")
    elif ext in {"fountain", "fdx", "epub"}:
        meta["text"] = _extract_fountain(_decode_bytes(raw_bytes)) if ext == "fountain" else (_extract_fdx(raw_bytes) if ext == "fdx" else _extract_epub(raw_bytes))
    else:
        meta["text"] = _decode_bytes(raw_bytes)
    return meta


def extract_document_text(filename: str, raw_bytes: bytes) -> str:
    return str(extract_document_payload(filename, raw_bytes)["text"])


def _zh_or_int(tok: str) -> int | None:
    if (s := (tok or "").strip()).isdigit():
        return int(s)
    digs, units, total, num = {"零": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}, {"十": 10, "百": 100, "千": 1000, "万": 10000}, 0, 0
    for ch in s:
        if ch in digs:
            num = digs[ch]
        elif ch in units:
            total, num = total + (num or 1) * units[ch], 0
        else:
            return None
    return (total + num) or None


def _parse_scenes_verbatim(body: str, ep_title: str) -> tuple[list[dict[str, Any]], set[str]]:
    scenes, speakers, cur_title, cur_loc, cur_raw, cur_act, cur_dlgs = [], set(), f"第1场 · {ep_title}", "主场景", [], [], []

    def _flush() -> None:
        if cur_raw:
            idx, raw_block = len(scenes) + 1, "\n".join(cur_raw).strip()
            scenes.append({"scene_id": f"scene-{idx:02d}", "scene_no": idx, "title": cur_title, "location": cur_loc, "summary": "\n".join(cur_act).strip() or raw_block, "action_lines": list(cur_act), "dialogues": list(cur_dlgs), "raw_text": raw_block})

    for raw_ln in body.splitlines():
        if not (ln := raw_ln.strip()):
            cur_raw.append("") if cur_raw else None
            continue
        if _SC_RE.match(ln):
            _flush()
            cur_title, cur_loc, cur_raw, cur_act, cur_dlgs = ln.lstrip("#. ").strip(), ln.lstrip("#. ").strip(), [ln], [], []
            continue
        cur_raw.append(raw_ln)
        if (dm := _DLG_RE.match(ln)) and not ln.startswith(("http", "场景", "场次", "地点", "时间", "人物")):
            spk, paren, txt = dm.group(1).strip(), (dm.group(2) or "").strip(), dm.group(3).strip()
            speakers.add(spk)
            cur_dlgs.append({"speaker": spk, "parenthetical": paren, "line": txt, "emotion": paren, "est_seconds": max(1.8, round(len(txt) / 4.5, 2))})
        else:
            cur_act.append(ln)
    _flush()
    if not scenes:
        clean = body.strip()
        scenes.append({"scene_id": "scene-01", "scene_no": 1, "title": cur_title, "location": cur_loc, "summary": clean or ep_title, "action_lines": [clean] if clean else [], "dialogues": [], "raw_text": clean})
    return scenes, speakers


def parse_multi_episode_document(text: str, *, default_title: str = "系列剧集", target_episodes: int | None = None, preserve_original_verbatim: bool = True) -> dict[str, Any]:
    """Parse 1..50+ episode scripts/novels with ZERO 12-scene/260-char truncation & 100% verbatim preservation."""
    raw = (text or "").strip()
    if raw.startswith("{"):
        try:
            if isinstance((obj := json.loads(raw)), dict) and isinstance(obj.get("episodes"), list) and obj["episodes"]:
                eps_out = [{"episode_number": int(ep.get("episode_number") or i), "title": str(ep.get("title") or f"{default_title} · 第{i}集"), "summary": str(ep.get("summary") or ep.get("logline") or ""), "raw_text": str(ep.get("raw_text") or ""), "scenes": list(ep.get("scenes") or []), "dialogue_count": sum(len(normalize_dialogues(s.get("dialogues") or s.get("dialogue") or [])) for s in (ep.get("scenes") or []))} for i, ep in enumerate(obj["episodes"], 1)]
                cast = sorted({str(d["speaker"]) for e in eps_out for sc in e["scenes"] for d in normalize_dialogues(sc.get("dialogues") or sc.get("dialogue") or []) if d.get("speaker")})
                return {"title": str(obj.get("title") or default_title), "preserve_original_verbatim": preserve_original_verbatim, "episodes": eps_out, "episode_count": len(eps_out), "scene_count": sum(len(e["scenes"]) for e in eps_out), "dialogue_count": sum(e["dialogue_count"] for e in eps_out), "characters": cast, "total_chars": len(raw)}
        except Exception:
            pass
    episodes_raw, preamble_lines, cur_no, cur_title, cur_lines, seen_ep = [], [], 0, "", [], False
    for ln in raw.splitlines():
        if (m := _EP_RE.match(ln.strip())):
            if seen_ep:
                episodes_raw.append((cur_no or (len(episodes_raw) + 1), cur_title or f"{default_title} · 第{len(episodes_raw) + 1}集", cur_lines))
            elif cur_lines:
                preamble_lines.extend(cur_lines)
            seen_ep = True
            cur_no, suffix = _zh_or_int(m.group(1) or m.group(2) or "") or (len(episodes_raw) + 1), (m.group(3) or "").strip()
            cur_title, cur_lines = f"第{cur_no}集" + (f" · {suffix}" if suffix else ""), []
        else:
            cur_lines.append(ln)
    if seen_ep:
        episodes_raw.append((cur_no or (len(episodes_raw) + 1), cur_title or default_title, cur_lines))
    elif cur_lines:
        episodes_raw.append((1, default_title, cur_lines))
    if len(episodes_raw) == 1 and target_episodes and int(target_episodes) > 1 and raw and len(paras := [p for p in re.split(r"\n\s*\n", raw) if p.strip()]) >= (n_eps := int(target_episodes)):
        base, extra, episodes_raw, pos = *divmod(len(paras), n_eps), [], 0
        for i in range(n_eps):
            sz = base + (1 if i < extra else 0)
            episodes_raw.append((i + 1, f"{default_title} · 第{i + 1}集", ["\n\n".join(paras[pos : pos + sz])]))
            pos += sz
    episodes_out, all_chars = [], set()
    for idx, (ep_no, ep_title, ep_lines) in enumerate(episodes_raw, 1):
        body = "\n".join(ep_lines).strip()
        scenes, spks = _parse_scenes_verbatim(body, ep_title)
        all_chars.update(spks)
        episodes_out.append({"episode_number": ep_no or idx, "title": ep_title, "raw_text": body, "summary": scenes[0]["summary"] if scenes else body, "scenes": scenes, "characters": sorted(spks), "dialogue_count": sum(len(s.get("dialogues") or []) for s in scenes)})
    return {"title": default_title, "preamble": "\n".join(preamble_lines).strip(), "preserve_original_verbatim": preserve_original_verbatim, "episodes": episodes_out, "episode_count": len(episodes_out), "scene_count": sum(len(e["scenes"]) for e in episodes_out), "dialogue_count": sum(e["dialogue_count"] for e in episodes_out), "characters": sorted(all_chars), "total_chars": len(raw)}


def _is_locked(locks: dict[str, Any], key: str) -> bool:
    return bool(locks.get(key) or (key == "series_bible" and locks.get("story_bible")) or key in {str(x) for x in (*(locks.get("locked_stages") or []), *(locks.get("sections") or []))})


def _save_bible(series: SeriesModel, bible: dict[str, Any]) -> None:
    series.story_bible = bible
    try:
        flag_modified(series, "story_bible")
    except Exception:
        pass


def run_progressive_series_stage(db: Session, series: SeriesModel, stage: str, *, market: str = "CN", source_text: str = "", target_episodes: int = 10, user_feedback: str = "") -> dict[str, Any]:
    """Run one stage-targeted progressive series planning step; strictly returns WAITING_AI_BRAIN if no live AI brain."""
    norm = _STAGE_ALIASES.get((stage or "").strip().lower(), (stage or "").strip().lower())
    if not (contract := dict(load_studio_settings().get("progressive_stage_specs") or {}).get(norm) or _FALLBACK_STAGES.get(norm)):
        raise ValueError(f"不支持的渐进式创作阶段：{stage}")
    bible, locks = dict(series.story_bible or {}), dict((series.story_bible or {}).get("locks") or {})
    if _is_locked(locks, norm):
        return {"status": "LOCKED", "locked": True, "handoff_required": False, "series_id": series.id, "stage": norm, "message": f"阶段 `{norm}` 已锁定，禁止覆盖。", "data": ((bible.get("progressive_stages") or {}).get(norm) or {}).get("data")}
    playbooks = load_stage_playbooks(norm, market=market, genre=series.genre or "short_drama")
    playbooks_used = [p["name"] for p in playbooks]
    prefix_tpl = str(contract.get("system_prompt_prefix") or "你是 NARRALUME 专业影视编剧总策划（阶段：{stage}，市场：{market}）。严格遵循以下行业编剧规范与诊断清单，仅输出合法 JSON：")
    sys_p = prefix_tpl.format(stage=norm, market=market) + "\n\n" + "\n\n".join(f"### [{p['name']}]\n{p['excerpt']}" for p in playbooks)
    usr_p = f"剧名：{series.title}｜题材：{series.genre or 'short_drama'}｜目标集数：{int(target_episodes or 10)}\n一句话设定：{series.logline or ''}\n已有剧集圣经：{json.dumps({k: bible.get(k) for k in ('worldview', 'core_theme', 'series_engine', 'style_bible', 'story_arc', 'foreshadowing_hooks') if bible.get(k)}, ensure_ascii=False)}\n" + (f"原始素材：\n{source_text}\n" if source_text else "") + (f"创作者修改意见：{user_feedback}\n" if user_feedback else "") + f"严格按此 JSON Schema 输出：{contract['schema']}"
    handoff_prompt, active_provider = f"{sys_p}\n\n---\n\n{usr_p}", None
    stage_role = "story_bible_architect" if norm == "series_bible" and contract.get("role") in (None, "", "scriptwriter") else str(contract.get("role") or "scriptwriter")
    if db is not None:
        try:
            from narralume_controller.helpers import resolve_active_cognition_provider
            active_provider = resolve_active_cognition_provider(db, role=stage_role)
        except Exception:
            pass
    if invoke_cognition_json is not _ORIG_INVOKER:
        ai_res = invoke_cognition_json(sys_p, usr_p, active_provider=active_provider, task_role=stage_role, raise_on_scoped_rate_limit=True)
    else:
        from adapters.agent_registry import run_specialist_agent
        ai_res = run_specialist_agent(stage_role, usr_p, db=db, active_provider=active_provider, market=market, genre=series.genre or "short_drama", extra_rules=sys_p, required_keys=list(contract.get("required") or []), raise_on_scoped_rate_limit=True)
    data = ai_res.get("data") if (ai_res.get("ok") and isinstance(ai_res.get("data"), dict)) else None
    missing = [k for k in (contract.get("required") or []) if not data or data.get(k) is None]
    if not data or missing:
        bible.setdefault("progressive_stages", {})[norm] = {**(bible.get("progressive_stages", {}).get(norm) or {}), "status": "WAITING_AI_BRAIN", "agent_role": stage_role, "playbooks_used": playbooks_used, "updated_at": datetime.now(timezone.utc).isoformat()}
        _save_bible(series, bible)
        return {"status": "WAITING_AI_BRAIN", "handoff_required": True, "series_id": series.id, "stage": norm, "agent_role": stage_role, "playbooks_used": playbooks_used, "handoff_prompt": handoff_prompt, "route_source": ai_res.get("route_source"), "errors": [*list(ai_res.get("errors") or []), *([f"missing keys: {missing}"] if data and missing else [])]}
    bible["total_episodes"], bible["market"] = int(target_episodes or bible.get("total_episodes") or 10), market
    bible.setdefault("progressive_stages", {})[norm] = {"status": "COMPLETED_BY_AI", "agent_role": stage_role, "route_source": ai_res.get("route_source"), "playbooks_used": playbooks_used, "context_handoff_occurred": bool(ai_res.get("context_handoff_occurred")), "updated_at": datetime.now(timezone.utc).isoformat(), "data": data}
    if norm == "series_bible":
        for fld in ("worldview", "core_theme", "series_engine", "style_bible", "foreshadowing_hooks"):
            if not _is_locked(locks, fld) and data.get(fld):
                bible[fld] = data[fld]
        if db is not None and not _is_locked(locks, "characters"):
            existing = {c.name.strip().lower() for c in db.scalars(select(CharacterBibleModel).where(CharacterBibleModel.series_id == series.id)).all()}
            for ch in data.get("characters") or []:
                if (cname := str(ch.get("name") or "").strip()) and cname.lower() not in existing:
                    db.add(CharacterBibleModel(series_id=series.id, project_id=None, name=cname, role=str(ch.get("role") or "主角"), appearance=str(ch.get("appearance") or ""), costume=str(ch.get("costume") or ""), voice_profile={"note": str(ch.get("voice") or "")}))
                    existing.add(cname.lower())
    elif norm == "series_outline" and not _is_locked(locks, "episode_outlines"):
        bible["episode_outlines"], bible["story_arc"] = list(data.get("episode_outlines") or []), str(data.get("story_arc") or "")
    elif norm == "continuity_audit" and not _is_locked(locks, "continuity_audit"):
        bible["continuity_audit_report"] = data
    _save_bible(series, bible)
    return {"status": "COMPLETED_BY_AI", "handoff_required": False, "series_id": series.id, "stage": norm, "agent_role": stage_role, "playbooks_used": playbooks_used, "route_source": ai_res.get("route_source"), "account_id": ai_res.get("account_id"), "context_handoff_occurred": bool(ai_res.get("context_handoff_occurred")), "data": data}
