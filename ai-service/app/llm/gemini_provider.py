"""Google Gemini LLMProvider implementation supporting true streaming & token usage."""

from __future__ import annotations

import asyncio
from typing import AsyncIterator, List, Optional

from google import genai
from google.genai import types

from app.llm.base import (
    LLMMessage,
    LLMProvider,
    LLMProviderError,
    LLMResult,
    LLMStreamChunk,
    TokenUsage,
)

DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite"


class GoogleGeminiProvider(LLMProvider):
    provider_name = "gemini"

    def __init__(self, api_key: str, default_model: str = DEFAULT_GEMINI_MODEL) -> None:
        if not api_key:
            raise LLMProviderError(self.provider_name, "GEMINI_API_KEY is missing", retryable=False)
        self._client = genai.Client(api_key=api_key)
        self._default_model = default_model

    def _build_contents(self, messages: List[LLMMessage]) -> tuple[str | None, List[types.Content]]:
        system_parts: List[str] = []
        contents: List[types.Content] = []
        for msg in messages:
            if msg.role == "system":
                system_parts.append(msg.content)
            else:
                role = "model" if msg.role == "assistant" else "user"
                contents.append(
                    types.Content(role=role, parts=[types.Part.from_text(text=msg.content)])
                )
        return ("\n\n".join(system_parts) if system_parts else None), contents

    def _extract_usage(self, resp: object) -> TokenUsage:
        meta = getattr(resp, "usage_metadata", None)
        if not meta:
            return TokenUsage()
        inp = int(getattr(meta, "prompt_token_count", 0) or 0)
        out = int(getattr(meta, "candidates_token_count", 0) or 0)
        total = int(getattr(meta, "total_token_count", 0) or (inp + out))
        return TokenUsage(input_tokens=inp, output_tokens=out, total_tokens=total)

    async def generate(
        self,
        messages: List[LLMMessage],
        model: Optional[str] = None,
        temperature: float = 0.2,
        max_tokens: int = 4096,
        timeout_seconds: float = 45.0,
    ) -> LLMResult:
        chosen = model or self._default_model
        system_instruction, contents = self._build_contents(messages)
        config = types.GenerateContentConfig(
            temperature=temperature,
            max_output_tokens=max_tokens,
            system_instruction=system_instruction,
        )
        try:
            resp = await asyncio.wait_for(
                asyncio.to_thread(
                    self._client.models.generate_content,
                    model=chosen,
                    contents=contents,
                    config=config,
                ),
                timeout=timeout_seconds,
            )
            return LLMResult(
                content=(resp.text or "").strip(),
                provider=self.provider_name,
                model=chosen,
                usage=self._extract_usage(resp),
            )
        except asyncio.TimeoutError as exc:
            raise LLMProviderError(self.provider_name, "Gemini request timed out", retryable=True) from exc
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
        system_instruction, contents = self._build_contents(messages)
        config = types.GenerateContentConfig(
            temperature=temperature,
            max_output_tokens=max_tokens,
            system_instruction=system_instruction,
        )

        queue: asyncio.Queue[LLMStreamChunk | Exception | None] = asyncio.Queue()
        loop = asyncio.get_running_loop()

        def _worker() -> None:
            last_usage = TokenUsage()
            last_finish_reason: Optional[str] = None
            try:
                stream_iter = self._client.models.generate_content_stream(
                    model=chosen,
                    contents=contents,
                    config=config,
                )
                for chunk in stream_iter:
                    usage = self._extract_usage(chunk)
                    if usage.total_tokens > 0:
                        last_usage = usage
                    cands = getattr(chunk, "candidates", None)
                    if cands:
                        fr = getattr(cands[0], "finish_reason", None)
                        if fr is not None:
                            last_finish_reason = str(getattr(fr, "name", fr))
                    text = getattr(chunk, "text", None) or ""
                    if text:
                        loop.call_soon_threadsafe(
                            queue.put_nowait,
                            LLMStreamChunk(delta=text, provider=self.provider_name, model=chosen),
                        )
                loop.call_soon_threadsafe(
                    queue.put_nowait,
                    LLMStreamChunk(
                        delta="",
                        done=True,
                        provider=self.provider_name,
                        model=chosen,
                        usage=last_usage,
                        finish_reason=last_finish_reason,
                    ),
                )
            except Exception as exc:
                loop.call_soon_threadsafe(
                    queue.put_nowait,
                    LLMProviderError(self.provider_name, str(exc), retryable=True),
                )
            finally:
                loop.call_soon_threadsafe(queue.put_nowait, None)

        task = asyncio.create_task(asyncio.to_thread(_worker))
        try:
            while True:
                item = await asyncio.wait_for(queue.get(), timeout=timeout_seconds)
                if item is None:
                    break
                if isinstance(item, Exception):
                    raise item
                yield item
        finally:
            if not task.done():
                task.cancel()
