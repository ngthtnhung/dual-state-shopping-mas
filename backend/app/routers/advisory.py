from __future__ import annotations

import math
import threading
import time

from fastapi import APIRouter, Body, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool

from backend.app.schemas.advisory import SessionCreateRequest, SessionDTO, TurnCreateRequest, TurnDTO
from backend.app.schemas.models import ModelSelectRequest, ModelSwitchResponseDTO
from backend.app.services.advisory_service import SessionBusyError, SessionCapacityError, SessionNotFoundError

router = APIRouter(prefix="/api", tags=["advisory"])


class TurnRateLimiter:
    """Lightweight in-memory per-IP token bucket limiter for expensive advisory turns."""

    def __init__(self, rate_per_minute: float = 60.0, burst: int = 30) -> None:
        self.rate_per_minute = max(0.0, float(rate_per_minute))
        self.burst = max(1, int(burst))
        self._lock = threading.Lock()
        self._buckets: dict[str, tuple[float, float]] = {}

    def allow(self, key: str) -> tuple[bool, float]:
        if self.rate_per_minute <= 0.0:
            return True, 0.0
        rate_per_sec = self.rate_per_minute / 60.0
        now = time.monotonic()
        with self._lock:
            tokens, last = self._buckets.get(key, (float(self.burst), now))
            elapsed = max(0.0, now - last)
            tokens = min(float(self.burst), tokens + elapsed * rate_per_sec)
            if tokens >= 1.0:
                self._buckets[key] = (tokens - 1.0, now)
                if len(self._buckets) > 1024:
                    cutoff = now - 300.0
                    stale = [k for k, (_, ts) in self._buckets.items() if ts < cutoff]
                    for k in stale:
                        self._buckets.pop(k, None)
                return True, 0.0
            self._buckets[key] = (tokens, now)
            retry_after = (1.0 - tokens) / rate_per_sec if rate_per_sec > 0 else 1.0
            return False, retry_after


@router.post(
    "/sessions",
    response_model=SessionDTO,
    status_code=201,
    responses={
        503: {
            "description": "All session slots are processing turns.",
            "headers": {"Retry-After": {"schema": {"type": "integer"}, "description": "Seconds to wait"}},
        },
    },
)
async def create_session(
    request: Request,
    body: SessionCreateRequest = Body(default_factory=SessionCreateRequest),
) -> SessionDTO:
    advisory_service = request.app.state.advisory_service
    try:
        return await run_in_threadpool(
            advisory_service.create_session,
            provider=body.provider,
            model=body.model,
            preset_id=body.preset_id,
        )
    except SessionCapacityError as exc:
        raise HTTPException(status_code=503, detail=str(exc), headers={"Retry-After": "5"}) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.get("/sessions/{session_id}", response_model=SessionDTO)
async def get_session(request: Request, session_id: str) -> SessionDTO:
    advisory_service = request.app.state.advisory_service
    try:
        return await run_in_threadpool(advisory_service.get_session, session_id)
    except SessionNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.delete("/sessions/{session_id}", status_code=204)
async def delete_session(request: Request, session_id: str) -> Response:
    advisory_service = request.app.state.advisory_service
    try:
        await run_in_threadpool(advisory_service.delete_session, session_id)
    except SessionNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return Response(status_code=204)


@router.patch("/sessions/{session_id}/model", response_model=ModelSwitchResponseDTO)
async def switch_session_model(
    request: Request,
    session_id: str,
    body: ModelSelectRequest,
) -> ModelSwitchResponseDTO:
    advisory_service = request.app.state.advisory_service
    try:
        return await run_in_threadpool(
            advisory_service.switch_model,
            session_id,
            provider=body.provider,
            model=body.model,
            preset_id=body.preset_id,
        )
    except SessionNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.post("/sessions/{session_id}/turns", response_model=TurnDTO)
async def post_turn(
    request: Request,
    session_id: str,
    body: TurnCreateRequest,
) -> TurnDTO:
    limiter: TurnRateLimiter | None = getattr(request.app.state, "turn_rate_limiter", None)
    if limiter is not None:
        client_ip = request.client.host if request.client else "unknown"
        allowed, retry_after = limiter.allow(client_ip)
        if not allowed:
            retry_seconds = max(1, int(math.ceil(retry_after)))
            raise HTTPException(
                status_code=429,
                detail="Too many advisory requests. Please wait before sending another turn.",
                headers={"Retry-After": str(retry_seconds)},
            )
    advisory_service = request.app.state.advisory_service
    try:
        return await run_in_threadpool(
            advisory_service.run_turn,
            session_id,
            message=body.message,
            clarification_attribute=body.clarification_attribute,
            response_language=body.response_language,
            new_request=body.new_request,
            provider=body.provider,
            model=body.model,
            preset_id=body.preset_id,
        )
    except SessionNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except SessionBusyError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
