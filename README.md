# NEXUS AI

Enterprise AI Knowledge and Autonomous Workflow Platform.

> **Current Development Status:** **Phase 2 Complete (Project Initialization, Infrastructure & Database Foundation)** — Auth/JWT/RBAC (Phase 3), RAG ingestion/search (Phase 4), LangGraph agents (Phase 5), and workflows (Phase 6) are intentionally deferred per the development roadmap.

---

## 1. Project Overview

NEXUS AI is a multi-tenant SaaS platform designed for grounded enterprise Q&A (hybrid RAG), stateful autonomous AI agents, persistent memory, and governed business workflow automation.

## 2. Architecture Overview

- **Frontend (`frontend/`)**: React + TypeScript + Vite + Tailwind CSS SPA communicating solely with the Node.js backend via REST (`/api/v1`).
- **Node.js Backend (`backend/`)**: Express + TypeScript (ESM) API Gateway handling middleware, validation (Zod), structured logging (Pino), Prisma ORM, Redis connectivity, and dependency health checks.
- **Python AI Service (`ai-service/`)**: FastAPI + Pydantic + SQLAlchemy + Redis service hosting future LangChain/LangGraph/RAG capabilities and Celery worker integration.
- **PostgreSQL + pgvector**: Relational source of truth and vector similarity engine initialized with `vector`, `pgcrypto`, and `citext` extensions.
- **Redis**: Configured with AOF persistence and `noeviction` policy for Celery broker durability; logically partitioned across DB `0` (app), `1` (Celery broker), and `2` (Celery result backend).
- **Celery Worker (`ai-service/workers/`)**: Background task executor sharing `ai-service` modules and consuming tasks via Redis.

See [docs/architecture/phase1_blueprint.md](docs/architecture/phase1_blueprint.md) for the complete Phase 1 blueprint.

## 3. Technology Stack

| Layer | Technologies |
| :--- | :--- |
| Frontend | React 18, TypeScript, Vite, Tailwind CSS v3, React Router, Axios, TanStack Query, Zustand, Lucide React, ESLint, Prettier, Vitest |
| Backend | Node.js (>=20, ESM), Express, TypeScript, Zod, Prisma ORM, PostgreSQL, Redis (`redis`), Pino, Helmet, CORS, Vitest, Supertest |
| AI Service | Python (>=3.11), FastAPI, Uvicorn, Pydantic Settings, SQLAlchemy 2, psycopg 3, pgvector, Redis, Celery, LangChain Core, LangGraph, OpenAI & Google GenAI SDKs, pytest |
| Infrastructure | Docker, Docker Compose, Nginx (unprivileged), PostgreSQL 16 + `pgvector`, Redis 7.4 |

## 4. Folder Structure

```text
nexus-ai/
├── frontend/               # React + TS + Vite SPA shell (no full features yet)
│   ├── src/
│   │   ├── components/     # Reusable UI primitives (StatusBadge, etc.)
│   │   ├── pages/          # Route-level pages (DashboardPage, placeholders)
│   │   ├── layouts/        # Responsive sidebar/topbar layout shell
│   │   ├── hooks/          # TanStack Query & custom React hooks
│   │   ├── services/       # Axios API client & endpoint wrappers
│   │   ├── contexts/       # Zustand client UI stores / contexts
│   │   ├── types/          # Shared TypeScript interfaces
│   │   ├── utils/          # Environment & utility helpers
│   │   └── assets/         # Static bundled assets
│   └── public/             # Static public files
├── backend/                # Node.js + Express + TS (ESM) API service
│   ├── prisma/             # Prisma schema (pgvector/pgcrypto/citext) & migrations
│   ├── src/
│   │   ├── config/         # Zod env validation & Pino logger
│   │   ├── database/       # Prisma & Redis connection handles
│   │   ├── middleware/     # Request ID, 404, centralized error handler
│   │   ├── modules/        # Future domain modules (Phase 3+ Auth/Orgs/Docs)
│   │   ├── routes/         # Versioned Express routers (/api/v1/health)
│   │   ├── services/       # External/AI service clients
│   │   ├── validators/     # Future Zod request validators
│   │   ├── types/          # Shared backend TS types
│   │   └── utils/          # Shared backend utilities
│   └── server.ts           # HTTP bootstrap & graceful shutdown
├── ai-service/             # Python + FastAPI + SQLAlchemy + Celery service
│   ├── app/
│   │   ├── api/            # FastAPI routers (/health)
│   │   ├── config/         # Pydantic Settings
│   │   ├── core/           # Logging, exceptions, SQLAlchemy DB, Redis
│   │   ├── schemas/        # Pydantic request/response schemas
│   │   ├── services/       # Future LLM/provider adapters
│   │   ├── agents/         # Phase 5 LangGraph integration boundary
│   │   ├── rag/            # Phase 4 RAG integration boundary
│   │   ├── memory/         # Phase 4/5 memory boundary
│   │   └── tools/          # Phase 4/5 tool registry boundary
│   ├── workers/            # Celery app & infrastructure verification task
│   └── tests/              # pytest test suite
├── infrastructure/
│   ├── docker/             # Multi-stage Dockerfiles & nginx config
│   ├── database/init/      # PostgreSQL pgvector initialization SQL
│   └── redis/              # Redis persistence & policy config
├── docs/
│   ├── architecture/       # Phase 1 blueprint & target SQL reference
│   ├── api/                # API documentation (health endpoints)
│   └── development/        # Dev guides (Celery & Prisma/SQLAlchemy notes)
├── scripts/                # Infrastructure verification scripts (ps1/sh)
├── docker-compose.yml      # Production-conscious service orchestration
├── docker-compose.dev.yml  # Local dev overrides (exposed ports + hot reload)
├── .env.example            # Documented environment variable template
└── package.json            # Root convenience scripts
```

## 5. Prerequisites

- Node.js `>= 20` and npm `>= 10`
- Python `>= 3.11` (`venv` + `pip`)
- Docker Desktop / Docker Engine + Compose v2 (for containerized infrastructure)

## 6. Installation Instructions

```bash
# 1. Copy environment template
cp .env.example .env

# 2. Install frontend & backend dependencies
npm --prefix frontend install
npm --prefix backend install

# 3. Generate Prisma client
npm run prisma:generate

# 4. Create Python virtual environment & install AI service dependencies
cd ai-service
python -m venv .venv
# Windows: .venv\Scripts\activate   |   Linux/macOS: source .venv/bin/activate
pip install -r requirements.txt
```

## 7. Environment Configuration

All configuration lives in `.env` (copied from [.env.example](.env.example)). Required secrets have **no hardcoded defaults** and fail fast on startup if missing:

| Variable | Consumed By | Notes |
| :--- | :--- | :--- |
| `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` | Docker Postgres | Mandatory for Compose |
| `REDIS_PASSWORD` | Docker Redis & services | Required in Compose |
| `DATABASE_URL` | `backend/` (Prisma) | PostgreSQL URI with `?schema=public` |
| `REDIS_URL` | `backend/` (`redis`) | Redis URI (DB `/0`) |
| `JWT_SECRET` | `backend/` | Minimum 16 characters (used in Phase 3) |
| `AI_SERVICE_URL` | `backend/` | Internal FastAPI base URL |
| `AI_DATABASE_URL` | `ai-service/` & `workers/` | SQLAlchemy `postgresql+psycopg://` URI |
| `AI_REDIS_URL` | `ai-service/` | Redis DB `/0` |
| `CELERY_BROKER_URL` | `ai-service/` & `workers/` | Redis DB `/1` |
| `CELERY_RESULT_BACKEND` | `ai-service/` & `workers/` | Redis DB `/2` |
| `VITE_API_BASE_URL`, `VITE_APP_NAME` | `frontend/` | Public browser-safe variables only |

## 8. Local Development Commands

```bash
npm run dev:frontend     # Vite dev server (http://localhost:5173)
npm run dev:backend      # Express backend (http://localhost:4000)
npm run dev:ai           # FastAPI service (http://localhost:8000)
npm run dev:celery       # Celery worker
npm run build            # Build frontend + backend
npm run lint             # ESLint frontend + backend
npm run typecheck        # TypeScript check frontend + backend
npm run test             # Vitest frontend + backend
npm run test:ai          # pytest AI service
```

## 9. Docker Commands

```bash
# Start full stack with production-conscious multi-stage builds
docker compose up --build

# Start with dev overrides (exposes 5432 & 6379 + reload)
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build

# Verify containers and stop
docker compose ps
docker compose down
```

## 10. Database Setup & Migrations

```bash
# Start Postgres & Redis via Docker first, then run Prisma migrations:
cd backend
npx prisma migrate dev --name init_heartbeat
```

Initialization SQL in `infrastructure/database/init/01-enable-pgvector.sql` automatically enables `vector`, `pgcrypto`, and `citext` on first container boot.

## 11. pgvector Verification

```sql
CREATE EXTENSION IF NOT EXISTS vector;
SELECT extname, extversion FROM pg_extension WHERE extname = 'vector';
```

## 12. API Health Endpoints

- Backend: `GET http://localhost:4000/api/v1/health`
- AI Service: `GET http://localhost:8000/health`

See [docs/api/health.md](docs/api/health.md) for response schemas and status codes.

## 13. Troubleshooting

- **`Invalid environment configuration` on backend start**: Ensure `.env` exists in `backend/` (or exported in shell) with `DATABASE_URL`, `REDIS_URL`, and `JWT_SECRET` (16+ chars).
- **503 on `/api/v1/health`**: PostgreSQL or Redis is unreachable or credentials mismatch. Verify containers with `docker compose ps`.
- **Docker unavailable on local machine**: Install Docker Desktop (Windows/macOS) or Docker Engine (Linux) to run containerized Postgres+`pgvector`, Redis, and Celery.

## 14. Current Development Status

- **Phase 1 — Complete**: System architecture & engineering blueprint (`docs/architecture/phase1_blueprint.md`)
- **Phase 2 — Complete**: Monorepo layout, foundational React shell, Node.js ESM Express/Prisma/Redis/Pino backend, Python FastAPI/SQLAlchemy/Redis/Celery AI service, Docker Compose, env config, tests, and docs.
- **Phase 3 — Pending approval**: Auth, JWT, refresh token rotation, RBAC, and user management.
