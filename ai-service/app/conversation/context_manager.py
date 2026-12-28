"""Token-budgeted conversation context window manager and rolling summarizer."""

from __future__ import annotations

from typing import Dict, List

from app.llm.base import LLMMessage, LLMProvider
from app.llm.factory import route_model_for_task
from app.prompts.loader import render_prompt


def format_history_block(history: List[Dict[str, str]], max_turns: int = 12, max_chars: int = 10000) -> str:
    """Selects recent turns within generous character/token budget so multi-turn context stays intact."""
    recent = history[-max_turns:] if max_turns > 0 else []
    lines: List[str] = []
    used = 0
    for turn in reversed(recent):
        role = str(turn.get("role", "USER")).upper()
        content = str(turn.get("content", "")).strip()
        if not content:
            continue
        line = f"{role}: {content[:2400]}"
        if used + len(line) > max_chars and lines:
            break
        lines.append(line)
        used += len(line)
    return "\n".join(reversed(lines)) if lines else "(No prior messages)"


async def maybe_summarize_history(
    provider: LLMProvider,
    existing_summary: str,
    history: List[Dict[str, str]],
    summarize_threshold: int = 12,
) -> str | None:
    """Produces a refreshed rolling summary when conversation exceeds threshold."""
    if len(history) < summarize_threshold:
        return None
    older_turns = history[:-6]
    block = format_history_block(older_turns, max_turns=20, max_chars=5000)
    prompt = render_prompt(
        "conversation/summarization.txt",
        existing_summary=existing_summary or "(none)",
        messages=block,
    )
    result = await provider.generate(
        messages=[LLMMessage(role="user", content=prompt)],
        model=route_model_for_task(provider, "summarize"),
        temperature=0.1,
        max_tokens=300,
    )
    return result.content.strip() or None
