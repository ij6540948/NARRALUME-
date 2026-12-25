"""执行机鉴权：配对后拿到令牌，之后每次领任务、交成果都要带上。"""
from __future__ import annotations

import hashlib

from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse

from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.orm import Session

from .db import get_db
from .helpers import load_config
from .models import PairingTokenModel

_bearer = HTTPBearer(auto_error=False)
_POOL_CFG = load_config("device_pools.json")
WORKER = _POOL_CFG["worker_tag"]  # 接口标签：执行机用得上的
TOKEN_MAX_AGE_DAYS = int(_POOL_CFG.get("token_max_age_days", 90))
_LOCAL_ORIGINS = {"127.0.0.1", "localhost", "::1"}


def paired_worker(request: Request, cred: HTTPAuthorizationCredentials | None = Depends(_bearer), db: Session = Depends(get_db)) -> str:
    digest = hashlib.sha256((cred.credentials if cred else "").encode()).hexdigest()
    token = db.scalar(select(PairingTokenModel).where(PairingTokenModel.token_sha256 == digest, PairingTokenModel.revoked.is_(False)))
    if token is None:
        raise HTTPException(status_code=401, detail={"code": "worker_not_paired", "message": "这台机器还没有和主控配对"})
    if token.created_at is not None:
        created = token.created_at if token.created_at.tzinfo else token.created_at.replace(tzinfo=timezone.utc)
        if datetime.now(timezone.utc) - created > timedelta(days=TOKEN_MAX_AGE_DAYS):
            raise HTTPException(status_code=401, detail={"code": "token_expired", "message": "配对令牌已过期，请重新配对"})
    if request.path_params.get("worker_id", token.worker_public_id) != token.worker_public_id:
        raise HTTPException(status_code=403, detail={"code": "wrong_worker", "message": "令牌不属于这台机器"})
    return token.worker_public_id


def _is_local(request: Request) -> bool:
    return request.client is not None and request.client.host in ("127.0.0.1", "::1", "testclient")


def lan_guard(request: Request, cred: HTTPAuthorizationCredentials | None = Depends(_bearer), db: Session = Depends(get_db)) -> None:
    """别的电脑只有配对过才能用接口，而且只能用标了 worker 的那几个；主控这台电脑自己打开页面不受影响，但拦住跨站请求。"""
    if not _is_local(request) and request.url.path not in {"/api/v1/health", "/api/v1/pairing/redeem"}:
        request.state.worker_id = paired_worker(request, cred, db)
        if WORKER not in request.scope["route"].tags:
            raise HTTPException(status_code=403, detail={"code": "not_for_workers", "message": "这件事只能在主控电脑上做"})
    elif _is_local(request) and request.method in {"POST", "PUT", "PATCH", "DELETE"}:
        if request.headers.get("sec-fetch-site", "").lower() == "cross-site":
            raise HTTPException(status_code=403, detail={"code": "csrf_blocked", "message": "已拒绝来自其他网站的跨站请求"})
        origin = request.headers.get("origin")
        if origin:
            host = (urlparse(origin).hostname or "").lower()
            if host not in _LOCAL_ORIGINS:
                raise HTTPException(status_code=403, detail={"code": "csrf_blocked", "message": "已拒绝来自非本机来源的跨站请求"})


def local_only(request: Request) -> None:
    if not _is_local(request):
        raise HTTPException(status_code=403, detail={"code": "local_only", "message": "配对码只能在主控电脑上查看"})
