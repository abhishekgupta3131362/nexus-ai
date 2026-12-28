"""Plain-text extractor with safe multi-encoding fallback."""

from __future__ import annotations

from app.document_processing.base_extractor import (
    BaseExtractor,
    DocumentExtractionError,
    ExtractedDocument,
    ExtractedSection,
)


class TxtExtractor(BaseExtractor):
    def extract(self, file_path: str) -> ExtractedDocument:
        try:
            with open(file_path, "rb") as fh:
                raw = fh.read()
        except OSError as exc:
            raise DocumentExtractionError(
                code="TXT_READ_ERROR",
                message=f"Unable to read TXT file: {exc}",
                retryable=True,
            ) from exc

        if b"\x00" in raw[:4096]:
            raise DocumentExtractionError(
                code="BINARY_TXT_CONTENT",
                message="File contains binary null bytes and is not valid plain text",
                retryable=False,
            )

        decoded = None
        encoding_used = "utf-8-sig"
        for enc in ("utf-8-sig", "utf-8", "cp1252", "latin-1"):
            try:
                decoded = raw.decode(enc)
                encoding_used = enc
                break
            except UnicodeDecodeError:
                continue

        if decoded is None:
            raise DocumentExtractionError(
                code="TXT_DECODE_ERROR",
                message="Unable to decode text file encoding",
                retryable=False,
            )

        paragraphs = [p.strip() for p in decoded.replace("\r\n", "\n").split("\n\n") if p.strip()]
        sections = [ExtractedSection(section_type="paragraph", text=p) for p in paragraphs]

        return ExtractedDocument(
            file_type="txt",
            full_text=decoded,
            sections=sections,
            page_count=1,
            raw_metadata={"encoding": encoding_used},
        )
