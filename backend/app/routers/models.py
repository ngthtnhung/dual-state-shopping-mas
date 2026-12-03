from __future__ import annotations

from fastapi import APIRouter, Request
from fastapi.concurrency import run_in_threadpool

from backend.app.schemas.models import ModelsResponseDTO

router = APIRouter(prefix="/api", tags=["models"])


@router.get("/models", response_model=ModelsResponseDTO)
async def list_models(request: Request) -> ModelsResponseDTO:
    model_registry = request.app.state.model_registry
    return await run_in_threadpool(model_registry.list_models)
