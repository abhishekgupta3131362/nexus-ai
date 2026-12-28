"""PDF extractor using pypdf with page-level preservation and encrypted/corrupted detection."""

from __future__ import annotations

from pypdf import PdfReader
from pypdf.errors import PdfReadError

from app.document_processing.base_extractor import (
    BaseExtractor,
    DocumentExtractionError,
    ExtractedDocument,
    ExtractedSection,
)


class PdfExtractor(BaseExtractor):
    def extract(self, file_path: str) -> ExtractedDocument:
        try:
            reader = PdfReader(file_path)
        except (PdfReadError, ValueError, OSError) as exc:
            raise DocumentExtractionError(
                code="CORRUPTED_PDF",
                message=f"Unable to read PDF file: {exc}",
                retryable=False,
            ) from exc

        if reader.is_encrypted:
            raise DocumentExtractionError(
                code="ENCRYPTED_PDF",
                message="Password-protected PDFs are not supported",
                retryable=False,
            )

        sections: list[ExtractedSection] = []
        pages_text: list[str] = []

        for idx, page in enumerate(reader.pages, start=1):
            try:
                text = page.extract_text() or ""
            except Exception as exc:
                raise DocumentExtractionError(
                    code="PDF_PAGE_EXTRACTION_FAILED",
                    message=f"Failed extracting text from page {idx}: {exc}",
                    retryable=False,
                ) from exc

            sections.append(ExtractedSection(section_type="page", page_number=idx, text=text))
            if text.strip():
                pages_text.append(text)

        raw_meta = {}
        if reader.metadata:
            for key in ("/Title", "/Author", "/Subject", "/Creator", "/Producer"):
                val = reader.metadata.get(key)
                if val:
                    raw_meta[key.lstrip("/").lower()] = str(val)

        return ExtractedDocument(
            file_type="pdf",
            full_text="\n\n".join(pages_text),
            sections=sections,
            page_count=len(reader.pages),
            raw_metadata=raw_meta,
        )
