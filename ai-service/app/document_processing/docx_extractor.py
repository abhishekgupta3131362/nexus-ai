"""DOCX extractor preserving headings, paragraphs, and structured tables."""

from __future__ import annotations

from docx import Document as DocxDocument
from docx.opc.exceptions import PackageNotFoundError

from app.document_processing.base_extractor import (
    BaseExtractor,
    DocumentExtractionError,
    ExtractedDocument,
    ExtractedSection,
)


class DocxExtractor(BaseExtractor):
    def extract(self, file_path: str) -> ExtractedDocument:
        try:
            doc = DocxDocument(file_path)
        except (PackageNotFoundError, ValueError, KeyError, OSError) as exc:
            raise DocumentExtractionError(
                code="CORRUPTED_DOCX",
                message=f"Unable to read DOCX file: {exc}",
                retryable=False,
            ) from exc

        sections: list[ExtractedSection] = []
        text_parts: list[str] = []

        for para in doc.paragraphs:
            content = para.text.strip()
            if not content:
                continue
            style_name = (para.style.name if para.style else "") or ""
            if style_name.lower().startswith("heading"):
                digits = "".join(ch for ch in style_name if ch.isdigit())
                level = int(digits) if digits else 1
                sections.append(
                    ExtractedSection(section_type="heading", heading_level=level, text=content)
                )
            else:
                sections.append(ExtractedSection(section_type="paragraph", text=content))
            text_parts.append(content)

        for t_idx, table in enumerate(doc.tables, start=1):
            rows: list[list[str]] = []
            for row in table.rows:
                rows.append([cell.text.strip() for cell in row.cells])
            table_text = "\n".join(" | ".join(r) for r in rows if any(r))
            if table_text:
                sections.append(
                    ExtractedSection(
                        section_type="table",
                        text=table_text,
                        table_data=rows,
                        metadata={"table_index": t_idx, "row_count": len(rows)},
                    )
                )
                text_parts.append(table_text)

        props = doc.core_properties
        raw_meta = {
            k: v
            for k, v in {
                "title": props.title or "",
                "author": props.author or "",
                "subject": props.subject or "",
            }.items()
            if v
        }

        return ExtractedDocument(
            file_type="docx",
            full_text="\n\n".join(text_parts),
            sections=sections,
            page_count=1,
            raw_metadata=raw_meta,
        )
