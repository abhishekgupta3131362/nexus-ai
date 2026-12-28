"""Strict citation extractor & validator ensuring zero fabricated sources."""

from __future__ import annotations

import re
from typing import Any, Dict, List

_CITATION_MARKER_RE = re.compile(r"\[(\d+)\]")


def extract_referenced_indices(answer_text: str) -> List[int]:
    """Returns sorted unique 1-based citation numbers actually cited in the model answer."""
    indices = {int(m.group(1)) for m in _CITATION_MARKER_RE.finditer(answer_text or "")}
    return sorted(indices)


def validate_citations(
    answer_text: str,
    retrieved_chunks: List[Dict[str, Any]],
    authorized_org_id: str,
) -> List[Dict[str, Any]]:
    """
    Maps inline [n] markers strictly onto real retrieved chunks belonging to the caller's organization.
    Drops any fabricated marker index outside 1..len(retrieved_chunks).
    """
    if not retrieved_chunks:
        return []

    referenced = extract_referenced_indices(answer_text)
    max_idx = len(retrieved_chunks)
    valid: List[Dict[str, Any]] = []

    for idx in referenced:
        if idx < 1 or idx > max_idx:
            continue
        chunk = retrieved_chunks[idx - 1]
        chunk_org = chunk.get("organization_id")
        if chunk_org and str(chunk_org) != str(authorized_org_id):
            continue
        valid.append(
            {
                "citationIndex": idx,
                "documentId": str(chunk["document_id"]),
                "documentName": str(chunk.get("document_title", "Document")),
                "chunkId": str(chunk["id"]),
                "documentVersionId": str(chunk["document_version_id"]) if chunk.get("document_version_id") else None,
                "pageNumber": int(chunk.get("page_number") or 1),
                "sectionTitle": chunk.get("section_title"),
                "quotedText": str(chunk.get("content", ""))[:500],
                "relevanceScore": float(chunk.get("rrf_score") or chunk.get("score") or 0.0),
            }
        )

    return valid
