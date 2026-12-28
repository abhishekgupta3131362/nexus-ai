from contextlib import asynccontextmanager
import logging

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.agents import router as agents_router
from app.api.chat import router as chat_router
from app.api.documents import router as documents_router
from app.api.health import router as health_router
from app.api.images import router as images_router
from app.api.rag import router as rag_router
from app.config.settings import get_settings
from app.core.database import dispose_engine
from app.core.exceptions import register_exception_handlers
from app.core.logging import configure_logging
from app.core.redis_client import close_redis_client

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    settings = get_settings()
    configure_logging(settings.ai_log_level)
    logger.info("NEXUS AI Service starting (env=%s)", settings.ai_service_env)
    yield
    dispose_engine()
    close_redis_client()
    logger.info("NEXUS AI Service shutdown complete")


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title="NEXUS AI Service",
        version="0.2.0",
        description="Internal FastAPI service for RAG, LangGraph agents, and async AI processing.",
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins_list,
        allow_credentials=True,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "X-Request-Id"],
    )

    register_exception_handlers(app)
    app.include_router(health_router)
    app.include_router(documents_router)
    app.include_router(agents_router)
    app.include_router(rag_router)
    app.include_router(chat_router)
    app.include_router(images_router)
    return app


app = create_app()
