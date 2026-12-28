"""Cached LLM provider factory with task-based model routing and fallback."""

from __future__ import annotations

from typing import Dict, Literal, Optional

from app.config.settings import get_settings
from app.llm.base import LLMProvider, LLMProviderError
from app.llm.gemini_provider import DEFAULT_GEMINI_MODEL, GoogleGeminiProvider
from app.llm.openai_provider import DEFAULT_OPENAI_MODEL, OpenAIProvider

TaskKind = Literal["chat", "rewrite", "summarize", "extract"]

_PROVIDER_CACHE: Dict[str, LLMProvider] = {}


def get_llm_provider(preferred: Optional[str] = None) -> LLMProvider:
    settings = get_settings()
    choice = (preferred or settings.llm_provider or "auto").lower()
    cache_key = f"{choice}:{settings.llm_model}"
    cached = _PROVIDER_CACHE.get(cache_key)
    if cached is not None:
        return cached

    if choice == "openai":
        provider: LLMProvider = OpenAIProvider(
            api_key=settings.openai_api_key,
            default_model=settings.llm_model or DEFAULT_OPENAI_MODEL,
        )
    elif choice == "gemini":
        provider = GoogleGeminiProvider(
            api_key=settings.gemini_api_key,
            default_model=settings.llm_model or DEFAULT_GEMINI_MODEL,
        )
    elif settings.gemini_api_key:
        provider = GoogleGeminiProvider(
            api_key=settings.gemini_api_key,
            default_model=settings.llm_model or DEFAULT_GEMINI_MODEL,
        )
    elif settings.openai_api_key:
        provider = OpenAIProvider(
            api_key=settings.openai_api_key,
            default_model=settings.llm_model or DEFAULT_OPENAI_MODEL,
        )
    else:
        raise LLMProviderError("none", "No LLM API key configured (set GEMINI_API_KEY or OPENAI_API_KEY).", retryable=False)

    _PROVIDER_CACHE[cache_key] = provider
    return provider


def route_model_for_task(provider: LLMProvider, task: TaskKind) -> str:
    settings = get_settings()
    if provider.provider_name == "openai":
        if task in ("rewrite", "summarize"):
            return "gpt-4o-mini"
        return settings.llm_model or DEFAULT_OPENAI_MODEL
    return settings.llm_model or DEFAULT_GEMINI_MODEL
