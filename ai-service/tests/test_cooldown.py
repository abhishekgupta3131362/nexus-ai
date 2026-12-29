"""Unit tests for provider cooldown circuit breaker."""

from app.core.cooldown import (
    classify_cooldown_seconds,
    clear_all_cooldowns,
    clear_cooldown,
    filter_ready_keys,
    get_cooldown_reason,
    mark_cooldown,
)


def test_classify_cooldown_durations():
    secs, reason = classify_cooldown_seconds("Error 429: You have no credits remaining.", is_image=True)
    assert secs == 1800.0 and "quota" in reason

    secs2, reason2 = classify_cooldown_seconds("503 UNAVAILABLE high demand", is_image=False)
    assert secs2 == 60.0 and "overload" in reason2

    secs3, reason3 = classify_cooldown_seconds("free limit reached", is_image=True)
    assert secs3 == 45.0 and "rate limit" in reason3

    secs4, _ = classify_cooldown_seconds("random validation error", is_image=False)
    assert secs4 == 0.0


def test_mark_filter_and_clear_cooldown():
    clear_all_cooldowns()
    mark_cooldown("img:openai", 600.0, "quota/billing exhausted")
    assert get_cooldown_reason("img:openai") is not None
    ready, skipped = filter_ready_keys(["openai", "pollinations"], "img")
    assert ready == ["pollinations"]
    assert len(skipped) == 1 and "openai" in skipped[0]
    clear_cooldown("img:openai")
    assert get_cooldown_reason("img:openai") is None
    clear_all_cooldowns()
