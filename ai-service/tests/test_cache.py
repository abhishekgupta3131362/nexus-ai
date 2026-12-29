"""Unit tests for Redis cache layer with graceful in-memory fallback and O(1) version invalidation."""

from __future__ import annotations

from unittest.mock import MagicMock, patch

import redis

from app.core.cache import (
    cache_backend_mode,
    cache_bump_version,
    cache_delete,
    cache_get_json,
    cache_get_version,
    cache_set_json,
    reset_cache_state_for_test,
)


def test_cache_uses_redis_when_available():
    reset_cache_state_for_test()
    store: dict[str, str] = {}
    fake_redis = MagicMock()
    fake_redis.setex.side_effect = lambda k, _ttl, v: store.__setitem__(k, v)
    fake_redis.get.side_effect = lambda k: store.get(k)
    fake_redis.delete.side_effect = lambda k: store.pop(k, None)
    fake_redis.incr.side_effect = lambda k: (
        store.__setitem__(k, str(int(store.get(k, "1")) + 1)) or int(store[k])
    )
    fake_redis.expire.return_value = True

    with patch("app.core.cache.get_redis_client", return_value=fake_redis):
        persisted = cache_set_json("emb:abc", [0.1, 0.2], 60)
        assert persisted is True
        assert cache_backend_mode() == "redis"
        assert cache_get_json("emb:abc") == [0.1, 0.2]

        v1 = cache_get_version("rag:org-1")
        assert v1 == 1
        v2 = cache_bump_version("rag:org-1")
        assert v2 == 2

        cache_delete("emb:abc")
        assert cache_get_json("emb:abc") is None

    reset_cache_state_for_test()


def test_cache_falls_back_gracefully_when_redis_down_without_retrying_every_call():
    reset_cache_state_for_test()
    fake_redis = MagicMock()
    fake_redis.setex.side_effect = redis.ConnectionError("connection refused")
    fake_redis.get.side_effect = redis.ConnectionError("connection refused")

    with patch("app.core.cache.get_redis_client", return_value=fake_redis):
        persisted = cache_set_json("org_chunks:org-x", True, 60)
        assert persisted is False
        assert cache_backend_mode() == "memory"
        # Should read straight from memory fallback without hammering dead Redis
        assert cache_get_json("org_chunks:org-x") is True
        assert fake_redis.get.call_count == 0
        # Version bump still works cleanly in fallback mode
        assert cache_bump_version("rag:org-x") == 2

    reset_cache_state_for_test()
