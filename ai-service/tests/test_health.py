import os

os.environ.setdefault("AI_DATABASE_URL", "postgresql+psycopg://test:test@localhost:5432/nexus_test")
os.environ.setdefault("AI_REDIS_URL", "redis://localhost:6379/0")
os.environ.setdefault("CELERY_BROKER_URL", "redis://localhost:6379/1")
os.environ.setdefault("CELERY_RESULT_BACKEND", "redis://localhost:6379/2")

from unittest.mock import patch

from fastapi.testclient import TestClient

from app.main import create_app


def test_health_ok_when_dependencies_up():
    with (
        patch("app.api.health.check_database_health", return_value={"status": "up", "latencyMs": 2.1, "pgvector": True}),
        patch("app.api.health.check_redis_health", return_value={"status": "up", "latencyMs": 1.4}),
    ):
        client = TestClient(create_app())
        resp = client.get("/health")
        assert resp.status_code == 200
        body = resp.json()
        assert body["status"] == "ok"
        assert body["dependencies"]["database"]["pgvector"] is True
        assert "postgresql" not in resp.text


def test_health_503_when_dependency_down():
    with (
        patch("app.api.health.check_database_health", return_value={"status": "down", "latencyMs": 1.0}),
        patch("app.api.health.check_redis_health", return_value={"status": "up", "latencyMs": 1.0}),
    ):
        client = TestClient(create_app())
        resp = client.get("/health")
        assert resp.status_code == 503
        assert resp.json()["status"] == "error"
