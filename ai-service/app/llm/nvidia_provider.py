"""NVIDIA NIM LLMProvider implementation (OpenAI-compatible REST, SSE streaming & Vision)."""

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

DEFAULT_NVIDIA_BASE_URL = "https://integrate.api.nvidia.com/v1"
DEFAULT_NVIDIA_MODEL = "nvidia/nemotron-3.5-super-vl-120b-a12b"
DEFAULT_KIMI_MODEL = "moonshotai/kimi-k3.1-pro"


class NvidiaProvider(LLMProvider):
    provider_name = "nvidia"

    def __init__(
        self,
        api_key: str,
        default_model: str = DEFAULT_NVIDIA_MODEL,
        base_url: str = DEFAULT_NVIDIA_BASE_URL,
        provider_name: str = "nvidia",
        thinking_kwarg: Optional[str] = None,
    ) -> None:
        self.provider_name = provider_name or "nvidia"
        if not api_key:
            key_hint = "KIMI_API_KEY / NVIDIA_API_KEY" if self.provider_name == "kimi" else "NVIDIA_API_KEY"
            raise LLMProviderError(self.provider_name, f"{key_hint} is missing", retryable=False)
        self._client = AsyncOpenAI(
            api_key=api_key,
            base_url=(base_url or DEFAULT_NVIDIA_BASE_URL).rstrip("/"),
        )
        self._default_model = default_model or DEFAULT_NVIDIA_MODEL
        self._thinking_kwarg = thinking_kwarg

    def _thinking_extra_body(self, model_name: str) -> dict:
        kw = self._thinking_kwarg
        if not kw:
            kw = "thinking" if "kimi" in (model_name or "").lower() else "enable_thinking"
        return {"chat_template_kwargs": {kw: False}}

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
                extra_body=self._thinking_extra_body(chosen),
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
                temperature=temperature if temperature is not None else 0.6,
                max_tokens=max_tokens,
                stream=True,
                timeout=timeout_seconds,
                extra_body=self._thinking_extra_body(chosen),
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
