"""Acyclic DAG topology validator, transitive downstream calculator & safe AST condition evaluator."""
from __future__ import annotations

import ast
from collections import deque
from typing import Any


def validate_and_toposort_dag(schema_data: dict[str, Any]) -> tuple[list[dict[str, Any]], dict[str, list[dict[str, Any]]]]:
    """Validate arbitrary user DAG (reject cycles) and return topological node order + incoming edges."""
    raw_nodes = schema_data.get("nodes") or []
    if not isinstance(raw_nodes, list) or not raw_nodes:
        raise ValueError("工作流缺少有效 nodes 定义")
    nodes_by_id: dict[str, dict[str, Any]] = {}
    for idx, n in enumerate(raw_nodes):
        if isinstance(n, str):
            nid = n
            nodes_by_id[nid] = {"id": nid, "kind": nid, "depends_on": [raw_nodes[idx - 1]] if idx > 0 and isinstance(raw_nodes[idx - 1], str) else []}
        elif isinstance(n, dict) and n.get("id"):
            nid = str(n["id"])
            nodes_by_id[nid] = {**n, "id": nid, "kind": str(n.get("kind") or n.get("type") or nid)}
        else:
            raise ValueError(f"第 {idx} 个节点缺少 id")

    incoming: dict[str, list[dict[str, Any]]] = {nid: [] for nid in nodes_by_id}
    outgoing: dict[str, list[str]] = {nid: [] for nid in nodes_by_id}
    for nid, n in nodes_by_id.items():
        for dep in n.get("depends_on") or []:
            dep_id = str(dep)
            if dep_id not in nodes_by_id:
                raise ValueError(f"节点 `{nid}` 引用了不存在的上游依赖 `{dep_id}`")
            incoming[nid].append({"from": dep_id, "to": nid, "when": None})
            outgoing[dep_id].append(nid)
    for ed in schema_data.get("edges") or []:
        if not isinstance(ed, dict):
            continue
        src, dst = str(ed.get("from") or ed.get("source") or ""), str(ed.get("to") or ed.get("target") or "")
        if src not in nodes_by_id or dst not in nodes_by_id:
            raise ValueError(f"边 `{src} -> {dst}` 引用了不存在的节点")
        if not any(e["from"] == src and e.get("when") == ed.get("when") for e in incoming[dst]):
            incoming[dst].append({"from": src, "to": dst, "when": ed.get("when")})
            outgoing[src].append(dst)

    in_deg = {nid: len({e["from"] for e in edges}) for nid, edges in incoming.items()}
    q = deque([nid for nid, deg in in_deg.items() if deg == 0])
    order: list[dict[str, Any]] = []
    while q:
        cur = q.popleft()
        order.append(nodes_by_id[cur])
        for nxt in outgoing[cur]:
            in_deg[nxt] -= 1
            if in_deg[nxt] == 0:
                q.append(nxt)
    if len(order) != len(nodes_by_id):
        raise ValueError("检测到工作流存在环路（cycle detected），拒绝执行非 DAG 拓扑")
    return order, incoming


def compute_downstream_nodes(schema_data: dict[str, Any], changed_ids: list[str]) -> list[str]:
    """Compute exact BFS transitive closure of changed nodes and all their downstream dependents."""
    order, incoming = validate_and_toposort_dag(schema_data)
    adj: dict[str, list[str]] = {n["id"]: [] for n in order}
    for dst, edges in incoming.items():
        for e in edges:
            adj[e["from"]].append(dst)
    affected: set[str] = set()
    q = deque([cid for cid in changed_ids if cid in adj])
    while q:
        cur = q.popleft()
        if cur in affected:
            continue
        affected.add(cur)
        for nxt in adj.get(cur, []):
            if nxt not in affected:
                q.append(nxt)
    return [n["id"] for n in order if n["id"] in affected]


def lookup_path(ctx: dict[str, Any], path: str) -> Any:
    cur: Any = ctx
    for part in path.split("."):
        if isinstance(cur, dict) and part in cur:
            cur = cur[part]
        else:
            return None
    return cur


def safe_eval_condition(expr: str, ctx: dict[str, Any]) -> bool:
    """Safe AST-only boolean expression evaluator for DAG conditional branches (ZERO eval)."""
    if not expr or not expr.strip():
        return True
    tree = ast.parse(expr.strip(), mode="eval")

    def _eval(node: ast.AST) -> Any:
        if isinstance(node, ast.Expression):
            return _eval(node.body)
        if isinstance(node, ast.Constant):
            return node.value
        if isinstance(node, ast.Name):
            return ctx.get(node.id)
        if isinstance(node, ast.Attribute):
            parts = []
            cur: ast.AST = node
            while isinstance(cur, ast.Attribute):
                parts.append(cur.attr)
                cur = cur.value
            if isinstance(cur, ast.Name):
                parts.append(cur.id)
                return lookup_path(ctx, ".".join(reversed(parts)))
            return None
        if isinstance(node, ast.List):
            return [_eval(e) for e in node.elts]
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.Not):
            return not bool(_eval(node.operand))
        if isinstance(node, ast.BoolOp):
            vals = [_eval(v) for v in node.values]
            return all(vals) if isinstance(node.op, ast.And) else any(vals)
        if isinstance(node, ast.Compare):
            left = _eval(node.left)
            for op, comp in zip(node.ops, node.comparators):
                right = _eval(comp)
                ok = (
                    (left == right) if isinstance(op, ast.Eq)
                    else (left != right) if isinstance(op, ast.NotEq)
                    else (left < right) if isinstance(op, ast.Lt)
                    else (left <= right) if isinstance(op, ast.LtE)
                    else (left > right) if isinstance(op, ast.Gt)
                    else (left >= right) if isinstance(op, ast.GtE)
                    else (left in (right or [])) if isinstance(op, ast.In)
                    else (left not in (right or [])) if isinstance(op, ast.NotIn)
                    else False
                )
                if not ok:
                    return False
                left = right
            return True
        raise ValueError(f"不支持的条件表达式语法：{type(node).__name__}")

    return bool(_eval(tree))
