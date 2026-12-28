"""Unit tests for xAI Grok LLMProvider wiring and factory routing."""

from __future__ import annotations

import pytest

from app.config.settings import get_settings
from app.llm import factory
from app.llm.base import LLMProviderError
from app.llm.grok_provider import GrokProvider


def _base_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AI_DATABASE_URL", "postgresql+psycopg://test:test@localhost:5432/test")
    monkeypatch.setenv("AI_REDIS_URL", "redis://localhost:6379/0")
    monkeypatch.setenv("CELERY_BROKER_URL", "redis://localhost:6379/1")
    monkeypatch.setenv("CELERY_RESULT_BACKEND", "redis://localhost:6379/2")
    monkeypatch.setenv("GEMINI_API_KEY", "")
    monkeypatch.setenv("OPENAI_API_KEY", "")
    monkeypatch.setenv("XAI_API_KEY", "")
    monkeypatch.setenv("GROK_API_KEY", "")
    monkeypatch.setenv("GROQ_API_KEY", "")
    monkeypatch.setenv("LLM_PROVIDER", "auto")
    monkeypatch.setenv("LLM_MODEL", "")
    factory._PROVIDER_CACHE.clear()
    get_settings.cache_clear()


def test_grok_provider_selected_with_xai_or_grok_key(monkeypatch: pytest.MonkeyPatch):
    _base_env(monkeypatch)
    monkeypatch.setenv("GROK_API_KEY", "xai-test-key-123")
    monkeypatch.setenv("LLM_PROVIDER", "grok")
    get_settings.cache_clear()

    provider = factory.get_llm_provider()
    assert isinstance(provider, GrokProvider)
    assert provider.provider_name == "grok"
    assert factory.route_model_for_task(provider, "chat") == "openai/gpt-oss-120b"


def test_grok_provider_auto_fallback(monkeypatch: pytest.MonkeyPatch):
    _base_env(monkeypatch)
    monkeypatch.setenv("XAI_API_KEY", "xai-auto-key-456")
    get_settings.cache_clear()

    provider = factory.get_llm_provider()
    assert isinstance(provider, GrokProvider)


def test_grok_provider_missing_key_raises(monkeypatch: pytest.MonkeyPatch):
    _base_env(monkeypatch)
    monkeypatch.setenv("LLM_PROVIDER", "grok")
    get_settings.cache_clear()

    with pytest.raises(LLMProviderError):
        factory.get_llm_provider()
