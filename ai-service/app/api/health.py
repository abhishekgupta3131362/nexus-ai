from datetime import datetime, timezone

from fastapi import APIRouter
from fastapi.responses import JSONResponse

from app.config.settings import get_settings
from app.core.database import check_database_health
from app.core.redis_client import check_redis_health
from app.schemas.health import HealthResponse

router = APIRouter(tags=["Health"])


@router.get("/live")
async def liveness_check():
    """Lightweight liveness probe for container platforms (Render, Kubernetes)."""
    return {
        "status": "ok",
        "service": "nexus-ai-service",
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }


@router.get("/health", response_model=HealthResponse)
async def health_check():
    settings = get_settings()
    db_health = check_database_health()
    redis_health = check_redis_health()

    all_up = db_health["status"] == "up" and redis_health["status"] == "up"
    payload = HealthResponse(
        status="ok" if all_up else "error",
        service="nexus-ai-service",
        environment=settings.ai_service_env,
        timestamp=datetime.now(timezone.utc).isoformat(),
        dependencies={
            "database": db_health,
            "redis": redis_health,
        },
    )
    return JSONResponse(status_code=200 if all_up else 503, content=payload.model_dump(exclude_none=True))
