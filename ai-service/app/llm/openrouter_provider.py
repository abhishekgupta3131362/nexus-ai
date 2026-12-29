"""OpenRouter unified LLMProvider implementation (OpenAI-compatible REST & SSE streaming)."""

from __future__ import annotations

from typing import AsyncIterator, List, Optional

from openai import AsyncOpenAI

from app.llm.base import (
    LLMMessage,
    LLMProvider,
    LLMProviderError,
    LLMResult,
    LLMStreamChunk,
    TokenUsage,
)

DEFAULT_OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1"
DEFAULT_OPENROUTER_MODEL = "openrouter/free"


class OpenRouterProvider(LLMProvider):
    provider_name = "openrouter"

    def __init__(
        self,
        api_key: str,
        default_model: str = DEFAULT_OPENROUTER_MODEL,
        site_url: str = "https://nexus-ai-frontend-haen.onrender.com",
        app_title: str = "RockAI",
    ) -> None:
        if not api_key:
            raise LLMProviderError(self.provider_name, "OPENROUTER_API_KEY is missing", retryable=False)
        self._client = AsyncOpenAI(
            api_key=api_key,
            base_url=DEFAULT_OPENROUTER_BASE_URL,
            default_headers={
                "HTTP-Referer": site_url,
                "X-Title": app_title,
            },
        )
        self._default_model = default_model or DEFAULT_OPENROUTER_MODEL

    async def generate(
        self,
        messages: List[LLMMessage],
        model: Optional[str] = None,
        temperature: float = 0.2,
        max_tokens: int = 4096,
        timeout_seconds: float = 45.0,
    ) -> LLMResult:
        chosen = model or self._default_model
        try:
            resp = await self._client.chat.completions.create(
                model=chosen,
                messages=[{"role": m.role, "content": m.content} for m in messages],
                temperature=temperature,
                max_tokens=max_tokens,
                timeout=timeout_seconds,
            )
            usage = resp.usage
            return LLMResult(
                content=(resp.choices[0].message.content or "").strip(),
                provider=self.provider_name,
                model=getattr(resp, "model", None) or chosen,
                usage=TokenUsage(
                    input_tokens=usage.prompt_tokens if usage else 0,
                    output_tokens=usage.completion_tokens if usage else 0,
                    total_tokens=usage.total_tokens if usage else 0,
                ),
            )
        except Exception as exc:
            raise LLMProviderError(self.provider_name, str(exc), retryable=True) from exc

    async def stream(
        self,
        messages: List[LLMMessage],
        model: Optional[str] = None,
        temperature: float = 0.2,
        max_tokens: int = 4096,
        timeout_seconds: float = 60.0,
    ) -> AsyncIterator[LLMStreamChunk]:
        chosen = model or self._default_model
        try:
            stream = await self._client.chat.completions.create(
                model=chosen,
                messages=[{"role": m.role, "content": m.content} for m in messages],
                temperature=temperature,
                max_tokens=max_tokens,
                stream=True,
                stream_options={"include_usage": True},
                timeout=timeout_seconds,
            )
            final_usage = TokenUsage()
            resolved_model = chosen
            async for event in stream:
                if getattr(event, "model", None):
                    resolved_model = str(event.model)
                if event.usage:
                    final_usage = TokenUsage(
                        input_tokens=event.usage.prompt_tokens,
                        output_tokens=event.usage.completion_tokens,
                        total_tokens=event.usage.total_tokens,
                    )
                if event.choices and event.choices[0].delta.content:
                    yield LLMStreamChunk(
                        delta=event.choices[0].delta.content,
                        provider=self.provider_name,
                        model=resolved_model,
                    )
            yield LLMStreamChunk(
                done=True,
                provider=self.provider_name,
                model=resolved_model,
                usage=final_usage,
            )
        except Exception as exc:
            raise LLMProviderError(self.provider_name, str(exc), retryable=True) from exc
