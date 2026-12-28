"""Computes structural document metadata for Phase 5 RAG readiness."""

from __future__ import annotations

from typing import Any, Dict

from app.document_processing.base_extractor import ExtractedDocument


def extract_metadata(doc: ExtractedDocument) -> Dict[str, Any]:
    word_count = len(doc.full_text.split())
    char_count = len(doc.full_text)
    table_count = sum(1 for s in doc.sections if s.section_type in ("table", "csv_table"))
    heading_count = sum(1 for s in doc.sections if s.section_type == "heading")

    return {
        "file_type": doc.file_type,
        "page_count": doc.page_count,
        "section_count": len(doc.sections),
        "word_count": word_count,
        "char_count": char_count,
        "table_count": table_count,
        "heading_count": heading_count,
        "source_metadata": doc.raw_metadata,
    }
