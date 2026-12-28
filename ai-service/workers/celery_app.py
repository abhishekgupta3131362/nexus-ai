"""Celery application configuration using Redis broker and result backend."""

from __future__ import annotations

from celery import Celery
from celery.signals import setup_logging

from app.config.settings import get_settings
from app.core.logging import configure_logging

settings = get_settings()

celery_app = Celery(
    "nexus_ai_worker",
    broker=settings.celery_broker_url,
    backend=settings.celery_result_backend,
    include=["workers.tasks"],
)

celery_app.conf.update(
    task_serializer="json",
    result_serializer="json",
    accept_content=["json"],
    timezone="UTC",
    enable_utc=True,
    task_acks_late=True,
    task_reject_on_worker_lost=True,
    worker_prefetch_multiplier=1,
    task_default_retry_delay=5,
    task_max_retries=3,
    result_expires=3600,
    broker_connection_retry_on_startup=True,
)


@setup_logging.connect
def on_setup_logging(**_kwargs) -> None:
    configure_logging(settings.ai_log_level)
