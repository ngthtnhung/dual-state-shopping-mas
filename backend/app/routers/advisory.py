from __future__ import annotations

from fastapi import APIRouter, Body, HTTPException, Request
from fastapi.concurrency import run_in_threadpool

from backend.app.schemas.advisory import SessionCreateRequest, SessionDTO, TurnCreateRequest, TurnDTO
from backend.app.schemas.models import ModelSelectRequest, ModelSwitchResponseDTO
from backend.app.services.advisory_service import SessionNotFoundError

router = APIRouter(prefix="/api", tags=["advisory"])


@router.post("/sessions", response_model=SessionDTO, status_code=201)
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
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.get("/sessions/{session_id}", response_model=SessionDTO)
async def get_session(request: Request, session_id: str) -> SessionDTO:
    advisory_service = request.app.state.advisory_service
    try:
        return await run_in_threadpool(advisory_service.get_session, session_id)
    except SessionNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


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
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
