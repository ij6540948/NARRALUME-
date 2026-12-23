"""把本机接到主控的 Temporal：守着主控指的那条队领活，心跳、重试、暂停、取消都由 Temporal 处理。"""
from __future__ import annotations

import asyncio
import logging
import threading
from datetime import timedelta
from typing import Any, Callable

from temporalio import activity
from temporalio.client import Client
from temporalio.exceptions import ApplicationError
from temporalio.worker import Worker

JobRunner = Callable[[str, threading.Event], dict[str, Any]]
AskQueue = Callable[[int, str | None], str | None]


def build_execute_job(run_job: JobRunner, idle: asyncio.Event, closing: asyncio.Event):
    @activity.defn(name="execute_job")
    async def execute_job(job_id: str) -> dict[str, Any]:
        stop = threading.Event()
        idle.clear()
        task = asyncio.create_task(asyncio.to_thread(run_job, job_id, stop))
        try:
            while not closing.is_set():
                done, _ = await asyncio.wait({task}, timeout=5)
                if done:
                    return task.result()
                activity.heartbeat()
            stop.set()
            await asyncio.wait({task})
            raise ApplicationError("这台电脑的程序关了，换一台或等它回来再做")
        except asyncio.CancelledError:
            stop.set()
            await asyncio.wait({task})
            raise
        finally:
            idle.set()

    return execute_job


async def connect(address: str, namespace: str, token: str) -> Client:
    return await Client.connect(address, namespace=namespace, api_key=token, tls=False)


async def _watch(client: Client, slot: int, ask: AskQueue, run_job: JobRunner, closing: asyncio.Event) -> None:
    """一次只守一条队、只做一件；手上做完了才问要不要换。换之前先不接新的，已经接到手的做完。"""
    idle, now, running = asyncio.Event(), None, None
    idle.set()
    worker: Worker | None = None
    while True:
        await idle.wait()
        try:
            queue = await asyncio.to_thread(ask, slot, now)
        except Exception:
            logging.exception("没问到该守哪条队，稍后再问")
            queue = None
        if queue and queue != now:
            if worker and running:
                await worker.shutdown()
                await running
            worker = Worker(client, task_queue=queue, activities=[build_execute_job(run_job, idle, closing)], max_concurrent_activities=1, graceful_shutdown_timeout=timedelta(days=1))
            running, now = asyncio.create_task(worker.run()), queue
        if running and running.done():
            running.result()  # 接不上调度服务这类大毛病，照实报出来
        await asyncio.sleep(2)


async def serve(clients: list[Client], own_queue: str, ask: AskQueue, run_job: JobRunner) -> None:
    """一条连接就是一个位子：一块显卡只有一个，同一时间只跑一个任务；不用显卡的杂活可以有几个，数量在 device_pools.json。"""
    closing, idle = asyncio.Event(), asyncio.Event()
    try:
        await asyncio.gather(
            *(_watch(client, slot, ask, run_job, closing) for slot, client in enumerate(clients)),
            # 只能由这台电脑做的事（给它自己下模型）走它自己的队列，不占出片的位置
            Worker(clients[0], task_queue=own_queue, activities=[build_execute_job(run_job, idle, closing)], max_concurrent_activities=1).run(),
        )
    finally:
        closing.set()
