"""Redis-backed provider cooldown circuit breaker (with automatic in-memory fallback)."""

from __future__ import annotations

import time
from typing import Dict, List, Optional, Tuple

from app.core.cache import cache_delete, cache_get_json, cache_set_json

_local_cooldowns: Dict[str, Tuple[float, str]] = {}


def classify_cooldown_seconds(error_text: str, *, is_image: bool = False) -> Tuple[float, str]:
    """Maps an upstream error string to an appropriate cooldown duration (seconds) & short reason."""
    lower = (error_text or "").lower()
    if any(
        tok in lower
        for tok in (
            "no credits",
            "insufficient_quota",
            "billing",
            "quota exhausted",
            "resource_exhausted",
            "paid billing",
        )
    ):
        return (1800.0, "quota/billing exhausted")
    if is_image and ("free limit reached" in lower or "402" in lower or "rate limit" in lower):
        return (45.0, "rate limit reached")
    if any(tok in lower for tok in ("503", "unavailable", "overloaded", "timed out", "timeout", "high demand")):
        return (60.0, "temporary overload/timeout")
    return (0.0, "")


def mark_cooldown(key: str, seconds: float, reason: str = "") -> None:
    if seconds <= 0:
        return
    clean_reason = reason or "cooling down"
    expires_wall = time.time() + seconds
    _local_cooldowns[key] = (time.monotonic() + seconds, clean_reason)
    cache_set_json(f"cooldown:{key}", {"expiresAt": expires_wall, "reason": clean_reason}, int(seconds))


def clear_cooldown(key: str) -> None:
    _local_cooldowns.pop(key, None)
    cache_delete(f"cooldown:{key}")


def clear_all_cooldowns() -> None:
    keys = list(_local_cooldowns.keys())
    _local_cooldowns.clear()
    for k in keys:
        cache_delete(f"cooldown:{k}")


def get_cooldown_reason(key: str) -> Optional[str]:
    entry = _local_cooldowns.get(key)
    if entry:
        expires_mono, reason = entry
        remaining = expires_mono - time.monotonic()
        if remaining > 0:
            return f"{reason} (skipped for {int(remaining)}s)"
        _local_cooldowns.pop(key, None)

    remote = cache_get_json(f"cooldown:{key}")
    if isinstance(remote, dict):
        expires_wall = float(remote.get("expiresAt") or 0)
        remaining = expires_wall - time.time()
        if remaining > 0:
            reason = str(remote.get("reason") or "cooling down")
            _local_cooldowns[key] = (time.monotonic() + remaining, reason)
            return f"{reason} (skipped for {int(remaining)}s)"
    return None


def filter_ready_keys(keys: List[str], namespace: str) -> Tuple[List[str], List[str]]:
    """Splits provider IDs into (ready_ids, skipped_error_descriptions)."""
    ready: List[str] = []
    skipped: List[str] = []
    for k in keys:
        reason = get_cooldown_reason(f"{namespace}:{k}")
        if reason:
            skipped.append(f"{k}: {reason}")
        else:
            ready.append(k)
    return ready, skipped
