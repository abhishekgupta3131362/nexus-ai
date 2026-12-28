from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import AsyncIterator, Dict, List, Literal, Optional

MessageRole = Literal["system", "user", "assistant"]


@dataclass
class LLMMessage:
    role: MessageRole
    content: str


@dataclass
class TokenUsage:
    input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0


@dataclass
class LLMResult:
    content: str
    provider: str
    model: str
    usage: TokenUsage = field(default_factory=TokenUsage)


@dataclass
class LLMStreamChunk:
    delta: str = ""
    done: bool = False
    provider: str = ""
    model: str = ""
    usage: Optional[TokenUsage] = None
    finish_reason: Optional[str] = None


class LLMProviderError(Exception):
    def __init__(self, provider: str, message: str, retryable: bool = False) -> None:
        super().__init__(message)
        self.provider = provider
        self.message = message
        self.retryable = retryable


class LLMProvider(ABC):
    provider_name: str

    @abstractmethod
    async def generate(
        self,
        messages: List[LLMMessage],
        model: Optional[str] = None,
        temperature: float = 0.2,
        max_tokens: int = 2048,
        timeout_seconds: float = 45.0,
    ) -> LLMResult:
        """Generates a complete response."""

    @abstractmethod
    def stream(
        self,
        messages: List[LLMMessage],
        model: Optional[str] = None,
        temperature: float = 0.2,
        max_tokens: int = 2048,
        timeout_seconds: float = 60.0,
    ) -> AsyncIterator[LLMStreamChunk]:
        """Streams normalized response deltas and final token usage."""

    def count_approx_tokens(self, text: str) -> int:
        return max(1, int(len(text.split()) * 1.3))
