"""Structured CSV extractor preserving headers, row structure, and schema metadata."""

from __future__ import annotations

import csv

from app.document_processing.base_extractor import (
    BaseExtractor,
    DocumentExtractionError,
    ExtractedDocument,
    ExtractedSection,
)


class CsvExtractor(BaseExtractor):
    MAX_STRUCTURED_ROWS = 5000

    def extract(self, file_path: str) -> ExtractedDocument:
        try:
            with open(file_path, "r", encoding="utf-8-sig", newline="") as fh:
                reader = csv.reader(fh)
                all_rows = list(reader)
        except UnicodeDecodeError:
            try:
                with open(file_path, "r", encoding="latin-1", newline="") as fh:
                    reader = csv.reader(fh)
                    all_rows = list(reader)
            except (csv.Error, OSError) as exc:
                raise DocumentExtractionError(
                    code="CORRUPTED_CSV",
                    message=f"Unable to parse CSV file: {exc}",
                    retryable=False,
                ) from exc
        except (csv.Error, OSError) as exc:
            raise DocumentExtractionError(
                code="CORRUPTED_CSV",
                message=f"Unable to parse CSV file: {exc}",
                retryable=False,
            ) from exc

        if not all_rows:
            return ExtractedDocument(file_type="csv", full_text="", sections=[], page_count=1)

        headers = [h.strip() for h in all_rows[0]]
        data_rows = all_rows[1:]
        truncated = len(data_rows) > self.MAX_STRUCTURED_ROWS
        kept_rows = data_rows[: self.MAX_STRUCTURED_ROWS]

        lines = [f"Columns ({len(headers)}): {', '.join(headers)}"]
        lines.append(f"Total rows: {len(data_rows)}")
        for idx, row in enumerate(kept_rows[:200], start=1):
            paired = [f"{headers[c] if c < len(headers) else f'col_{c+1}'}={val.strip()}" for c, val in enumerate(row)]
            lines.append(f"Row {idx}: " + ", ".join(paired))

        section = ExtractedSection(
            section_type="csv_table",
            text="\n".join(lines),
            table_data=[headers] + kept_rows,
            metadata={
                "columns": headers,
                "row_count": len(data_rows),
                "column_count": len(headers),
                "truncated_rows": truncated,
            },
        )

        return ExtractedDocument(
            file_type="csv",
            full_text="\n".join(lines),
            sections=[section],
            page_count=1,
            raw_metadata={
                "columns": headers,
                "row_count": len(data_rows),
                "column_count": len(headers),
                "truncated_rows": truncated,
            },
        )
