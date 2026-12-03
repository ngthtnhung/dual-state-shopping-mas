from __future__ import annotations

from fastapi import APIRouter, Request
from fastapi.concurrency import run_in_threadpool

from backend.app.schemas.catalog import HealthResponse

router = APIRouter(prefix="/api", tags=["health"])


@router.get("/health", response_model=HealthResponse)
async def get_health(request: Request) -> HealthResponse:
    catalog_service = request.app.state.catalog_service
    review_service = request.app.state.review_service
    model_registry = request.app.state.model_registry

    ollama_reachable = await run_in_threadpool(model_registry.is_ollama_reachable)
    catalog_ready = bool(catalog_service.ready)
    reviews_ready = bool(review_service.ready)
    status = "ok" if (catalog_ready and reviews_ready) else "degraded"

    return HealthResponse(
        status=status,
        catalog_ready=catalog_ready,
        catalog_count=int(catalog_service.product_count),
        reviews_ready=reviews_ready,
        absa_loaded=bool(review_service.absa_loaded),
        ollama_reachable=bool(ollama_reachable),
    )
