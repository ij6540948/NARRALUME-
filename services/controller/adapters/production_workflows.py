"""Temporal 流程定义：单个任务，以及整条成片流程。排队、重试、暂停、取消、断电续跑全部是 Temporal 原生能力。"""
from __future__ import annotations

import asyncio
from datetime import timedelta
from typing import Any

from temporalio import workflow
from temporalio.common import Priority, RetryPolicy, WorkflowIDReusePolicy
from temporalio.exceptions import ActivityError, ChildWorkflowError, WorkflowAlreadyStartedError, is_cancelled_exception

CONTROL_QUEUE = "narralume-control"
JOB_ACTIVITY_ID = "execute"
_DB_CALL = {"start_to_close_timeout": timedelta(minutes=2)}


@workflow.defn(name="NarralumeJob")
class JobWorkflow:
    @workflow.run
    async def run(self, job: dict[str, Any]) -> dict[str, Any]:
        try:
            if job.get("edited"):  # 用同一个编号，暂停和加急照样管用
                await workflow.execute_activity(
                    "draw_edited",
                    job["job_id"],
                    activity_id=JOB_ACTIVITY_ID,
                    start_to_close_timeout=timedelta(seconds=job["timeout_seconds"]),
                    heartbeat_timeout=timedelta(seconds=60),
                    retry_policy=RetryPolicy(initial_interval=timedelta(seconds=5), maximum_attempts=2),
                    cancellation_type=workflow.ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
                )
            place = await workflow.execute_activity(
                "find_place",
                job["job_id"],
                start_to_close_timeout=timedelta(seconds=30),
                retry_policy=RetryPolicy(initial_interval=timedelta(seconds=2), backoff_coefficient=1.5, maximum_interval=timedelta(seconds=15)),
            )
            return await workflow.execute_activity(
                "execute_job",
                job["job_id"],
                activity_id=JOB_ACTIVITY_ID,
                task_queue=place["queue"],
                start_to_close_timeout=timedelta(seconds=job["timeout_seconds"]),
                heartbeat_timeout=timedelta(seconds=60),
                retry_policy=RetryPolicy(initial_interval=timedelta(seconds=5), maximum_attempts=job["max_attempts"]),
                cancellation_type=workflow.ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
                priority=Priority(priority_key=place["priority_key"], fairness_key=place["project_id"]),  # 急的先做，几部片子轮流
            )
        except (ActivityError, asyncio.CancelledError) as exc:
            state = "cancelled" if is_cancelled_exception(exc) else "failed"
            detail = str(getattr(exc, "cause", None) or exc)
            await workflow.execute_activity("record_job_end", args=[job["job_id"], state, detail], **_DB_CALL)
            raise


@workflow.defn(name="NarralumeSubtitled")
class SubtitledWorkflow:
    """成片配一种语言的字幕：台词译一遍，几个画幅用同一份，各走各的任务。"""

    @workflow.run
    async def run(self, jobs: list[dict[str, Any]], rule: dict[str, Any]) -> None:
        ids = [j["job_id"] for j in jobs]
        try:
            srt = await workflow.execute_activity(
                "translate_film", ids[0], start_to_close_timeout=timedelta(seconds=rule["timeout_seconds"]), heartbeat_timeout=timedelta(seconds=rule["silent_seconds"]),
                retry_policy=RetryPolicy(maximum_attempts=rule["attempts"]),
            )
        except ActivityError as exc:
            for job_id in ids:
                await workflow.execute_activity("record_job_end", args=[job_id, "failed", str(exc.cause or exc)], **_DB_CALL)
            raise
        going = await workflow.execute_activity("hand_words", args=[ids, srt], **_DB_CALL)
        await asyncio.gather(*[workflow.execute_child_workflow(JobWorkflow.run, j, id=j["job_id"]) for j in jobs if j["job_id"] in going], return_exceptions=True)  # 没做成的，它自己已经记下原因


@workflow.defn(name="NarralumeBackup")
class BackupWorkflow:
    @workflow.run
    async def run(self) -> None:
        await workflow.execute_activity(
            "make_backup", start_to_close_timeout=timedelta(hours=20), heartbeat_timeout=timedelta(seconds=60),
            retry_policy=RetryPolicy(initial_interval=timedelta(minutes=10), maximum_attempts=3),
        )


@workflow.defn(name="NarralumeTrendWatch")
class TrendWatchWorkflow:
    @workflow.run
    async def run(self, rule: dict[str, Any]) -> None:
        await workflow.execute_activity(
            "watch_trends", workflow.now().date().isoformat(), start_to_close_timeout=timedelta(minutes=rule["timeout_minutes"]),
            retry_policy=RetryPolicy(initial_interval=timedelta(minutes=rule["retry_minutes"]), maximum_attempts=rule["attempts"]),
        )


@workflow.defn(name="NarralumeProduction")
class ProductionWorkflow:
    def __init__(self) -> None:
        self.paused = False
        self.decisions: dict[str, str] = {}
        self.checkpoints: dict[str, bool] = {}
        self.settled: set[str] = set()

    @workflow.signal
    def pause(self) -> None:
        self.paused = True

    @workflow.signal
    def resume(self) -> None:
        self.paused = False

    @workflow.signal
    def approve(self, step_id: str, decision: str) -> None:
        self.decisions[step_id] = decision

    @workflow.signal
    def checkpoint(self, step_id: str, on: bool) -> None:
        """这一步开始前要不要先停下来给用户看。"""
        self.checkpoints[step_id] = on

    @workflow.signal
    def settle(self, job_id: str) -> None:
        """用户处理完了没做成的那一个，可以接着做。"""
        self.settled.add(job_id)

    async def _until_done(self, job: dict[str, Any] | None) -> None:
        """没做成或被用户停下的，只有它自己停在原地等用户处理，别的照跑。"""
        while job:
            try:
                await workflow.execute_child_workflow(JobWorkflow.run, job, id=job["job_id"])
                return
            except ChildWorkflowError:
                if job.get("optional") and workflow.cancellation_reason() is None:  # 检查和自动重拍没做成，用原来那一版接着走
                    return
                if workflow.cancellation_reason() is not None or not job.get("wait_for_user"):
                    raise
            job_id = job["job_id"]
            await workflow.wait_condition(lambda: job_id in self.settled)
            self.settled.discard(job_id)
            job = await workflow.execute_activity("reopen_job", job_id, **_DB_CALL)

    async def _ask_ai(self, name: str, *args: Any) -> Any:
        """外接 AI 写或看，遇可恢复 AIQuotaError/瞬断受控退避重试保留断点；不可恢复策略拒绝直接停止。"""
        await workflow.wait_condition(lambda: not self.paused)
        return await workflow.execute_activity(
            name,
            args=list(args),
            start_to_close_timeout=timedelta(hours=3),
            heartbeat_timeout=timedelta(seconds=60),
            retry_policy=RetryPolicy(
                initial_interval=timedelta(seconds=30),
                backoff_coefficient=2.0,
                maximum_interval=timedelta(minutes=10),
                maximum_attempts=5,
                non_retryable_error_types=["DirectorNonRetryableError", "EgressBlockedError", "ValidationError"],
            ),
            cancellation_type=workflow.ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
        )

    @workflow.run
    async def run(self, run_id: str, steps: list[dict[str, Any]]) -> str:
        wrote: list[str] = []  # 这一轮 AI 写的；用户自己写的不在里面，总导演不能退
        for step in steps:
            if step["state"] == "SUCCEEDED":
                continue
            step_id = step["step_id"]
            try:
                await workflow.wait_condition(lambda: not self.paused)
                if self.checkpoints.get(step_id, step.get("needs_approval")):
                    await self._mark(run_id, step_id, "WAITING_APPROVAL")
                    await workflow.wait_condition(lambda: step_id in self.decisions or not self.checkpoints.get(step_id, True))
                    if self.decisions.get(step_id, "approve") != "approve":
                        await self._mark(run_id, step_id, "CANCELED")
                        return "CANCELED"
                    await workflow.wait_condition(lambda: not self.paused)
                await self._mark(run_id, step_id, "RUNNING")
                done: list[str] = []
                while True:
                    while step.get("ai"):  # 要写哪几步由影片类型决定，类型可能是这一步里才定下来的
                        stage = await workflow.execute_activity("next_ai_stage", args=[run_id, step_id, done], **_DB_CALL)
                        if not stage:
                            break
                        if await self._ask_ai("run_ai_stage", run_id, stage):
                            wrote.append(stage)
                        done.append(stage)
                    while step.get("chief") and step.get("ai") and (again := await self._ask_ai("chief_check", run_id, step_id, wrote)):  # 总导演不放行，退回重写再看
                        for stage in again:
                            await self._ask_ai("run_ai_stage", run_id, stage)
                    await workflow.wait_condition(lambda: not self.paused)
                    jobs = await workflow.execute_activity(
                        "prepare_step", args=[run_id, step_id], start_to_close_timeout=timedelta(minutes=10), retry_policy=RetryPolicy(maximum_attempts=2)
                    )
                    worked = bool(jobs)
                    await asyncio.gather(*[self._until_done(j) for j in jobs])
                    while jobs and step.get("repeat"):  # 出完再检查，不合格的重拍，直到没有要做的
                        await workflow.wait_condition(lambda: not self.paused)
                        jobs = await workflow.execute_activity(
                            "prepare_step", args=[run_id, step_id, True], start_to_close_timeout=timedelta(minutes=10), retry_policy=RetryPolicy(maximum_attempts=2)
                        )
                        await asyncio.gather(*[self._until_done(j) for j in jobs])
                    if not (worked and step.get("ai") and step.get("repeat")):  # 重拍出来的新版本，AI 还要再看一遍
                        break
                if step.get("chief") and not step.get("ai"):
                    await self._ask_ai("chief_check", run_id, step_id, [])
                await self._mark(run_id, step_id, "SUCCEEDED")
            except (ActivityError, ChildWorkflowError, asyncio.CancelledError) as exc:
                await self._mark(run_id, step_id, "CANCELED" if is_cancelled_exception(exc) else "FAILED", str(exc.__cause__ or exc))
                raise
        return "SUCCEEDED"

    async def _mark(self, run_id: str, step_id: str, state: str, detail: str = "") -> None:
        await workflow.execute_activity("record_step", args=[run_id, step_id, state, detail], **_DB_CALL)


@workflow.defn(name="NarralumeBatch")
class BatchWorkflow:
    """一批版本一起开做：每个版本是一条自己的成片流程，开了以后各走各的，单独暂停、停止都行。"""

    @workflow.run
    async def run(self, flows: list[dict[str, Any]]) -> None:
        for flow in flows:
            try:
                await workflow.start_child_workflow(
                    ProductionWorkflow.run,
                    args=[flow["run_id"], flow["steps"]],
                    id=flow["run_id"],
                    id_reuse_policy=WorkflowIDReusePolicy.REJECT_DUPLICATE,
                    parent_close_policy=workflow.ParentClosePolicy.ABANDON,
                )
            except WorkflowAlreadyStartedError:
                pass
