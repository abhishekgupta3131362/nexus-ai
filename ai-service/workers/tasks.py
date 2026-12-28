"""Celery background tasks: Phase 2 infra verification + Phase 4 document extraction."""

from __future__ import annotations

import json
import logging
from datetime import datetime, timezone
from typing import Any, Dict

from sqlalchemy import text

from app.config.settings import get_settings
from app.core.database import get_engine
from app.document_processing.base_extractor import DocumentExtractionError
from app.document_processing.pipeline import process_document_bytes
from app.document_processing.storage_adapter import read_storage_object, write_extracted_artifact
from workers.celery_app import celery_app

logger = logging.getLogger(__name__)


@celery_app.task(
    name="workers.tasks.verify_infrastructure",
    bind=True,
    autoretry_for=(Exception,),
    retry_backoff=True,
    retry_kwargs={"max_retries": 3},
)
def verify_infrastructure(self, payload: Dict[str, Any] | None = None) -> Dict[str, Any]:
    """Minimal task proving Celery broker dispatch, execution, and result backend work end-to-end."""
    logger.info("Executing infrastructure verification task id=%s", self.request.id)
    return {
        "status": "ok",
        "task_id": self.request.id,
        "echo": payload or {},
        "executed_at": datetime.now(timezone.utc).isoformat(),
    }


def _update_job_and_doc_status(
    job_id: str,
    document_id: str,
    organization_id: str,
    doc_status: str,
    job_status: str,
    progress: int,
    error_message: str | None = None,
    increment_attempt: bool = False,
) -> None:
    engine = get_engine()
    now = datetime.now(timezone.utc)
    with engine.begin() as conn:
        attempt_clause = ", attempt_count = attempt_count + 1" if increment_attempt else ""
        started_clause = ", started_at = COALESCE(started_at, :now)" if job_status == "PROCESSING" else ""
        completed_clause = ", completed_at = :now" if job_status in ("COMPLETED", "FAILED") else ""
        conn.execute(
            text(
                f"""
                UPDATE document_processing_jobs
                SET status = CAST(:job_status AS "DocumentJobStatus"),
                    progress = :progress,
                    error_message = :error_message,
                    updated_at = :now
                    {attempt_clause}
                    {started_clause}
                    {completed_clause}
                WHERE id = :job_id AND organization_id = :org_id
                """
            ),
            {
                "job_status": job_status,
                "progress": progress,
                "error_message": error_message,
                "now": now,
                "job_id": job_id,
                "org_id": organization_id,
            },
        )

        doc_started = ", processing_started_at = COALESCE(processing_started_at, :now)" if doc_status == "PROCESSING" else ""
        doc_completed = ", processing_completed_at = :now" if doc_status in ("COMPLETED", "FAILED") else ""
        conn.execute(
            text(
                f"""
                UPDATE documents
                SET processing_status = CAST(:doc_status AS "DocumentProcessingStatus"),
                    processing_error = :error_message,
                    updated_at = :now
                    {doc_started}
                    {doc_completed}
                WHERE id = :doc_id AND organization_id = :org_id AND deleted_at IS NULL
                """
            ),
            {
                "doc_status": doc_status,
                "error_message": error_message,
                "now": now,
                "doc_id": document_id,
                "org_id": organization_id,
            },
        )


def _persist_extracted_content(
    document_id: str,
    organization_id: str,
    storage_provider: str,
    content_storage_key: str,
    inline_preview: str,
    metadata: Dict[str, Any],
) -> None:
    engine = get_engine()
    with engine.begin() as conn:
        next_ver = (
            conn.execute(
                text(
                    "SELECT COALESCE(MAX(processing_version), 0) + 1 FROM document_contents "
                    "WHERE document_id = :doc_id AND organization_id = :org_id"
                ),
                {"doc_id": document_id, "org_id": organization_id},
            ).scalar()
            or 1
        )
        conn.execute(
            text(
                """
                INSERT INTO document_contents (
                    document_id, organization_id, processing_version, storage_provider,
                    content_storage_key, inline_text_preview, page_count, word_count,
                    char_count, section_count, metadata_json
                ) VALUES (
                    :doc_id, :org_id, :ver, CAST(:provider AS "StorageProvider"),
                    :storage_key, :preview, :pages, :words, :chars, :sections,
                    CAST(:metadata AS jsonb)
                )
                """
            ),
            {
                "doc_id": document_id,
                "org_id": organization_id,
                "ver": next_ver,
                "provider": storage_provider.upper(),
                "storage_key": content_storage_key,
                "preview": inline_preview,
                "pages": int(metadata.get("page_count", 0)),
                "words": int(metadata.get("word_count", 0)),
                "chars": int(metadata.get("char_count", 0)),
                "sections": int(metadata.get("section_count", 0)),
                "metadata": json.dumps(metadata),
            },
        )


@celery_app.task(
    name="workers.tasks.process_document",
    bind=True,
    max_retries=3,
)
def process_document(self, payload: Dict[str, Any]) -> Dict[str, Any]:
    """
    Idempotent asynchronous document extraction job with exponential backoff retry.
    Preserves strict organization context on every DB and storage operation.
    """
    job_id = payload["jobId"]
    document_id = payload["documentId"]
    organization_id = payload["organizationId"]
    storage_key = payload["storageKey"]
    storage_provider = payload.get("storageProvider", "LOCAL")
    file_extension = payload["fileExtension"]
    request_id = payload.get("requestId", "")
    max_retries = get_settings().celery_max_retries

    logger.info(
        "Processing started request_id=%s document_id=%s org_id=%s job_id=%s attempt=%s",
        request_id,
        document_id,
        organization_id,
        job_id,
        self.request.retries + 1,
    )

    try:
        # Idempotency check: skip if this job already completed.
        engine = get_engine()
        with engine.connect() as conn:
            current_status = conn.execute(
                text("SELECT status FROM document_processing_jobs WHERE id = :job_id AND organization_id = :org_id"),
                {"job_id": job_id, "org_id": organization_id},
            ).scalar()
        if current_status == "COMPLETED":
            logger.info("Job already COMPLETED; skipping duplicate execution job_id=%s", job_id)
            return {"status": "COMPLETED", "skipped_duplicate": True, "jobId": job_id}

        _update_job_and_doc_status(
            job_id, document_id, organization_id,
            doc_status="PROCESSING", job_status="PROCESSING", progress=20,
            increment_attempt=True,
        )

        raw_bytes = read_storage_object(storage_provider, storage_key)
        extracted = process_document_bytes(raw_bytes, file_extension)

        content_key = f"orgs/{organization_id}/extracted/{document_id}/{job_id}.json"
        write_extracted_artifact(storage_provider, content_key, extracted)

        _persist_extracted_content(
            document_id=document_id,
            organization_id=organization_id,
            storage_provider=storage_provider,
            content_storage_key=content_key,
            inline_preview=extracted["inline_preview"],
            metadata=extracted["metadata"],
        )

        _update_job_and_doc_status(
            job_id, document_id, organization_id,
            doc_status="COMPLETED", job_status="COMPLETED", progress=100,
        )

        logger.info(
            "Extraction completed request_id=%s document_id=%s org_id=%s job_id=%s words=%s",
            request_id,
            document_id,
            organization_id,
            job_id,
            extracted["metadata"]["word_count"],
        )
        return {
            "status": "COMPLETED",
            "jobId": job_id,
            "documentId": document_id,
            "metadata": extracted["metadata"],
        }

    except DocumentExtractionError as exc:
        if exc.retryable and self.request.retries < max_retries:
            countdown = min(60, 2 ** (self.request.retries + 1))
            raise self.retry(exc=exc, countdown=countdown)

        _update_job_and_doc_status(
            job_id, document_id, organization_id,
            doc_status="FAILED", job_status="FAILED", progress=0,
            error_message=f"[{exc.code}] {exc.message}",
        )
        logger.warning(
            "Extraction failed (non-retryable) request_id=%s document_id=%s job_id=%s code=%s",
            request_id,
            document_id,
            job_id,
            exc.code,
        )
        return {"status": "FAILED", "jobId": job_id, "errorCode": exc.code, "error": exc.message}

    except Exception as exc:
        if self.request.retries < max_retries:
            countdown = min(60, 2 ** (self.request.retries + 1))
            logger.warning(
                "Retrying job_id=%s in %ss after transient error: %s",
                job_id,
                countdown,
                exc.__class__.__name__,
            )
            raise self.retry(exc=exc, countdown=countdown)

        _update_job_and_doc_status(
            job_id, document_id, organization_id,
            doc_status="FAILED", job_status="FAILED", progress=0,
            error_message=f"Processing failed after {max_retries + 1} attempts: {exc}",
        )
        logger.exception("Job exhausted retries job_id=%s document_id=%s", job_id, document_id)
        raise


@celery_app.task(
    name="workers.tasks.execute_agent_run",
    bind=True,
    max_retries=2,
)
def execute_agent_run(self, payload: Dict[str, Any]) -> Dict[str, Any]:
    """Celery worker wrapper for durable Phase 7 LangGraph agent executions."""
    from app.agents.engine import run_phase7_agent

    logger.info(
        "Celery agent execution started exec_id=%s org_id=%s attempt=%s",
        payload.get("executionId"),
        payload.get("organizationId"),
        self.request.retries + 1,
    )
    try:
        return run_phase7_agent(payload)
    except Exception as exc:
        if self.request.retries < 2:
            raise self.retry(exc=exc, countdown=2 ** (self.request.retries + 1))
        raise
