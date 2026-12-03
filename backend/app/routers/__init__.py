from backend.app.routers.advisory import router as advisory_router
from backend.app.routers.catalog import router as catalog_router
from backend.app.routers.health import router as health_router
from backend.app.routers.models import router as models_router

__all__ = [
    "advisory_router",
    "catalog_router",
    "health_router",
    "models_router",
]
