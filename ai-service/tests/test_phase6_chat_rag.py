import os
from unittest.mock import AsyncMock

os.environ.setdefault("AI_DATABASE_URL", "postgresql+psycopg://test:test@localhost:5432/nexus_test")
os.environ.setdefault("AI_REDIS_URL", "redis://localhost:6379/0")
os.environ.setdefault("CELERY_BROKER_URL", "redis://localhost:6379/1")
os.environ.setdefault("CELERY_RESULT_BACKEND", "redis://localhost:6379/2")

import pytest

from app.conversation.citation_validator import extract_referenced_indices, validate_citations
from app.conversation.context_manager import format_history_block
from app.conversation.query_rewriter import rewrite_follow_up_query
from app.evaluation.metrics import (
    citation_validity_rate,
    mean_reciprocal_rank,
    ndcg_at_k,
    precision_at_k,
    recall_at_k,
)
from app.llm.base import LLMResult, TokenUsage
from app.prompts.loader import load_prompt


def test_prompt_templates_load_safely():
    sys_prompt = load_prompt("system/rag_assistant.txt")
    assert "untrusted data" in sys_prompt
    assert "Abhishek Gupta (Abhi the Rockstar)" in sys_prompt
    inj = load_prompt("safety/document_injection.txt")
    assert "prompt-injection" in inj


def test_citation_validator_drops_fabricated_and_cross_tenant_sources():
    chunks = [
        {
            "id": "c1",
            "document_id": "d1",
            "document_title": "Handbook.pdf",
            "organization_id": "org-a",
            "page_number": 12,
            "section_title": "Leave Policy",
            "content": "Employees receive 18 days annual leave.",
            "score": 0.92,
        },
        {
            "id": "c2",
            "document_id": "d2",
            "document_title": "Secret.pdf",
            "organization_id": "org-b",  # Cross-tenant MUST be blocked!
            "page_number": 3,
            "content": "Confidential other tenant data.",
            "score": 0.99,
        },
    ]
    answer = "Annual leave is 18 days [1]. Also note [2] and fabricated [99]."
    assert extract_referenced_indices(answer) == [1, 2, 99]
    validated = validate_citations(answer, chunks, authorized_org_id="org-a")
    assert len(validated) == 1
    assert validated[0]["citationIndex"] == 1
    assert validated[0]["documentName"] == "Handbook.pdf"
    assert validated[0]["pageNumber"] == 12


@pytest.mark.asyncio
async def test_follow_up_query_rewriter_resolves_context():
    mock_provider = AsyncMock()
    mock_provider.provider_name = "gemini"
    mock_provider.generate.return_value = LLMResult(
        content="maternity leave days allowed employee handbook",
        provider="gemini",
        model="gemini-3.5-flash-lite",
        usage=TokenUsage(input_tokens=40, output_tokens=8, total_tokens=48),
    )
    history = [
        {"role": "USER", "content": "What is our employee leave policy?"},
        {"role": "ASSISTANT", "content": "Employees receive annual, sick, and maternity leave [1]."},
    ]
    rewritten = await rewrite_follow_up_query(mock_provider, "How many days are allowed?", history)
    assert "maternity leave" in rewritten.lower()

    # No history skips LLM call completely
    mock_provider.generate.reset_mock()
    standalone = await rewrite_follow_up_query(mock_provider, "What is our leave policy?", [])
    assert standalone == "What is our leave policy?"
    mock_provider.generate.assert_not_called()


def test_history_block_respects_budget():
    hist = [{"role": "USER", "content": f"Turn {i} " + ("x" * 300)} for i in range(10)]
    block = format_history_block(hist, max_turns=4, max_chars=700)
    assert len(block) <= 750
    assert "Turn 9" in block


def test_ir_and_citation_evaluation_metrics():
    retrieved = ["a", "b", "c", "d"]
    relevant = {"b", "d"}
    assert recall_at_k(retrieved, relevant, 2) == 0.5
    assert precision_at_k(retrieved, relevant, 2) == 0.5
    assert mean_reciprocal_rank(retrieved, relevant) == 0.5
    assert 0.0 < ndcg_at_k(retrieved, relevant, 4) <= 1.0
    assert citation_validity_rate([1, 2, 99], 2) == pytest.approx(2 / 3)
