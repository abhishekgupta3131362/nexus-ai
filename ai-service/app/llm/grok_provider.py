"""xAI Grok LLMProvider implementation (OpenAI-compatible REST & SSE streaming)."""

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

DEFAULT_GROK_BASE_URL = "https://api.groq.com/openai/v1"
DEFAULT_GROK_MODEL = "openai/gpt-oss-120b"


class GrokProvider(LLMProvider):
    provider_name = "grok"

    def __init__(
        self,
        api_key: str,
        default_model: str = DEFAULT_GROK_MODEL,
        base_url: str = DEFAULT_GROK_BASE_URL,
    ) -> None:
        if not api_key:
            raise LLMProviderError(
                self.provider_name,
                "XAI_API_KEY (or GROK_API_KEY) is missing",
                retryable=False,
            )
        self._client = AsyncOpenAI(api_key=api_key, base_url=base_url)
        self._default_model = default_model

    async def generate(
        self,
        messages: List[LLMMessage],
        model: Optional[str] = None,
        temperature: float = 0.2,
        max_tokens: int = 2048,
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
                model=chosen,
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
        max_tokens: int = 2048,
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
            async for event in stream:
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
                        model=chosen,
                    )
            yield LLMStreamChunk(
                done=True,
                provider=self.provider_name,
                model=chosen,
                usage=final_usage,
            )
        except Exception as exc:
            raise LLMProviderError(self.provider_name, str(exc), retryable=True) from exc
