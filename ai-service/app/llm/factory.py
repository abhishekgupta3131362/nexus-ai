"""Cached LLM provider factory with task-based model routing and fallback."""

from __future__ import annotations

from typing import Dict, Literal, Optional

from app.config.settings import get_settings
from app.llm.base import LLMProvider, LLMProviderError
from app.llm.gemini_provider import DEFAULT_GEMINI_MODEL, GoogleGeminiProvider
from app.llm.grok_provider import DEFAULT_GROK_MODEL, GrokProvider
from app.llm.openai_provider import DEFAULT_OPENAI_MODEL, OpenAIProvider

TaskKind = Literal["chat", "rewrite", "summarize", "extract"]

_PROVIDER_CACHE: Dict[str, LLMProvider] = {}


def _resolve_grok_key(settings) -> str:
    return (settings.groq_api_key or settings.grok_api_key or settings.xai_api_key or "").strip()


def _resolve_grok_base_url(settings) -> str:
    if settings.xai_api_key and not (settings.groq_api_key or settings.grok_api_key):
        return "https://api.x.ai/v1"
    return settings.grok_base_url


def get_llm_provider(preferred: Optional[str] = None) -> LLMProvider:
    settings = get_settings()
    choice = (preferred or settings.llm_provider or "auto").lower()
    cache_key = f"{choice}:{settings.llm_model}:{settings.grok_base_url}"
    cached = _PROVIDER_CACHE.get(cache_key)
    if cached is not None:
        return cached

    grok_key = _resolve_grok_key(settings)

    if choice in ("grok", "groq", "xai"):
        provider: LLMProvider = GrokProvider(
            api_key=grok_key,
            default_model=settings.llm_model or settings.grok_model or DEFAULT_GROK_MODEL,
            base_url=_resolve_grok_base_url(settings),
        )
    elif choice == "openai":
        provider = OpenAIProvider(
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
    elif grok_key:
        provider = GrokProvider(
            api_key=grok_key,
            default_model=settings.llm_model or settings.grok_model or DEFAULT_GROK_MODEL,
            base_url=_resolve_grok_base_url(settings),
        )
    elif settings.openai_api_key:
        provider = OpenAIProvider(
            api_key=settings.openai_api_key,
            default_model=settings.llm_model or DEFAULT_OPENAI_MODEL,
        )
    else:
        raise LLMProviderError(
            "none",
            "No LLM API key configured (set GEMINI_API_KEY, XAI_API_KEY/GROK_API_KEY, or OPENAI_API_KEY).",
            retryable=False,
        )

    _PROVIDER_CACHE[cache_key] = provider
    return provider


def route_model_for_task(provider: LLMProvider, task: TaskKind) -> str:
    settings = get_settings()
    if provider.provider_name == "grok":
        return settings.llm_model or settings.grok_model or DEFAULT_GROK_MODEL
    if provider.provider_name == "openai":
        if task in ("rewrite", "summarize"):
            return "gpt-4o-mini"
        return settings.llm_model or DEFAULT_OPENAI_MODEL
    return settings.llm_model or DEFAULT_GEMINI_MODEL
