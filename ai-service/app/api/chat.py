"""Normalized SSE streaming conversational RAG endpoint."""

from __future__ import annotations

import asyncio
import json
import logging
import time
from typing import Any, AsyncIterator, Dict, List, Literal, Optional

from fastapi import APIRouter, Header, HTTPException, Request, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from app.config.settings import get_settings
from app.conversation.citation_validator import validate_citations
from app.conversation.context_manager import format_history_block, maybe_summarize_history
from app.conversation.query_rewriter import rewrite_follow_up_query
from app.core.cooldown import (
    classify_cooldown_seconds,
    clear_cooldown,
    get_cooldown_reason,
    mark_cooldown,
)
from app.llm.base import LLMMessage, LLMProviderError
from app.llm.factory import get_llm_providers_chain, list_available_providers, route_model_for_task
from app.prompts.loader import load_prompt, render_prompt
from app.rag.service import org_has_indexed_chunks, retrieve_hybrid_chunks

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/internal/v1/chat", tags=["Conversational RAG (Internal)"])


class HistoryTurn(BaseModel):
    role: Literal["USER", "ASSISTANT", "SYSTEM", "TOOL"]
    content: str


class StreamChatRequest(BaseModel):
    conversationId: str
    messageId: str
    organizationId: str
    query: str = Field(..., min_length=1, max_length=4000)
    history: List[HistoryTurn] = Field(default_factory=list)
    summary: str = ""
    mode: Literal["hybrid", "semantic", "keyword"] = "hybrid"
    topK: int = Field(default=6, ge=1, le=12)
    allowGeneralKnowledge: Optional[bool] = None
    provider: Optional[str] = None
    model: Optional[str] = None
    imageDataUrl: Optional[str] = Field(default=None, max_length=7_000_000)
    requestId: Optional[str] = None


def _sse(event: str, data: Dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def _check_secret(x_internal_secret: Optional[str]) -> None:
    settings = get_settings()
    if settings.internal_service_secret and x_internal_secret != settings.internal_service_secret:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid internal service secret")


async def _stream_conversational_rag(
    request: Request,
    payload: StreamChatRequest,
) -> AsyncIterator[str]:
    settings = get_settings()
    started = time.perf_counter()
    first_token_ms: Optional[int] = None
    accumulated = ""
    allow_general = (
        payload.allowGeneralKnowledge
        if payload.allowGeneralKnowledge is not None
        else settings.grounding_allow_general_knowledge
    )

    yield _sse(
        "message_started",
        {
            "conversationId": payload.conversationId,
            "messageId": payload.messageId,
            "mode": payload.mode,
        },
    )

    # 0. Fast Vision path when user pastes a screenshot directly into chat
    if payload.imageDataUrl and payload.imageDataUrl.startswith("data:image/"):
        import base64
        import re as _re
        from google import genai as _genai
        from google.genai import types as _types

        match = _re.match(r"^data:(image/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$", payload.imageDataUrl)
        if not match:
            yield _sse("error", {"code": "INVALID_IMAGE", "message": "Pasted image must be a valid PNG/JPEG/WEBP data URL."})
            return
        if not (settings.gemini_api_key or "").strip():
            yield _sse("error", {"code": "VISION_NOT_CONFIGURED", "message": "GEMINI_API_KEY is required on ai-service to analyze pasted screenshots."})
            return

        mime_type, b64_payload = match.group(1), match.group(2)
        raw_bytes = base64.b64decode(b64_payload)
        sys_prompt = load_prompt("system/rag_assistant.txt")
        vis_model = "gemini-3.5-flash-lite"

        try:
            client = _genai.Client(api_key=settings.gemini_api_key)
            resp = await asyncio.wait_for(
                asyncio.to_thread(
                    client.models.generate_content,
                    model=vis_model,
                    contents=[
                        _types.Content(
                            role="user",
                            parts=[
                                _types.Part.from_text(text=payload.query),
                                _types.Part.from_bytes(data=raw_bytes, mime_type=mime_type),
                            ],
                        )
                    ],
                    config=_types.GenerateContentConfig(
                        system_instruction=sys_prompt,
                        temperature=0.35,
                        max_output_tokens=2048,
                    ),
                ),
                timeout=30.0,
            )
            answer_text = (resp.text or "").strip() or "I couldn't extract details from that screenshot."
            total_ms = int((time.perf_counter() - started) * 1000)
            yield _sse("token", {"conversationId": payload.conversationId, "messageId": payload.messageId, "delta": answer_text})
            yield _sse(
                "message_completed",
                {
                    "conversationId": payload.conversationId,
                    "messageId": payload.messageId,
                    "content": answer_text,
                    "citations": [],
                    "evidenceStatus": "vision_screenshot",
                    "provider": "gemini",
                    "model": vis_model,
                    "usage": {"inputTokens": 0, "outputTokens": 0, "totalTokens": 0},
                    "latencyMs": total_ms,
                    "firstTokenMs": total_ms,
                },
            )
            return
        except Exception as exc:
            logger.warning("Vision screenshot analysis failed: %s", str(exc)[:180])
            yield _sse("error", {"code": "VISION_FAILED", "message": f"Screenshot analysis failed: {str(exc)[:160]}"})
            return

    try:
        raw_chain = get_llm_providers_chain(payload.provider)
    except LLMProviderError as exc:
        yield _sse("error", {"code": "LLM_NOT_CONFIGURED", "message": exc.message})
        return

    is_auto = not payload.provider or payload.provider == "auto"
    if is_auto and len(raw_chain) > 1:
        ready_chain = [p for p in raw_chain if not get_cooldown_reason(f"llm:{p.provider_name}")]
        provider_chain = ready_chain if ready_chain else raw_chain
    else:
        provider_chain = raw_chain
    provider = provider_chain[0]

    history_dicts = [t.model_dump() for t in payload.history]

    # Fast path: check if org actually has any indexed chunks (60s cached).
    # Empty orgs skip BOTH the blocking LLM query rewrite AND Gemini embedding call!
    try:
        has_chunks = await asyncio.to_thread(org_has_indexed_chunks, payload.organizationId)
    except Exception:
        has_chunks = True

    if has_chunks:
        rewritten_query = await rewrite_follow_up_query(
            provider=provider,
            latest_query=payload.query,
            history=history_dicts,
            summary=payload.summary,
        )
    else:
        rewritten_query = payload.query.strip()

    # 1. Retrieval phase (reuses Phase 5 pgvector HNSW + FTS GIN RRF)
    yield _sse(
        "retrieval_started",
        {
            "conversationId": payload.conversationId,
            "messageId": payload.messageId,
            "rewrittenQuery": rewritten_query,
        },
    )
    ret_start = time.perf_counter()
    if has_chunks:
        try:
            chunks, total_chunks = await asyncio.to_thread(
                retrieve_hybrid_chunks,
                organization_id=payload.organizationId,
                query=rewritten_query,
                mode=payload.mode,
                top_k=payload.topK,
            )
        except Exception as exc:
            logger.exception("Retrieval failed req=%s org=%s", payload.requestId, payload.organizationId)
            yield _sse("error", {"code": "RETRIEVAL_FAILED", "message": f"Knowledge retrieval error: {exc}"})
            return
    else:
        chunks, total_chunks = [], 0

    retrieval_ms = int((time.perf_counter() - ret_start) * 1000)
    evidence_status = "sufficient" if chunks else "insufficient"

    yield _sse(
        "retrieval_completed",
        {
            "conversationId": payload.conversationId,
            "messageId": payload.messageId,
            "retrievedCount": len(chunks),
            "totalChunksIndexed": total_chunks,
            "retrievalMs": retrieval_ms,
            "evidenceStatus": evidence_status,
            "rewrittenQuery": rewritten_query,
        },
    )

    # 2. Grounding guard when zero documents match and general knowledge is disallowed
    if not chunks and not allow_general:
        fallback = "I couldn't find sufficient information about that in the available documents."
        yield _sse("token", {"conversationId": payload.conversationId, "messageId": payload.messageId, "delta": fallback})
        yield _sse(
            "message_completed",
            {
                "conversationId": payload.conversationId,
                "messageId": payload.messageId,
                "content": fallback,
                "citations": [],
                "rewrittenQuery": rewritten_query,
                "evidenceStatus": "insufficient",
                "provider": provider.provider_name,
                "model": route_model_for_task(provider, "chat"),
                "usage": {"inputTokens": 0, "outputTokens": 0, "totalTokens": 0},
                "latencyMs": int((time.perf_counter() - started) * 1000),
                "firstTokenMs": int((time.perf_counter() - started) * 1000),
            },
        )
        return

    # 3. Prompt construction with explicit untrusted-context delimiters
    if chunks:
        sources_block = "\n\n".join(
            f'<source id="{idx}" doc="{c["document_title"]}" page="{c["page_number"]}"'
            + (f' section="{c["section_title"]}"' if c.get("section_title") else "")
            + f'>\n{c["content"]}\n</source>'
            for idx, c in enumerate(chunks, start=1)
        )
        if allow_general:
            grounding_policy = (
                "HYBRID MODE: Check whether the <source> passages actually answer the user's question. "
                "If they do, ground your answer in them and cite inline as [1], [2], etc. "
                "If they do NOT directly answer the question (for example, they only mention related words in a list/syllabus), "
                "ignore the unrelated passages, do NOT cite them, and answer the user's question directly and clearly using your general knowledge "
                "(adding one short line at the end: '*Note: Answered from general knowledge — not directly covered in your uploaded documents.*')."
            )
        else:
            grounding_policy = (
                "STRICT DOCUMENT MODE: Answer using ONLY the provided <source> passages and cite every document-supported claim inline as [1], [2], etc. "
                "If the sources do not contain the answer, say you couldn't find sufficient information in the uploaded documents."
            )
    else:
        sources_block = "(No matching organization documents retrieved.)"
        grounding_policy = (
            "No matching organization documents were found. Answer directly and clearly using general knowledge, "
            "noting briefly that the answer is not sourced from uploaded documents."
        )

    system_prompt = load_prompt("system/rag_assistant.txt") + "\n\n" + load_prompt("safety/document_injection.txt")
    user_prompt = render_prompt(
        "generation/grounded_answer.txt",
        summary=payload.summary.strip() or "(none)",
        history=format_history_block(history_dicts, max_turns=12, max_chars=10000),
        sources=sources_block,
        grounding_policy=grounding_policy,
        question=payload.query,
    )

    chat_model = route_model_for_task(provider, "chat")
    active_provider = provider
    usage_dict = {"inputTokens": 0, "outputTokens": 0, "totalTokens": 0}

    # 4. Real token-by-token streaming with automatic provider failover & RECITATION recovery
    streamed_any = False
    hit_recitation = False
    errors_summary: List[str] = []
    for idx, candidate in enumerate(provider_chain):
        cand_model = (
            payload.model
            if (idx == 0 and payload.model and payload.provider and payload.provider != "auto")
            else route_model_for_task(candidate, "chat")
        )
        try:
            stream_iter = candidate.stream(
                messages=[
                    LLMMessage(role="system", content=system_prompt),
                    LLMMessage(role="user", content=user_prompt),
                ],
                model=cand_model,
                temperature=0.45 if candidate.provider_name == "gemini" else settings.llm_temperature,
                max_tokens=settings.llm_max_tokens,
            ).__aiter__()
            is_last_candidate = idx == len(provider_chain) - 1
            first_token_budget = 30.0 if is_last_candidate else 10.0

            while True:
                try:
                    if not streamed_any:
                        chunk = await asyncio.wait_for(stream_iter.__anext__(), timeout=first_token_budget)
                    else:
                        chunk = await stream_iter.__anext__()
                except StopAsyncIteration:
                    break
                except asyncio.TimeoutError as exc:
                    raise LLMProviderError(
                        candidate.provider_name,
                        f"Timed out waiting for first token after {int(first_token_budget)}s",
                        retryable=True,
                    ) from exc

                if await request.is_disconnected():
                    logger.info("Client disconnected mid-stream msg=%s", payload.messageId)
                    return

                if chunk.delta:
                    if not streamed_any:
                        clear_cooldown(f"llm:{candidate.provider_name}")
                    streamed_any = True
                    active_provider = candidate
                    chat_model = cand_model
                    if first_token_ms is None:
                        first_token_ms = int((time.perf_counter() - started) * 1000)
                    accumulated += chunk.delta
                    yield _sse(
                        "token",
                        {
                            "conversationId": payload.conversationId,
                            "messageId": payload.messageId,
                            "delta": chunk.delta,
                        },
                    )
                if chunk.done:
                    if chunk.usage:
                        usage_dict = {
                            "inputTokens": chunk.usage.input_tokens,
                            "outputTokens": chunk.usage.output_tokens,
                            "totalTokens": chunk.usage.total_tokens,
                        }
                    fr = (chunk.finish_reason or "").upper()
                    if "RECITATION" in fr or "MAX_TOKENS" in fr:
                        hit_recitation = True
                        logger.warning(
                            "Stream ended early (%s) provider=%s model=%s msg=%s chars=%s; auto-continuing",
                            fr,
                            candidate.provider_name,
                            cand_model,
                            payload.messageId,
                            len(accumulated),
                        )
            if streamed_any:
                break
        except LLMProviderError as exc:
            short_msg = exc.message.replace("\n", " ")[:140]
            cd_secs, cd_reason = classify_cooldown_seconds(exc.message, is_image=False)
            if cd_secs > 0:
                mark_cooldown(f"llm:{candidate.provider_name}", cd_secs, cd_reason)
            errors_summary.append(f"{candidate.provider_name} ({cand_model}): {short_msg}")
            logger.warning(
                "Provider %s (%s) failed, attempting fallback: %s",
                candidate.provider_name,
                cand_model,
                short_msg,
            )
            if streamed_any:
                yield _sse("error", {"code": "LLM_STREAM_ERROR", "message": exc.message})
                return
            continue

    if not streamed_any:
        detail = " | ".join(errors_summary) if errors_summary else "All configured LLM providers failed."
        yield _sse("error", {"code": "LLM_STREAM_ERROR", "message": detail})
        return
    provider = active_provider

    # 4b. Seamless auto-continuation when Gemini stops mid-sentence (RECITATION / MAX_TOKENS)
    if hit_recitation:
        cont_prompt = (
            "The previous response stopped mid-sentence. Continue smoothly from EXACTLY where it left off "
            "using completely fresh, original conversational wording (do NOT repeat textbook/Wikipedia phrasing) "
            "and finish every remaining point, law, formula, example, and a quick summary table."
        )
        cont_messages = [
            LLMMessage(role="system", content=system_prompt),
            LLMMessage(role="user", content=user_prompt),
            LLMMessage(role="assistant", content=accumulated),
            LLMMessage(role="user", content=cont_prompt),
        ]
        # Prefer a different provider (e.g. Groq) if available; otherwise retry Gemini with higher temp
        cont_order = [p for p in provider_chain if p.provider_name != active_provider.provider_name] + [active_provider]
        for cont_provider in cont_order:
            cont_model = route_model_for_task(cont_provider, "chat")
            cont_got = False
            try:
                async for cchunk in cont_provider.stream(
                    messages=cont_messages,
                    model=cont_model,
                    temperature=0.65 if cont_provider.provider_name == "gemini" else 0.3,
                    max_tokens=settings.llm_max_tokens,
                ):
                    if await request.is_disconnected():
                        return
                    if cchunk.delta:
                        if not cont_got:
                            spacer = " " if accumulated and not accumulated.endswith((" ", "\n")) else ""
                            if spacer:
                                accumulated += spacer
                                yield _sse("token", {"conversationId": payload.conversationId, "messageId": payload.messageId, "delta": spacer})
                        cont_got = True
                        accumulated += cchunk.delta
                        yield _sse(
                            "token",
                            {"conversationId": payload.conversationId, "messageId": payload.messageId, "delta": cchunk.delta},
                        )
                    if cchunk.done and cchunk.usage:
                        usage_dict["inputTokens"] += cchunk.usage.input_tokens
                        usage_dict["outputTokens"] += cchunk.usage.output_tokens
                        usage_dict["totalTokens"] += cchunk.usage.total_tokens
                if cont_got:
                    break
            except LLMProviderError as exc:
                logger.warning("Continuation failed on %s: %s", cont_provider.provider_name, exc.message[:120])
                continue

    # 5. Validate citations strictly against real retrieved chunks belonging to caller's org
    validated_citations = validate_citations(
        answer_text=accumulated,
        retrieved_chunks=chunks,
        authorized_org_id=payload.organizationId,
    )
    for cite in validated_citations:
        yield _sse(
            "citation",
            {
                "conversationId": payload.conversationId,
                "messageId": payload.messageId,
                "citation": cite,
            },
        )

    # 6. Do not block SSE completion with rolling summarization on short/medium threads
    updated_summary = None
    if len(history_dicts) >= 16:
        updated_summary = await maybe_summarize_history(
            provider=provider,
            existing_summary=payload.summary,
            history=history_dicts + [
                {"role": "USER", "content": payload.query},
                {"role": "ASSISTANT", "content": accumulated},
            ],
            summarize_threshold=16,
        )

    total_ms = int((time.perf_counter() - started) * 1000)
    logger.info(
        "Stream completed req=%s conv=%s msg=%s org=%s provider=%s model=%s retrieval_ms=%s first_token_ms=%s total_ms=%s citations=%s tokens=%s",
        payload.requestId,
        payload.conversationId,
        payload.messageId,
        payload.organizationId,
        provider.provider_name,
        chat_model,
        retrieval_ms,
        first_token_ms,
        total_ms,
        len(validated_citations),
        usage_dict["totalTokens"],
    )

    yield _sse(
        "message_completed",
        {
            "conversationId": payload.conversationId,
            "messageId": payload.messageId,
            "content": accumulated,
            "citations": validated_citations,
            "rewrittenQuery": rewritten_query,
            "evidenceStatus": evidence_status,
            "updatedSummary": updated_summary,
            "provider": provider.provider_name,
            "model": chat_model,
            "usage": usage_dict,
            "latencyMs": total_ms,
            "firstTokenMs": first_token_ms or total_ms,
        },
    )


@router.get("/providers")
async def get_chat_providers(
    x_internal_secret: Optional[str] = Header(default=None),
):
    _check_secret(x_internal_secret)
    return {"data": list_available_providers()}


@router.post("/stream")
async def stream_chat_endpoint(
    request: Request,
    payload: StreamChatRequest,
    x_internal_secret: Optional[str] = Header(default=None),
):
    _check_secret(x_internal_secret)
    return StreamingResponse(
        _stream_conversational_rag(request, payload),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
