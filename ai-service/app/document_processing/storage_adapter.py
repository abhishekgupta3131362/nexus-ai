"""Storage adapter for reading source documents and persisting extracted JSON artifacts."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any, Dict

import boto3

from app.config.settings import get_settings
from app.document_processing.base_extractor import DocumentExtractionError


def _safe_local_path(base_dir: str, key: str) -> Path:
    if not key or ".." in key or "\x00" in key or os.path.isabs(key):
        raise DocumentExtractionError("INVALID_STORAGE_KEY", "Invalid storage key", retryable=False)
    root = Path(base_dir).resolve()
    target = (root / key).resolve()
    if root not in target.parents:
        raise DocumentExtractionError("PATH_TRAVERSAL_BLOCKED", "Storage key escapes base directory", retryable=False)
    return target


def read_storage_object(storage_provider: str, storage_key: str) -> bytes:
    settings = get_settings()
    if storage_provider.upper() == "S3":
        client = boto3.client(
            "s3",
            region_name=settings.s3_region,
            endpoint_url=settings.s3_endpoint or None,
            aws_access_key_id=settings.s3_access_key_id or None,
            aws_secret_access_key=settings.s3_secret_access_key or None,
        )
        try:
            obj = client.get_object(Bucket=settings.s3_bucket, Key=storage_key)
            return obj["Body"].read()
        except Exception as exc:
            raise DocumentExtractionError(
                "STORAGE_OBJECT_MISSING",
                f"Failed to download storage object: {exc}",
                retryable=True,
            ) from exc

    path = _safe_local_path(settings.local_storage_path, storage_key)
    if not path.exists():
        raise DocumentExtractionError(
            "STORAGE_OBJECT_MISSING",
            "Source document file does not exist in local storage",
            retryable=False,
        )
    return path.read_bytes()


def write_extracted_artifact(storage_provider: str, storage_key: str, payload: Dict[str, Any]) -> None:
    settings = get_settings()
    encoded = json.dumps(payload, ensure_ascii=False).encode("utf-8")

    if storage_provider.upper() == "S3":
        client = boto3.client(
            "s3",
            region_name=settings.s3_region,
            endpoint_url=settings.s3_endpoint or None,
            aws_access_key_id=settings.s3_access_key_id or None,
            aws_secret_access_key=settings.s3_secret_access_key or None,
        )
        client.put_object(
            Bucket=settings.s3_bucket,
            Key=storage_key,
            Body=encoded,
            ContentType="application/json",
            ServerSideEncryption="AES256",
        )
        return

    path = _safe_local_path(settings.local_storage_path, storage_key)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(encoded)
