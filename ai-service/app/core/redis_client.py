"""Redis client wrapper and health check helper."""

from __future__ import annotations

import logging
import time
from typing import Any, Dict, Optional

import redis

from app.config.settings import get_settings

logger = logging.getLogger(__name__)

_redis_client: Optional[redis.Redis] = None


def get_redis_client() -> redis.Redis:
    global _redis_client
    if _redis_client is None:
        settings = get_settings()
        _redis_client = redis.Redis.from_url(
            settings.ai_redis_url,
            decode_responses=True,
            socket_connect_timeout=1.5,
            socket_timeout=1.5,
            health_check_interval=30,
        )
    return _redis_client


def close_redis_client() -> None:
    global _redis_client
    if _redis_client is not None:
        _redis_client.close()
        _redis_client = None
        logger.info("Redis client closed")


def check_redis_health() -> Dict[str, Any]:
    start = time.perf_counter()
    try:
        client = get_redis_client()
        ok = bool(client.ping())
        return {
            "status": "up" if ok else "down",
            "latencyMs": round((time.perf_counter() - start) * 1000, 2),
        }
    except Exception as exc:
        logger.warning("Redis health check failed: %s", exc.__class__.__name__)
        return {
            "status": "down",
            "latencyMs": round((time.perf_counter() - start) * 1000, 2),
        }
