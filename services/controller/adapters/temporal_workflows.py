"""Pure deterministic Temporal Parent/Child/DAG Workflows (100% sandbox-safe, zero DB/IO imports)."""
from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Any

from temporalio import workflow
from temporalio.common import RetryPolicy
from temporalio.workflow import ParentClosePolicy

_RETRY = RetryPolicy(maximum_attempts=3, initial_interval=timedelta(seconds=2), maximum_interval=timedelta(seconds=30), backoff_coefficient=2.0)
_TERM = {"SUCCEEDED", "FAILED", "CANCELLED", "PARTIAL_COMPLETED", "DEGRADED_PREVIEW", "NEEDS_REVIEW"}


@dataclass
class EpisodeWorkflowInput:
    series_id: str | None
    project_id: str
    episode_number: int = 1
    strategy: dict[str, Any] = field(default_factory=dict)
    workflow_run_id: str | None = None
    require_verification_gate: bool = False


@dataclass
class SeriesWorkflowInput:
    series_id: str
    project_ids: list[str]
    strategy: dict[str, Any] = field(default_factory=dict)
    budget_cap: dict[str, Any] = field(default_factory=dict)
    queue_item_id: str | None = None
    completed_ids: list[str] = field(default_factory=list)
    failed_ids: list[str] = field(default_factory=list)
    inflight_child_ids: dict[str, str] = field(default_factory=dict)
    pilot_approved: bool = False
    cycle_count: int = 0


@dataclass
class StudioQueueWorkflowInput:
    queue_scope: str = "default"
    processed_ids: list[str] = field(default_factory=list)


@dataclass
class DagWorkflowInput:
    workflow_run_id: str
    workflow_id: str
    project_id: str


@workflow.defn(name="NarralumeEpisodeWorkflow")
class NarralumeEpisodeWorkflow:
    def __init__(self) -> None:
        self._paused = self._cancelled = self._gate_approved = False
        self._terminal_signal: dict[str, Any] | None = None
        self._quota_wait_s, self._phase, self._run_id = 0, "INIT", None

    @workflow.signal
    def pause(self) -> None: self._paused = True
    @workflow.signal
    def resume(self) -> None: self._paused = False
    @workflow.signal
    def cancel_episode(self) -> None: self._cancelled = True
    @workflow.signal
    def approve_gate(self) -> None: self._gate_approved = True
    @workflow.signal
    def episode_terminal(self, payload: dict[str, Any]) -> None: self._terminal_signal = dict(payload or {})
    @workflow.signal
    def quota_cooldown(self, retry_after_s: int) -> None: self._quota_wait_s = max(self._quota_wait_s, int(retry_after_s or 0))
    @workflow.query
    def status(self) -> dict[str, Any]:
        return {"phase": self._phase, "run_id": self._run_id, "paused": self._paused, "cancelled": self._cancelled, "gate_approved": self._gate_approved, "quota_wait_s": self._quota_wait_s}

    @workflow.run
    async def run(self, inp: EpisodeWorkflowInput) -> dict[str, Any]:
        if inp.require_verification_gate and not self._gate_approved:
            self._phase = "WAITING_GATE"
            await workflow.wait_condition(lambda: self._gate_approved or self._cancelled)
            if self._cancelled:
                return {"project_id": inp.project_id, "state": "CANCELLED", "run_id": self._run_id}
        while True:
            if self._paused:
                self._phase = "PAUSED"
                await workflow.wait_condition(lambda: not self._paused or self._cancelled)
            if self._cancelled:
                return {"project_id": inp.project_id, "state": "CANCELLED", "run_id": self._run_id}
            self._phase = "DISPATCHING"
            disp = await workflow.execute_activity("narralume_episode_prepare_dispatch", inp, start_to_close_timeout=timedelta(minutes=15), retry_policy=_RETRY)
            self._run_id = disp.get("run_id") or self._run_id
            if disp.get("state") == "WAITING_AI_QUOTA":
                self._phase = "WAITING_AI_QUOTA"
                await workflow.sleep(timedelta(seconds=max(5, min(3600, int(disp.get("retry_after_seconds") or 60)))))
                continue
            break
        if disp.get("state") in _TERM:
            self._phase = str(disp["state"])
            return await workflow.execute_activity("narralume_episode_finalize", {"series_id": inp.series_id, "project_id": inp.project_id, "run_id": self._run_id, "state": self._phase}, start_to_close_timeout=timedelta(minutes=5), retry_policy=_RETRY)
        self._phase = "RUNNING"
        while not self._cancelled and self._terminal_signal is None:
            if self._quota_wait_s > 0:
                self._phase, ws, self._quota_wait_s = "WAITING_AI_QUOTA", self._quota_wait_s, 0
                await workflow.sleep(timedelta(seconds=ws))
                self._phase = "RUNNING"
            try:
                await workflow.wait_condition(lambda: self._terminal_signal is not None or self._cancelled or self._quota_wait_s > 0, timeout=timedelta(seconds=120))
            except asyncio.TimeoutError:
                if self._run_id and (st := await workflow.execute_activity("narralume_episode_check_status", self._run_id, start_to_close_timeout=timedelta(seconds=30), retry_policy=_RETRY)).get("terminal"):
                    self._terminal_signal = st
                    break
        if self._cancelled and self._run_id:
            await workflow.execute_activity("narralume_episode_cancel_run", self._run_id, start_to_close_timeout=timedelta(seconds=30), retry_policy=_RETRY)
            self._phase = "CANCELLED"
            return {"project_id": inp.project_id, "state": "CANCELLED", "run_id": self._run_id}
        self._phase = str((self._terminal_signal or {}).get("state") or "SUCCEEDED")
        return await workflow.execute_activity("narralume_episode_finalize", {"series_id": inp.series_id, "project_id": inp.project_id, "run_id": self._run_id, "state": self._phase}, start_to_close_timeout=timedelta(minutes=5), retry_policy=_RETRY)


@workflow.defn(name="NarralumeSeriesWorkflow")
class NarralumeSeriesWorkflow:
    def __init__(self) -> None:
        self._paused = self._cancelled = self._pilot_approved = False
        self._completed: list[str] = []
        self._failed: list[str] = []
        self._inflight: dict[str, str] = {}
        self._phase = "RUNNING"

    @workflow.signal
    def pause_series(self) -> None: self._paused = True
    @workflow.signal
    def resume_series(self) -> None: self._paused = False
    @workflow.signal
    def cancel_series(self) -> None: self._cancelled = True
    @workflow.signal
    def approve_pilot(self) -> None: self._pilot_approved = True
    @workflow.query
    def progress(self) -> dict[str, Any]:
        return {"phase": self._phase, "paused": self._paused, "cancelled": self._cancelled, "pilot_approved": self._pilot_approved, "completed": list(self._completed), "failed": list(self._failed), "inflight": dict(self._inflight)}

    @workflow.run
    async def run(self, inp: SeriesWorkflowInput) -> dict[str, Any]:
        self._completed, self._failed, self._inflight, self._pilot_approved = list(inp.completed_ids), list(inp.failed_ids), dict(inp.inflight_child_ids), bool(inp.pilot_approved)
        gate_mode = str((inp.strategy or {}).get("verification_gate") or "none_unattended")
        pilot_n = 1 if gate_mode == "first_episode_pilot" else (3 if gate_mode == "three_episode_pilot" else (int((inp.strategy or {}).get("custom_gate_episode") or 0) if gate_mode == "custom_episode_gate" else 0))

        async def _proj(st_name: str, err: str | None = None) -> None:
            if inp.queue_item_id:
                await workflow.execute_activity("narralume_queue_project_status", {"queue_item_id": inp.queue_item_id, "state": st_name, "temporal_workflow_id": workflow.info().workflow_id, "last_error": err}, start_to_close_timeout=timedelta(seconds=20), retry_policy=_RETRY)

        await _proj("RUNNING")
        pending = [pid for pid in inp.project_ids if pid not in set(self._completed) and pid not in set(self._failed)]
        ep_map = {pid: idx + 1 for idx, pid in enumerate(inp.project_ids)}
        child_tasks: dict[str, asyncio.Task[dict[str, Any]]] = {}
        for pid, cwf_id in list(self._inflight.items()):
            async def _reattach(p_id: str, wid: str) -> dict[str, Any]:
                while not (st := await workflow.execute_activity("narralume_episode_check_status", f"project:{p_id}", start_to_close_timeout=timedelta(seconds=30), retry_policy=_RETRY)).get("terminal"):
                    await workflow.sleep(timedelta(seconds=15))
                return {"project_id": p_id, "state": st.get("state", "SUCCEEDED"), "workflow_id": wid}
            child_tasks[pid] = asyncio.create_task(_reattach(pid, cwf_id))

        cycles = int(inp.cycle_count)
        while pending or child_tasks:
            if self._paused:
                self._phase = "PAUSED"
                await _proj("PAUSED")
                await workflow.wait_condition(lambda: not self._paused or self._cancelled)
                if not self._cancelled:
                    self._phase = "RUNNING"
                    await _proj("RUNNING")
            if self._cancelled:
                for cid in list(self._inflight.values()):
                    try:
                        await workflow.get_external_workflow_handle(cid).signal("cancel_episode")
                    except Exception:
                        pass
                self._phase = "CANCELLED"
                await _proj("CANCELLED")
                return {"series_id": inp.series_id, "state": "CANCELLED", "completed": self._completed, "failed": self._failed}
            if pilot_n > 0 and not self._pilot_approved and len(self._completed) >= pilot_n and not child_tasks:
                self._phase = "WAITING_GATE"
                await _proj("WAITING_GATE")
                await workflow.wait_condition(lambda: self._pilot_approved or self._cancelled)
                if self._cancelled:
                    continue
                self._phase = "RUNNING"
                await _proj("RUNNING")
            if pending:
                admit = await workflow.execute_activity("narralume_series_admit_wave", {"series_id": inp.series_id, "pending_project_ids": pending, "inflight_project_ids": list(child_tasks.keys()), "strategy": inp.strategy, "budget_cap": inp.budget_cap, "pilot_limit": pilot_n if (pilot_n > 0 and not self._pilot_approved) else 0, "completed_count": len(self._completed)}, start_to_close_timeout=timedelta(seconds=30), retry_policy=_RETRY)
                if admit.get("wait_seconds") and not child_tasks:
                    self._phase = str(admit.get("wait_state") or "WAITING_RESOURCES")
                    await _proj(self._phase)
                    await workflow.sleep(timedelta(seconds=max(5, int(admit["wait_seconds"]))))
                    self._phase = "RUNNING"
                    continue
                for pid in admit.get("admitted_project_ids") or []:
                    if pid in child_tasks or pid not in pending:
                        continue
                    pending.remove(pid)
                    cwf_id = f"narralume-ep-{inp.series_id[:10]}-{pid[:12]}"
                    self._inflight[pid] = cwf_id
                    child_tasks[pid] = asyncio.create_task(workflow.execute_child_workflow(NarralumeEpisodeWorkflow.run, EpisodeWorkflowInput(series_id=inp.series_id, project_id=pid, episode_number=ep_map.get(pid, 1), strategy=inp.strategy), id=cwf_id, parent_close_policy=ParentClosePolicy.ABANDON))
            if child_tasks:
                done, _ = await workflow.wait(child_tasks.values(), return_when=asyncio.FIRST_COMPLETED, timeout=30.0)
                for pid, t in list(child_tasks.items()):
                    if t in done:
                        child_tasks.pop(pid, None)
                        self._inflight.pop(pid, None)
                        try:
                            st = str((t.result() or {}).get("state") or "SUCCEEDED")
                            (self._completed if st in {"SUCCEEDED", "NEEDS_REVIEW"} else self._failed).append(pid)
                        except Exception:
                            self._failed.append(pid)
                cycles += 1
                if workflow.info().is_continue_as_new_suggested() and not child_tasks and pending:
                    workflow.continue_as_new(SeriesWorkflowInput(series_id=inp.series_id, project_ids=inp.project_ids, strategy=inp.strategy, budget_cap=inp.budget_cap, queue_item_id=inp.queue_item_id, completed_ids=self._completed, failed_ids=self._failed, inflight_child_ids=self._inflight, pilot_approved=self._pilot_approved, cycle_count=cycles))
        final_state = "PARTIAL_FAILED" if self._failed else "SUCCEEDED"
        self._phase = final_state
        await _proj(final_state, None if not self._failed else f"{len(self._failed)} 集未通过")
        return {"series_id": inp.series_id, "state": final_state, "completed": self._completed, "failed": self._failed}


@workflow.defn(name="NarralumeStudioQueueWorkflow")
class NarralumeStudioQueueWorkflow:
    @workflow.run
    async def run(self, inp: StudioQueueWorkflowInput) -> dict[str, Any]:
        processed, results = list(inp.processed_ids), []
        while True:
            item = (await workflow.execute_activity("narralume_queue_fetch_next", processed, start_to_close_timeout=timedelta(seconds=20), retry_policy=_RETRY)).get("item")
            if not item:
                return {"queue_scope": inp.queue_scope, "processed_count": len(processed), "results": results}
            qid = str(item["id"])
            processed.append(qid)
            res = await workflow.execute_child_workflow(NarralumeSeriesWorkflow.run, SeriesWorkflowInput(series_id=str(item["target_id"]), project_ids=list(item.get("project_ids") or []), strategy=dict(item.get("strategy") or {}), budget_cap=dict(item.get("budget_cap") or {}), queue_item_id=qid), id=f"narralume-series-{str(item['target_id'])[:12]}-{qid[:8]}", parent_close_policy=ParentClosePolicy.ABANDON)
            results.append({"queue_item_id": qid, **res})
            if workflow.info().is_continue_as_new_suggested():
                workflow.continue_as_new(StudioQueueWorkflowInput(queue_scope=inp.queue_scope, processed_ids=processed))


@workflow.defn(name="NarralumeDagWorkflow")
class NarralumeDagWorkflow:
    def __init__(self) -> None:
        self._wake_seq, self._paused, self._cancelled, self._approved = 0, False, False, set()

    @workflow.signal
    def job_event(self, _payload: dict[str, Any] | None = None) -> None: self._wake_seq += 1
    @workflow.signal
    def approve_node(self, node_id: str) -> None:
        self._approved.add(node_id)
        self._wake_seq += 1
    @workflow.signal
    def pause_dag(self) -> None: self._paused = True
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
            ev = await workflow.execute_activity("narralume_dag_eval_frontier", {"workflow_run_id": inp.workflow_run_id, "workflow_id": inp.workflow_id, "project_id": inp.project_id, "approved_nodes": sorted(self._approved)}, start_to_close_timeout=timedelta(seconds=30), retry_policy=_RETRY)
            if (ready := list(ev.get("ready_node_ids") or [])):
                await asyncio.gather(*(workflow.execute_activity("narralume_dag_exec_node", {"workflow_run_id": inp.workflow_run_id, "workflow_id": inp.workflow_id, "project_id": inp.project_id, "node_id": nid}, start_to_close_timeout=timedelta(minutes=20), retry_policy=_RETRY) for nid in ready))
                continue
            if ev.get("terminal"):
                return {"workflow_run_id": inp.workflow_run_id, "state": ev.get("state", "SUCCEEDED")}
            prev = self._wake_seq
            try:
                await workflow.wait_condition(lambda: self._wake_seq > prev or self._cancelled, timeout=timedelta(seconds=90))
            except asyncio.TimeoutError:
                pass
        return {"workflow_run_id": inp.workflow_run_id, "state": "CANCELLED"}


ALL_WORKFLOWS = [NarralumeEpisodeWorkflow, NarralumeSeriesWorkflow, NarralumeStudioQueueWorkflow, NarralumeDagWorkflow]
