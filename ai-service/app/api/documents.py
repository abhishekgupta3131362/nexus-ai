"""Internal FastAPI endpoint dispatching document jobs to existing Celery + Redis broker."""

from __future__ import annotations

import logging
from typing import Literal, Optional

from fastapi import APIRouter, Header, HTTPException, status
from pydantic import BaseModel, Field

from app.config.settings import get_settings
from workers.tasks import process_document

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/internal/v1/documents", tags=["Documents (Internal)"])


class EnqueueDocumentRequest(BaseModel):
    jobId: str = Field(..., min_length=1)
    documentId: str = Field(..., min_length=1)
    organizationId: str = Field(..., min_length=1)
    storageKey: str = Field(..., min_length=1)
    storageProvider: Literal["LOCAL", "S3"] = "LOCAL"
    fileExtension: str = Field(..., min_length=1, max_length=16)
    mimeType: str = Field(..., min_length=1, max_length=120)
    idempotencyKey: str = Field(..., min_length=1, max_length=128)
    requestId: Optional[str] = None


@router.post("/process", status_code=status.HTTP_202_ACCEPTED)
async def enqueue_document_processing(
    payload: EnqueueDocumentRequest,
    x_internal_secret: Optional[str] = Header(default=None),
):
    settings = get_settings()
    if settings.internal_service_secret and x_internal_secret != settings.internal_service_secret:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid internal service secret")

    task = process_document.delay(payload.model_dump())
    logger.info(
        "Dispatched document job=%s document=%s org=%s celery_id=%s",
        payload.jobId,
        payload.documentId,
        payload.organizationId,
        task.id,
    )
    return {
        "accepted": True,
        "jobId": payload.jobId,
        "celeryTaskId": task.id,
    }
