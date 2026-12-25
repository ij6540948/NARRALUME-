"""Asset dependency lineage tracking & stale propagation via NetworkX DiGraph (A15-11)."""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import networkx as nx
from fastapi import HTTPException
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from .helpers import emit_event
from .models import AssetDependencyModel, AssetModel, ProjectModel, ShotModel, TakeModel


def stale_info(asset: AssetModel) -> dict[str, Any] | None:
    raw = (asset.source or {}).get("stale")
    return raw if isinstance(raw, dict) and raw.get("stale") else None


def record_edges(
    db: Session,
    upstream_ids: list[str],
    downstream_ids: list[str],
    relation: str = "derived_from",
    project_id: str | None = None,
) -> list[AssetDependencyModel]:
    """Record deduplicated directed lineage edges between existing assets."""
    clean_up = [a for a in dict.fromkeys(upstream_ids or []) if a and db.get(AssetModel, a) is not None]
    clean_down = [a for a in dict.fromkeys(downstream_ids or []) if a and db.get(AssetModel, a) is not None]
    if not clean_up or not clean_down:
        return []
    existing = {
        (row.upstream_asset_id, row.downstream_asset_id, row.relation)
        for row in db.scalars(
            select(AssetDependencyModel).where(
                AssetDependencyModel.upstream_asset_id.in_(clean_up),
                AssetDependencyModel.downstream_asset_id.in_(clean_down),
            )
        )
    }
    created: list[AssetDependencyModel] = []
    for up_id in clean_up:
        for down_id in clean_down:
            if up_id == down_id or (up_id, down_id, relation) in existing:
                continue
            edge = AssetDependencyModel(
                upstream_asset_id=up_id,
                downstream_asset_id=down_id,
                relation=relation,
                project_id=project_id,
            )
            db.add(edge)
            existing.add((up_id, down_id, relation))
            created.append(edge)
    if created:
        db.flush()
    return created


def _dependency_graph(db: Session) -> nx.DiGraph:
    graph = nx.DiGraph()
    for edge in db.scalars(select(AssetDependencyModel)):
        graph.add_edge(edge.upstream_asset_id, edge.downstream_asset_id, relation=edge.relation)
    return graph


def _downstream_relations(db: Session, root_asset_id: str) -> list[tuple[str, str]]:
    graph = _dependency_graph(db)
    if root_asset_id not in graph:
        return []
    reachable = nx.descendants(graph, root_asset_id)
    seen: set[str] = set()
    found: list[tuple[str, str]] = []
    for u, v in nx.bfs_edges(graph, root_asset_id):
        if v in reachable and v not in seen:
            seen.add(v)
            found.append((v, str(graph[u][v].get("relation") or "derived_from")))
    return found


def mark_downstream_stale(
    db: Session,
    old_asset_id: str,
    new_asset_id: str | None,
    reason: str,
    project_id: str | None = None,
) -> list[str]:
    """Cascade stale markers onto reachable downstream assets without deleting or rerunning them."""
    if not old_asset_id:
        return []
    now = datetime.now(UTC).isoformat()
    affected: list[str] = []
    for asset_id, relation in _downstream_relations(db, old_asset_id):
        if new_asset_id and asset_id == new_asset_id:
            continue
        asset = db.get(AssetModel, asset_id)
        if asset is None:
            continue
        marker = {
            "stale": True,
            "upstream_asset_id": old_asset_id,
            "replaced_by_asset_id": new_asset_id,
            "relation": relation,
            "reason": reason,
            "at": now,
        }
        asset.source = {**(asset.source or {}), "stale": marker}
        affected.append(asset.id)
    if affected:
        db.flush()
        emit_event(
            db,
            "assets.stale",
            {
                "upstream_asset_id": old_asset_id,
                "replaced_by_asset_id": new_asset_id,
                "reason": reason,
                "affected_asset_ids": affected,
            },
            project_id=project_id,
        )
    return affected


def acknowledge_stale(db: Session, asset_ids: list[str]) -> list[str]:
    """Clear stale markers for assets explicitly acknowledged by the creator."""
    cleared: list[str] = []
    for asset_id in dict.fromkeys(asset_ids):
        asset = db.get(AssetModel, asset_id)
        if asset is None:
            raise HTTPException(status_code=404, detail={"code": "not_found", "message": f"素材不存在：{asset_id}"})
        if stale_info(asset) is not None:
            asset.source = {k: v for k, v in (asset.source or {}).items() if k != "stale"}
            cleared.append(asset.id)
    if cleared:
        db.flush()
        emit_event(db, "assets.stale_acknowledged", {"asset_ids": cleared})
    return cleared


def _summary(asset: AssetModel | None) -> dict[str, Any] | None:
    if asset is None:
        return None
    return {
        "id": asset.id,
        "project_id": asset.project_id,
        "original_name": asset.original_name,
        "mime": asset.mime,
        "sha256": asset.sha256,
        "stale": stale_info(asset),
        "created_at": asset.created_at.isoformat() if asset.created_at else None,
    }


def get_dependencies(db: Session, asset_id: str) -> dict[str, Any]:
    asset = db.get(AssetModel, asset_id)
    if asset is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "素材不存在"})
    up = db.scalars(select(AssetDependencyModel).where(AssetDependencyModel.downstream_asset_id == asset_id)).all()
    down = db.scalars(select(AssetDependencyModel).where(AssetDependencyModel.upstream_asset_id == asset_id)).all()
    graph = _dependency_graph(db)
    all_down = [aid for aid, _ in _downstream_relations(db, asset_id)]
    all_up = sorted(nx.ancestors(graph, asset_id)) if asset_id in graph else []
    return {
        "asset": _summary(asset),
        "stale": stale_info(asset),
        "upstreams": [{"edge_id": e.id, "relation": e.relation, "project_id": e.project_id, "asset": _summary(db.get(AssetModel, e.upstream_asset_id))} for e in up],
        "downstreams": [{"edge_id": e.id, "relation": e.relation, "project_id": e.project_id, "asset": _summary(db.get(AssetModel, e.downstream_asset_id))} for e in down],
        "all_downstream_ids": all_down,
        "all_upstream_ids": all_up,
    }


def get_affected_assets(db: Session, project_id: str) -> dict[str, Any]:
    project = db.get(ProjectModel, project_id)
    if project is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    related: set[str] = set((project.settings or {}).get("linked_assets") or [])
    if film_id := ((project.settings or {}).get("film") or {}).get("asset_id"):
        related.add(film_id)
    for sheet in ((project.script_data or {}).get("sheets") or {}).values():
        if isinstance(sheet, dict) and sheet.get("asset_id"):
            related.add(sheet["asset_id"])
    shot_ids = list(db.scalars(select(ShotModel.id).where(ShotModel.project_id == project_id)))
    if shot_ids:
        for take in db.scalars(select(TakeModel).where(TakeModel.shot_id.in_(shot_ids))):
            related.update(take.output_asset_ids or [])
    for edge in db.scalars(select(AssetDependencyModel).where(AssetDependencyModel.project_id == project_id)):
        related.add(edge.downstream_asset_id)
    cond = or_(AssetModel.project_id == project_id, AssetModel.id.in_(related)) if related else (AssetModel.project_id == project_id)
    rows = [r for r in db.scalars(select(AssetModel).where(cond).order_by(AssetModel.created_at.desc())) if stale_info(r) is not None]
    return {"project_id": project_id, "items": [_summary(r) for r in rows], "total": len(rows)}
