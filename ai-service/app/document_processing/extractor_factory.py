from __future__ import annotations

from app.document_processing.base_extractor import BaseExtractor, DocumentExtractionError
from app.document_processing.csv_extractor import CsvExtractor
from app.document_processing.docx_extractor import DocxExtractor
from app.document_processing.image_extractor import ImageExtractor
from app.document_processing.pdf_extractor import PdfExtractor
from app.document_processing.txt_extractor import TxtExtractor

_EXTRACTORS: dict[str, type[BaseExtractor]] = {
    "pdf": PdfExtractor,
    "docx": DocxExtractor,
    "txt": TxtExtractor,
    "md": TxtExtractor,
    "json": TxtExtractor,
    "csv": CsvExtractor,
    "png": ImageExtractor,
    "jpg": ImageExtractor,
    "jpeg": ImageExtractor,
    "webp": ImageExtractor,
}


def get_extractor(file_extension: str) -> BaseExtractor:
    ext = file_extension.lower().lstrip(".")
    extractor_cls = _EXTRACTORS.get(ext)
    if extractor_cls is None:
        raise DocumentExtractionError(
            code="UNSUPPORTED_FORMAT",
            message=f"Unsupported file format: .{ext}",
            retryable=False,
        )
    return extractor_cls()
