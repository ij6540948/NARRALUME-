"""S3A Module 3 services: F09 batch CSV/JSON feedback import and golden recipe search & lifecycle."""
from __future__ import annotations

import csv
import io
import json
import math
import uuid
from datetime import UTC, datetime
from statistics import mean
from typing import Any

from fastapi import HTTPException
from sqlalchemy import desc, select
from sqlalchemy.orm import Session

from .helpers import canonical_sha256, emit_event
from .models import (
    AdaptationModel,
    JobModel,
    ProductionPlanModel,
    ProductionRunModel,
    RecipeModel,
    ReferenceModel,
    RevisionModel,
)

_METRIC_INTS = ("views", "likes", "comments", "shares")
_METRIC_FLOATS = ("completion_rate", "watch_time_s", "revenue")


def _parse_rows(fmt: str, content: str) -> list[dict[str, Any]]:
    if fmt == "csv":
        rd = csv.DictReader(io.StringIO(content.strip()))
        if not rd.fieldnames:
            raise HTTPException(status_code=422, detail={"code": "invalid_csv", "message": "CSV 缺少表头"})
        return [dict(r) for r in rd if any(str(v or "").strip() for v in r.values())]
    try:
        parsed = json.loads(content)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"code": "invalid_json", "message": f"JSON 解析失败：{exc}"}) from exc
    if isinstance(parsed, dict) and isinstance(parsed.get("rows") or parsed.get("items"), list):
        parsed = parsed.get("rows") or parsed.get("items")
    if not isinstance(parsed, list) or any(not isinstance(x, dict) for x in parsed):
        raise HTTPException(status_code=422, detail={"code": "invalid_json", "message": "JSON 必须为对象数组"})
    return parsed


def _match_publish_job(pubs: list[JobModel], post_id: str, url: str, run_id: str, variant_id: str) -> JobModel | None:
    if post_id:
        for j in pubs:
            p = j.params or {}
            if post_id in {j.id, str(p.get("platform_post_id") or ""), str(p.get("post_id") or "")}:
                return j
    if url:
        for j in pubs:
            p = j.params or {}
            if url in {str(p.get("url") or ""), str(p.get("post_url") or ""), str(p.get("platform_post_url") or "")}:
                return j
    if run_id or variant_id:
        for j in pubs:
            p = j.params or {}
            attr = p.get("attribution") or {}
            j_run = str(p.get("run_id") or attr.get("run_id") or "")
            j_var = str(p.get("variant_id") or attr.get("variant_id") or "")
            if (not run_id or j_run == run_id) and (not variant_id or j_var == variant_id):
                return j
    return None


def _recipe_for_run(db: Session, run: ProductionRunModel) -> RecipeModel | None:
    if not run.plan_id:
        return None
    plan = db.get(ProductionPlanModel, run.plan_id)
    if plan is None or not plan.workflow_draft_id:
        return None
    adapt = db.scalar(select(AdaptationModel).where(AdaptationModel.workflow_draft_id == plan.workflow_draft_id))
    return db.get(RecipeModel, adapt.recipe_id) if adapt else None


def recompute_recipe_score(db: Session, recipe: RecipeModel) -> dict[str, Any] | None:
    """Aggregate real feedback metrics across all runs of a RecipeModel and write back score & metrics_summary."""
    adapts = list(db.scalars(select(AdaptationModel).where(AdaptationModel.recipe_id == recipe.id)))
    wf_ids = [a.workflow_draft_id for a in adapts if a.workflow_draft_id]
    plan_ids = list(db.scalars(select(ProductionPlanModel.id).where(ProductionPlanModel.workflow_draft_id.in_(wf_ids)))) if wf_ids else []
    runs = list(db.scalars(select(ProductionRunModel).where(ProductionRunModel.plan_id.in_(plan_ids)))) if plan_ids else []
    rows = [r for run in runs for r in (run.feedback_records or []) if isinstance(r, dict) and r.get("permission_scope") != "unavailable" and isinstance(r.get("metrics"), dict) and r["metrics"]]
    if not rows:
        return None
    total_views = 0
    comp_rates: list[float] = []
    eng_rates: list[float] = []
    for rec in rows:
        m = rec["metrics"]
        views = float(m["views"]) if m.get("views") is not None else 0.0
        total_views += int(views)
        if m.get("completion_rate") is not None:
            comp_rates.append(float(m["completion_rate"]))
        if views > 0:
            inter = sum(float(m.get(k) or 0.0) for k in ("likes", "comments", "shares", "saves", "reposts", "favorites"))
            eng_rates.append(inter / views)
    avg_comp = round(mean(comp_rates), 4) if comp_rates else None
    avg_eng = round(mean(eng_rates), 4) if eng_rates else None
    view_term = min(math.log10(max(total_views, 1)) / 6.0, 1.0)
    if avg_comp is not None and avg_eng is not None:
        score = round(min(100.0, min(avg_comp, 1.0) * 60.0 + min(avg_eng / 0.15, 1.0) * 30.0 + view_term * 10.0), 2)
    elif avg_comp is not None:
        score = round(min(100.0, min(avg_comp, 1.0) * 85.0 + view_term * 15.0), 2)
    else:
        score = round(min(100.0, min((avg_eng or 0.0) / 0.15, 1.0) * 65.0 + view_term * 35.0), 2)
    now_iso = datetime.now(UTC).isoformat()
    summary = {"sample_count": len(rows), "total_views": total_views, "avg_completion_rate": avg_comp, "avg_engagement_rate": avg_eng, "updated_at": now_iso}
    recipe.provenance = {**(recipe.provenance or {}), "score": score, "metrics_summary": summary, "updated_at": now_iso}
    emit_event(db, "recipe.score.updated", {"recipe_id": recipe.id, "score": score, "metrics_summary": summary}, project_id=recipe.project_id)
    return {"recipe_id": recipe.id, "score": score, "metrics_summary": summary}


def recompute_recipe_score_for_run(db: Session, run: ProductionRunModel) -> dict[str, Any] | None:
    rec = _recipe_for_run(db, run)
    return recompute_recipe_score(db, rec) if rec is not None else None


def import_feedback_batch(db: Session, req: Any) -> dict[str, Any]:
    pubs = list(db.scalars(select(JobModel).where(JobModel.kind == "publish.video", JobModel.params["mode"].as_string() == "post")))
    imported = matched = unmatched = 0
    touched_runs: set[str] = set()
    errors: list[str] = []
    for idx, raw in enumerate(_parse_rows(req.format, req.content), 1):
        row = {str(k).strip().lower(): v for k, v in raw.items() if k is not None}
        metrics: dict[str, Any] = {}
        err = ""
        for k in (*_METRIC_INTS, *_METRIC_FLOATS):
            if row.get(k) not in (None, ""):
                try:
                    val = int(float(str(row[k]).replace(",", ""))) if k in _METRIC_INTS else float(str(row[k]).replace(",", ""))
                    if val < 0:
                        err = f"第 {idx} 行指标 {k} 不能为负数"
                        break
                    metrics[k] = val
                except ValueError:
                    err = f"第 {idx} 行指标 {k} 数值无效：{row[k]}"
                    break
        if err:
            errors.append(err)
            continue
        pid = str(row.get("post_id") or row.get("platform_post_id") or row.get("publication_id") or "").strip()
        url = str(row.get("url") or "").strip()
        r_run = str(row.get("run_id") or "").strip()
        r_var = str(row.get("variant_id") or "").strip()
        pub = _match_publish_job(pubs, pid, url, r_run, r_var)
        if pub is not None:
            matched += 1
            p = pub.params or {}
            attr = p.get("attribution") or {}
            r_run = r_run or str(p.get("run_id") or attr.get("run_id") or "")
            r_var = r_var or str(p.get("variant_id") or attr.get("variant_id") or "")
        else:
            unmatched += 1
        eff_run = r_run or str(req.default_run_id or "").strip()
        platform = str(row.get("platform") or ((pub.params or {}).get("platform") if pub else "") or req.default_platform or "").strip()
        rec = {
            "feedback_id": str(uuid.uuid4()),
            "source": "f09_batch_import",
            "platform": platform,
            "post_id": pid or None,
            "url": url or None,
            "run_id": eff_run or None,
            "variant_id": r_var or None,
            "publish_job_id": pub.id if pub else None,
            "matched_receipt": pub is not None,
            "observed_at": str(row.get("observed_at") or datetime.now(UTC).isoformat()),
            "metrics": metrics,
        }
        if eff_run and (run := db.get(ProductionRunModel, eff_run)) is not None:
            run.feedback_records = [*(run.feedback_records or []), rec]
            touched_runs.add(run.id)
        elif eff_run:
            touched_runs.add(eff_run)
        emit_event(db, "production.feedback.observation", rec, project_id=pub.project_id if pub else None)
        imported += 1
    updated_recipes: dict[str, dict[str, Any]] = {}
    seen_recipes: set[str] = set()
    for rid in sorted(touched_runs):
        if (run_row := db.get(ProductionRunModel, rid)) is not None and (rec_row := _recipe_for_run(db, run_row)) is not None and rec_row.id not in seen_recipes:
            seen_recipes.add(rec_row.id)
            if upd := recompute_recipe_score(db, rec_row):
                updated_recipes[rec_row.id] = upd
    emit_event(db, "production.feedback.imported", {"format": req.format, "imported": imported, "matched_receipts": matched, "unmatched_rows": unmatched, "updated_recipe_ids": sorted(updated_recipes)})
    return {"imported": imported, "matched_receipts": matched, "unmatched_rows": unmatched, "run_ids": sorted(touched_runs), "updated_recipes": updated_recipes, "errors": errors}


def search_recipes(db: Session, *, q: str = "", status: str = "all", market: str = "", limit: int = 50) -> dict[str, Any]:
    ql, ml, st_f = q.strip().lower(), market.strip().lower(), status.strip().lower()
    items: list[dict[str, Any]] = []
    for rec in db.scalars(select(RecipeModel).order_by(desc(RecipeModel.created_at))):
        prov = dict(rec.provenance or {})
        rec_status = str(prov.get("status") or "draft")
        adapts = list(db.scalars(select(AdaptationModel).where(AdaptationModel.recipe_id == rec.id)))
        rec_market = str(prov.get("market") or next(((a.brief or {}).get("target_market") for a in adapts if (a.brief or {}).get("target_market")), "") or "")
        wf_ids = [a.workflow_draft_id for a in adapts if a.workflow_draft_id]
        plan_ids = list(db.scalars(select(ProductionPlanModel.id).where(ProductionPlanModel.workflow_draft_id.in_(wf_ids)))) if wf_ids else []
        runs_n = len(list(db.scalars(select(ProductionRunModel.id).where(ProductionRunModel.plan_id.in_(plan_ids))))) if plan_ids else 0
        fref = db.get(ReferenceModel, rec.analysis_revision_ids[0]) if rec.analysis_revision_ids else None
        first_trait = (rec.traits[0].get("trait") if rec.traits and isinstance(rec.traits[0], dict) else "") or ""
        title = str(prov.get("title") or ((fref.analysis_data or {}).get("title") if fref else "") or first_trait[:60] or f"配方 {rec.id[:8]}")
        hay = " ".join([title, rec_status, rec_market, str(prov.get("notes") or ""), " ".join(str(t) for t in (prov.get("tags") or [])), " ".join(str(t.get("trait") or "") for t in (rec.traits or []) if isinstance(t, dict))]).lower()
        if (st_f not in {"", "all"} and rec_status.lower() != st_f) or (ml and rec_market.lower() != ml) or (ql and ql not in hay):
            continue
        hist_n = len(list(db.scalars(select(RevisionModel.id).where(RevisionModel.owner_id == rec.id))))
        items.append({
            "recipe_id": rec.id,
            "title": title,
            "status": rec_status,
            "version": int(rec.revision or 1),
            "market": rec_market,
            "source_reference_id": rec.analysis_revision_ids[0] if rec.analysis_revision_ids else None,
            "score": float(prov["score"]) if prov.get("score") is not None else None,
            "metrics_summary": prov.get("metrics_summary"),
            "runs_count": runs_n,
            "updated_at": str(prov.get("updated_at") or rec.created_at.isoformat()),
            "history_count": hist_n,
        })
    return {"items": items[:limit], "total": len(items)}


def transition_recipe_lifecycle(db: Session, recipe_id: str, req: Any) -> dict[str, Any]:
    if (rec := db.get(RecipeModel, recipe_id)) is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "配方不存在"})
    history = list(db.scalars(select(RevisionModel).where(RevisionModel.owner_id == rec.id).order_by(desc(RevisionModel.created_at), desc(RevisionModel.id))))
    now_iso, cur_prov = datetime.now(UTC).isoformat(), dict(rec.provenance or {})
    cur_snap = {"traits": rec.traits, "originality_constraints": rec.originality_constraints, "conflicts": rec.conflicts, "provenance": cur_prov, "status": str(cur_prov.get("status") or "draft")}
    if req.action == "rollback":
        target = (next((h for h in history if int((h.delta or {}).get("revision") or 0) == req.target_version), None) if req.target_version is not None else history[0]) if history else None
        if target is None:
            raise HTTPException(status_code=404, detail={"code": "no_history" if not history else "target_version_not_found", "message": "未找到可回滚的历史版本"})
        db.add(RevisionModel(owner_id=rec.id, command="lifecycle.rollback", delta={"revision": int(rec.revision or 1), "note": req.reason or "rollback"}, snapshot=cur_snap, digest=canonical_sha256(cur_snap)))
        tsnap = dict(target.snapshot or {})
        for k in ("traits", "originality_constraints", "conflicts"):
            if k in tsnap:
                setattr(rec, k, tsnap[k])
        rprov = dict(tsnap.get("provenance") or cur_prov)
        new_status = str(tsnap.get("status") or rprov.get("status") or "draft")
        rec.provenance = {**rprov, "status": new_status, "rolled_back_to_version": (target.delta or {}).get("revision"), "lifecycle_reason": req.reason, "updated_at": now_iso}
    else:
        db.add(RevisionModel(owner_id=rec.id, command=f"lifecycle.{req.action}", delta={"revision": int(rec.revision or 1), "note": req.reason or req.action}, snapshot=cur_snap, digest=canonical_sha256(cur_snap)))
        new_status = "golden" if req.action == "promote_golden" else "deprecated"
        rec.provenance = {**cur_prov, "status": new_status, "lifecycle_reason": req.reason, "updated_at": now_iso}
    rec.revision = int(rec.revision or 1) + 1
    db.flush()
    hist_n = len(list(db.scalars(select(RevisionModel.id).where(RevisionModel.owner_id == rec.id))))
    ev = emit_event(db, f"recipe.lifecycle.{req.action}", {"recipe_id": rec.id, "status": new_status, "version": int(rec.revision), "reason": req.reason}, project_id=rec.project_id)
    return {"recipe_id": rec.id, "status": new_status, "version": int(rec.revision), "history_count": hist_n, "audit_event_id": ev.id}
