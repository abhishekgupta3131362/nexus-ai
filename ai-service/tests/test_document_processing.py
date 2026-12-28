import io
import os

os.environ.setdefault("AI_DATABASE_URL", "postgresql+psycopg://test:test@localhost:5432/nexus_test")
os.environ.setdefault("AI_REDIS_URL", "redis://localhost:6379/0")
os.environ.setdefault("CELERY_BROKER_URL", "redis://localhost:6379/1")
os.environ.setdefault("CELERY_RESULT_BACKEND", "redis://localhost:6379/2")

import pytest
from docx import Document as DocxDocument
from pypdf import PdfWriter

from app.document_processing.base_extractor import DocumentExtractionError
from app.document_processing.normalizer import normalize_text
from app.document_processing.pipeline import process_document_bytes


def test_txt_extraction_and_normalization():
    raw = "Hello   world!\r\n\r\n\r\nSecond\t\tparagraph.\x07".encode("utf-8")
    result = process_document_bytes(raw, "txt")
    assert "Hello world!" in result["full_text"]
    assert "Second paragraph." in result["full_text"]
    assert "\x07" not in result["full_text"]
    assert result["metadata"]["word_count"] == 4


def test_csv_extraction_preserves_structure():
    raw = b"name,department,budget\nAda,Engineering,120000\nGrace,Security,95000\n"
    result = process_document_bytes(raw, "csv")
    assert result["metadata"]["source_metadata"]["columns"] == ["name", "department", "budget"]
    assert result["metadata"]["source_metadata"]["row_count"] == 2
    assert result["sections"][0]["section_type"] == "csv_table"
    assert "Ada" in result["full_text"]


def test_docx_extraction_preserves_headings_and_tables():
    doc = DocxDocument()
    doc.add_heading("Enterprise Policy", level=1)
    doc.add_paragraph("All access requires MFA.")
    table = doc.add_table(rows=2, cols=2)
    table.cell(0, 0).text = "Region"
    table.cell(0, 1).text = "Notice"
    table.cell(1, 0).text = "EU"
    table.cell(1, 1).text = "60 days"

    buf = io.BytesIO()
    doc.save(buf)

    result = process_document_bytes(buf.getvalue(), "docx")
    assert result["metadata"]["heading_count"] == 1
    assert result["metadata"]["table_count"] == 1
    assert "60 days" in result["full_text"]


def test_pdf_blank_page_reports_empty_content():
    writer = PdfWriter()
    writer.add_blank_page(width=200, height=200)
    buf = io.BytesIO()
    writer.write(buf)

    with pytest.raises(DocumentExtractionError) as exc_info:
        process_document_bytes(buf.getvalue(), "pdf")
    assert exc_info.value.code == "EMPTY_DOCUMENT_CONTENT"


def test_corrupted_pdf_rejected():
    with pytest.raises(DocumentExtractionError) as exc_info:
        process_document_bytes(b"%PDF-1.4 corrupted garbage bytes", "pdf")
    assert exc_info.value.code == "CORRUPTED_PDF"


def test_unsupported_format_rejected():
    with pytest.raises(DocumentExtractionError) as exc_info:
        process_document_bytes(b"binary", "exe")
    assert exc_info.value.code == "UNSUPPORTED_FORMAT"


def test_normalize_text_strips_extra_whitespace():
    assert normalize_text("  line1   \r\n\r\n\r\n   line2\t ") == "line1\n\nline2"
