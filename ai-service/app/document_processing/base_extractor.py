from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional


class DocumentExtractionError(Exception):
    """Domain error for non-retryable or structured extraction failures."""

    def __init__(self, code: str, message: str, retryable: bool = False) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.retryable = retryable


@dataclass
class ExtractedSection:
    section_type: str  # "page" | "heading" | "paragraph" | "table" | "csv_table"
    text: str
    page_number: Optional[int] = None
    heading_level: Optional[int] = None
    table_data: Optional[List[List[str]]] = None
    metadata: Dict[str, Any] = field(default_factory=dict)


@dataclass
class ExtractedDocument:
    file_type: str
    full_text: str
    sections: List[ExtractedSection]
    page_count: int = 0
    raw_metadata: Dict[str, Any] = field(default_factory=dict)


class BaseExtractor(ABC):
    @abstractmethod
    def extract(self, file_path: str) -> ExtractedDocument:
        """Extracts structured content from a local file path."""
