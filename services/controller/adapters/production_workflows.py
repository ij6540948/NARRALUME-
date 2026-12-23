"""Temporal 流程定义：单个任务，以及整条成片流程。排队、重试、暂停、取消、断电续跑全部是 Temporal 原生能力。"""
from __future__ import annotations

import asyncio
from datetime import timedelta
from typing import Any

from temporalio import workflow
from temporalio.common import Priority, RetryPolicy
from temporalio.exceptions import ActivityError, ChildWorkflowError, is_cancelled_exception

CONTROL_QUEUE = "narralume-control"
JOB_ACTIVITY_ID = "execute"
_DB_CALL = {"start_to_close_timeout": timedelta(minutes=2)}


@workflow.defn(name="NarralumeJob")
class JobWorkflow:
    @workflow.run
    async def run(self, job: dict[str, Any]) -> dict[str, Any]:
        try:
            return await workflow.execute_activity(
                "execute_job",
                job["job_id"],
                activity_id=JOB_ACTIVITY_ID,
                task_queue=job["task_queue"],
                start_to_close_timeout=timedelta(seconds=job["timeout_seconds"]),
                heartbeat_timeout=timedelta(seconds=60),
                retry_policy=RetryPolicy(initial_interval=timedelta(seconds=5), maximum_attempts=job["max_attempts"]),
                cancellation_type=workflow.ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
                priority=Priority(priority_key=job["priority_key"]),
            )
        except (ActivityError, asyncio.CancelledError) as exc:
            state = "cancelled" if is_cancelled_exception(exc) else "failed"
            detail = str(getattr(exc, "cause", None) or exc)
            await workflow.execute_activity("record_job_end", args=[job["job_id"], state, detail], **_DB_CALL)
            raise


@workflow.defn(name="NarralumeProduction")
class ProductionWorkflow:
    def __init__(self) -> None:
        self.paused = False
        self.decisions: dict[str, str] = {}

    @workflow.signal
    def pause(self) -> None:
        self.paused = True

    @workflow.signal
    def resume(self) -> None:
        self.paused = False

    @workflow.signal
    def approve(self, step_id: str, decision: str) -> None:
        self.decisions[step_id] = decision

    @workflow.run
    async def run(self, run_id: str, steps: list[dict[str, Any]]) -> str:
        for step in steps:
            if step["state"] == "SUCCEEDED":
                continue
            step_id = step["step_id"]
            try:
                await workflow.wait_condition(lambda: not self.paused)
                if step.get("needs_approval"):
                    await self._mark(run_id, step_id, "WAITING_APPROVAL")
                    await workflow.wait_condition(lambda: step_id in self.decisions)
                    if self.decisions[step_id] != "approve":
                        await self._mark(run_id, step_id, "CANCELED")
                        return "CANCELED"
                    await workflow.wait_condition(lambda: not self.paused)
                await self._mark(run_id, step_id, "RUNNING")
                for stage in step.get("stages", []):
                    await workflow.execute_activity(
                        "run_ai_stage",
                        args=[run_id, stage],
                        start_to_close_timeout=timedelta(hours=3),
                        heartbeat_timeout=timedelta(seconds=60),
                        retry_policy=RetryPolicy(maximum_attempts=1),
                        cancellation_type=workflow.ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
                    )
                    await workflow.wait_condition(lambda: not self.paused)
                jobs = await workflow.execute_activity(
                    "prepare_step", args=[run_id, step_id], start_to_close_timeout=timedelta(minutes=10), retry_policy=RetryPolicy(maximum_attempts=2)
                )
                await asyncio.gather(*[workflow.execute_child_workflow(JobWorkflow.run, j, id=j["job_id"]) for j in jobs])
                await self._mark(run_id, step_id, "SUCCEEDED")
            except (ActivityError, ChildWorkflowError, asyncio.CancelledError) as exc:
                await self._mark(run_id, step_id, "CANCELED" if is_cancelled_exception(exc) else "FAILED", str(exc.__cause__ or exc))
                raise
        return "SUCCEEDED"

    async def _mark(self, run_id: str, step_id: str, state: str, detail: str = "") -> None:
        await workflow.execute_activity("record_step", args=[run_id, step_id, state, detail], **_DB_CALL)
