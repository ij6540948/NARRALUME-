"""主控与 Temporal 的接线。只有 Temporal 一种调度，连不上就如实报错，没有后备。"""
from __future__ import annotations

import asyncio
import logging
from concurrent.futures import ThreadPoolExecutor
from contextlib import suppress
from datetime import datetime, timedelta
from typing import Any, Callable

import temporalio.service
from google.protobuf.duration_pb2 import Duration
from google.protobuf.field_mask_pb2 import FieldMask
from temporalio.api.activity.v1 import ActivityOptions
from temporalio.api.common.v1 import Priority, WorkflowExecution
from temporalio.api.workflowservice.v1 import PauseActivityRequest, RegisterNamespaceRequest, UnpauseActivityRequest, UpdateActivityOptionsRequest
from temporalio.client import Client, Schedule, ScheduleActionStartWorkflow, ScheduleAlreadyRunningError, ScheduleIntervalSpec, ScheduleSpec, ScheduleUpdate, WorkflowFailureError
from temporalio.common import WorkflowIDReusePolicy
from temporalio.exceptions import WorkflowAlreadyStartedError
from temporalio.service import RPCError, RPCStatusCode
from temporalio.worker import Worker

from .temporal_tokens import TemporalTokens
from .production_workflows import CONTROL_QUEUE, JOB_ACTIVITY_ID, BackupWorkflow, BatchWorkflow, JobWorkflow,ProductionWorkflow, SubtitledWorkflow, TrendWatchWorkflow

log = logging.getLogger("narralume.temporal")
BACKUP = "daily-backup"
TRENDS = "daily-trends"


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

    async def every_day(self, client: Client, name: str, flow: Any, hour: int, *args: Any) -> None:
        """每天这个钟点（本机时间）做一次；当时没开机，开机后补上。"""
        offset = (timedelta(hours=hour) - datetime.now().astimezone().utcoffset()) % timedelta(days=1)
        plan = Schedule(action=ScheduleActionStartWorkflow(flow, args=args, id=name, task_queue=CONTROL_QUEUE), spec=ScheduleSpec(intervals=[ScheduleIntervalSpec(every=timedelta(days=1), offset=offset)]))
        try:
            await client.create_schedule(name, plan)
        except ScheduleAlreadyRunningError:
            await client.get_schedule_handle(name).update(lambda _: ScheduleUpdate(schedule=plan))

    async def back_up_now(self) -> None:
        await self.client.get_schedule_handle(BACKUP).trigger()

    async def serve(self, activities: list[Callable[..., Any]], backup_hour: int, watch: dict[str, Any]) -> None:
        """连上后常驻处理主控自己的流程；断线由 SDK 自动重连，启动时服务未就绪则等待。"""
        while True:
            try:
                client = await self.connect()
                await self.every_day(client, BACKUP, BackupWorkflow.run, backup_hour)
                await self.every_day(client, TRENDS, TrendWatchWorkflow.run, watch["hour"], {k: watch[k] for k in ("timeout_minutes", "retry_minutes", "attempts")})
                await Worker(client, task_queue=CONTROL_QUEUE, workflows=[BackupWorkflow, BatchWorkflow, JobWorkflow, ProductionWorkflow, SubtitledWorkflow, TrendWatchWorkflow], activities=activities, activity_executor=ThreadPoolExecutor(8)).run()
            except (RPCError, RuntimeError) as exc:
                log.warning("Temporal 未就绪，3 秒后再连：%s", exc)
                await asyncio.sleep(3)

    async def _start(self, workflow: Any, args: list[Any], workflow_id: str) -> None:
        await self.client.start_workflow(workflow, args=args, id=workflow_id, task_queue=CONTROL_QUEUE, id_reuse_policy=WorkflowIDReusePolicy.ALLOW_DUPLICATE)

    async def start_job(self, spec: dict[str, Any]) -> None:
        await self._start(JobWorkflow.run, [spec], spec["job_id"])

    async def start_subtitled(self, jobs: list[dict[str, Any]], rule: dict[str, Any]) -> None:
        await self._start(SubtitledWorkflow.run, [jobs, rule], f"subtitled-{jobs[0]['job_id']}")

    async def start_production(self, run_id: str, steps: list[dict[str, Any]]) -> None:
        await self._start(ProductionWorkflow.run, [run_id, steps], run_id)

    async def start_batch(self, batch_id: str, flows: list[dict[str, Any]]) -> None:
        """同一批再交一次，Temporal 认得已经交过，不会多开；上次失败/终止的可以重开补齐。"""
        with suppress(WorkflowAlreadyStartedError):
            await self.client.start_workflow(BatchWorkflow.run, args=[flows], id=batch_id, task_queue=CONTROL_QUEUE, id_reuse_policy=WorkflowIDReusePolicy.ALLOW_DUPLICATE_FAILED_ONLY)

    async def cancel(self, workflow_id: str) -> None:
        await self.client.get_workflow_handle(workflow_id).cancel()

    async def stop(self, workflow_id: str) -> None:
        """取消并等它真正停下。"""
        handle = self.client.get_workflow_handle(workflow_id)
        await handle.cancel()
        try:
            await handle.result()
        except WorkflowFailureError:
            pass  # 被取消的流程就是以“已取消”结束

    async def signal(self, run_id: str, name: str, *args: Any) -> None:
        await self.client.get_workflow_handle(run_id).signal(name, args=list(args))

    def worker_token(self, worker_id: str) -> str:
        """执行机只能领活和交活，一天有效，随心跳换新。"""
        return self.tokens.issue(worker_id, [f"{self.namespace}:write"], timedelta(days=1))

    async def _on_job(self, call: Callable[..., Any], request: Any) -> None:
        """刚提交的活可能还差一瞬间才进队，这时说找不到就等一下再发。"""
        for wait in (0.3, 0.6, 1.2, 0):
            try:
                await call(request)
                return
            except RPCError as exc:
                if exc.status != RPCStatusCode.NOT_FOUND or not wait:
                    raise
                await asyncio.sleep(wait)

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
