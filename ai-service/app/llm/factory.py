"""Cached multi-provider LLM factory with safe per-provider model guards and automatic failover."""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional

from app.config.settings import Settings, get_settings
from app.llm.base import LLMProvider, LLMProviderError
from app.llm.gemini_provider import DEFAULT_GEMINI_MODEL, GoogleGeminiProvider
from app.llm.grok_provider import DEFAULT_GROK_MODEL, GrokProvider
from app.llm.nvidia_provider import DEFAULT_KIMI_MODEL, DEFAULT_NVIDIA_MODEL, NvidiaProvider
from app.llm.openai_provider import DEFAULT_OPENAI_MODEL, OpenAIProvider
from app.llm.openrouter_provider import DEFAULT_OPENROUTER_MODEL, OpenRouterProvider

TaskKind = Literal["chat", "rewrite", "summarize", "extract"]
DEFAULT_XAI_MODEL = "grok-3-mini"

_PROVIDER_CACHE: Dict[str, LLMProvider] = {}


def _resolve_grok_key(settings: Settings) -> str:
    return (settings.groq_api_key or settings.grok_api_key or settings.xai_api_key or "").strip()


def _resolve_grok_base_url(settings: Settings) -> str:
    if settings.xai_api_key and not (settings.groq_api_key or settings.grok_api_key):
        return "https://api.x.ai/v1"
    return settings.grok_base_url


def _is_xai_endpoint(base_url: str) -> bool:
    return "api.x.ai" in (base_url or "").lower()


def _resolve_kimi_key(settings: Settings) -> str:
    return (settings.kimi_api_key or settings.nvidia_api_key or "").strip()


def _safe_model_for_provider(provider_name: str, candidate_model: str, settings: Settings) -> str:
    """Prevents sending a Groq/OpenAI model ID to Gemini (or vice-versa)."""
    cand = (candidate_model or "").strip()
    if provider_name == "gemini":
        if cand.lower().startswith("gemini"):
            return cand
        return DEFAULT_GEMINI_MODEL
    if provider_name == "openai":
        if cand.lower().startswith(("gpt-", "o1", "o3", "o4")):
            return cand
        return DEFAULT_OPENAI_MODEL
    if provider_name == "openrouter":
        if cand and ("/" in cand or cand.lower().startswith("openrouter/")):
            return cand
        return (settings.openrouter_model or DEFAULT_OPENROUTER_MODEL).strip()
    if provider_name == "nvidia":
        if cand.lower().startswith("nvidia/"):
            return cand
        return (settings.nvidia_model or DEFAULT_NVIDIA_MODEL).strip()
    if provider_name == "kimi":
        if cand.lower().startswith("moonshotai/"):
            return cand
        return (settings.kimi_model or DEFAULT_KIMI_MODEL).strip()
    # grok / groq OpenAI-compatible endpoint
    base_url = _resolve_grok_base_url(settings)
    if _is_xai_endpoint(base_url):
        if cand.lower().startswith("grok"):
            return cand
        return DEFAULT_XAI_MODEL
    if cand and not cand.lower().startswith(("gemini", "claude")):
        return cand
    return settings.grok_model or DEFAULT_GROK_MODEL


def _build_provider(provider_id: str, settings: Settings) -> Optional[LLMProvider]:
    pid = provider_id.lower()
    if pid in ("grok", "groq", "xai"):
        key = _resolve_grok_key(settings)
        if not key:
            return None
        base_url = _resolve_grok_base_url(settings)
        model = _safe_model_for_provider("grok", settings.llm_model, settings)
        cache_key = f"grok:{base_url}:{model}:{key[-6:]}"
        if cache_key not in _PROVIDER_CACHE:
            _PROVIDER_CACHE[cache_key] = GrokProvider(api_key=key, default_model=model, base_url=base_url)
        return _PROVIDER_CACHE[cache_key]

    if pid == "nvidia":
        key = (settings.nvidia_api_key or "").strip()
        if not key:
            return None
        model = _safe_model_for_provider("nvidia", settings.llm_model, settings)
        base_url = (settings.nvidia_base_url or "https://integrate.api.nvidia.com/v1").strip()
        cache_key = f"nvidia:{base_url}:{model}:{key[-6:]}"
        if cache_key not in _PROVIDER_CACHE:
            _PROVIDER_CACHE[cache_key] = NvidiaProvider(api_key=key, default_model=model, base_url=base_url)
        return _PROVIDER_CACHE[cache_key]

    if pid == "kimi":
        key = _resolve_kimi_key(settings)
        if not key:
            return None
        model = _safe_model_for_provider("kimi", settings.llm_model, settings)
        base_url = (settings.kimi_base_url or settings.nvidia_base_url or "https://integrate.api.nvidia.com/v1").strip()
        cache_key = f"kimi:{base_url}:{model}:{key[-6:]}"
        if cache_key not in _PROVIDER_CACHE:
            _PROVIDER_CACHE[cache_key] = NvidiaProvider(
                api_key=key,
                default_model=model,
                base_url=base_url,
                provider_name="kimi",
                thinking_kwarg="thinking",
            )
        return _PROVIDER_CACHE[cache_key]

    if pid == "gemini":
        key = (settings.gemini_api_key or "").strip()
        if not key:
            return None
        model = _safe_model_for_provider("gemini", settings.llm_model, settings)
        cache_key = f"gemini:{model}:{key[-6:]}"
        if cache_key not in _PROVIDER_CACHE:
            _PROVIDER_CACHE[cache_key] = GoogleGeminiProvider(api_key=key, default_model=model)
        return _PROVIDER_CACHE[cache_key]

    if pid == "openai":
        key = (settings.openai_api_key or "").strip()
        if not key:
            return None
        model = _safe_model_for_provider("openai", settings.llm_model, settings)
        cache_key = f"openai:{model}:{key[-6:]}"
        if cache_key not in _PROVIDER_CACHE:
            _PROVIDER_CACHE[cache_key] = OpenAIProvider(api_key=key, default_model=model)
        return _PROVIDER_CACHE[cache_key]

    if pid == "openrouter":
        key = (settings.openrouter_api_key or "").strip()
        if not key:
            return None
        model = _safe_model_for_provider("openrouter", settings.llm_model, settings)
        cache_key = f"openrouter:{model}:{key[-6:]}"
        if cache_key not in _PROVIDER_CACHE:
            _PROVIDER_CACHE[cache_key] = OpenRouterProvider(
                api_key=key,
                default_model=model,
                site_url=settings.openrouter_site_url,
            )
        return _PROVIDER_CACHE[cache_key]

    return None


def list_available_providers() -> List[Dict[str, Any]]:
    """Returns safe metadata (no keys!) describing configured LLM providers for the UI selector."""
    settings = get_settings()
    grok_key = _resolve_grok_key(settings)
    grok_base = _resolve_grok_base_url(settings)
    is_xai = _is_xai_endpoint(grok_base)

    return [
        {
            "id": "groq" if not is_xai else "grok",
            "label": "xAI Grok" if is_xai else "Groq • GPT-OSS 120B",
            "model": _safe_model_for_provider("grok", settings.llm_model, settings),
            "available": bool(grok_key),
        },
        {
            "id": "nvidia",
            "label": "NVIDIA • Nemotron 3.5 Super VL 120B",
            "model": _safe_model_for_provider("nvidia", settings.llm_model, settings),
            "available": bool((settings.nvidia_api_key or "").strip()),
        },
        {
            "id": "kimi",
            "label": "Moonshot • Kimi K3.1 Pro",
            "model": _safe_model_for_provider("kimi", settings.llm_model, settings),
            "available": bool(_resolve_kimi_key(settings)),
        },
        {
            "id": "openrouter",
            "label": "OpenRouter • Unified / Free",
            "model": _safe_model_for_provider("openrouter", settings.llm_model, settings),
            "available": bool((settings.openrouter_api_key or "").strip()),
        },
        {
            "id": "gemini",
            "label": "Gemini 3.5 Flash Lite",
            "model": _safe_model_for_provider("gemini", settings.llm_model, settings),
            "available": bool((settings.gemini_api_key or "").strip()),
        },
        {
            "id": "openai",
            "label": "OpenAI • GPT-4o Mini",
            "model": _safe_model_for_provider("openai", settings.llm_model, settings),
            "available": bool((settings.openai_api_key or "").strip()),
        },
    ]


def get_llm_providers_chain(preferred: Optional[str] = None) -> List[LLMProvider]:
    """Returns ordered list of configured providers: primary choice first, then automatic fallbacks."""
    settings = get_settings()
    choice = (preferred or settings.llm_provider or "auto").lower()

    if choice in ("grok", "groq", "xai"):
        order = ["grok", "nvidia", "kimi", "gemini", "openrouter", "openai"]
    elif choice == "nvidia":
        order = ["nvidia", "kimi", "grok", "gemini", "openrouter", "openai"]
    elif choice == "kimi":
        order = ["kimi", "nvidia", "grok", "gemini", "openrouter", "openai"]
    elif choice == "openrouter":
        order = ["openrouter", "nvidia", "kimi", "grok", "gemini", "openai"]
    elif choice == "gemini":
        order = ["gemini", "nvidia", "kimi", "grok", "openrouter", "openai"]
    elif choice == "openai":
        order = ["openai", "nvidia", "kimi", "grok", "gemini", "openrouter"]
    else:
        # Auto mode prefers Groq/Grok (~300ms TTFT), then NVIDIA Nemotron 3.5 Super VL, Kimi K3.1 Pro, Gemini, OpenRouter, OpenAI
        order = ["grok", "nvidia", "kimi", "gemini", "openrouter", "openai"]

    chain: List[LLMProvider] = []
    for pid in order:
        built = _build_provider(pid, settings)
        if built is not None:
            chain.append(built)

    if not chain:
        raise LLMProviderError(
            "none",
            "No LLM API key configured (set GROQ_API_KEY/XAI_API_KEY, NVIDIA_API_KEY, OPENROUTER_API_KEY, GEMINI_API_KEY, or OPENAI_API_KEY).",
            retryable=False,
        )
    return chain


def get_llm_provider(preferred: Optional[str] = None) -> LLMProvider:
    settings = get_settings()
    choice = (preferred or settings.llm_provider or "auto").lower()
    if choice in ("grok", "groq", "xai"):
        built = _build_provider("grok", settings)
        if built is None:
            raise LLMProviderError("grok", "GROQ_API_KEY / XAI_API_KEY is missing", retryable=False)
        return built
    if choice == "nvidia":
        built = _build_provider("nvidia", settings)
        if built is None:
            raise LLMProviderError("nvidia", "NVIDIA_API_KEY is missing", retryable=False)
        return built
    if choice == "kimi":
        built = _build_provider("kimi", settings)
        if built is None:
            raise LLMProviderError("kimi", "KIMI_API_KEY / NVIDIA_API_KEY is missing", retryable=False)
        return built
    if choice == "openrouter":
        built = _build_provider("openrouter", settings)
        if built is None:
            raise LLMProviderError("openrouter", "OPENROUTER_API_KEY is missing", retryable=False)
        return built
    if choice == "gemini":
        built = _build_provider("gemini", settings)
        if built is None:
            raise LLMProviderError("gemini", "GEMINI_API_KEY is missing", retryable=False)
        return built
    if choice == "openai":
        built = _build_provider("openai", settings)
        if built is None:
            raise LLMProviderError("openai", "OPENAI_API_KEY is missing", retryable=False)
        return built
    return get_llm_providers_chain(preferred=None)[0]


def route_model_for_task(provider: LLMProvider, task: TaskKind) -> str:
    settings = get_settings()
    if provider.provider_name == "openai" and task in ("rewrite", "summarize"):
        return DEFAULT_OPENAI_MODEL
    return _safe_model_for_provider(provider.provider_name, settings.llm_model, settings)
