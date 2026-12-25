"""主控与 Temporal 的接线。只有 Temporal 一种调度，连不上就如实报错，没有后备。"""
from __future__ import annotations

import logging
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from contextlib import suppress
from datetime import datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import temporalio.service
from google.protobuf.duration_pb2 import Duration
from google.protobuf.field_mask_pb2 import FieldMask
from tenacity import AsyncRetrying, retry_if_exception, retry_if_exception_type, stop_after_attempt, wait_exponential, wait_fixed
from temporalio.api.activity.v1 import ActivityOptions
from temporalio.api.common.v1 import Priority, WorkflowExecution
from temporalio.api.workflowservice.v1 import PauseActivityRequest, RegisterNamespaceRequest, UnpauseActivityRequest, UpdateActivityOptionsRequest
from temporalio.client import Client, Schedule, ScheduleActionStartWorkflow, ScheduleAlreadyRunningError, ScheduleIntervalSpec, ScheduleOverlapPolicy, SchedulePolicy, ScheduleSpec, ScheduleUpdate, WorkflowFailureError
from temporalio.common import WorkflowIDReusePolicy
from temporalio.exceptions import WorkflowAlreadyStartedError
from temporalio.service import RPCError, RPCStatusCode
from temporalio.worker import Worker

from .production_workflows import CONTROL_QUEUE, JOB_ACTIVITY_ID, BackupWorkflow, BatchWorkflow, JobWorkflow, ProductionWorkflow, SubtitledWorkflow, TrendWatchWorkflow
from .series_workflows import FlowBatchWorkflow, FlowScheduledRunWorkflow, SeriesProductionWorkflow
from .temporal_tokens import TemporalTokens

log = logging.getLogger("narralume.temporal")
BACKUP = "daily-backup"
TRENDS = "daily-trends"
REQUIRED_SERIES_ACTIVITIES = ("check_supply_readiness", "prepare_episode_run", "update_series_waiting_state", "record_series_run_end", "trigger_next_queued_series")
_OVERLAP_MAP = {
    "SKIP": ScheduleOverlapPolicy.SKIP,
    "BUFFER_ONE": ScheduleOverlapPolicy.BUFFER_ONE,
    "BUFFER_ALL": ScheduleOverlapPolicy.BUFFER_ALL,
    "CANCEL_OTHER": ScheduleOverlapPolicy.CANCEL_OTHER,
}


class OrchestratorUnavailable(RuntimeError):
    pass


class Orchestrator:
    def __init__(self, address: str, namespace: str, tokens: TemporalTokens) -> None:
        self.address, self.namespace, self.tokens = address, namespace, tokens
        self._client: Client | None = None

    async def connect(self) -> Client:
        client = await Client.connect(self.address, namespace=self.namespace, api_key=self.tokens.issue("controller", ["temporal-system:admin"]), tls=False)
        try:
            await client.workflow_service.register_namespace(
                RegisterNamespaceRequest(namespace=self.namespace, workflow_execution_retention_period=Duration(seconds=int(timedelta(days=90).total_seconds())))
            )
        except RPCError as exc:
            if exc.status != RPCStatusCode.ALREADY_EXISTS:
                raise
        self._client = client
        return client

    @property
    def client(self) -> Client:
        if self._client is None:
            raise OrchestratorUnavailable(f"任务调度服务（Temporal {self.address}）还没有连上")
        return self._client

    async def health(self) -> dict[str, Any]:
        connected = False
        if self._client is not None:
            try:
                connected = await self._client.service_client.check_health(timeout=timedelta(seconds=2))
            except (RPCError, temporalio.service.RPCError):
                connected = False
        return {"active_engine": "temporal", "endpoint": self.address, "namespace": self.namespace, "connected": connected}

    def build_daily_schedule(
        self,
        name: str,
        flow: Any,
        hour: int,
        *args: Any,
        overlap: str | ScheduleOverlapPolicy = ScheduleOverlapPolicy.SKIP,
        timezone_name: str | None = None,
    ) -> Schedule:
        """Build a timezone-aware daily Temporal Schedule with explicit overlap policy (A27-12)."""
        tz = ZoneInfo(timezone_name) if timezone_name else datetime.now().astimezone().tzinfo
        utc_offset = datetime.now(tz).utcoffset() or timedelta(0)
        offset = (timedelta(hours=hour) - utc_offset) % timedelta(days=1)
        policy_enum = overlap if isinstance(overlap, ScheduleOverlapPolicy) else _OVERLAP_MAP.get(str(overlap).upper(), ScheduleOverlapPolicy.SKIP)
        return Schedule(
            action=ScheduleActionStartWorkflow(flow, args=args, id=name, task_queue=CONTROL_QUEUE),
            spec=ScheduleSpec(intervals=[ScheduleIntervalSpec(every=timedelta(days=1), offset=offset)]),
            policy=SchedulePolicy(overlap=policy_enum),
        )

    async def every_day(
        self,
        client: Client,
        name: str,
        flow: Any,
        hour: int,
        *args: Any,
        overlap: str | ScheduleOverlapPolicy = ScheduleOverlapPolicy.SKIP,
        timezone_name: str | None = None,
    ) -> None:
        """每天这个钟点做一次，显式声明 Temporal 重叠策略（默认 SKIP 防叠跑）。"""
        plan = self.build_daily_schedule(name, flow, hour, *args, overlap=overlap, timezone_name=timezone_name)
        try:
            await client.create_schedule(name, plan)
        except ScheduleAlreadyRunningError:
            await client.get_schedule_handle(name).update(lambda _: ScheduleUpdate(schedule=plan))

    async def back_up_now(self) -> None:
        await self.client.get_schedule_handle(BACKUP).trigger()

    async def serve(self, activities: list[Callable[..., Any]], backup_hour: int, watch: dict[str, Any]) -> None:
        """连上后常驻处理主控自己的流程；启动时服务未就绪由 tenacity 固定退避重连。"""
        reg_names = {getattr(getattr(fn, "__temporal_activity_definition", None), "name", None) or getattr(fn, "__name__", "") for fn in activities}
        if missing := [n for n in REQUIRED_SERIES_ACTIVITIES if n not in reg_names]:
            log.warning("Temporal worker missing series activities: %s", missing)
        retrying = AsyncRetrying(
            wait=wait_fixed(3),
            retry=retry_if_exception_type((RPCError, RuntimeError)),
            before_sleep=lambda rs: log.warning("Temporal 未就绪，3 秒后再连：%s", rs.outcome.exception() if rs.outcome else ""),
            reraise=True,
        )
        async for attempt in retrying:
            with attempt:
                client = await self.connect()
                await self.every_day(client, BACKUP, BackupWorkflow.run, backup_hour, overlap=ScheduleOverlapPolicy.SKIP)
                await self.every_day(
                    client,
                    TRENDS,
                    TrendWatchWorkflow.run,
                    watch["hour"],
                    {k: watch[k] for k in ("timeout_minutes", "retry_minutes", "attempts")},
                    overlap=watch.get("overlap_policy", "SKIP"),
                    timezone_name=watch.get("timezone"),
                )
                await Worker(
                    client,
                    task_queue=CONTROL_QUEUE,
                    workflows=[
                        BackupWorkflow, BatchWorkflow, FlowBatchWorkflow, FlowScheduledRunWorkflow,
                        JobWorkflow, ProductionWorkflow, SeriesProductionWorkflow, SubtitledWorkflow, TrendWatchWorkflow,
                    ],
                    activities=activities,
                    activity_executor=ThreadPoolExecutor(8),
                ).run()

    async def _start(self, workflow: Any, args: list[Any], workflow_id: str, reuse_policy: WorkflowIDReusePolicy = WorkflowIDReusePolicy.ALLOW_DUPLICATE) -> None:
        await self.client.start_workflow(workflow, args=args, id=workflow_id, task_queue=CONTROL_QUEUE, id_reuse_policy=reuse_policy)

    async def start_job(self, spec: dict[str, Any]) -> None:
        await self._start(JobWorkflow.run, [spec], spec["job_id"])

    async def start_non_replayable_job(self, spec: dict[str, Any]) -> None:
        """External side-effect / human-confirmed job: max_attempts=1 & REJECT_DUPLICATE (A26-11)."""
        strict_spec = {**spec, "max_attempts": 1}
        await self._start(JobWorkflow.run, [strict_spec], strict_spec["job_id"], reuse_policy=WorkflowIDReusePolicy.REJECT_DUPLICATE)

    async def start_subtitled(self, jobs: list[dict[str, Any]], rule: dict[str, Any]) -> None:
        await self._start(SubtitledWorkflow.run, [jobs, rule], f"subtitled-{jobs[0]['job_id']}")

    async def start_production(self, run_id: str, steps: list[dict[str, Any]], workflow_id: str | None = None) -> None:
        await self._start(ProductionWorkflow.run, [run_id, steps], workflow_id or run_id)

    async def start_batch(self, batch_id: str, flows: list[dict[str, Any]]) -> None:
        """同一批再交一次，Temporal 认得已经交过，不会多开；上次失败/终止的可以重开补齐。"""
        with suppress(WorkflowAlreadyStartedError):
            await self.client.start_workflow(BatchWorkflow.run, args=[flows], id=batch_id, task_queue=CONTROL_QUEUE, id_reuse_policy=WorkflowIDReusePolicy.ALLOW_DUPLICATE_FAILED_ONLY)

    async def start_series_production(self, workflow_id: str, state: dict[str, Any]) -> None:
        with suppress(WorkflowAlreadyStartedError):
            await self.client.start_workflow(SeriesProductionWorkflow.run, args=[state], id=workflow_id, task_queue=CONTROL_QUEUE, id_reuse_policy=WorkflowIDReusePolicy.ALLOW_DUPLICATE_FAILED_ONLY)

    async def start_flow_batch(self, batch_id: str, item_ids: list[str], max_concurrency: int = 4) -> None:
        with suppress(WorkflowAlreadyStartedError):
            await self.client.start_workflow(FlowBatchWorkflow.run, args=[batch_id, item_ids, max_concurrency], id=f"flow-batch-{batch_id}", task_queue=CONTROL_QUEUE, id_reuse_policy=WorkflowIDReusePolicy.ALLOW_DUPLICATE_FAILED_ONLY)

    async def upsert_cron_schedule(self, schedule_id: str, cron: str, timezone_name: str, overlap: str = "SKIP") -> dict[str, Any]:
        policy_enum = _OVERLAP_MAP.get(str(overlap).upper(), ScheduleOverlapPolicy.SKIP)
        plan = Schedule(
            action=ScheduleActionStartWorkflow(FlowScheduledRunWorkflow.run, args=[schedule_id], id=f"flow-sched-run-{schedule_id}", task_queue=CONTROL_QUEUE),
            spec=ScheduleSpec(cron_expressions=[cron], time_zone_name=timezone_name or "UTC"),
            policy=SchedulePolicy(overlap=policy_enum),
        )
        try:
            await self.client.create_schedule(schedule_id, plan)
        except ScheduleAlreadyRunningError:
            await self.client.get_schedule_handle(schedule_id).update(lambda _: ScheduleUpdate(schedule=plan))
        return {"schedule_id": schedule_id, "cron": cron, "timezone": timezone_name, "overlap": policy_enum.name}

    async def delete_schedule(self, schedule_id: str) -> bool:
        try:
            await self.client.get_schedule_handle(schedule_id).delete()
            return True
        except RPCError as exc:
            if exc.status == RPCStatusCode.NOT_FOUND:
                return False
            raise

    async def cancel(self, workflow_id: str) -> None:
        await self.client.get_workflow_handle(workflow_id).cancel()

    async def stop(self, workflow_id: str) -> None:
        """取消并等它真正停下。"""
        handle = self.client.get_workflow_handle(workflow_id)
        await handle.cancel()
        with suppress(WorkflowFailureError):
            await handle.result()

    async def suspend_workflows_for_restore(self, workflow_ids: list[str]) -> dict[str, list[str]]:
        """Cancel stale Temporal executions before DB restore so old attempts cannot write back."""
        stopped: list[str] = []
        skipped: list[str] = []
        if self._client is None:
            return {"stopped": stopped, "skipped": list(workflow_ids)}
        for wf_id in workflow_ids:
            try:
                await self.client.get_workflow_handle(wf_id).cancel()
                stopped.append(wf_id)
            except RPCError as exc:
                if exc.status == RPCStatusCode.NOT_FOUND:
                    skipped.append(wf_id)
                else:
                    raise
        return {"stopped": stopped, "skipped": skipped}

    async def signal(self, run_id: str, name: str, *args: Any) -> None:
        await self.client.get_workflow_handle(run_id).signal(name, args=list(args))

    def worker_token(self, worker_id: str) -> str:
        """执行机只能领活和交活，一天有效，随心跳换新。"""
        return self.tokens.issue(worker_id, [f"{self.namespace}:write"], timedelta(days=1))

    async def _on_job(self, call: Callable[..., Any], request: Any) -> None:
        """刚提交的活可能还差一瞬间才进队，NOT_FOUND 由 tenacity 指数退避重试。"""
        retrying = AsyncRetrying(
            stop=stop_after_attempt(4),
            wait=wait_exponential(multiplier=0.3, max=1.2),
            retry=retry_if_exception(lambda exc: isinstance(exc, RPCError) and exc.status == RPCStatusCode.NOT_FOUND),
            reraise=True,
        )
        async for attempt in retrying:
            with attempt:
                await call(request)

    async def set_urgency(self, job_id: str, priority_key: int) -> None:
        """已经排上队的也跟着提前或让后。"""
        target = {"namespace": self.namespace, "execution": WorkflowExecution(workflow_id=job_id), "id": JOB_ACTIVITY_ID, "identity": "narralume"}
        await self._on_job(self.client.workflow_service.update_activity_options, UpdateActivityOptionsRequest(**target, activity_options=ActivityOptions(priority=Priority(priority_key=priority_key)), update_mask=FieldMask(paths=["priority.priority_key"])))

    async def set_job_paused(self, job_id: str, paused: bool) -> None:
        target = {"namespace": self.namespace, "execution": WorkflowExecution(workflow_id=job_id), "id": JOB_ACTIVITY_ID, "identity": "narralume"}
        if paused:
            await self._on_job(self.client.workflow_service.pause_activity, PauseActivityRequest(**target))
        else:
            await self._on_job(self.client.workflow_service.unpause_activity, UnpauseActivityRequest(**target))
