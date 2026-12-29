"""Unit tests for OpenRouter unified LLM provider integration."""

from __future__ import annotations

from app.config.settings import get_settings
from app.llm.factory import _PROVIDER_CACHE, get_llm_providers_chain, list_available_providers


def test_openrouter_listed_without_leaking_key(monkeypatch):
    monkeypatch.setenv("OPENROUTER_API_KEY", "sk-or-super-secret-key")
    monkeypatch.setenv("GROQ_API_KEY", "")
    monkeypatch.setenv("GROK_API_KEY", "")
    monkeypatch.setenv("XAI_API_KEY", "")
    monkeypatch.setenv("GEMINI_API_KEY", "")
    monkeypatch.setenv("OPENAI_API_KEY", "")
    get_settings.cache_clear()
    _PROVIDER_CACHE.clear()

    providers = list_available_providers()
    assert "sk-or-super-secret-key" not in str(providers)
    or_entry = next(p for p in providers if p["id"] == "openrouter")
    assert or_entry["available"] is True
    assert or_entry["model"] == "openrouter/free"

    chain = get_llm_providers_chain("auto")
    assert chain[0].provider_name == "openrouter"

    get_settings.cache_clear()
    _PROVIDER_CACHE.clear()


def test_auto_chain_prefers_groq_before_openrouter(monkeypatch):
    monkeypatch.setenv("GROQ_API_KEY", "gsk-test-123456")
    monkeypatch.setenv("OPENROUTER_API_KEY", "sk-or-test-123456")
    monkeypatch.setenv("GEMINI_API_KEY", "gm-test-123456")
    monkeypatch.setenv("OPENAI_API_KEY", "")
    get_settings.cache_clear()
    _PROVIDER_CACHE.clear()

    chain = get_llm_providers_chain("auto")
    names = [p.provider_name for p in chain]
    assert names == ["grok", "openrouter", "gemini"]

    get_settings.cache_clear()
    _PROVIDER_CACHE.clear()
