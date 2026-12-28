"""Text normalization preserving meaningful structural breaks (paragraphs/pages/tables)."""

from __future__ import annotations

import re
import unicodedata

from app.document_processing.base_extractor import DocumentExtractionError, ExtractedDocument

_CTRL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_MULTI_SPACE_RE = re.compile(r"[ \t]+")
_MULTI_NEWLINE_RE = re.compile(r"\n{3,}")


def normalize_text(text: str) -> str:
    if not text:
        return ""
    cleaned = unicodedata.normalize("NFKC", text)
    cleaned = cleaned.replace("\r\n", "\n").replace("\r", "\n")
    cleaned = _CTRL_RE.sub("", cleaned)
    lines = [_MULTI_SPACE_RE.sub(" ", line).strip() for line in cleaned.split("\n")]
    normalized = "\n".join(lines)
    normalized = _MULTI_NEWLINE_RE.sub("\n\n", normalized).strip()
    return normalized


def normalize_document(doc: ExtractedDocument) -> ExtractedDocument:
    normalized_sections = []
    for section in doc.sections:
        norm_text = normalize_text(section.text)
        if not norm_text and not section.table_data:
            continue
        section.text = norm_text
        normalized_sections.append(section)

    full_text = normalize_text(doc.full_text)
    if not full_text:
        raise DocumentExtractionError(
            code="EMPTY_DOCUMENT_CONTENT",
            message=(
                "No extractable text content found in document. "
                "If this is a scanned PDF, OCR is not enabled in Phase 4."
            ),
            retryable=False,
        )

    doc.sections = normalized_sections
    doc.full_text = full_text
    return doc
