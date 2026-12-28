"""Image extractor using Gemini Vision (gemini-3.5-flash-lite) for OCR + visual content indexing."""

from __future__ import annotations

from pathlib import Path

from google import genai
from google.genai import types

from app.config.settings import get_settings
from app.document_processing.base_extractor import (
    BaseExtractor,
    DocumentExtractionError,
    ExtractedDocument,
    ExtractedSection,
)

_MIME_BY_EXT = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
}


class ImageExtractor(BaseExtractor):
    def extract(self, file_path: str) -> ExtractedDocument:
        settings = get_settings()
        if not settings.gemini_api_key:
            raise DocumentExtractionError(
                code="VISION_KEY_MISSING",
                message="GEMINI_API_KEY is required to extract text and descriptions from images.",
                retryable=False,
            )

        path = Path(file_path)
        ext = path.suffix.lower()
        mime_type = _MIME_BY_EXT.get(ext, "image/png")
        raw_bytes = path.read_bytes()

        try:
            client = genai.Client(api_key=settings.gemini_api_key)
            resp = client.models.generate_content(
                model="gemini-3.5-flash-lite",
                contents=[
                    types.Part.from_bytes(data=raw_bytes, mime_type=mime_type),
                    (
                        "Extract ALL visible text accurately (OCR), and clearly describe any charts, "
                        "diagrams, tables, labels, or important visual information in this image. "
                        "Format cleanly so it can be indexed for search."
                    ),
                ],
            )
            extracted_text = (resp.text or "").strip()
        except Exception as exc:
            raise DocumentExtractionError(
                code="IMAGE_EXTRACTION_FAILED",
                message=f"Gemini Vision extraction failed: {exc}",
                retryable=True,
            ) from exc

        return ExtractedDocument(
            file_type=ext.lstrip("."),
            full_text=extracted_text,
            sections=[
                ExtractedSection(
                    section_type="page",
                    page_number=1,
                    text=extracted_text,
                    metadata={"source": "gemini_vision", "mime_type": mime_type},
                )
            ],
            page_count=1,
            raw_metadata={"vision_model": "gemini-3.5-flash-lite", "mime_type": mime_type},
        )
