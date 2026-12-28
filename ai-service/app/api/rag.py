"""Internal FastAPI endpoints for pgvector RAG indexing and hybrid retrieval."""

from __future__ import annotations

from typing import Literal, Optional

from fastapi import APIRouter, Header, HTTPException, status
from pydantic import BaseModel, Field

from app.config.settings import get_settings
from app.rag.service import hybrid_rag_query, index_document

router = APIRouter(prefix="/internal/v1/rag", tags=["RAG (Internal)"])


class IndexDocumentRequest(BaseModel):
    jobId: str
    documentId: str
    organizationId: str
    documentTitle: str
    storageKey: str
    storageProvider: Literal["LOCAL", "S3"] = "LOCAL"
    fileExtension: str


class RagQueryRequest(BaseModel):
    organizationId: str
    query: str = Field(..., min_length=2, max_length=2000)
    mode: Literal["hybrid", "semantic", "keyword"] = "hybrid"
    topK: int = Field(default=6, ge=1, le=15)


def _check_secret(x_internal_secret: Optional[str]) -> None:
    settings = get_settings()
    if settings.internal_service_secret and x_internal_secret != settings.internal_service_secret:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid internal service secret")


@router.post("/index")
def rag_index_endpoint(
    payload: IndexDocumentRequest,
    x_internal_secret: Optional[str] = Header(default=None),
):
    _check_secret(x_internal_secret)
    return index_document(
        job_id=payload.jobId,
        document_id=payload.documentId,
        organization_id=payload.organizationId,
        document_title=payload.documentTitle,
        storage_key=payload.storageKey,
        storage_provider=payload.storageProvider,
        file_extension=payload.fileExtension,
    )


@router.post("/query")
def rag_query_endpoint(
    payload: RagQueryRequest,
    x_internal_secret: Optional[str] = Header(default=None),
):
    _check_secret(x_internal_secret)
    return hybrid_rag_query(
        organization_id=payload.organizationId,
        query=payload.query,
        mode=payload.mode,
        top_k=payload.topK,
    )
