from __future__ import annotations

from collections.abc import AsyncIterator, Mapping
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware

from backend.app.config import Settings, load_settings
from backend.app.core.catalog_service import CatalogService
from backend.app.core.mas_engine import MasEngine
from backend.app.core.review_service import ReviewService
from backend.app.routers import (
    advisory_router,
    catalog_router,
    health_router,
    models_router,
)
from backend.app.routers.advisory import TurnRateLimiter
from backend.app.services.advisory_service import AdvisoryService
from backend.app.services.model_registry import ModelRegistry


def create_app(
    settings: Settings | None = None,
    *,
    env: Mapping[str, str] | None = None,
    env_file: Path | None = None,
) -> FastAPI:
    resolved_settings = settings or load_settings(env_file=env_file, env=env)

    @asynccontextmanager
    async def lifespan(app_instance: FastAPI) -> AsyncIterator[None]:
        catalog_service = CatalogService(
            resolved_settings.catalog_path,
            max_candidates=resolved_settings.max_candidates,
            index_path=resolved_settings.catalog_index_path,
        )
        review_service = ReviewService(
            resolved_settings.reviews_path,
            model_dir=resolved_settings.absa_model_dir,
            index_path=resolved_settings.review_index_path,
            absa_max_concurrency=resolved_settings.absa_max_concurrency,
        )
        mas_engine = MasEngine(catalog_service, review_service)
        model_registry = ModelRegistry(resolved_settings, env=env, env_file=env_file)
        advisory_service = AdvisoryService(
            mas_engine,
            model_registry,
            max_sessions=resolved_settings.max_sessions,
            session_ttl_seconds=resolved_settings.session_ttl_seconds,
        )
        turn_rate_limiter = TurnRateLimiter(
            rate_per_minute=resolved_settings.turn_rate_limit_per_minute,
            burst=resolved_settings.turn_rate_limit_burst,
        )

        app_instance.state.settings = resolved_settings
        app_instance.state.catalog_service = catalog_service
        app_instance.state.review_service = review_service
        app_instance.state.mas_engine = mas_engine
        app_instance.state.model_registry = model_registry
        app_instance.state.advisory_service = advisory_service
        app_instance.state.turn_rate_limiter = turn_rate_limiter

        try:
            await run_in_threadpool(catalog_service.startup)
            await run_in_threadpool(
                review_service.startup,
                resolved_settings.preload_absa,
            )
            yield
        finally:
            await run_in_threadpool(review_service.shutdown)
            await run_in_threadpool(catalog_service.shutdown)

    app_instance = FastAPI(
        title="Adaptive Multi-Agent Laptop Storefront & Advisory API",
        version="1.0.0",
        lifespan=lifespan,
    )

    app_instance.add_middleware(
        CORSMiddleware,
        allow_origins=list(resolved_settings.cors_origins),
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app_instance.include_router(health_router)
    app_instance.include_router(models_router)
    app_instance.include_router(catalog_router)
    app_instance.include_router(advisory_router)

    return app_instance


app = create_app()
