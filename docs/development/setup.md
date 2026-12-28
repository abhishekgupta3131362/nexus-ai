# Local Development Guide (Phase 2)

## How Celery Communicates With the AI Service

- Both `ai-service` and `celery-worker` share the same codebase (`ai-service/app` and `ai-service/workers`) and Docker image (`infrastructure/docker/ai-service.Dockerfile`).
- Redis DB `/1` acts as the Celery **broker** (task queue) and DB `/2` acts as the **result backend** (task status/output), keeping them logically separated from DB `/0` (general cache/rate-limiting).
- When FastAPI (or later, backend workflows) enqueues an async job, it publishes a JSON message containing **record IDs only** (never raw secrets or large binary payloads) to the Redis broker.
- `celery-worker` consumes tasks using `task_acks_late=True` and `worker_prefetch_multiplier=1` for reliable execution and automatic retries with exponential backoff.

## Prisma & SQLAlchemy Coexistence

- **Prisma (`backend/prisma/schema.prisma`)** owns database schema migrations for Node.js platform entities.
- **SQLAlchemy (`ai-service/app/core/database.py`)** provides pooled connections for AI/RAG/pgvector queries and LangGraph persistence without conflicting migrations.
