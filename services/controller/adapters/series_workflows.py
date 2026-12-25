"""Native Temporal SeriesProductionWorkflow, FlowBatchWorkflow & FlowScheduledRunWorkflow (Stage S1 Module 3)."""
from __future__ import annotations

import asyncio
from datetime import timedelta
from typing import Any

from temporalio import workflow
from temporalio.common import RetryPolicy, WorkflowIDReusePolicy
from temporalio.exceptions import ActivityError, ChildWorkflowError, WorkflowAlreadyStartedError, is_cancelled_exception

from .production_workflows import JobWorkflow, ProductionWorkflow

_ACT_OPTS = {"start_to_close_timeout": timedelta(minutes=2), "retry_policy": RetryPolicy(maximum_attempts=3)}


def deterministic_episode_workflow_id(series_id: str, episode_number: int, generation: int = 1) -> str:
    return f"series-{series_id}-ep-{int(episode_number):04d}-g{int(generation)}"


@workflow.defn(name="NarralumeSeriesProduction")
class SeriesProductionWorkflow:
    """Multi-episode series orchestrator: deterministic child IDs, REQUEST_CANCEL, dynamic backpressure & continue_as_new drain."""

    def __init__(self) -> None:
        self.paused = False
        self.cancelled = False
        self.policy: dict[str, Any] = {}
        self.approved_gates: set[str] = set()
        self.completed_ids: list[str] = []
        self.failed_ids: list[str] = []
        self.skipped_ids: list[str] = []
        self.active_episode_ids: list[str] = []
        self.waiting_reason: str | None = None
        self.generation: int = 1

    @workflow.signal
    def pause(self) -> None:
        self.paused = True
        self.waiting_reason = "PAUSED_BY_OPERATOR"

    @workflow.signal
    def resume(self) -> None:
        self.paused = False
        if self.waiting_reason == "PAUSED_BY_OPERATOR":
            self.waiting_reason = None

    @workflow.signal
    def cancel_series(self) -> None:
        self.cancelled = True
        self.waiting_reason = "CANCELING_SERIES"

    @workflow.signal
    def update_policy(self, patch: dict[str, Any]) -> None:
        if isinstance(patch, dict):
            self.policy = {**self.policy, **patch}

    @workflow.signal
    def approve_gate(self, gate_id: str) -> None:
        if gate_id:
            self.approved_gates.add(gate_id)
            if self.waiting_reason == f"WAITING_GATE:{gate_id}":
                self.waiting_reason = None

    @workflow.query
    def status(self) -> dict[str, Any]:
        return {
            "paused": self.paused, "cancelled": self.cancelled, "generation": self.generation,
            "completed_ids": list(self.completed_ids), "failed_ids": list(self.failed_ids),
            "skipped_ids": list(self.skipped_ids), "active_episode_ids": list(self.active_episode_ids),
            "waiting_reason": self.waiting_reason, "approved_gates": sorted(self.approved_gates),
            "policy": dict(self.policy),
        }

    def _should_continue_as_new(self) -> bool:
        info = workflow.info()
        if info.is_continue_as_new_suggested():
            return True
        max_events = int(self.policy.get("max_history_events") or 0)
        return max_events > 0 and info.get_current_history_length() >= max_events

    async def _collect_task(self, pid: str, task: asyncio.Task[Any]) -> None:
        try:
            res = await task
            if res == "CANCELED":
                if pid not in self.skipped_ids:
                    self.skipped_ids.append(pid)
            elif pid not in self.completed_ids:
                self.completed_ids.append(pid)
        except (ChildWorkflowError, asyncio.CancelledError) as exc:
            if is_cancelled_exception(exc) or self.cancelled:
                if pid not in self.skipped_ids and pid not in self.completed_ids:
                    self.skipped_ids.append(pid)
            elif pid not in self.failed_ids:
                self.failed_ids.append(pid)

    @workflow.run
    async def run(self, state: dict[str, Any]) -> dict[str, Any]:
        series_id = str(state["series_id"])
        batch_id = str(state.get("batch_id") or workflow.info().workflow_id)
        episode_ids = [str(x) for x in (state.get("episode_project_ids") or [])]
        self.generation = int(state.get("generation") or 1)
        self.completed_ids = list(state.get("completed_ids") or [])
        self.failed_ids = list(state.get("failed_ids") or [])
        self.skipped_ids = list(state.get("skipped_ids") or [])
        self.paused = bool(state.get("paused", False))
        self.approved_gates = set(state.get("approved_gates") or [])
        self.policy = dict(state.get("policy") or {})
        queue_series_ids = [str(x) for x in (state.get("queue_series_ids") or []) if str(x)]
        can_count = int(state.get("continue_as_new_count") or 0)
        poll_s = max(0.05, float(self.policy.get("backpressure_poll_seconds") or 2.0))

        done_set = set(self.completed_ids) | set(self.failed_ids) | set(self.skipped_ids)
        remaining = [pid for pid in episode_ids if pid not in done_set]
        active: dict[str, Any] = {}
        last_synced: tuple[str, str | None] = ("", None)

        async def _sync_state(st: str, reason: str | None = None) -> None:
            nonlocal last_synced
            if (st, reason) == last_synced:
                return
            last_synced = (st, reason)
            try:
                await workflow.execute_activity("update_series_waiting_state", args=[series_id, st, reason], start_to_close_timeout=timedelta(seconds=30), retry_policy=RetryPolicy(maximum_attempts=1))
            except ActivityError as exc:
                if "not registered" not in str(getattr(exc, "cause", None) or exc).lower():
                    raise

        async def _reap_done() -> None:
            for pid in [p for p, h in active.items() if h.done()]:
                handle = active.pop(pid)
                await self._collect_task(pid, handle)
            self.active_episode_ids = list(active)

        async def _drain_active(*, cancel_children: bool = False) -> None:
            if cancel_children:
                for handle in active.values():
                    handle.cancel()
            for pid, handle in list(active.items()):
                await self._collect_task(pid, handle)
                active.pop(pid, None)
            self.active_episode_ids = []

        while remaining or active:
            await _reap_done()
            if self.cancelled:
                await _drain_active(cancel_children=True)
                self.skipped_ids.extend(p for p in remaining if p not in self.skipped_ids and p not in self.completed_ids)
                remaining.clear()
                break

            if remaining and self._should_continue_as_new():
                self.waiting_reason = "DRAINING_FOR_CONTINUE_AS_NEW"
                await _drain_active(cancel_children=False)
                await workflow.wait_condition(workflow.all_handlers_finished)
                next_state = {
                    "series_id": series_id, "batch_id": batch_id, "episode_project_ids": episode_ids,
                    "generation": self.generation, "completed_ids": list(self.completed_ids),
                    "failed_ids": list(self.failed_ids), "skipped_ids": list(self.skipped_ids),
                    "paused": self.paused, "approved_gates": sorted(self.approved_gates),
                    "policy": dict(self.policy), "queue_series_ids": list(queue_series_ids),
                    "continue_as_new_count": can_count + 1,
                }
                workflow.continue_as_new(next_state)

            if self.paused:
                self.waiting_reason = "PAUSED_BY_OPERATOR"
                await _sync_state("PAUSED", "PAUSED_BY_OPERATOR")
                if active:
                    done_tasks, _ = await workflow.wait(list(active.values()), timeout=poll_s, return_when=asyncio.FIRST_COMPLETED)
                    if done_tasks:
                        await _reap_done()
                else:
                    await workflow.wait_condition(lambda: not self.paused or self.cancelled)
                continue

            pilot_after = int(self.policy.get("pilot_gate_after") or 0)
            if pilot_after > 0 and "pilot" not in self.approved_gates and remaining and (len(self.completed_ids) + len(active)) >= pilot_after:
                if active:
                    await _drain_active(cancel_children=False)
                if len(self.completed_ids) >= pilot_after and "pilot" not in self.approved_gates and not self.cancelled:
                    self.waiting_reason = "WAITING_GATE:pilot"
                    await _sync_state("WAITING_GATE:pilot", "WAITING_GATE:pilot")
                    await workflow.wait_condition(lambda: "pilot" in self.approved_gates or self.cancelled)
                    if not self.cancelled:
                        await _sync_state("RUNNING", None)
                continue

            if remaining:
                readiness = await workflow.execute_activity("check_supply_readiness", args=[series_id, self.policy, len(active)], **_ACT_OPTS)
                if readiness.get("ready"):
                    self.waiting_reason = None
                    await _sync_state("RUNNING", None)
                    ep_pid = remaining.pop(0)
                    prep = await workflow.execute_activity("prepare_episode_run", args=[series_id, ep_pid, self.policy, self.generation], **_ACT_OPTS)
                    if prep.get("skip"):
                        target = self.completed_ids if prep.get("already_completed") else self.skipped_ids
                        if ep_pid not in target:
                            target.append(ep_pid)
                        continue
                    child_id = str(prep.get("workflow_id") or deterministic_episode_workflow_id(series_id, int(prep["episode_number"]), self.generation))
                    try:
                        handle = await workflow.start_child_workflow(
                            ProductionWorkflow.run,
                            args=[prep["run_id"], prep["steps"]],
                            id=child_id,
                            id_reuse_policy=WorkflowIDReusePolicy.REJECT_DUPLICATE,
                            parent_close_policy=workflow.ParentClosePolicy.REQUEST_CANCEL,
                        )
                        active[ep_pid] = handle
                        self.active_episode_ids = list(active)
                    except WorkflowAlreadyStartedError:
                        if ep_pid not in self.skipped_ids and ep_pid not in self.completed_ids:
                            self.skipped_ids.append(ep_pid)
                    continue
                reason = str(readiness.get("reason") or "WAITING_SUPPLY_BACKPRESSURE")
                self.waiting_reason = reason
                await _sync_state(reason, reason)

            if active:
                await workflow.wait(list(active.values()), timeout=poll_s, return_when=asyncio.FIRST_COMPLETED)
                await _reap_done()
            elif remaining:
                await workflow.sleep(poll_s)

        final_state = "CANCELED" if self.cancelled else ("FAILED" if self.failed_ids and not self.completed_ids else ("PARTIAL" if self.failed_ids else "SUCCEEDED"))
        summary = {
            "series_id": series_id, "batch_id": batch_id, "generation": self.generation, "state": final_state,
            "completed_ids": list(self.completed_ids), "failed_ids": list(self.failed_ids),
            "skipped_ids": list(self.skipped_ids), "continue_as_new_count": can_count,
        }
        await workflow.execute_activity("record_series_run_end", args=[series_id, summary], **_ACT_OPTS)
        if final_state == "SUCCEEDED" and not self.cancelled and queue_series_ids:
            chained = await workflow.execute_activity("trigger_next_queued_series", args=[series_id, queue_series_ids, self.policy], **_ACT_OPTS)
            summary["next_series"] = chained
        return summary


@workflow.defn(name="NarralumeFlowBatch")
class FlowBatchWorkflow:
    """Bounded-concurrency Temporal executor for FlowBatchModel items (A20-11)."""

    @workflow.run
    async def run(self, batch_id: str, item_ids: list[str], max_concurrency: int = 4) -> dict[str, Any]:
        sem = asyncio.Semaphore(max(1, int(max_concurrency or 1)))

        async def _one(item_id: str) -> dict[str, Any]:
            async with sem:
                prep = await workflow.execute_activity("prepare_flow_batch_item", args=[batch_id, item_id], **_ACT_OPTS)
                if not prep.get("ok"):
                    return await workflow.execute_activity("finalize_flow_batch_item", args=[batch_id, item_id, False, {"error": str(prep.get("error") or "prepare_failed")}], **_ACT_OPTS)
                ok, detail = False, {}
                try:
                    if prep["mode"] == "job":
                        res = await workflow.execute_child_workflow(JobWorkflow.run, args=[prep["job_spec"]], id=prep["job_id"])
                        ok, detail = True, {"job_id": prep["job_id"], "result": res}
                    elif prep["mode"] == "production":
                        res = await workflow.execute_child_workflow(ProductionWorkflow.run, args=[prep["run_id"], prep["steps"]], id=prep["workflow_id"])
                        ok = res == "SUCCEEDED"
                        detail = {"run_id": prep["run_id"], "workflow_id": prep["workflow_id"], "state": res, **({} if ok else {"error": f"workflow ended with {res}"})}
                    else:
                        ok, detail = True, dict(prep.get("output") or {})
                except (ChildWorkflowError, ActivityError, asyncio.CancelledError) as exc:
                    ok, detail = False, {"job_id": prep.get("job_id"), "run_id": prep.get("run_id"), "error": str(getattr(exc, "cause", None) or exc)[:400]}
                return await workflow.execute_activity("finalize_flow_batch_item", args=[batch_id, item_id, ok, detail], **_ACT_OPTS)

        results = await asyncio.gather(*[_one(iid) for iid in item_ids], return_exceptions=True)
        ok_n = sum(1 for r in results if isinstance(r, dict) and r.get("state") == "succeeded")
        return {"batch_id": batch_id, "total": len(item_ids), "succeeded": ok_n, "failed": len(item_ids) - ok_n}


@workflow.defn(name="NarralumeFlowScheduledRun")
class FlowScheduledRunWorkflow:
    """Temporal Schedule target workflow for persisted FlowScheduleModel cron definitions (A20-26)."""

    @workflow.run
    async def run(self, schedule_id: str) -> dict[str, Any]:
        return await workflow.execute_activity("execute_flow_schedule_tick", args=[schedule_id], **_ACT_OPTS)
