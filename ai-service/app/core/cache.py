"""Shared Redis cache with automatic bounded in-memory fallback and fast outage backoff."""

from __future__ import annotations

import json
import logging
import time
from typing import Any, Dict, Optional, Tuple

from app.core.redis_client import get_redis_client

logger = logging.getLogger(__name__)

_KEY_PREFIX = "rockai:"
_MAX_MEM_ENTRIES = 512
_REDIS_BACKOFF_SECONDS = 30.0

_mem_cache: Dict[str, Tuple[str, float]] = {}
_redis_down_until: float = 0.0


def _full_key(key: str) -> str:
    return f"{_KEY_PREFIX}{key}"


def _try_redis():
    global _redis_down_until
    if time.monotonic() < _redis_down_until:
        return None
    try:
        return get_redis_client()
    except Exception:
        _redis_down_until = time.monotonic() + _REDIS_BACKOFF_SECONDS
        return None


def _mark_redis_down(exc: Exception) -> None:
    global _redis_down_until
    if time.monotonic() >= _redis_down_until:
        logger.warning("Redis cache unreachable (%s); using in-memory fallback for %ss", exc.__class__.__name__, int(_REDIS_BACKOFF_SECONDS))
    _redis_down_until = time.monotonic() + _REDIS_BACKOFF_SECONDS


def reset_cache_state_for_test() -> None:
    global _redis_down_until
    _mem_cache.clear()
    _redis_down_until = 0.0


def cache_get_json(key: str) -> Optional[Any]:
    fk = _full_key(key)
    client = _try_redis()
    if client is not None:
        try:
            raw = client.get(fk)
            if raw is not None:
                return json.loads(raw)
            return None
        except Exception as exc:
            _mark_redis_down(exc)

    entry = _mem_cache.get(fk)
    if entry is None:
        return None
    raw, expires_at = entry
    if time.monotonic() >= expires_at:
        _mem_cache.pop(fk, None)
        return None
    try:
        return json.loads(raw)
    except Exception:
        _mem_cache.pop(fk, None)
        return None


def cache_set_json(key: str, value: Any, ttl_seconds: int) -> bool:
    """Stores JSON value with TTL. Returns True if persisted in Redis, False if fallback memory."""
    if ttl_seconds <= 0:
        return False
    fk = _full_key(key)
    raw = json.dumps(value, ensure_ascii=False)

    client = _try_redis()
    if client is not None:
        try:
            client.setex(fk, int(ttl_seconds), raw)
            return True
        except Exception as exc:
            _mark_redis_down(exc)

    if len(_mem_cache) >= _MAX_MEM_ENTRIES:
        _mem_cache.clear()
    _mem_cache[fk] = (raw, time.monotonic() + ttl_seconds)
    return False


def cache_delete(key: str) -> None:
    fk = _full_key(key)
    _mem_cache.pop(fk, None)
    client = _try_redis()
    if client is not None:
        try:
            client.delete(fk)
        except Exception as exc:
            _mark_redis_down(exc)


def cache_get_version(scope_key: str) -> int:
    val = cache_get_json(f"ver:{scope_key}")
    try:
        return int(val) if val is not None else 1
    except (TypeError, ValueError):
        return 1


def cache_bump_version(scope_key: str, ttl_seconds: int = 86400) -> int:
    """O(1) namespace invalidation without scanning/blocking Redis with KEYS."""
    fk = _full_key(f"ver:{scope_key}")
    client = _try_redis()
    if client is not None:
        try:
            next_ver = int(client.incr(fk))
            client.expire(fk, ttl_seconds)
            return next_ver
        except Exception as exc:
            _mark_redis_down(exc)

    cur = cache_get_version(scope_key) + 1
    cache_set_json(f"ver:{scope_key}", cur, ttl_seconds)
    return cur


def cache_backend_mode() -> str:
    return "memory" if time.monotonic() < _redis_down_until else "redis"
