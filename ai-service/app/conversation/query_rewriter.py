"""Fast follow-up query resolver: skips LLM rewrite when query is already standalone."""

from __future__ import annotations

import logging
import re
from typing import Dict, List

from app.conversation.context_manager import format_history_block
from app.llm.base import LLMMessage, LLMProvider
from app.llm.factory import route_model_for_task
from app.prompts.loader import render_prompt

logger = logging.getLogger(__name__)

_FOLLOW_UP_RE = re.compile(
    r"\b(it|its|that|those|this|these|they|them|their|he|him|his|she|her|"
    r"more|else|above|previous|again|same|second|first|third|last|1st|2nd|3rd|next|"
    r"what about|how about|how many|tell me more|explain further|elaborate|continue|why|"
    r"iska|iske|iski|uska|uske|uski|batao|samjhao|agla|aur|pehla|dusra|teesra)\b",
    re.IGNORECASE,
)


def _needs_rewrite(query: str, history: List[Dict[str, str]]) -> bool:
    if not history:
        return False
    q = query.strip()
    words = q.split()
    if len(words) <= 4:
        return True
    return bool(_FOLLOW_UP_RE.search(q))


async def rewrite_follow_up_query(
    provider: LLMProvider,
    latest_query: str,
    history: List[Dict[str, str]],
    summary: str = "",
) -> str:
    """
    Rewrites follow-up queries into standalone retrieval queries.
    Uses a fast heuristic gate to skip the extra LLM round-trip for standalone queries
    (saving ~1–2s per turn).
    """
    if not _needs_rewrite(latest_query, history):
        return latest_query.strip()

    prompt = render_prompt(
        "conversation/query_rewriting.txt",
        summary=summary.strip() or "(none)",
        history=format_history_block(history, max_turns=4, max_chars=1600),
        query=latest_query.strip(),
    )
    try:
        res = await provider.generate(
            messages=[LLMMessage(role="user", content=prompt)],
            model=route_model_for_task(provider, "rewrite"),
            temperature=0.0,
            max_tokens=256,
            timeout_seconds=10.0,
        )
        rewritten = res.content.strip().strip('"').strip("'")
        return rewritten if rewritten else latest_query.strip()
    except Exception as exc:
        logger.warning("Query rewrite failed (%s); using original query", exc.__class__.__name__)
        return latest_query.strip()
