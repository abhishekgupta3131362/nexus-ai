"""End-to-end document extraction pipeline with safe temp cleanup and structured output."""

from __future__ import annotations

import os
import tempfile
from dataclasses import asdict
from typing import Any, Dict

from app.document_processing.extractor_factory import get_extractor
from app.document_processing.metadata_extractor import extract_metadata
from app.document_processing.normalizer import normalize_document

INLINE_PREVIEW_MAX_CHARS = 4000


def process_document_bytes(content: bytes, file_extension: str) -> Dict[str, Any]:
    """
    Writes bytes to an isolated temporary file, extracts & normalizes content,
    computes structural metadata, and guarantees temp-file cleanup.
    """
    ext = file_extension.lower().lstrip(".")
    extractor = get_extractor(ext)

    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(suffix=f".{ext}", delete=False) as tmp:
            tmp.write(content)
            tmp_path = tmp.name

        raw_doc = extractor.extract(tmp_path)
        normalized = normalize_document(raw_doc)
        metadata = extract_metadata(normalized)

        return {
            "full_text": normalized.full_text,
            "inline_preview": normalized.full_text[:INLINE_PREVIEW_MAX_CHARS],
            "sections": [asdict(s) for s in normalized.sections],
            "metadata": metadata,
        }
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
