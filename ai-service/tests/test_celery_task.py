import os

os.environ.setdefault("AI_DATABASE_URL", "postgresql+psycopg://test:test@localhost:5432/nexus_test")
os.environ.setdefault("AI_REDIS_URL", "redis://localhost:6379/0")
os.environ.setdefault("CELERY_BROKER_URL", "redis://localhost:6379/1")
os.environ.setdefault("CELERY_RESULT_BACKEND", "redis://localhost:6379/2")

from workers.celery_app import celery_app
from workers.tasks import verify_infrastructure


def test_celery_task_executes_synchronously():
    celery_app.conf.task_always_eager = True
    result = verify_infrastructure.apply(args=[{"ping": "pong"}])
    data = result.get()
    assert data["status"] == "ok"
    assert data["echo"] == {"ping": "pong"}
    assert "executed_at" in data
