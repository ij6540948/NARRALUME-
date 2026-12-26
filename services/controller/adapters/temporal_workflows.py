"""Pure deterministic Temporal Episode & Series Workflows (100% sandbox-safe, zero DB/IO imports)."""
from __future__ import annotations

import asyncio
from datetime import timedelta
from typing import Any

from temporalio import workflow
from temporalio.workflow import ParentClosePolicy

from adapters.temporal_queue_dag_workflows import (
    DagWorkflowInput,
    EpisodeWorkflowInput,
    NarralumeDagWorkflow,
    NarralumeStudioQueueWorkflow,
    SeriesWorkflowInput,
    StudioQueueWorkflowInput,
    _RETRY,
    _act,
)

_TERM = {"SUCCEEDED", "FAILED", "CANCELLED", "PARTIAL_COMPLETED", "DEGRADED_PREVIEW", "NEEDS_REVIEW"}


@workflow.defn(name="NarralumeEpisodeWorkflow")
class NarralumeEpisodeWorkflow:
    def __init__(self) -> None:
        self._paused = self._cancelled = self._gate_approved = False
        self._terminal_signal: dict[str, Any] | None = None
        self._quota_wait_s, self._phase, self._run_id = 0, "INIT", None

    @workflow.signal
    def pause(self) -> None:
        self._paused = True

    @workflow.signal
    def resume(self) -> None:
        self._paused = False
        if self._phase == "WAITING_APPROVAL":
            self._gate_approved = True

    @workflow.signal
    def cancel_episode(self) -> None:
        self._cancelled = True

    @workflow.signal
    def approve_gate(self) -> None:
        self._gate_approved, self._paused = True, False

    @workflow.signal
    def approve_pilot(self) -> None:
        self._gate_approved, self._paused = True, False

    @workflow.signal
    def episode_terminal(self, payload: dict[str, Any]) -> None:
        self._terminal_signal = dict(payload or {})

    @workflow.signal
    def quota_cooldown(self, retry_after_s: int) -> None:
        self._quota_wait_s = max(self._quota_wait_s, int(retry_after_s or 0))

    @workflow.query
    def status(self) -> dict[str, Any]:
        return {"phase": self._phase, "run_id": self._run_id, "paused": self._paused, "cancelled": self._cancelled, "gate_approved": self._gate_approved, "quota_wait_s": self._quota_wait_s}

    @workflow.run
    async def run(self, inp: EpisodeWorkflowInput) -> dict[str, Any]:
        self._gate_approved = bool(inp.gate_approved)
        max_q_cycles = max(1, int((inp.strategy or {}).get("max_quota_wait_cycles") or 48))
        quota_cycles = 0
        if inp.require_verification_gate and not self._gate_approved:
            self._phase = "WAITING_GATE"
            await workflow.wait_condition(lambda: self._gate_approved or self._cancelled)
            if self._cancelled:
                return {"project_id": inp.project_id, "state": "CANCELLED", "run_id": self._run_id}
            inp.gate_approved = True
        disp: dict[str, Any] = {}
        while True:
            if self._paused:
                self._phase = "PAUSED"
                await workflow.wait_condition(lambda: not self._paused or self._cancelled)
            if self._cancelled:
                return {"project_id": inp.project_id, "state": "CANCELLED", "run_id": self._run_id}
            self._phase = "DISPATCHING"
            disp = await _act("narralume_episode_prepare_dispatch", inp, 900)
            self._run_id = disp.get("run_id") or self._run_id
            if self._run_id:
                inp.workflow_run_id = self._run_id
            if disp.get("state") == "WAITING_AI_QUOTA":
                max_q_cycles = max(1, int(disp.get("max_quota_wait_cycles") or max_q_cycles))
                quota_cycles += 1
                if quota_cycles > max_q_cycles:
                    self._phase = "FAILED"
                    return {"project_id": inp.project_id, "state": "FAILED", "run_id": self._run_id, "reason": "max_quota_wait_cycles_exceeded"}
                self._phase = "WAITING_AI_QUOTA"
                await workflow.sleep(timedelta(seconds=max(5, min(3600, int(disp.get("retry_after_seconds") or 60)))))
                continue
            if disp.get("state") == "WAITING_APPROVAL":
                self._phase = "WAITING_APPROVAL"
                await workflow.wait_condition(lambda: self._gate_approved or self._cancelled or self._terminal_signal is not None)
                if self._cancelled:
                    if self._run_id:
                        await _act("narralume_episode_cancel_run", self._run_id, 30)
                    self._phase = "CANCELLED"
                    return {"project_id": inp.project_id, "state": "CANCELLED", "run_id": self._run_id}
                if self._terminal_signal is not None:
                    break
                inp.gate_approved = True
                continue
            if disp.get("state") == "WAITING_AI_HANDOFF":
                self._phase, self._paused = "WAITING_AI_HANDOFF", True
                await workflow.wait_condition(lambda: not self._paused or self._cancelled or self._terminal_signal is not None)
                if self._cancelled:
                    if self._run_id:
                        await _act("narralume_episode_cancel_run", self._run_id, 30)
                    self._phase = "CANCELLED"
                    return {"project_id": inp.project_id, "state": "CANCELLED", "run_id": self._run_id}
                if self._terminal_signal is not None:
                    break
                continue
            break
        if disp.get("state") in _TERM:
            self._phase = str(disp["state"])
            return await _act("narralume_episode_finalize", {"series_id": inp.series_id, "project_id": inp.project_id, "run_id": self._run_id, "state": self._phase}, 300)
        self._phase = "RUNNING"
        while not self._cancelled and self._terminal_signal is None:
            if self._paused:
                self._phase = "PAUSED"
                await workflow.wait_condition(lambda: not self._paused or self._cancelled or self._terminal_signal is not None)
                if self._cancelled or self._terminal_signal is not None:
                    break
                self._phase = "RUNNING"
            if self._quota_wait_s > 0:
                quota_cycles += 1
                if quota_cycles > max_q_cycles:
                    if self._run_id:
                        await _act("narralume_episode_cancel_run", self._run_id, 30)
                    self._phase = "FAILED"
                    return {"project_id": inp.project_id, "state": "FAILED", "run_id": self._run_id, "reason": "max_quota_wait_cycles_exceeded"}
                self._phase, ws, self._quota_wait_s = "WAITING_AI_QUOTA", self._quota_wait_s, 0
                await workflow.sleep(timedelta(seconds=ws))
                self._phase = "RUNNING"
            try:
                await workflow.wait_condition(lambda: self._terminal_signal is not None or self._cancelled or self._paused or self._quota_wait_s > 0, timeout=timedelta(seconds=120))
            except asyncio.TimeoutError:
                if self._run_id:
                    st = await _act("narralume_episode_check_status", self._run_id, 30)
                    if st.get("terminal"):
                        self._terminal_signal = st
                        break
                    if st.get("state") == "WAITING_AI_HANDOFF":
                        self._phase, self._paused = "WAITING_AI_HANDOFF", True
                        await workflow.wait_condition(lambda: not self._paused or self._cancelled or self._terminal_signal is not None)
                        self._phase = "RUNNING"
        if self._cancelled and self._run_id:
            await _act("narralume_episode_cancel_run", self._run_id, 30)
            self._phase = "CANCELLED"
            return {"project_id": inp.project_id, "state": "CANCELLED", "run_id": self._run_id}
        self._phase = str((self._terminal_signal or {}).get("state") or "SUCCEEDED")
        return await _act("narralume_episode_finalize", {"series_id": inp.series_id, "project_id": inp.project_id, "run_id": self._run_id, "state": self._phase}, 300)


@workflow.defn(name="NarralumeSeriesWorkflow")
class NarralumeSeriesWorkflow:
    def __init__(self) -> None:
        self._paused = self._cancelled = self._pilot_approved = False
        self._completed: list[str] = []
        self._failed: list[str] = []
        self._inflight: dict[str, str] = {}
        self._phase, self._pilot_sig_seq = "RUNNING", 0

    @workflow.signal
    def pause_series(self) -> None:
        self._paused = True

    @workflow.signal
    def resume_series(self) -> None:
        self._paused = False
        self._pilot_sig_seq += 1

    @workflow.signal
    def cancel_series(self) -> None:
        self._cancelled = True

    @workflow.signal
    def approve_pilot(self) -> None:
        self._pilot_approved = True
        self._pilot_sig_seq += 1

    @workflow.query
    def progress(self) -> dict[str, Any]:
        return {"phase": self._phase, "paused": self._paused, "cancelled": self._cancelled, "pilot_approved": self._pilot_approved, "completed": list(self._completed), "failed": list(self._failed), "inflight": dict(self._inflight)}

    @workflow.run
    async def run(self, inp: SeriesWorkflowInput) -> dict[str, Any]:
        self._completed, self._failed, self._inflight, self._pilot_approved = list(inp.completed_ids), list(inp.failed_ids), dict(inp.inflight_child_ids), bool(inp.pilot_approved)
        suffix = (inp.run_nonce or workflow.info().run_id or "r1")[:6]
        gate_mode = str((inp.strategy or {}).get("verification_gate") or "none_unattended")
        pilot_n = 1 if gate_mode == "first_episode_pilot" else (3 if gate_mode == "three_episode_pilot" else (int((inp.strategy or {}).get("custom_gate_episode") or 0) if gate_mode == "custom_episode_gate" else 0))

        async def _proj(st_name: str, err: str | None = None) -> None:
            if inp.queue_item_id:
                await _act("narralume_queue_project_status", {"queue_item_id": inp.queue_item_id, "state": st_name, "temporal_workflow_id": workflow.info().workflow_id, "last_error": err}, 20)

        def _can_inp(ep_map: dict[str, int], cyc: int) -> SeriesWorkflowInput:
            return SeriesWorkflowInput(series_id=inp.series_id, project_ids=inp.project_ids, episode_numbers=ep_map, strategy=inp.strategy, budget_cap=inp.budget_cap, queue_item_id=inp.queue_item_id, completed_ids=self._completed, failed_ids=self._failed, inflight_child_ids=self._inflight, pilot_approved=self._pilot_approved, cycle_count=cyc, run_nonce=suffix)

        await _proj("RUNNING")
        pending = [pid for pid in inp.project_ids if pid not in set(self._completed) and pid not in set(self._failed)]
        ep_map = {pid: int((inp.episode_numbers or {}).get(pid) or (idx + 1)) for idx, pid in enumerate(inp.project_ids)}
        child_tasks: dict[str, asyncio.Task[dict[str, Any]]] = {}
        for pid, cwf_id in list(self._inflight.items()):
            async def _reattach(p_id: str, wid: str) -> dict[str, Any]:
                while not (st := await _act("narralume_episode_check_status", f"project:{p_id}", 30)).get("terminal"):
                    await workflow.sleep(timedelta(seconds=15))
                return {"project_id": p_id, "state": st.get("state", "SUCCEEDED"), "workflow_id": wid}
            child_tasks[pid] = asyncio.create_task(_reattach(pid, cwf_id))

        cycles, budget_stopped, last_fwd_seq = int(inp.cycle_count), False, 0
        while pending or child_tasks:
            if self._pilot_sig_seq > last_fwd_seq:
                last_fwd_seq = self._pilot_sig_seq
                for cid in list(self._inflight.values()):
                    try:
                        await workflow.get_external_workflow_handle(cid).signal("approve_pilot")
                    except Exception:
                        pass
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
            can_suggested = bool(workflow.info().is_continue_as_new_suggested())
            if can_suggested and not child_tasks and pending:
                workflow.continue_as_new(_can_inp(ep_map, cycles))
            if pending and not can_suggested:
                admit = await _act("narralume_series_admit_wave", {"series_id": inp.series_id, "pending_project_ids": pending, "inflight_project_ids": list(child_tasks.keys()), "strategy": inp.strategy, "budget_cap": inp.budget_cap, "pilot_limit": pilot_n if (pilot_n > 0 and not self._pilot_approved) else 0, "completed_count": len(self._completed)}, 30)
                if admit.get("budget_cap_reached"):
                    pending.clear()
                    budget_stopped = True
                elif admit.get("wait_seconds") and not child_tasks:
                    self._phase = str(admit.get("wait_state") or "WAITING_RESOURCES")
                    await _proj(self._phase)
                    await workflow.sleep(timedelta(seconds=max(5, int(admit["wait_seconds"]))))
                    self._phase = "RUNNING"
                    continue
                else:
                    admitted = list(admit.get("admitted_project_ids") or [])
                    for pid in admitted:
                        if pid in child_tasks or pid not in pending:
                            continue
                        pending.remove(pid)
                        cwf_id = f"narralume-ep-{inp.series_id[:8]}-{pid[:10]}-{suffix}"
                        self._inflight[pid] = cwf_id
                        child_tasks[pid] = asyncio.create_task(workflow.execute_child_workflow(NarralumeEpisodeWorkflow.run, EpisodeWorkflowInput(series_id=inp.series_id, project_id=pid, episode_number=ep_map.get(pid, 1), strategy=inp.strategy, gate_approved=self._pilot_approved), id=cwf_id, parent_close_policy=ParentClosePolicy.ABANDON))
                    if not admitted and not child_tasks and pending:
                        await workflow.sleep(timedelta(seconds=15))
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
                    workflow.continue_as_new(_can_inp(ep_map, cycles))
        final_state = "PARTIAL_FAILED" if self._failed else ("WAITING_BUDGET_APPROVAL" if budget_stopped else "SUCCEEDED")
        self._phase = final_state
        await _proj(final_state, "达到预算上限已暂停后续排产" if budget_stopped and not self._failed else (None if not self._failed else f"{len(self._failed)} 集未通过"))
        return {"series_id": inp.series_id, "state": final_state, "completed": self._completed, "failed": self._failed, "budget_stopped": budget_stopped}


ALL_WORKFLOWS = [NarralumeEpisodeWorkflow, NarralumeSeriesWorkflow, NarralumeStudioQueueWorkflow, NarralumeDagWorkflow]
__all__ = ["EpisodeWorkflowInput", "SeriesWorkflowInput", "StudioQueueWorkflowInput", "DagWorkflowInput", "NarralumeEpisodeWorkflow", "NarralumeSeriesWorkflow", "NarralumeStudioQueueWorkflow", "NarralumeDagWorkflow", "ALL_WORKFLOWS", "_RETRY"]
