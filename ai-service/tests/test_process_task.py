import os
from unittest.mock import MagicMock, patch

os.environ.setdefault("AI_DATABASE_URL", "postgresql+psycopg://test:test@localhost:5432/nexus_test")
os.environ.setdefault("AI_REDIS_URL", "redis://localhost:6379/0")
os.environ.setdefault("CELERY_BROKER_URL", "redis://localhost:6379/1")
os.environ.setdefault("CELERY_RESULT_BACKEND", "redis://localhost:6379/2")

from workers.celery_app import celery_app
from workers.tasks import process_document


def _payload():
    return {
        "jobId": "job-1",
        "documentId": "doc-1",
        "organizationId": "org-1",
        "storageKey": "orgs/org-1/documents/doc-1/v1/file.txt",
        "storageProvider": "LOCAL",
        "fileExtension": "txt",
        "requestId": "req-1",
    }


def _mock_engine_with_status(status: str):
    mock_conn = MagicMock()
    mock_conn.execute.return_value.scalar.return_value = status
    mock_engine = MagicMock()
    mock_engine.connect.return_value.__enter__.return_value = mock_conn
    return mock_engine


def test_process_document_skips_completed_job_idempotently():
    celery_app.conf.task_always_eager = True
    with patch("workers.tasks.get_engine", return_value=_mock_engine_with_status("COMPLETED")):
        result = process_document.apply(args=[_payload()]).get()
    assert result["status"] == "COMPLETED"
    assert result["skipped_duplicate"] is True


def test_process_document_success_updates_db_and_persists_artifact():
    celery_app.conf.task_always_eager = True
    with (
        patch("workers.tasks.get_engine", return_value=_mock_engine_with_status("QUEUED")),
        patch("workers.tasks.read_storage_object", return_value=b"Enterprise RAG input text."),
        patch("workers.tasks.write_extracted_artifact") as mock_write,
        patch("workers.tasks._persist_extracted_content") as mock_persist,
        patch("workers.tasks._update_job_and_doc_status") as mock_status,
    ):
        result = process_document.apply(args=[_payload()]).get()

    assert result["status"] == "COMPLETED"
    mock_write.assert_called_once()
    mock_persist.assert_called_once()
    assert mock_status.call_args_list[-1].kwargs["doc_status"] == "COMPLETED"


def test_process_document_corrupted_pdf_marks_failed():
    celery_app.conf.task_always_eager = True
    bad = {**_payload(), "fileExtension": "pdf"}
    with (
        patch("workers.tasks.get_engine", return_value=_mock_engine_with_status("QUEUED")),
        patch("workers.tasks.read_storage_object", return_value=b"%PDF-corrupt"),
        patch("workers.tasks._update_job_and_doc_status") as mock_status,
    ):
        result = process_document.apply(args=[bad]).get()

    assert result["status"] == "FAILED"
    assert result["errorCode"] == "CORRUPTED_PDF"
    assert mock_status.call_args_list[-1].kwargs["doc_status"] == "FAILED"
