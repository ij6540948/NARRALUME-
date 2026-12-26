"""Pure deterministic Temporal Studio Queue & DAG Workflows + shared Workflow input dataclasses (100% sandbox-safe)."""
from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Any

from temporalio import workflow
from temporalio.common import RetryPolicy
from temporalio.workflow import ParentClosePolicy

_RETRY = RetryPolicy(maximum_attempts=3, initial_interval=timedelta(seconds=2), maximum_interval=timedelta(seconds=30), backoff_coefficient=2.0)


async def _act(name: str, arg: Any, timeout_s: int = 30) -> Any:
    return await workflow.execute_activity(name, arg, start_to_close_timeout=timedelta(seconds=timeout_s), retry_policy=_RETRY)


@dataclass
class EpisodeWorkflowInput:
    series_id: str | None
    project_id: str
    episode_number: int = 1
    strategy: dict[str, Any] = field(default_factory=dict)
    workflow_run_id: str | None = None
    require_verification_gate: bool = False
    gate_approved: bool = False


@dataclass
class SeriesWorkflowInput:
    series_id: str
    project_ids: list[str]
    episode_numbers: dict[str, int] = field(default_factory=dict)
    strategy: dict[str, Any] = field(default_factory=dict)
    budget_cap: dict[str, Any] = field(default_factory=dict)
    queue_item_id: str | None = None
    completed_ids: list[str] = field(default_factory=list)
    failed_ids: list[str] = field(default_factory=list)
    inflight_child_ids: dict[str, str] = field(default_factory=dict)
    pilot_approved: bool = False
    cycle_count: int = 0
    run_nonce: str = ""


@dataclass
class StudioQueueWorkflowInput:
    queue_scope: str = "default"
    processed_ids: list[str] = field(default_factory=list)


@dataclass
class DagWorkflowInput:
    workflow_run_id: str
    workflow_id: str
    project_id: str


@workflow.defn(name="NarralumeStudioQueueWorkflow")
class NarralumeStudioQueueWorkflow:
    def __init__(self) -> None:
        self._cancelled_items: set[str] = set()

    @workflow.signal
    def cancel_queue_item(self, queue_item_id: str) -> None:
        if queue_item_id:
            self._cancelled_items.add(str(queue_item_id))

    @workflow.run
    async def run(self, inp: StudioQueueWorkflowInput) -> dict[str, Any]:
        processed, results = list(inp.processed_ids), []
        while True:
            item = (await _act("narralume_queue_fetch_next", processed, 20)).get("item")
            if not item:
                return {"queue_scope": inp.queue_scope, "processed_count": len(processed), "results": results}
            qid, ttype, tid = str(item["id"]), str(item.get("target_type") or "series"), str(item["target_id"])
            ep_nums = {str(k): int(v) for k, v in (item.get("episode_numbers") or {}).items()}
            processed.append(qid)
            if qid in self._cancelled_items:
                await _act("narralume_queue_project_status", {"queue_item_id": qid, "state": "CANCELLED"}, 20)
                results.append({"queue_item_id": qid, "state": "CANCELLED"})
                continue
            if ttype == "project":
                cwf_id = f"narralume-ep-solo-{tid[:10]}-{qid[:8]}"
                await _act("narralume_queue_project_status", {"queue_item_id": qid, "state": "RUNNING", "temporal_workflow_id": cwf_id}, 20)
                res = await workflow.execute_child_workflow("NarralumeEpisodeWorkflow", EpisodeWorkflowInput(series_id=None, project_id=tid, episode_number=int(ep_nums.get(tid) or 1), strategy=dict(item.get("strategy") or {})), id=cwf_id, parent_close_policy=ParentClosePolicy.ABANDON)
                await _act("narralume_queue_project_status", {"queue_item_id": qid, "state": str(res.get("state") or "SUCCEEDED"), "temporal_workflow_id": cwf_id}, 20)
            elif ttype == "viral_batch":
                v_pay = {"queue_item_id": qid, "target_id": tid, "plan_id": item.get("plan_id"), "production_run_id": item.get("production_run_id"), "authorization_receipt": item.get("authorization_receipt") or "studio_queue_approved"}
                await _act("narralume_queue_project_status", {"queue_item_id": qid, "state": "RUNNING", "temporal_workflow_id": workflow.info().workflow_id}, 20)
                while True:
                    if qid in self._cancelled_items:
                        res = {"state": "CANCELLED", "terminal": True}
                        break
                    res = await _act("narralume_viral_batch_dispatch_or_check", v_pay, 60)
                    if res.get("production_run_id"):
                        v_pay["production_run_id"] = res["production_run_id"]
                    if res.get("terminal"):
                        break
                    try:
                        await workflow.wait_condition(lambda: qid in self._cancelled_items, timeout=timedelta(seconds=15))
                    except asyncio.TimeoutError:
                        pass
                await _act("narralume_queue_project_status", {"queue_item_id": qid, "state": str(res.get("state") or "SUCCEEDED"), "temporal_workflow_id": workflow.info().workflow_id, "last_error": res.get("error")}, 20)
            else:
                res = await workflow.execute_child_workflow("NarralumeSeriesWorkflow", SeriesWorkflowInput(series_id=tid, project_ids=list(item.get("project_ids") or []), episode_numbers=ep_nums, strategy=dict(item.get("strategy") or {}), budget_cap=dict(item.get("budget_cap") or {}), queue_item_id=qid, run_nonce=qid[:6]), id=f"narralume-series-{tid[:10]}-{qid[:8]}", parent_close_policy=ParentClosePolicy.ABANDON)
            results.append({"queue_item_id": qid, **res})
            if workflow.info().is_continue_as_new_suggested():
                workflow.continue_as_new(StudioQueueWorkflowInput(queue_scope=inp.queue_scope, processed_ids=processed))


@workflow.defn(name="NarralumeDagWorkflow")
class NarralumeDagWorkflow:
    def __init__(self) -> None:
        self._wake_seq, self._paused, self._cancelled, self._approved = 0, False, False, set()

    @workflow.signal
    def job_event(self, _payload: dict[str, Any] | None = None) -> None:
        self._wake_seq += 1

    @workflow.signal
    def approve_node(self, node_id: str) -> None:
        self._approved.add(node_id)
        self._wake_seq += 1

    @workflow.signal
    def pause_dag(self) -> None:
        self._paused = True

    @workflow.signal
    def resume_dag(self) -> None:
        self._paused = False
        self._wake_seq += 1

    @workflow.signal
    def cancel_dag(self) -> None:
        self._cancelled = True
        self._wake_seq += 1

    @workflow.run
    async def run(self, inp: DagWorkflowInput) -> dict[str, Any]:
        while not self._cancelled:
            if self._paused:
                await workflow.wait_condition(lambda: not self._paused or self._cancelled)
                if self._cancelled:
                    break
            ev = await _act("narralume_dag_eval_frontier", {"workflow_run_id": inp.workflow_run_id, "workflow_id": inp.workflow_id, "project_id": inp.project_id, "approved_nodes": sorted(self._approved)}, 30)
            if (ready := list(ev.get("ready_node_ids") or [])):
                await asyncio.gather(*(_act("narralume_dag_exec_node", {"workflow_run_id": inp.workflow_run_id, "workflow_id": inp.workflow_id, "project_id": inp.project_id, "node_id": nid}, 1200) for nid in ready))
                continue
            if ev.get("terminal"):
                return {"workflow_run_id": inp.workflow_run_id, "state": ev.get("state", "SUCCEEDED")}
            prev = self._wake_seq
            try:
                await workflow.wait_condition(lambda: self._wake_seq > prev or self._cancelled, timeout=timedelta(seconds=90))
            except asyncio.TimeoutError:
                pass
        return {"workflow_run_id": inp.workflow_run_id, "state": "CANCELLED"}
