"""Lightweight thread-safe in-memory cooldown registry for slow/exhausted AI providers."""

from __future__ import annotations

import time
from typing import Dict, List, Optional, Tuple

_cooldowns: Dict[str, Tuple[float, str]] = {}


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
    _cooldowns[key] = (time.monotonic() + seconds, reason or "cooling down")


def clear_cooldown(key: str) -> None:
    _cooldowns.pop(key, None)


def clear_all_cooldowns() -> None:
    _cooldowns.clear()


def get_cooldown_reason(key: str) -> Optional[str]:
    entry = _cooldowns.get(key)
    if not entry:
        return None
    expires_at, reason = entry
    remaining = expires_at - time.monotonic()
    if remaining <= 0:
        _cooldowns.pop(key, None)
        return None
    return f"{reason} (skipped for {int(remaining)}s)"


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
