"""Optional Native Prefect 3 (`@flow` / `@task`) execution bridge when `orchestrator.backend == 'prefect3'`.

Note: Temporal (`orchestrator_bridge.py`) remains the default sole crash-recoverable durable
orchestrator per NARRALUME spec; this thin adapter enables native Prefect 3 flow/task execution
only when explicitly selected in `config/studio_settings.json`.
"""
from __future__ import annotations

import time
import uuid
from typing import Any, Callable


def execute_step_native_prefect3(
    workflow_id: str,
    step_name: str,
    capability: str,
    payload: dict[str, Any],
    handler_name: str,
    handler_fn: Callable[[dict[str, Any], int], dict[str, Any]],
    *,
    max_retries: int = 1,
) -> tuple[Any, dict[str, Any]]:
    """Run a registered stateless handler inside a real Prefect 3 `@flow` + `@task` with native retries."""
    import prefect
    from prefect import flow, task

    attempts_used = {"n": 0}
    retries = max(0, int(max_retries) - 1)

    @task(name=f"narralume-{step_name}", retries=retries, retry_delay_seconds=0)
    def _prefect_step_task(data: dict[str, Any]) -> Any:
        attempts_used["n"] += 1
        return handler_fn(data, attempts_used["n"])

    @flow(name=f"narralume-{workflow_id[:16]}-{step_name}")
    def _prefect_step_flow(data: dict[str, Any]) -> Any:
        return _prefect_step_task(data)

    t0 = time.perf_counter()
    out = _prefect_step_flow(payload)
    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    run_uid = f"prefect-{workflow_id[:12]}-{uuid.uuid4().hex[:8]}"
    meta = {
        "workflow_id": run_uid,
        "workflow_run_id": str(payload.get("workflow_run_id") or workflow_id),
        "step_name": step_name,
        "handler_name": handler_name,
        "capability": capability,
        "orchestrator_mode": "prefect3_native",
        "prefect_version": getattr(prefect, "__version__", "3.x"),
        "prefect_executed": True,
        "crash_recoverable_stateless": True,
        "step_executed": True,
        "attempts": attempts_used["n"] or 1,
        "elapsed_ms": elapsed_ms,
    }
    return out, meta
