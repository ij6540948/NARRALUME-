"""把本机接到主控的 Temporal：按机器池领任务，心跳、重试、暂停、取消都由 Temporal 处理。"""
from __future__ import annotations

import asyncio
import threading
from typing import Any, Callable

from temporalio import activity
from temporalio.client import Client
from temporalio.worker import Worker

JobRunner = Callable[[str, threading.Event], dict[str, Any]]


def build_execute_job(run_job: JobRunner):
    @activity.defn(name="execute_job")
    async def execute_job(job_id: str) -> dict[str, Any]:
        stop = threading.Event()
        task = asyncio.create_task(asyncio.to_thread(run_job, job_id, stop))
        try:
            while True:
                done, _ = await asyncio.wait({task}, timeout=5)
                if done:
                    return task.result()
                activity.heartbeat()
        except asyncio.CancelledError:
            stop.set()
            await asyncio.wait({task})
            raise

    return execute_job


async def connect(address: str, namespace: str, token: str) -> Client:
    return await Client.connect(address, namespace=namespace, api_key=token, tls=False)


async def serve(client: Client, task_queue: str, own_queue: str, run_job: JobRunner, together: int = 1) -> None:
    # 一块显卡同一时间只跑一个任务；不用显卡的杂活可以同时做几件，数量在 device_pools.json
    activities = [build_execute_job(run_job)]
    await asyncio.gather(
        Worker(client, task_queue=task_queue, activities=activities, max_concurrent_activities=together).run(),
        # 只能由这台电脑做的事（给它自己下模型）走它自己的队列，不占出片的位置
        Worker(client, task_queue=own_queue, activities=activities, max_concurrent_activities=1).run(),
    )
