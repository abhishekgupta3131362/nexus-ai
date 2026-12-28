# Health Endpoints (Phase 2)

## Node.js Backend — `GET /api/v1/health`

Reports application status and live dependency availability (PostgreSQL + `pgvector`, Redis, and Python AI Service) without exposing credentials or connection strings.

- **200 OK**: Core dependencies (`database`, `redis`) are up (`status: "ok"` when AI service is also up, or `"degraded"` if AI service is temporarily unreachable).
- **503 Service Unavailable**: PostgreSQL or Redis is unreachable (`status: "error"`).

```json
{
  "status": "ok",
  "service": "nexus-backend",
  "environment": "development",
  "timestamp": "2026-12-26T18:00:00.000Z",
  "uptimeSeconds": 12.42,
  "dependencies": {
    "database": { "status": "up", "latencyMs": 3, "pgvector": true },
    "redis": { "status": "up", "latencyMs": 1 },
    "aiService": { "status": "up", "latencyMs": 6 }
  }
}
```

## Python AI Service — `GET /health`

Reports FastAPI service health alongside SQLAlchemy PostgreSQL (`pgvector` presence) and Redis checks.

- **200 OK**: PostgreSQL and Redis are reachable (`status: "ok"`).
- **503 Service Unavailable**: One or both dependencies are down (`status: "error"`).
