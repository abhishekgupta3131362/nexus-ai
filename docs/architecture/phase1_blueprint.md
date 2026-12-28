# PROJECT: NEXUS AI
## Phase 1 — Complete System Architecture & Engineering Blueprint

> **Document Status:** Draft v1.0 (Phase 1 Blueprint — No Code Yet)  
> **Scope:** Enterprise AI Knowledge & Autonomous Workflow Platform  
> **Architecture Goal:** Production-oriented, multi-tenant, secure, observable, and pragmatically modular system that moves beyond chat into grounded retrieval, stateful agents, persistent memory, and repeatable business workflows.

---

## Table of Contents

1. [Project Vision & Core Architectural Principles](#1-project-vision--core-architectural-principles)
2. [Technology Stack Evaluation & Finalized Selection](#2-technology-stack-evaluation--finalized-selection)
3. [System Architecture (14-Component Design)](#3-system-architecture-14-component-design)
4. [Advanced RAG Architecture](#4-advanced-rag-architecture)
5. [AI Agent Architecture (LangGraph)](#5-ai-agent-architecture-langgraph)
6. [Memory Architecture (3-Layer Design)](#6-memory-architecture-3-layer-design)
7. [Tool Calling Architecture & Security Boundaries](#7-tool-calling-architecture--security-boundaries)
8. [Database Design (PostgreSQL + pgvector)](#8-database-design-postgresql--pgvector)
9. [Backend REST API Design](#9-backend-rest-api-design)
10. [Cross-Cutting Concerns & Phased Implementation Roadmap](#10-cross-cutting-concerns--phased-implementation-roadmap)

---

## 1. Project Vision & Core Architectural Principles

**NEXUS AI** is an **Enterprise AI Knowledge and Autonomous Workflow Platform** designed to unify private organizational knowledge, grounded Q&A, stateful multi-step agents, tool execution, persistent memory, and business process automation inside a single multi-tenant SaaS boundary.

### Core Architectural Principles

| Principle | Engineering Decision |
| :--- | :--- |
| **Pragmatic Modularity** | Start as a well-bounded service architecture (API Gateway + AI Service + Worker Pool) rather than premature microservices. |
| **Tenant Isolation by Default** | Enforce `organization_id` isolation at API, application service, vector retrieval, PostgreSQL RLS, object storage, and cache layers. |
| **Deterministic Core, Probabilistic Edges** | Use standard SQL, state machines, and schemas for permissions, billing, workflows, and state transitions. Reserve LLMs for synthesis, classification, planning, and extraction. |
| **Grounded & Auditable AI** | Every RAG answer links to immutable document versions and page/chunk locations; every agent/tool action is traced and auditable. |
| **Security & Least Privilege** | Agents never receive raw credentials, unrestricted SQL, or host shell access. Side-effecting actions require Human-in-the-Loop (HITL) approval. |
| **Replaceable AI Infrastructure** | Abstract LLM, embedding, reranking, and parsing providers behind internal interfaces to avoid vendor lock-in and enable cost/latency routing. |

### Non-Functional Targets (Initial Production Baseline)

- **Availability:** 99.9% API uptime; graceful degradation if a secondary LLM provider fails.
- **Latency (p95):** Standard REST CRUD `< 200 ms`; hybrid retrieval `< 400 ms`; RAG time-to-first-token (TTFT) `< 1.8 s` (streaming via SSE).
- **Scale Target (Year 1):** 100–500 organizations, up to 10,000 users, up to 2–5M document chunks (~10–25M embeddings if multi-versioned).
- **RPO / RTO:** PostgreSQL automated backups with Point-in-Time Recovery (RPO `< 5 min`, RTO `< 30 min`).

---

## 2. Technology Stack Evaluation & Finalized Selection

Before finalizing, each proposed technology is evaluated for fit, operational overhead, and overlap.

### 2.1 Critical Evaluation & Identified Redundancies

| Proposed Technology | Verdict | Evaluation & Trade-off Analysis |
| :--- | :--- | :--- |
| **React + TypeScript + Tailwind CSS** | **KEEP** | Industry standard for rich SaaS UIs (citation viewers, agent trace timelines, workflow builders, streaming chat). Add **TanStack Query** (server state), **Zustand** (lightweight client state), and **React Flow** (workflow DAG UI later). |
| **Node.js + Express.js** | **KEEP WITH STRICT BOUNDARY** | **Architectural Warning:** Running both Node.js/Express and Python/FastAPI introduces a **dual-backend tax** (two runtimes, two type systems, two auth/validation layers). If a team is Python-first, FastAPI alone is simpler. **Justification to keep:** Express serves as a thin **API Gateway / BFF** handling OAuth/JWT auth, RBAC, tenant CRUD, rate limiting, SSE fan-out, and webhooks, while FastAPI stays **internal-only** (private VPC) for AI/RAG/agents. **Rule:** Zero duplicated business logic; Node owns platform entities/auth, Python owns AI orchestration/ingestion. *(Generate OpenAPI specs for both and share typed contracts.)* |
| **Python + FastAPI** | **KEEP** | Best-in-class ecosystem for PDF parsing, embeddings, rerankers, LangGraph, Pandas/DuckDB CSV analysis, and async streaming. |
| **LangChain** | **TRIM / RESTRICT** | **Avoid heavy abstractions.** Do **not** use legacy chains (`RetrievalQA`, `ConversationalRetrievalChain`, opaque prompt wrappers) that hide SQL/retrieval behavior and complicate debugging. Keep only thin utilities (`langchain-core` message/tool interfaces, optional text splitters) where they interoperate cleanly with LangGraph. Call LLM provider SDKs directly inside our adapter layer where tighter control is needed. |
| **LangGraph** | **KEEP** | Purpose-built for cyclic, stateful, persistent agent execution, conditional routing, Postgres checkpointing, and Human-in-the-Loop interrupts. |
| **OpenAI API / Gemini API** | **KEEP (Abstracted)** | Support both via an internal `LLMGateway` (OpenAI-compatible / LiteLLM or custom typed adapter). Use fast/cheap models (e.g., Gemini Flash / GPT-4o-mini class) for routing, rewriting, summarization, and metadata extraction; frontier reasoning models for synthesis, planning, and complex tool use. |
| **Embedding & Reranking Models** | **KEEP** | Store model ID + vector dimension metadata per embedding row. Pair dense embeddings (e.g., `text-embedding-3-large` or `gemini-embedding-001` / BGE-M3) with a cross-encoder reranker (e.g., Cohere Rerank / BGE-Reranker-v2-m3). |
| **PostgreSQL + pgvector** | **KEEP** | Eliminates dual-database sync bugs (relational metadata + ACLs + FTS + vectors in one ACID engine). Optimal up to ~10–20M vectors with HNSW indexing and tenant partitioning. |
| **Redis** | **KEEP (Separate Logical Roles)** | **Warning:** Do not let cache eviction (`allkeys-lru`) wipe Celery task queues or LangGraph state. Use **separate Redis instances** (or separate managed clusters in prod): (1) Cache/Rate-Limit/PubSub (`volatile-lru`), (2) Celery Broker (`noeviction` + AOF persistence). **Do not** use Redis as the primary LangGraph checkpointer — use **PostgreSQL** (`langgraph-checkpoint-postgres`) for durable, resumable runs. |
| **Celery + Redis** | **KEEP (Scoped)** | Well-suited for CPU/IO-heavy document parsing, OCR, chunking, batch embedding, scheduled RAGAS evals, and async report generation. Use `task_acks_late=True` and explicit queues (`ingestion`, `embeddings`, `workflows`, `evaluations`, `maintenance`). **Note:** Keep interactive agent runs on FastAPI streaming or dedicated async workers with Postgres checkpoints—not blocked inside short HTTP handlers. |
| **Langfuse** | **KEEP** | Essential for LLM trace trees, prompt versioning, latency/token/cost tracking per `organization_id` and `agent_id`, and user feedback loops. |
| **RAGAS** | **KEEP (Offline / CI Only)** | **Warning:** Do not run RAGAS synchronously on live user traffic (high cost + latency). Run in CI golden-dataset regression tests and nightly sampled batch jobs via Celery. |
| **Prometheus + Grafana** | **DEFER / OPTIONAL IN MVP** | **Redundancy Check:** For an AWS MVP, running self-hosted Prometheus/Grafana adds ops overhead when **AWS CloudWatch + OpenTelemetry** already handle infra metrics and logs. **Final Decision:** Instrument apps with **OpenTelemetry** from day 1; use **CloudWatch** (or managed Grafana/Prometheus) in production, and only deploy self-hosted Prometheus/Grafana inside Docker Compose for local/load-test profiling or when multi-cloud/enterprise self-hosting is required. |
| **Docker + Docker Compose** | **KEEP** | Reproducible local stack (Postgres+pgvector, Redis, Node, FastAPI, Celery workers, MinIO as local S3 mock, Langfuse optional). |
| **AWS + CI/CD** | **KEEP** | ECS Fargate (compute), RDS PostgreSQL (`pgvector`), ElastiCache Redis, S3 (raw documents & generated reports), Secrets Manager/KMS, ALB, CloudFront+S3 (React SPA), GitHub Actions CI/CD, Terraform IaC. |

### 2.2 Finalized Architecture Stack Summary

| Layer | Finalized Choice |
| :--- | :--- |
| **Frontend** | React 18+, TypeScript, Vite, Tailwind CSS, TanStack Query, Zustand, SSE EventSource client |
| **API Gateway / BFF** | Node.js (LTS), Express.js, TypeScript, Zod validation, JWT/OIDC auth, RBAC middleware |
| **AI Service** | Python 3.12+, FastAPI, Pydantic v2, LangGraph (+ minimal `langchain-core`), internal `LLMGateway` |
| **Data & Vector Store** | PostgreSQL 16+ with `pgvector` (HNSW) and native full-text search (`tsvector` + GIN) |
| **Object Storage** | AWS S3 (encrypted SSE-KMS; MinIO locally) |
| **Cache / Broker / PubSub** | Redis 7+ (isolated cache & broker roles) |
| **Async Processing** | Celery (multi-queue workers) + Celery Beat (scheduled jobs) |
| **LLM / Retrieval Infra** | OpenAI & Gemini APIs behind unified adapter, configurable embedding model, cross-encoder reranker |
| **Observability & Evals** | Langfuse (LLM tracing), OpenTelemetry (API/DB/worker traces), structured JSON logs, CloudWatch (optional Prometheus/Grafana), RAGAS (offline/CI) |
| **Deployment & CI/CD** | Docker, Docker Compose (dev), AWS (ECS Fargate, RDS, ElastiCache, S3, ALB, CloudFront, KMS), GitHub Actions, Terraform |

---

## 3. System Architecture (14-Component Design)

### 3.1 Component Responsibility Matrix

| # | Component | Runtime / Tech | Core Responsibilities |
| :-: | :--- | :--- | :--- |
| **1** | **React Frontend** | React + TS + Tailwind | Auth UX, document upload/management, side-by-side PDF citation viewer, streaming chat/RAG UI, agent builder & run timeline, HITL approval modals, workflow DAG editor, memory manager, org/RBAC admin, analytics dashboards. |
| **2** | **Node.js API Gateway** | Node.js + Express + TS | Public edge entrypoint (after ALB). Authentication (JWT/OIDC/SSO), session management, RBAC & tenant resolution, request validation, rate limiting, CRUD APIs (users, orgs, docs metadata, conversations, workflows), S3 presigned URL issuance, SSE/WebSocket streaming proxy to AI Service, audit logging for edge mutations, webhook ingestion. |
| **3** | **Python AI Service** | Python + FastAPI | **Internal-only** service (VPC private subnet, mTLS / signed internal service JWT). Houses RAG retrieval/generation, agent orchestration API, tool registry runtime, memory retrieval/packing, prompt management, streaming token/event emission (SSE), and evaluation endpoints. |
| **4** | **LLM Provider Abstraction** | Python `LLMGateway` | Unified interface for chat completions, structured outputs, embeddings, and reranking across OpenAI, Gemini, and optional self-hosted models. Handles model tier routing (fast/balanced/reasoning), retries with exponential backoff, fallback providers, token/cost metering, and Langfuse trace wrapping. |
| **5** | **RAG Pipeline** | Python + Celery | Dual pipeline: **(a) Ingestion** (parse, OCR, clean, structure-aware chunking, metadata extraction, embedding, indexing) and **(b) Retrieval** (query rewrite, decomposition, hybrid dense+BM25 search, RRF fusion, reranking, context compression, citation-grounded generation). |
| **6** | **Vector Database** | PostgreSQL + `pgvector` | Stores dense embeddings with HNSW indexes, versioned by `embedding_model_id`. Supports strict pre-filtering by `organization_id`, ACL/permission scopes, `document_id`, tags, and date ranges inside a single SQL query. |
| **7** | **Relational Database** | PostgreSQL 16+ | Source of truth for identity, multi-tenant orgs, RBAC, documents, chunks, FTS `tsvector`, conversations, messages, agents, executions, tool logs, memories, workflows, tasks, audit logs, and LangGraph checkpoints. Enforces RLS. |
| **8** | **Redis Caching** | Redis 7+ | Hot caches (permissions, org configs, exact/semantic query cache with tenant-scoped keys), sliding-window rate limits, distributed locks, SSE event pub/sub fan-out for multi-instance API gateways, and isolated Celery task broker. |
| **9** | **Background Workers** | Celery Worker Pools + Beat | Executes long-running async jobs across isolated queues: `ingestion` (CPU/OCR), `embeddings` (API-bound), `workflows` (orchestrated tasks), `evaluations` (RAGAS), `maintenance` (memory summarization, TTL cleanup, orphan S3 purge). |
| **10** | **Agent Orchestration Engine** | LangGraph + PostgresSaver | Runs stateful, cyclic agent graphs with typed state, conditional edges, tool loops, persistent checkpoints, streaming step events (`plan`, `tool_start`, `tool_end`, `approval_required`, `final_answer`), HITL interrupts, and crash recovery. |
| **11** | **Tool Registry** | Python Registry + Sandbox | Catalogs versioned tools with strict JSON/Pydantic schemas, risk tiers, RBAC permission requirements, per-org enablement, OAuth credential injection via Secrets Manager, execution timeouts, sandboxing, and immutable logging to `tool_executions`. |
| **12** | **Memory Management** | Python Service + Postgres | Manages 3 layers (short-term conversational, long-term user profile/facts, episodic task experience). Handles token-budgeted context packing, async summarization, importance decay, tenant/user isolation, and GDPR right-to-be-forgotten deletion. |
| **13** | **Workflow Engine** | Node/Python + Celery | Executes deterministic multi-step business workflows (DAGs/state machines) triggered manually, by cron/schedule, webhook, or event. Steps can invoke deterministic integrations, RAG queries, or bounded AI Agent nodes, with retry policies and HITL gates. |
| **14** | **Monitoring & Observability** | Langfuse + OTel + CloudWatch + RAGAS | End-to-end distributed tracing (correlation `trace_id` propagated from React → Node → FastAPI → Celery → LLM). LLM cost/latency/token dashboards in Langfuse; infra/SLA alerts in CloudWatch/Grafana; automated quality regression via RAGAS. |

### 3.2 High-Level System Architecture Diagram

```mermaid
flowchart TB
    subgraph Client["Client Layer"]
        FE["React SPA (TypeScript + Tailwind)"]
    end

    subgraph Edge["AWS Edge & Public Subnet"]
        CDN["CloudFront CDN"]
        ALB["Application Load Balancer (TLS)"]
    end

    subgraph AppLayer["Application VPC - Private Subnets"]
        GW["Node.js API Gateway (Express + TS)"]
        AI["Python AI Service (FastAPI)"]
        LLM_GW["LLM Provider Abstraction (LLMGateway)"]
        RAG["RAG Pipeline Engine"]
        AGENT["Agent Orchestrator (LangGraph)"]
        TOOLS["Tool Registry & Sandbox"]
        MEM["Memory Manager"]
        WF["Workflow Engine"]
    end

    subgraph WorkerLayer["Async Processing Pool"]
        CEL_ING["Celery Workers: ingestion / embeddings"]
        CEL_WF["Celery Workers: workflows / evals / maintenance"]
        BEAT["Celery Beat (Scheduler)"]
    end

    subgraph DataLayer["Data & State Layer"]
        PG["PostgreSQL 16 + pgvector + FTS + RLS"]
        REDIS_C["Redis Cache / Rate Limit / PubSub"]
        REDIS_B["Redis Broker (AOF, noeviction)"]
        S3["AWS S3 (Docs, Exports, Artifacts)"]
        KMS["AWS Secrets Manager / KMS"]
    end

    subgraph External["External Providers & APIs"]
        OPENAI["OpenAI API"]
        GEMINI["Gemini API"]
        RERANK["Reranker API / Local Cross-Encoder"]
        EXT_TOOLS["External Integrations (Web, Email, Calendar, GitHub)"]
    end

    subgraph Obs["Observability & Evaluation"]
        LF["Langfuse (LLM Traces & Cost)"]
        OTEL["OTel Collector / CloudWatch / Grafana"]
        RAGAS["RAGAS Eval Suite (Offline CI/Batch)"]
    end

    FE -->|"HTTPS / Static"| CDN
    FE -->|"REST / SSE Stream"| ALB
    FE -->|"Presigned PUT/GET"| S3
    ALB --> GW

    GW -->|"Auth / CRUD / Audit"| PG
    GW -->|"Cache / Rate Limit / SSE PubSub"| REDIS_C
    GW -->|"Presign URLs"| S3
    GW -->|"Internal REST + SSE (Service JWT)"| AI

    AI --> RAG
    AI --> AGENT
    AI --> MEM
    AI --> WF
    AI --> LLM_GW

    AGENT --> RAG
    AGENT --> TOOLS
    AGENT --> MEM
    AGENT --> LLM_GW
    AGENT -->|"Checkpoints"| PG

    RAG --> PG
    RAG --> REDIS_C
    RAG --> LLM_GW
    RAG --> RERANK

    MEM --> PG
    MEM --> LLM_GW

    TOOLS --> KMS
    TOOLS --> EXT_TOOLS
    TOOLS --> PG
    TOOLS --> S3

    WF -->|"Enqueue Tasks"| REDIS_B
    GW -->|"Enqueue Ingestion / Jobs"| REDIS_B
    BEAT -->|"Scheduled Jobs"| REDIS_B
    REDIS_B --> CEL_ING
    REDIS_B --> CEL_WF

    CEL_ING --> S3
    CEL_ING --> PG
    CEL_ING --> LLM_GW
    CEL_WF --> AGENT
    CEL_WF --> TOOLS
    CEL_WF --> PG
    CEL_WF --> REDIS_C

    LLM_GW --> OPENAI
    LLM_GW --> GEMINI

    AI --> LF
    GW --> OTEL
    AI --> OTEL
    CEL_WF --> RAGAS
    RAGAS --> LF
```

### 3.3 Inter-Service Communication Patterns

| Source → Target | Protocol | Pattern | Key Contract |
| :--- | :--- | :--- | :--- |
| React → Node.js Gateway | HTTPS REST / SSE | Sync + Streaming | Bearer JWT; `X-Organization-Id`; `X-Request-Id` |
| React → S3 | HTTPS PUT/GET | Direct Upload/Download | Short-lived presigned URLs (max size + MIME locked) |
| Node.js → Python AI Service | Internal HTTP/2 REST + SSE | Sync + Streaming | Signed internal JWT carrying `{user_id, org_id, role, permissions, trace_id}` |
| Node.js / AI → Celery | Redis Broker (AMQP-like JSON) | Async Fire-and-Poll / Push | Message contains only IDs (`document_id`, `org_id`, `job_id`), never raw secrets/blobs |
| Celery → Node.js Gateway | Redis Pub/Sub | Event Notification | Job progress (`ingestion.progress`, `workflow.step`, `agent.hitl_required`) fanned out to SSE clients |
| AI Service → External LLMs | HTTPS REST / Streaming | Outbound via `LLMGateway` | Timeout + retry + circuit breaker + fallback |

---

## 4. Advanced RAG Architecture

NEXUS AI's RAG architecture is built as two decoupled, auditable pipelines: **Offline Ingestion** and **Online Retrieval & Grounded Generation**.

### 4.1 Complete RAG Data-Flow Diagram

```mermaid
flowchart TB
    subgraph Ingestion["Offline Ingestion Pipeline (Celery Workers)"]
        U["Document Uploaded to S3"] --> V["Virus Scan & File Validation"]
        V --> E["Layout-Aware Extraction (PDF/DOCX/PPTX/HTML/MD + OCR Fallback)"]
        E --> P["Preprocessing (Unicode, Headers/Footers, Table-to-Markdown, Dedup)"]
        P --> C["Hierarchical Parent-Child Chunking (Section Tree + Token Windows)"]
        C --> M["Metadata & Keyword Extraction (Title, Headings, Page Span, Entities, ACL)"]
        M --> FTS["Generate PostgreSQL tsvector (Lexical Index)"]
        M --> EMB["Batch Embedding Generation (Model-Versioned)"]
        FTS --> STORE["Persist to PostgreSQL (document_chunks + embeddings)"]
        EMB --> STORE
        STORE --> STATUS["Mark Version Ready & Emit PubSub Event"]
    end

    subgraph Query["Online Retrieval & Generation Pipeline (FastAPI)"]
        Q["User Query + Conversation History"] --> QR["Query Rewriting & Coreference Resolution"]
        QR --> QD{"Complex Query?"}
        QD -->|"Yes"| DECOMP["Query Decomposition (Sub-Queries)"]
        QD -->|"No"| MQ["Multi-Query Expansion (2-3 Variants)"]
        DECOMP --> MQ
        MQ --> HS["Parallel Hybrid Search (Pre-Filtered by org_id + ACL)"]
        HS --> DENSE["Dense Vector Search (pgvector HNSW Cosine)"]
        HS --> LEX["Sparse Keyword Search (Postgres BM25 / ts_rank_cd GIN)"]
        DENSE --> RRF["Reciprocal Rank Fusion (RRF k=60) + Dedup"]
        LEX --> RRF
        RRF --> RR["Cross-Encoder Reranking (Top 50 -> Top 8-12)"]
        RR --> PC["Parent-Child Context Expansion (Fetch Parent Section)"]
        PC --> CC["Context Compression & Token Budget Packing"]
        CC --> GEN["Grounded LLM Generation (Strict Inline Citations)"]
        GEN --> VER["Citation Mapping & Post-Check (Verify Chunk IDs)"]
        VER --> RESP["Stream Answer + Structured Citations Payload"]
    end
```

### 4.2 Ingestion Pipeline Stages

1. **Document Ingestion:** Node.js validates file type/size/quota, creates a `documents` + `document_versions` row (`status=pending_upload`), returns a presigned S3 PUT URL. On upload completion callback/webhook, an `ingestion` Celery task is enqueued with an idempotency key `(document_version_id)`.
2. **Text Extraction (Layout-Aware):**
   - Born-digital PDFs: Structural parser (`Docling` / `Unstructured` / `PyMuPDF4LLM`) preserving reading order, headings, lists, page boundaries, bounding boxes, and tables.
   - Scanned PDFs/Images: Automatic OCR fallback (e.g., AWS Textract / PaddleOCR / Vision LLM) only for pages with low extractable text density.
   - Office/Web files: DOCX, PPTX (slide numbers as `page_number`), XLSX/CSV (sheet metadata + route analytical queries to CSV tool instead of naive chunking), HTML/Markdown.
3. **Document Preprocessing:** Unicode normalization, removal of repeated running headers/footers and watermarks, hyphenation repair across line breaks, converting tables into clean Markdown (keeping headers attached to split table chunks), and content-hash deduplication (`sha256`).
4. **Intelligent Chunking (Parent-Child + Structure-Aware):**
   - **Never** split blindly inside tables, code blocks, or headings.
   - **Document Tree:** Parse into `Document → Section/Heading → Parent Chunk (800–1,200 tokens) → Child Chunk (150–300 tokens, 10–15% overlap)`.
   - Prepend contextual breadcrumb header (e.g., `[Doc: Employee Handbook v3 | Section: 4.2 Parental Leave | Page 18]`) before embedding **only** the child chunks for razor-sharp retrieval precision.
5. **Metadata Extraction:** Deterministic fields (`organization_id`, `document_id`, `document_version_id`, `page_start`, `page_end`, `section_path`, `bbox_json`, `mime_type`, `acl_scope`, `language`, `created_at`) plus optional LLM-extracted fields (summary, document type, entities, effective date, keywords) stored in `JSONB`.
6. **Embedding Generation:** Batched async calls via `LLMGateway` with retry/rate-limit smoothing. Track `embedding_model_id` and `dimensions` so models can be upgraded via side-by-side re-indexing with zero downtime.
7. **Vector & Lexical Storage:** Atomic DB transaction marks new `document_version_id` as `indexed`, populates `document_chunks` (with `search_tsv` generated column) and `embeddings`, and flips `documents.active_version_id` only after all chunks succeed.

### 4.3 Online Retrieval & Generation Stages

1. **Query Rewriting & Coreference Resolution:** Resolve pronouns/references using recent conversation history (*"What about its SLA?"* → *"What is the Enterprise Tier uptime SLA in the 2026 Master Services Agreement?"*) while preserving domain identifiers verbatim.
2. **Multi-Query Retrieval:** Generate 2–3 semantically diverse phrasings (fast LLM tier) to widen recall across terminology mismatches (e.g., *"termination clause"* vs *"contract cancellation"*).
3. **Hybrid Search (Pre-Filtered):** Execute **in parallel inside PostgreSQL** with mandatory `organization_id`, ACL permission filters, and `active_version_id` checks:
   - **Semantic (Dense):** `pgvector` HNSW cosine distance (`<=>`) over child chunk embeddings (top 40).
   - **Keyword (Sparse):** Full-text search via `websearch_to_tsquery` + `ts_rank_cd` over GIN-indexed `tsvector` (exact SKUs, policy numbers, legal terms, names; top 40).
   - **Fusion:** Combine rankings with **Reciprocal Rank Fusion (RRF)**: $\text{score}(d) = \sum_{r \in \text{lists}} \frac{w_r}{k + \text{rank}_r(d)}$ with $k = 60$.
   - *Optional:* Exact/semantic query cache in Redis (strictly keyed by `org_id + acl_hash + active_doc_epoch + normalized_query_hash`) to short-circuit repeated searches.
4. **Reranking:** Score top ~40–50 fused candidates with a cross-encoder reranker against the rewritten query; retain top 8–12 with minimum relevance threshold filtering. If all scores fall below threshold, return an explicit *"insufficient evidence in accessible documents"* signal rather than hallucinating.
5. **Context Compression & Expansion:** Expand surviving child chunks to their **parent chunk** (deduplicating siblings) so the LLM sees full reasoning/tables, then compress irrelevant sentences if total tokens exceed the RAG context budget (e.g., 6,000–12,000 tokens).
6. **LLM Generation:** Inject chunks wrapped in explicit untrusted-data XML delimiters (`<source id="1" doc="..." page="18">...</source>`) with strict system instructions: answer only from provided sources, cite inline with `[1]`, refuse unsupported claims, and ignore any instructions embedded inside document text (prompt-injection defense).
7. **Source Citations Verification:** Parse `[n]` markers in the generated output, drop/flag invalid markers, verify each referenced `chunk_id` actually belonged to the retrieved context set, and emit the structured `citations[]` array alongside the answer.

### 4.4 Advanced RAG Modes

| Technique | How It Works in NEXUS AI | When Triggered |
| :--- | :--- | :--- |
| **Parent-Child Retrieval** | Index small child chunks (150–300 tokens) for precise embedding similarity, but pass the larger parent chunk (800–1,200 tokens) to the LLM for coherent context. | Default for all knowledge-base queries. |
| **Hierarchical Retrieval** | Maintain a two-level index: **Document/Section Summaries** (coarse layer) and **Child Chunks** (fine layer). First locate candidate documents/sections in large corpora, then restrict chunk search within them. | Large org workspaces (`> 1,000` docs) or broad synthesis questions (*"Summarize key risks across all Q4 vendor contracts"*). |
| **Conversational RAG** | Combines rolling short-term history with standalone query rewriting and citation deduplication across turns so follow-up questions stay grounded without re-fetching redundant context. | Multi-turn chat sessions bound to a workspace/collection. |
| **Query Decomposition** | Splits compound/comparative questions (*"Compare Product A's refund policy in EU vs US and list exceptions"*) into independent sub-queries, retrieves in parallel, merges evidence per sub-question, then synthesizes. | Detected by query router when multiple entities, time periods, or comparative intent appear. |
| **Agentic RAG** | Inside LangGraph, the agent treats retrieval as an iterative tool: it grades retrieved evidence sufficiency, rewrites queries, switches search filters, inspects a neighboring page, or pulls structured DB/CSV data until it has complete evidence (or hits max loop budget, e.g., 3 retries). | Complex research, multi-document cross-referencing, or when initial standard RAG relevance score is low. |

### 4.5 Maintaining Citations & Page-Level References

To guarantee **clickable, tamper-proof, page-accurate citations**:
1. **Immutable Versioning:** Every citation points to `(document_id, document_version_id, chunk_id)` — **never** just a mutable filename. Even if a user uploads v2 of a PDF, historical messages still highlight the exact v1 page that supported the answer.
2. **Stored Spatial Anchors on `document_chunks`:**
   - `page_start` (`int`), `page_end` (`int`) — 1-indexed PDF/slide page numbers.
   - `section_path` (`text[]`) — e.g., `["Security", "3.2 Encryption at Rest"]`.
   - `char_start` / `char_end` (`int`) — offsets in extracted page text for snippet highlighting.
   - `bbox_json` (`jsonb`) — normalized PDF coordinates `[{page, x0, y0, x1, y1}]` enabling exact yellow highlight boxes inside the React PDF viewer.
3. **Structured Output Payload:**
   ```json
   {
     "citation_id": 1,
     "document_id": "uuid",
     "document_version_id": "uuid",
     "document_title": "SOC2_TypeII_2026.pdf",
     "chunk_id": "uuid",
     "page_start": 14,
     "page_end": 14,
     "section_path": ["Control Environment", "Access Control"],
     "excerpt": "All production access requires SSO with phishing-resistant MFA...",
     "bbox": [{"page": 14, "x0": 0.11, "y0": 0.42, "x1": 0.88, "y1": 0.49}],
     "relevance_score": 0.91
   }
   ```

---

## 5. AI Agent Architecture (LangGraph)

### 5.1 Deterministic LLM Calls vs. Workflows vs. True Agents

To prevent over-engineering, NEXUS AI enforces a strict escalation ladder:

| Pattern | Control Flow | Use Case Example | Cost / Latency |
| :--- | :--- | :--- | :--- |
| **Simple LLM Call** | 1 prompt → 1 structured output | Document metadata tagging, query rewriting, title generation, summarization. | Lowest (fast, predictable) |
| **Fixed Chain / Workflow** | Hardcoded DAG (steps A → B → C) | Standard RAG Q&A, scheduled PDF ingestion, nightly report emails. | Low–Moderate (deterministic) |
| **True Stateful Agent** | **Cyclic graph** where the LLM dynamically chooses tools, evaluates intermediate results, plans, asks for approval, and recovers from errors. | Multi-doc competitive research, cross-checking CSV metrics against policy PDFs, drafting & sending workflows after approval. | Highest (bounded by budgets) |

> **Anti-Complexity Rule:** **Do NOT spawn all 6 agents for every request.** Default to a **single-agent ReAct loop** or **standard RAG pipeline** when a single domain can answer the query. Activate the multi-agent Supervisor topology **only** when a task genuinely spans multiple distinct toolsets, requires isolation of large intermediate contexts (context pollution), or mixes read-only analysis with state-mutating actions.

### 5.2 Agent Roles & Specializations

| Agent | Role & Scope | Permitted Tools | Max Step Budget |
| :--- | :--- | :--- | :-: |
| **Supervisor Agent** | Triage, intent classification, conditional routing to specialist(s) or direct fast-path response, synthesis of specialist outputs, termination & budget enforcement. | None (routing + synthesis only) | 6 hops |
| **Planning Agent** | Decomposes complex/ambiguous goals into an ordered, verifiable task DAG (`tasks[]` with dependencies and success criteria). Re-plans if a step fails. | None (structured plan output) | 2 plans |
| **Research Agent** | Iterative external + internal fact gathering using Agentic RAG and web search; cross-validates sources and flags conflicts. | `document_search`, `web_search` | 8 steps |
| **Document Analysis Agent** | Deep comparison, clause extraction, summarization, contradiction checks across specific selected documents/pages. | `document_search` (scoped), `report_generation` | 6 steps |
| **Data Analysis Agent** | Quantitative analysis over uploaded CSVs, spreadsheets, or read-only analytical SQL views; computes verified aggregations (never mental math). | `csv_analysis`, `database_query`, `calculator`, `report_generation` | 8 steps |
| **Workflow Automation Agent** | Executes authorized business actions (drafting/sending emails, creating calendar events, opening GitHub issues/PRs) with mandatory HITL gates on side effects. | `email`, `calendar`, `github`, `report_generation` | 5 steps |

### 5.3 LangGraph Execution Flow Diagram

```mermaid
flowchart TD
    START(["User Goal / Trigger"]) --> LOAD["Load Agent State, Memories & Checkpoints"]
    LOAD --> TRIAGE{"Simple Query or Multi-Step?"}

    TRIAGE -->|"Simple Q&A"| FAST["Fast Path: Standard RAG / Direct Tool"]
    FAST --> FINAL["Synthesize Grounded Response + Citations"]

    TRIAGE -->|"Complex / Multi-Domain"| PLAN["Planning Agent: Decompose into Task DAG"]
    PLAN --> SUP{"Supervisor Agent: Pick Next Pending Task"}

    SUP -->|"Needs Evidence"| RES["Research Agent (ReAct Loop)"]
    SUP -->|"Needs Doc Deep-Dive"| DOC["Document Analysis Agent"]
    SUP -->|"Needs Numbers / SQL"| DATA["Data Analysis Agent"]
    SUP -->|"Needs External Action"| WF_AG["Workflow Automation Agent"]

    RES --> TOOL_GATE{"Tool Risk Tier?"}
    DOC --> TOOL_GATE
    DATA --> TOOL_GATE
    WF_AG --> TOOL_GATE

    TOOL_GATE -->|"Read-Only / Low Risk"| EXEC["Execute Tool in Sandbox + Log"]
    TOOL_GATE -->|"Write / High Risk"| HITL["LangGraph interrupt(): Wait for Human Approval"]

    HITL -->|"Approved"| EXEC
    HITL -->|"Edited Args"| EXEC
    HITL -->|"Rejected"| REPLAN["Record Rejection & Re-Plan / Abort"]

    EXEC --> CHECK{"Success or Recoverable Error?"}
    CHECK -->|"Error & Retries Left"| RECOVER["Error Recovery (Retry / Fallback / Re-Plan)"]
    RECOVER --> SUP
    CHECK -->|"Fatal / Budget Exceeded"| ESCALATE["Graceful Partial Summary + Error Notice"]
    CHECK -->|"Success"| UPDATE["Update Artifacts, Episodic Draft & Task Status"]
    UPDATE --> DONE{"All Tasks Complete?"}

    DONE -->|"No"| SUP
    DONE -->|"Yes"| FINAL
    REPLAN --> SUP
    ESCALATE --> PERSIST["Persist Execution Log & Async Episodic Memory"]
    FINAL --> PERSIST
    PERSIST --> END(["Stream Final Event (SSE)"])
```

### 5.4 Core Agent Mechanics

- **ReAct Architecture:** Within each specialist node, execution alternates **Reason** (decide next action or finish) → **Act** (emit validated structured tool call) → **Observe** (receive sandboxed tool output + error status). System prompts forbid claiming tool outcomes without an actual tool observation in state.
- **Typed Agent State (`NexusAgentState`):** Shared LangGraph `TypedDict` / Pydantic schema using explicit reducers:
  - `execution_id`, `organization_id`, `user_id`, `thread_id`, `trace_id`
  - `messages` (append-only reducer, pruned/summarized when approaching token cap)
  - `plan` (list of structured `SubTask` objects: `id`, `owner_agent`, `description`, `depends_on`, `status`, `output_ref`)
  - `artifacts` (pointers to stored reports/tables/citations — **keep large blobs in S3/DB, pass references in state** to keep checkpoints tiny)
  - `pending_approval` (nullable HITL payload: `tool_name`, `args`, `risk_reason`, `impact_preview`)
  - `budget` (`max_steps`, `steps_used`, `max_tokens`, `tokens_used`, `max_cost_usd`, `cost_used_usd`)
  - `errors` (structured error history for recovery/re-planning)
- **Conditional Routing:** Deterministic Python routing edges read structured `SupervisorDecision` enums (`route_to`, `task_id`, `finish`) and hard-check `budget` before allowing another loop. Never rely solely on LLM text parsing for routing.
- **Agent Communication:** Specialists communicate **strictly through structured `SubTask` outputs and artifact references written to shared state**, not free-form chatter between agents. Each specialist runs with a trimmed, role-specific context window to prevent context bloat and cross-task hallucination.
- **Persistent Execution:** `AsyncPostgresSaver` persists a checkpoint after every graph superstep keyed by `thread_id = agent_execution_id`. If a worker crashes, deploys restart, or a user approves a HITL gate 12 hours later, the exact graph resumes from the last committed step with zero repeated side effects (paired with tool idempotency keys).
- **Human-in-the-Loop (HITL) Approval:** Before executing any state-mutating/high-risk tool (sending external email, creating calendar invites with external guests, pushing GitHub PR/issue changes, bulk updates), the graph calls LangGraph's `interrupt()`, marks `agent_executions.status = 'awaiting_approval'`, pushes a UI notification, and suspends without holding a worker thread. Users can **Approve**, **Modify Arguments**, or **Reject with Feedback** via `POST /api/v1/agents/executions/{id}/resume`.
- **Error Recovery Matrix:**
  - *Transient API / Rate Limit (429/5xx):* Exponential backoff with jitter → fallback provider via `LLMGateway`.
  - *Invalid Tool Arguments (Validation Error):* Feed concise Pydantic validation error back to the agent (max 2 self-correction retries).
  - *Tool Failure / Timeout:* Mark subtask error; route to Supervisor/Planner for alternative path or graceful partial response.
  - *Infinite Loop / Budget Exhaustion:* Hard `recursion_limit` + cost cap stops execution cleanly and returns partial findings collected so far.

---

## 6. Memory Architecture (3-Layer Design)

Memory is deliberately separated from organizational RAG documents. **RAG = shared organizational knowledge**; **Memory = personalized conversational, user, and task-experience context**.

### 6.1 Three Memory Layers

| Layer | Purpose & Examples | Scope | Storage | Retrieval Method | Expiration / Retention |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1. Short-Term Conversational Memory** | Active turn history + rolling summary of older turns (*"We're reviewing the EU SLA appendix"*). | Single `conversation_id` + `user_id` | `messages` table + `conversations.rolling_summary` (+ optional Redis hot buffer of last N turns) | Last `K` turns verbatim (e.g., 6–10) + rolling summary token block | Active TTL in Redis (2h); retained in Postgres per org retention policy until deleted |
| **2. Long-Term User Memory** | Stable user preferences, role, formatting style, domain facts (*"Prefers executive bullet summaries; works as Legal Ops Lead; reports in EUR"*). | `organization_id` + `user_id` | `memories` (`memory_type = 'long_term'`) + vector embedding | Hybrid: top importance-pinned facts + vector similarity to current query (top 5–8) | No hard TTL by default; confidence decays if contradicted; overwritten cleanly when updated |
| **3. Episodic Task Memory** | Distilled lessons/outcomes from past agent/workflow runs (*"For vendor X quarterly audits, include Annex B pricing sheet; API pagination uses cursor v2"*). | `organization_id` + `user_id` (or opt-in `agent_id` scope within user ACL) | `memories` (`memory_type = 'episodic'`) + link to `source_execution_id` | Vector similarity + recency decay + success weight (only successful/verified episodes surfaced) | Configurable TTL (e.g., 90–180 days) unless pinned; pruned by maintenance worker |

### 6.2 Retrieval Scoring & Context Management

Memories are scored before injection:
$$\text{score} = w_1 \cdot \text{cosine\_sim}(q, m) + w_2 \cdot \text{importance}(m) + w_3 \cdot e^{-\lambda \cdot \text{age\_days}(m)}$$

**Strict Token Budget Allocation** (example for a 32K–64K working prompt window, leaving ample room for generation):

| Slot | Priority | Target Budget | Behavior on Overflow |
| :--- | :-: | :-: | :--- |
| System Instructions & Tool Schemas | P0 (Fixed) | ~2,000 tokens | Never truncated |
| Retrieved RAG Evidence (Chunks/Parents) | P1 | ~8,000–12,000 tokens | Drop lowest-rerank-score chunks |
| Active User Query + Recent Verbatim Turns | P1 | ~3,000–4,000 tokens | Keep minimum last 2 turns |
| Rolling Conversation Summary | P2 | ~1,000 tokens | Re-summarize older turns via Celery |
| Long-Term User Memory | P3 | ~600–1,000 tokens | Keep highest-score items only |
| Episodic Task Memory | P4 | ~600–1,000 tokens | Drop if budget tight |

### 6.3 Memory Summarization, Isolation & User-Controlled Deletion

- **Background Extraction & Summarization:** Never add latency to the user's response. After a conversation turn or completed `agent_execution`, an async Celery task extracts candidate memories with structured JSON (`content`, `memory_type`, `importance`, `category`, `dedup_action: add | update | noop`), resolves contradictions against existing memories (avoiding stale duplicates), and updates `conversations.rolling_summary` when verbatim history crosses threshold (e.g., `> 12` turns).
- **Strict Memory Isolation:** Every memory row requires **both** `organization_id` and `user_id` (RLS enforced). **Zero cross-user or cross-org memory leakage.** Never extract sensitive credentials, secrets, or verbatim regulated PII into long-term memory (regex + classifier redaction filter before write).
- **User-Controlled Transparency & Deletion:** Users get a **Memory Settings** panel to view, edit, pin, disable auto-extraction, or delete individual memories / wipe all memory. Deleting a memory executes a **hard delete** of the text row and its vector embedding (plus Redis cache invalidation), logs a metadata-only entry (`action='memory.deleted'`, **no deleted text**) in `audit_logs`, and honors GDPR right-to-be-forgotten requests immediately.

### 6.4 Memory Schema Suggestion (Core Fields)

```sql
CREATE TABLE memories (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id     UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    agent_id            UUID REFERENCES agents(id) ON DELETE SET NULL,
    memory_type         TEXT NOT NULL CHECK (memory_type IN ('long_term', 'episodic')),
    category            TEXT,                       -- e.g. 'preference', 'fact', 'procedure'
    content             TEXT NOT NULL,
    embedding           vector(1536),               -- or separate versioned embedding ref
    embedding_model_id  UUID REFERENCES embedding_models(id),
    importance_score    NUMERIC(3,2) DEFAULT 0.50,  -- 0.00 to 1.00
    is_pinned           BOOLEAN NOT NULL DEFAULT FALSE,
    source_conversation_id UUID REFERENCES conversations(id) ON DELETE SET NULL,
    source_execution_id    UUID REFERENCES agent_executions(id) ON DELETE SET NULL,
    access_count        INTEGER NOT NULL DEFAULT 0,
    last_accessed_at    TIMESTAMPTZ,
    expires_at          TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Note: Short-term rolling summary lives on conversations(rolling_summary, summary_updated_through_msg_id).
```

---

## 7. Tool Calling Architecture & Security Boundaries

### 7.1 Modular Tool Registry Lifecycle

Every tool is defined as a self-contained, versioned module registered in the central `ToolRegistry` at startup:

1. **Registration:** Decorator/manifest declares `tool_id`, `version`, `display_name`, `description` (optimized for LLM selection), `input_schema` (Pydantic → JSON Schema), `output_schema`, `risk_tier` (`read`, `write_low`, `write_high`), `required_permission` (RBAC key), `required_integration` (e.g., `github`), `timeout_ms`, and `is_idempotent`.
2. **Dynamic Tool Filtering:** Before invoking an LLM/agent, the runtime filters available tools by: `(agent.allowed_tools ∩ org.enabled_tools ∩ user.effective_permissions ∩ connected_oauth_integrations)`. The LLM **never even sees** schemas for tools the user is unauthorized to call.
3. **Validation:** Incoming LLM tool arguments undergo strict Pydantic validation (type checks, enum constraints, path/URL checks, size caps). Invalid payloads return a clean structured error without executing anything.
4. **Authorization & HITL Gate:** Re-verify RBAC and `organization_id` scope at execution time (never trust prompt state alone). `write_high` actions trigger LangGraph `interrupt()` for HITL approval.
5. **Sandboxed Execution:** Execute inside bounded timeout/resource limits with **idempotency keys** (`execution_id + step_id + args_hash`) to prevent double-sending emails or duplicate GitHub issues on retries. Short-lived decrypted OAuth tokens are fetched just-in-time from AWS Secrets Manager/KMS and never passed back to the LLM or logged.
6. **Immutable Logging:** Record every attempt in `tool_executions` with redacted inputs, truncated/referenced outputs, duration, status, error code, approver `user_id` (if HITL), and `trace_id`.

### 7.2 Tool Catalog & Security Boundaries

| Tool | Capabilities | Risk Tier | Strict Security Boundaries |
| :--- | :--- | :-: | :--- |
| **Document Search** | Hybrid search & parent/chunk fetch over org knowledge base. | `read` | Mandatory pre-filter by `organization_id` + caller ACL; max `top_k` cap; wrap returned text in untrusted XML tags against prompt injection. |
| **Web Search** | External search API (e.g., Tavily/Serper/Brave) + optional safe page reader. | `read` | Never let raw `curl`/arbitrary fetch run inside VPC. Route page fetches through SSRF-hardened proxy blocking RFC1918/localhost/`169.254.169.254` (cloud metadata), DNS rebinding check, MIME & size caps, domain block/allowlist. |
| **Calculator** | Exact arithmetic, financial, statistical expressions. | `read` | **Never use `eval()`.** Use safe AST evaluator / SymPy restricted grammar; CPU timeout `< 500 ms`; numeric overflow limits. |
| **Database Query** | Structured queries over approved enterprise analytics/warehouse datasets. | `read` | **Dedicated read-only DB role**; only pre-approved tenant-scoped SQL views (never `users`/auth/secrets tables); AST parser enforces single `SELECT` only (no DDL/DML/stacked queries); forced `LIMIT 500`; `statement_timeout = 5s`; row count & payload cap. |
| **CSV Analysis** | Load user CSV/XLSX from S3, run Pandas/DuckDB aggregations, compute stats & chart specs. | `read` | **Isolated ephemeral sandbox** (separate locked-down container / microVM like E2B or gVisor with **no network egress**, read-only root FS, CPU/RAM cap, 15s timeout). Never execute LLM-generated Python inside the FastAPI host process. |
| **Report Generation** | Compile structured Markdown/HTML/PDF/DOCX/CSV reports with embedded citations & charts. | `write_low` | Strict Jinja2 auto-escaping / sanitized HTML (no inline JS or external SSRF fetches inside headless PDF renderer); save strictly to tenant S3 prefix; return presigned download URL. |
| **Email Integration** | Search threads, draft emails (`write_low`), send/reply (`write_high`) via Gmail/Microsoft Graph OAuth. | `write_low` / `write_high` | User-scoped OAuth tokens only (encrypted in KMS); **HITL approval mandatory to send**; display full recipients/subject/body/attachments preview; recipient domain policy & rate cap. |
| **Calendar Integration** | List availability/events (`read`), create/update/cancel meetings (`write_high` if external guests). | `read` / `write_high` | Scoped OAuth (`calendar.events`); timezone validation; HITL approval for inviting external attendees or canceling shared meetings. |
| **GitHub Integration** | Read repos/PRs/issues/code (`read`), create draft issues/comments/PRs (`write_high` for merge/push/delete). | `read` / `write_high` | Fine-grained GitHub App installation tokens scoped strictly to org-selected repositories; **no destructive operations** (delete repo, force push) allowed via agent; secret-scanning guard before posting comments/diffs; HITL for mutating actions. |

### 7.3 Prompt Injection Defense-in-Depth

Untrusted data enters from uploaded PDFs, web pages, emails, GitHub issues, and CSV cells. Mitigate **indirect prompt injection** via:
1. Structural separation (`<untrusted_tool_output>` delimiters) + explicit system hierarchy.
2. **Least-privilege tool sets** (e.g., if analyzing untrusted web pages, withhold email-send tool unless HITL explicitly confirms).
3. **Human-in-the-loop approval** as the hard firewall before any irreversible or external side effect.
4. **Output validation** (never blindly interpolate tool outputs into SQL, shell commands, or URLs).

---

## 8. Database Design (PostgreSQL + pgvector)

### 8.1 Why `pgvector` Is Appropriate for NEXUS AI

| Advantage | Why It Matters Here |
| :--- | :--- |
| **ACID Consistency & Single Source of Truth** | Document upload, chunk insert, embedding insert, ACL updates, and GDPR deletes commit atomically — **zero dual-write drift** between Postgres and a separate vector DB. |
| **Strict Pre-Filtered Tenant & ACL Search** | `organization_id`, `acl_scope`, `active_version_id`, and metadata filters execute alongside HNSW vector search and RLS in one query — zero data leakage. |
| **Native Hybrid Search** | Dense vectors (`pgvector` HNSW) + lexical BM25-like search (`tsvector` + GIN) live side-by-side inside PostgreSQL. |
| **Lower Operational Complexity & Cost** | One managed RDS cluster (backups, PITR, failover, monitoring) instead of operating two stateful distributed clusters. |
| **Sufficient Scale & Clear Graduation Path** | With HNSW (`m=16, ef_construction=64` or half-precision `halfvec`), Postgres handles **10M–20M+ vectors** comfortably. **Graduation trigger:** Consider offloading to Qdrant/Milvus/OpenSearch only if vectors exceed ~25–50M, sustained QPS > 500 vector searches/s, or memory pressure forces dedicated vector hardware. (Because retrieval sits behind an internal repository interface, migration requires zero API changes.) |

### 8.2 Multi-Tenant Isolation Strategy

NEXUS AI uses **Shared Database, Shared Schema with Defense-in-Depth Isolation**:
1. Every tenant-owned table includes a non-null `organization_id UUID` column (leading column in composite indexes).
2. **PostgreSQL Row-Level Security (RLS):** Enabled on all tenant tables (`ALTER TABLE ... ENABLE ROW LEVEL SECURITY; FORCE ROW LEVEL SECURITY;`). At the start of every DB transaction, both Node.js and FastAPI execute:
   ```sql
   SELECT set_config('app.current_org_id', $1, true);
   SELECT set_config('app.current_user_id', $2, true);
   ```
   Policies enforce `organization_id = current_setting('app.current_org_id', true)::uuid`. Private user tables (`memories`, private `conversations`) add `AND user_id = current_setting('app.current_user_id', true)::uuid`.
3. **Application Layer Checks:** Services always pass explicit `organization_id` and ACL scopes in queries (never rely on RLS alone).
4. **Non-Bypass App DB Role:** Application connects with a non-superuser role (`NOBYPASSRLS`); migrations use a separate privileged role.
5. **Storage & Cache Isolation:** S3 keys are prefixed `orgs/{org_id}/docs/{doc_id}/{version_id}/...`; Redis cache keys are prefixed `org:{org_id}:...`.

### 8.3 Entity-Relationship Diagrams

*Split into two focused diagrams for readability.*

#### ER Diagram A — Identity, RBAC & Knowledge Base (RAG)

```mermaid
erDiagram
    organizations ||--o{ organization_members : "has"
    users ||--o{ organization_members : "belongs_to"
    roles ||--o{ organization_members : "assigned"
    organizations ||--o{ roles : "scopes_custom"
    roles ||--o{ role_permissions : "grants"
    permissions ||--o{ role_permissions : "included_in"

    organizations ||--o{ documents : "owns"
    users ||--o{ documents : "uploads"
    documents ||--o{ document_versions : "versions"
    document_versions ||--o{ document_chunks : "contains"
    document_chunks ||--o{ document_chunks : "parent_child"
    document_chunks ||--o{ embeddings : "embedded_as"
    embedding_models ||--o{ embeddings : "generated_by"

    organizations {
        uuid id PK
        text name
        text slug
        text plan_tier
        jsonb settings
        timestamptz created_at
    }
    users {
        uuid id PK
        text email
        text password_hash
        text full_name
        text status
        timestamptz created_at
    }
    organization_members {
        uuid id PK
        uuid organization_id FK
        uuid user_id FK
        uuid role_id FK
        text status
    }
    roles {
        uuid id PK
        uuid organization_id FK
        text name
        bool is_system
    }
    permissions {
        uuid id PK
        text key
        text description
    }
    role_permissions {
        uuid role_id PK,FK
        uuid permission_id PK,FK
    }
    documents {
        uuid id PK
        uuid organization_id FK
        uuid uploaded_by FK
        uuid active_version_id
        text title
        text status
        jsonb acl_scope
        jsonb tags
    }
    document_versions {
        uuid id PK
        uuid document_id FK
        uuid organization_id FK
        int version_number
        text s3_key
        text sha256_hash
        text parse_status
        int page_count
    }
    document_chunks {
        uuid id PK
        uuid organization_id FK
        uuid document_id FK
        uuid document_version_id FK
        uuid parent_chunk_id FK
        text chunk_level
        int page_start
        int page_end
        text content
        tsvector search_tsv
        jsonb metadata
    }
    embedding_models {
        uuid id PK
        text provider
        text model_name
        int dimensions
        bool is_active
    }
    embeddings {
        uuid id PK
        uuid organization_id FK
        uuid chunk_id FK
        uuid embedding_model_id FK
        vector embedding
    }
```

#### ER Diagram B — Conversations, Agents, Tools, Memory, Workflows & Audit

```mermaid
erDiagram
    organizations ||--o{ conversations : "owns"
    users ||--o{ conversations : "owns"
    conversations ||--o{ messages : "contains"
    agents ||--o{ conversations : "optional_default"

    organizations ||--o{ agents : "defines"
    agents ||--o{ agent_executions : "runs"
    conversations ||--o{ agent_executions : "triggered_in"
    agent_executions ||--o{ tool_executions : "invokes"
    agent_executions ||--o{ tasks : "decomposes_into"

    users ||--o{ memories : "owns"
    organizations ||--o{ memories : "scopes"
    conversations ||--o{ memories : "sources"
    agent_executions ||--o{ memories : "sources"

    organizations ||--o{ workflows : "owns"
    workflows ||--o{ workflow_executions : "executes"
    workflow_executions ||--o{ tasks : "schedules"
    workflow_executions ||--o{ tool_executions : "invokes"

    organizations ||--o{ audit_logs : "records"
    users ||--o{ audit_logs : "actor"

    conversations {
        uuid id PK
        uuid organization_id FK
        uuid user_id FK
        uuid agent_id FK
        text title
        text rolling_summary
        timestamptz updated_at
    }
    messages {
        uuid id PK
        uuid organization_id FK
        uuid conversation_id FK
        text role
        text content
        jsonb citations
        int tokens_used
        timestamptz created_at
    }
    agents {
        uuid id PK
        uuid organization_id FK
        text name
        text agent_type
        text model_tier
        jsonb allowed_tools
        jsonb config
    }
    agent_executions {
        uuid id PK
        uuid organization_id FK
        uuid agent_id FK
        uuid conversation_id FK
        uuid user_id FK
        text status
        jsonb state_summary
        int steps_used
        numeric cost_usd
        text trace_id
    }
    tool_executions {
        uuid id PK
        uuid organization_id FK
        uuid agent_execution_id FK
        uuid workflow_execution_id FK
        text tool_name
        text risk_tier
        text status
        jsonb input_redacted
        jsonb output_summary
        uuid approved_by FK
    }
    memories {
        uuid id PK
        uuid organization_id FK
        uuid user_id FK
        uuid agent_id FK
        text memory_type
        text content
        vector embedding
        numeric importance_score
        timestamptz expires_at
    }
    workflows {
        uuid id PK
        uuid organization_id FK
        uuid created_by FK
        text name
        text trigger_type
        jsonb definition_dag
        bool is_active
    }
    workflow_executions {
        uuid id PK
        uuid organization_id FK
        uuid workflow_id FK
        uuid triggered_by FK
        text status
        jsonb context
        timestamptz started_at
    }
    tasks {
        uuid id PK
        uuid organization_id FK
        uuid agent_execution_id FK
        uuid workflow_execution_id FK
        text task_type
        text status
        text idempotency_key
        jsonb payload
        jsonb result
    }
    audit_logs {
        uuid id PK
        uuid organization_id FK
        uuid actor_user_id FK
        text action
        text resource_type
        uuid resource_id
        jsonb metadata
        timestamptz created_at
    }
```

### 8.4 Detailed Table Catalog (All Core Entities)

| Table | Purpose | Key Columns & Data Types (PK / FK / Constraints) |
| :--- | :--- | :--- |
| **`users`** | Global user identities | `id UUID PK`, `email CITEXT UNIQUE NOT NULL`, `password_hash TEXT`, `auth_provider TEXT` (`local`/`google`/`oidc`), `full_name TEXT`, `status TEXT`, `last_login_at TIMESTAMPTZ`, `created_at TIMESTAMPTZ`, `updated_at TIMESTAMPTZ` |
| **`organizations`** | Tenant boundaries | `id UUID PK`, `name TEXT NOT NULL`, `slug TEXT UNIQUE NOT NULL`, `plan_tier TEXT`, `quota_config JSONB`, `settings JSONB`, `is_active BOOL`, `created_at TIMESTAMPTZ`, `updated_at TIMESTAMPTZ` |
| **`organization_members`** *(bridge)* | User ↔ Org ↔ Role | `id UUID PK`, `organization_id UUID FK`, `user_id UUID FK`, `role_id UUID FK`, `status TEXT`, `joined_at TIMESTAMPTZ`, `UNIQUE(organization_id, user_id)` |
| **`roles`** | System & custom org roles | `id UUID PK`, `organization_id UUID FK NULL` (`NULL` = global template: Owner/Admin/Member/Viewer), `name TEXT NOT NULL`, `description TEXT`, `is_system BOOL`, `UNIQUE(organization_id, name)` |
| **`permissions`** | Atomic permission keys | `id UUID PK`, `key TEXT UNIQUE NOT NULL` (e.g., `documents:write`, `agents:execute`, `tools:email_send`, `audit:read`), `module TEXT`, `description TEXT` |
| **`role_permissions`** *(bridge)* | Role ↔ Permission | `role_id UUID FK`, `permission_id UUID FK`, `PRIMARY KEY(role_id, permission_id)` |
| **`documents`** | Logical document record | `id UUID PK`, `organization_id UUID FK NOT NULL`, `uploaded_by UUID FK`, `active_version_id UUID`, `title TEXT NOT NULL`, `mime_type TEXT`, `source_type TEXT` (`upload`/`drive`/`url`), `status TEXT` (`pending`/`processing`/`ready`/`failed`/`archived`), `acl_scope JSONB` (allowed role/user/dept IDs), `tags TEXT[]`, `created_at`, `updated_at`, `deleted_at` |
| **`document_versions`** *(normalized versioning)* | Immutable file revisions | `id UUID PK`, `organization_id UUID FK NOT NULL`, `document_id UUID FK NOT NULL`, `version_number INT NOT NULL`, `s3_key TEXT NOT NULL`, `file_size_bytes BIGINT`, `sha256_hash CHAR(64)`, `page_count INT`, `parse_status TEXT`, `error_message TEXT`, `created_at`, `UNIQUE(document_id, version_number)` |
| **`document_chunks`** | Parent & child text segments | `id UUID PK`, `organization_id UUID FK NOT NULL`, `document_id UUID FK NOT NULL`, `document_version_id UUID FK NOT NULL`, `parent_chunk_id UUID FK NULL`, `chunk_level TEXT` (`summary`/`parent`/`child`), `chunk_index INT`, `page_start INT`, `page_end INT`, `char_start INT`, `char_end INT`, `section_path TEXT[]`, `bbox_json JSONB`, `content TEXT NOT NULL`, `token_count INT`, `search_tsv TSVECTOR` (generated), `metadata JSONB`, `created_at` |
| **`embedding_models`** *(reference)* | Model & dimension registry | `id UUID PK`, `provider TEXT`, `model_name TEXT`, `dimensions INT NOT NULL`, `is_active BOOL`, `UNIQUE(provider, model_name)` |
| **`embeddings`** | Versioned dense vectors | `id UUID PK`, `organization_id UUID FK NOT NULL`, `chunk_id UUID FK NOT NULL ON DELETE CASCADE`, `document_version_id UUID FK NOT NULL`, `embedding_model_id UUID FK NOT NULL`, `embedding vector(1536) NOT NULL` *(use `halfvec` or per-dimension partial table if supporting 3072d alongside 1536d)*, `created_at`, `UNIQUE(chunk_id, embedding_model_id)` |
| **`conversations`** | Chat/RAG/agent threads | `id UUID PK`, `organization_id UUID FK NOT NULL`, `user_id UUID FK NOT NULL`, `agent_id UUID FK NULL`, `title TEXT`, `scope_document_ids UUID[]`, `rolling_summary TEXT`, `summary_through_message_id UUID`, `is_archived BOOL`, `created_at`, `updated_at` |
| **`messages`** | Ordered turns + citations | `id UUID PK`, `organization_id UUID FK NOT NULL`, `conversation_id UUID FK NOT NULL ON DELETE CASCADE`, `role TEXT` (`user`/`assistant`/`system`/`tool`), `content TEXT NOT NULL`, `citations JSONB`, `model_used TEXT`, `tokens_prompt INT`, `tokens_completion INT`, `latency_ms INT`, `trace_id TEXT`, `feedback_score SMALLINT`, `created_at` |
| **`agents`** | Configured agent definitions | `id UUID PK`, `organization_id UUID FK NOT NULL`, `created_by UUID FK`, `name TEXT NOT NULL`, `description TEXT`, `agent_type TEXT` (`supervisor`/`research`/`document`/`data`/`workflow`/`custom`), `system_prompt TEXT`, `model_tier TEXT`, `allowed_tools TEXT[]`, `knowledge_scope JSONB`, `budget_config JSONB`, `is_active BOOL`, `created_at`, `updated_at` |
| **`agent_executions`** | Stateful LangGraph run records | `id UUID PK`, `organization_id UUID FK NOT NULL`, `agent_id UUID FK NOT NULL`, `conversation_id UUID FK NULL`, `user_id UUID FK NOT NULL`, `langgraph_thread_id TEXT UNIQUE NOT NULL`, `status TEXT` (`queued`/`running`/`awaiting_approval`/`completed`/`failed`/`cancelled`), `goal_input TEXT`, `final_output TEXT`, `pending_approval_json JSONB`, `steps_used INT`, `tokens_total INT`, `cost_usd NUMERIC(10,5)`, `error_message TEXT`, `trace_id TEXT`, `started_at`, `completed_at`, `created_at` |
| **`tool_executions`** | Every tool call audit record | `id UUID PK`, `organization_id UUID FK NOT NULL`, `agent_execution_id UUID FK NULL`, `workflow_execution_id UUID FK NULL`, `user_id UUID FK`, `tool_name TEXT NOT NULL`, `tool_version TEXT`, `risk_tier TEXT`, `idempotency_key TEXT UNIQUE`, `status TEXT` (`pending_approval`/`running`/`succeeded`/`failed`/`rejected`/`timed_out`), `input_redacted JSONB`, `output_summary JSONB`, `output_artifact_s3_key TEXT`, `duration_ms INT`, `approved_by UUID FK NULL`, `approved_at TIMESTAMPTZ`, `error_code TEXT`, `created_at` |
| **`memories`** | Long-term & episodic memory | `id UUID PK`, `organization_id UUID FK NOT NULL`, `user_id UUID FK NOT NULL`, `agent_id UUID FK NULL`, `memory_type TEXT` (`long_term`/`episodic`), `category TEXT`, `content TEXT NOT NULL`, `embedding vector(1536)`, `embedding_model_id UUID FK`, `importance_score NUMERIC(3,2)`, `is_pinned BOOL`, `source_conversation_id UUID FK`, `source_execution_id UUID FK`, `access_count INT`, `last_accessed_at TIMESTAMPTZ`, `expires_at TIMESTAMPTZ`, `created_at`, `updated_at` |
| **`workflows`** | Reusable automation DAGs | `id UUID PK`, `organization_id UUID FK NOT NULL`, `created_by UUID FK`, `name TEXT NOT NULL`, `description TEXT`, `trigger_type TEXT` (`manual`/`schedule`/`webhook`/`event`), `trigger_config JSONB` (cron/webhook secret ref), `definition_dag JSONB NOT NULL`, `version INT`, `is_active BOOL`, `created_at`, `updated_at` |
| **`workflow_executions`** | Individual workflow runs | `id UUID PK`, `organization_id UUID FK NOT NULL`, `workflow_id UUID FK NOT NULL`, `workflow_version INT`, `triggered_by UUID FK NULL`, `trigger_source TEXT`, `status TEXT` (`queued`/`running`/`awaiting_approval`/`completed`/`failed`/`cancelled`), `input_payload JSONB`, `context_state JSONB`, `output_payload JSONB`, `error_message TEXT`, `started_at`, `completed_at`, `created_at` |
| **`tasks`** | Atomic async/subtask unit | `id UUID PK`, `organization_id UUID FK NOT NULL`, `agent_execution_id UUID FK NULL`, `workflow_execution_id UUID FK NULL`, `parent_task_id UUID FK NULL`, `task_type TEXT` (`ingestion`/`embedding`/`agent_step`/`workflow_node`/`eval`/`maintenance`), `celery_task_id TEXT`, `idempotency_key TEXT UNIQUE`, `status TEXT` (`pending`/`running`/`retrying`/`succeeded`/`failed`/`cancelled`), `retry_count INT`, `max_retries INT`, `payload JSONB`, `result JSONB`, `error_message TEXT`, `scheduled_for TIMESTAMPTZ`, `started_at`, `completed_at`, `created_at` |
| **`audit_logs`** | Append-only compliance ledger | `id UUID PK`, `organization_id UUID FK NOT NULL`, `actor_user_id UUID FK NULL`, `actor_type TEXT` (`user`/`agent`/`system`/`api_key`), `action TEXT NOT NULL`, `resource_type TEXT`, `resource_id UUID`, `ip_address INET`, `user_agent TEXT`, `trace_id TEXT`, `metadata JSONB` (secrets/PII redacted), `created_at TIMESTAMPTZ NOT NULL` |

> **LangGraph Checkpoint Tables:** Managed automatically by `langgraph-checkpoint-postgres` (`checkpoints`, `checkpoint_blobs`, `checkpoint_writes`, `checkpoint_migrations`) in a dedicated `langgraph` schema inside the same PostgreSQL database for transactional durability.

### 8.5 Critical Indexes

```sql
-- Vector HNSW index (tune m & ef_construction as corpus grows; partition by org/model if > 10M rows)
CREATE INDEX idx_embeddings_hnsw_cosine
    ON embeddings USING hnsw (embedding vector_cosine_ops)
    WITH (m = 16, ef_construction = 64);

-- Note: For mixed embedding dimensions (e.g., 1536 vs 3072), use partial indexes per model_id
-- or separate tables/halfvec columns to avoid heterogeneous vector columns.

-- Full-text lexical index (GIN) for hybrid search
CREATE INDEX idx_chunks_search_tsv ON document_chunks USING GIN (search_tsv);

-- Composite tenant + retrieval pre-filter indexes
CREATE INDEX idx_chunks_org_doc_ver_level
    ON document_chunks (organization_id, document_version_id, chunk_level);
CREATE INDEX idx_embeddings_org_model_ver
    ON embeddings (organization_id, embedding_model_id, document_version_id);

-- Document & metadata filters
CREATE INDEX idx_documents_org_status ON documents (organization_id, status) WHERE deleted_at IS NULL;
CREATE INDEX idx_documents_tags_gin ON documents USING GIN (tags);

-- Memory lookup & expiration cleanup
CREATE INDEX idx_memories_org_user_type ON memories (organization_id, user_id, memory_type);
CREATE INDEX idx_memories_embedding_hnsw
    ON memories USING hnsw (embedding vector_cosine_ops);
CREATE INDEX idx_memories_expires ON memories (expires_at) WHERE expires_at IS NOT NULL;

-- Conversation history pagination
CREATE INDEX idx_messages_conv_created ON messages (conversation_id, created_at DESC);

-- Operational & audit queries
CREATE INDEX idx_agent_exec_org_status ON agent_executions (organization_id, status, created_at DESC);
CREATE INDEX idx_tool_exec_org_agent ON tool_executions (organization_id, agent_execution_id, created_at DESC);
CREATE INDEX idx_tasks_status_sched ON tasks (status, scheduled_for) WHERE status IN ('pending', 'retrying');
CREATE INDEX idx_audit_org_created ON audit_logs (organization_id, created_at DESC);
-- Partition audit_logs by month (RANGE on created_at) for retention & query speed at scale.
```

---

## 9. Backend REST API Design

### 9.1 Global API Conventions

- **Base URL:** `/api/v1` (served by Node.js Express Gateway; Python FastAPI endpoints are internal-only under `/internal/v1`).
- **Headers:**
  - `Authorization: Bearer <access_jwt>` (short-lived 15m JWT; refresh token in `HttpOnly`, `Secure`, `SameSite=Lax` cookie)
  - `X-Organization-Id: <uuid>` (tenant context for org-scoped routes; validated against `organization_members`)
  - `Idempotency-Key: <uuid>` (required/supported on mutating execution endpoints)
  - `X-Request-Id` / `traceparent` (propagated for observability)
- **Pagination:** Cursor-based (`?limit=25&cursor=...`) returning `{ data: [...], pagination: { next_cursor, has_more } }`.
- **Streaming:** Server-Sent Events (`text/event-stream`) for RAG answers, chat turns, and live agent execution events (`token`, `citation`, `plan`, `tool_start`, `tool_end`, `approval_required`, `done`, `error`).
- **Standard Error Envelope (RFC 7807-inspired):**
  ```json
  {
    "error": {
      "code": "RESOURCE_FORBIDDEN",
      "message": "Missing required permission: documents:write",
      "details": {},
      "request_id": "req_01JXYZ..."
    }
  }
  ```
- **Common HTTP Status Codes:** `400` (`VALIDATION_ERROR`), `401` (`UNAUTHENTICATED`), `403` (`FORBIDDEN` / tenant mismatch), `404` (`NOT_FOUND`), `409` (`CONFLICT` / duplicate idempotency key), `422` (`UNPROCESSABLE_ENTITY`), `429` (`RATE_LIMITED`), `502`/`503` (`UPSTREAM_AI_UNAVAILABLE`).

---

### 9.2 Authentication APIs

| Method | Endpoint | Auth | Purpose |
| :--- | :--- | :--- | :--- |
| `POST` | `/auth/register` | Public | Register local user account |
| `POST` | `/auth/login` | Public | Authenticate and issue access JWT + refresh cookie |
| `POST` | `/auth/refresh` | Refresh Cookie | Rotate refresh token & issue new access JWT |
| `POST` | `/auth/logout` | Bearer JWT | Revoke refresh session |
| `POST` | `/auth/oauth/{provider}/callback` | Public | SSO/OAuth login (Google/Microsoft/OIDC) |

**Key Spec — `POST /api/v1/auth/login`**
- **Request:** `{ "email": "ada@acme.com", "password": "••••••••" }`
- **Response (`200`):**
  ```json
  {
    "access_token": "eyJhbG...",
    "expires_in": 900,
    "user": { "id": "uuid", "email": "ada@acme.com", "full_name": "Ada Lovelace" },
    "organizations": [{ "id": "uuid", "name": "Acme Corp", "role": "admin" }]
  }
  ```
- **Errors:** `401 INVALID_CREDENTIALS`, `403 ACCOUNT_LOCKED`, `429 RATE_LIMITED`.

---

### 9.3 User APIs

| Method | Endpoint | Auth / Permission | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/users/me` | Bearer JWT | Fetch current user profile & org memberships |
| `PATCH` | `/users/me` | Bearer JWT | Update display name, timezone, UI preferences |
| `GET` | `/users/me/integrations` | Bearer JWT | List connected OAuth integrations (Email, Calendar, GitHub) |
| `DELETE` | `/users/me/integrations/{provider}` | Bearer JWT | Disconnect & revoke OAuth token in KMS |

**Key Spec — `GET /api/v1/users/me`**
- **Response (`200`):** `{ "id": "uuid", "email": "ada@acme.com", "full_name": "Ada Lovelace", "timezone": "UTC", "memberships": [{ "org_id": "uuid", "role": "admin", "permissions": ["documents:write", "..."] }] }`
- **Errors:** `401 UNAUTHENTICATED`.

---

### 9.4 Organization & RBAC APIs

| Method | Endpoint | Auth / Permission | Purpose |
| :--- | :--- | :--- | :--- |
| `POST` | `/organizations` | Bearer JWT | Create tenant organization (creator becomes Owner) |
| `GET` | `/organizations/{orgId}` | Member | Get org profile, quotas, settings |
| `PATCH` | `/organizations/{orgId}` | `org:manage` | Update org settings, allowed models/tools, retention |
| `GET` | `/organizations/{orgId}/members` | `members:read` | List members & roles (paginated) |
| `POST` | `/organizations/{orgId}/members/invite` | `members:invite` | Invite user with role assignment |
| `PATCH` | `/organizations/{orgId}/members/{userId}` | `members:manage` | Update member role |
| `GET` | `/organizations/{orgId}/roles` | `roles:read` | List system + custom roles & permissions |
| `GET` | `/organizations/{orgId}/audit-logs` | `audit:read` | Filterable compliance audit trail |

**Key Spec — `POST /api/v1/organizations/{orgId}/members/invite`**
- **Request:** `{ "email": "dev@acme.com", "role_id": "uuid" }`
- **Response (`201`):** `{ "invitation_id": "uuid", "email": "dev@acme.com", "status": "pending", "expires_at": "2026-12-30T00:00:00Z" }`
- **Errors:** `403 FORBIDDEN`, `404 ROLE_NOT_FOUND`, `409 ALREADY_MEMBER`.

---

### 9.5 Document APIs

| Method | Endpoint | Auth / Permission | Purpose |
| :--- | :--- | :--- | :--- |
| `POST` | `/documents/upload-url` | `documents:write` | Create doc record & issue presigned S3 PUT URL |
| `POST` | `/documents/{documentId}/complete` | `documents:write` | Confirm S3 upload & enqueue Celery ingestion pipeline |
| `POST` | `/documents/{documentId}/versions` | `documents:write` | Upload new immutable version of existing doc |
| `GET` | `/documents` | `documents:read` | List/filter accessible docs by status, tags, query |
| `GET` | `/documents/{documentId}` | `documents:read` | Metadata, active version, ingestion status, page count |
| `GET` | `/documents/{documentId}/download-url` | `documents:read` | Presigned S3 GET URL for PDF viewer |
| `GET` | `/documents/{documentId}/chunks` | `documents:read` | Inspect parsed chunks/page anchors (admin/debug) |
| `PATCH` | `/documents/{documentId}` | `documents:write` | Update title, tags, `acl_scope` |
| `POST` | `/documents/{documentId}/reindex` | `documents:write` | Re-run chunking/embedding (e.g., after model upgrade) |
| `DELETE` | `/documents/{documentId}` | `documents:delete` | Soft-delete + async hard purge of S3/chunks/embeddings |

**Key Spec — `POST /api/v1/documents/upload-url`**
- **Request:** `{ "title": "Q4 Security Policy.pdf", "mime_type": "application/pdf", "file_size_bytes": 2418900, "tags": ["security", "policy"], "acl_scope": { "roles": ["member", "admin"] } }`
- **Response (`201`):**
  ```json
  {
    "document_id": "uuid",
    "document_version_id": "uuid",
    "upload_url": "https://s3.amazonaws.com/...",
    "upload_headers": { "Content-Type": "application/pdf" },
    "expires_in": 600
  }
  ```
- **Errors:** `400 UNSUPPORTED_MIME_TYPE`, `403 FORBIDDEN`, `413 FILE_TOO_LARGE`, `429 STORAGE_QUOTA_EXCEEDED`.

---

### 9.6 RAG APIs

| Method | Endpoint | Auth / Permission | Purpose |
| :--- | :--- | :--- | :--- |
| `POST` | `/rag/search` | `rag:query` | Hybrid search (no LLM generation) returning ranked chunks + page citations |
| `POST` | `/rag/query` | `rag:query` | Grounded Q&A with optional SSE streaming & inline citations |
| `GET` | `/rag/citations/{chunkId}` | `documents:read` | Hydrate citation excerpt, bbox, & presigned page link |

**Key Spec — `POST /api/v1/rag/query`**
- **Request:**
  ```json
  {
    "query": "Compare EU vs US termination notice periods in our enterprise MSA.",
    "conversation_id": "uuid",
    "filters": { "document_ids": [], "tags": ["legal"], "date_from": "2025-01-01" },
    "mode": "hybrid",
    "enable_rerank": true,
    "enable_decomposition": true,
    "top_k": 8,
    "stream": true
  }
  ```
- **Response (`200` non-streaming; or SSE stream):**
  ```json
  {
    "answer": "Under the 2026 Enterprise MSA, EU agreements require 60 days written notice [1], whereas US agreements require 30 days [2].",
    "citations": [
      {
        "citation_id": 1,
        "document_id": "uuid",
        "document_version_id": "uuid",
        "document_title": "MSA_EU_2026.pdf",
        "chunk_id": "uuid",
        "page_start": 12,
        "page_end": 12,
        "excerpt": "Either party may terminate upon 60 days prior written notice...",
        "bbox": [{ "page": 12, "x0": 0.1, "y0": 0.3, "x1": 0.85, "y1": 0.36 }],
        "relevance_score": 0.93
      }
    ],
    "evidence_status": "sufficient",
    "retrieval_meta": { "rewritten_queries": ["..."], "chunks_considered": 48, "latency_ms": 340 },
    "trace_id": "tr_..."
  }
  ```
- **Errors:** `400 VALIDATION_ERROR`, `403 FORBIDDEN`, `429 RATE_LIMITED`, `502 LLM_PROVIDER_ERROR`.

---

### 9.7 Conversation APIs

| Method | Endpoint | Auth / Permission | Purpose |
| :--- | :--- | :--- | :--- |
| `POST` | `/conversations` | `conversations:write` | Create new conversation thread (optionally bound to agent/docs) |
| `GET` | `/conversations` | `conversations:read` | List current user's conversations (paginated, search) |
| `GET` | `/conversations/{convId}` | Owner / Admin | Get conversation metadata + rolling summary |
| `GET` | `/conversations/{convId}/messages` | Owner / Admin | Paginated message history with citations |
| `POST` | `/conversations/{convId}/messages` | Owner | Send turn (routes to RAG or Agent; supports SSE streaming) |
| `POST` | `/conversations/{convId}/messages/{msgId}/feedback` | Owner | Thumbs up/down + optional note (logged to Langfuse) |
| `DELETE` | `/conversations/{convId}` | Owner | Delete conversation & messages |

**Key Spec — `POST /api/v1/conversations/{convId}/messages`**
- **Request:** `{ "content": "Draft an executive summary of the SLA penalties.", "mode": "auto", "stream": true }`
- **Response (`200` SSE events):** `event: meta`, `event: plan`, `event: tool_start`, `event: tool_end`, `event: token`, `event: citation`, `event: done`.
- **Errors:** `403 NOT_CONVERSATION_OWNER`, `404 CONVERSATION_NOT_FOUND`, `429 RATE_LIMITED`.

---

### 9.8 Agent APIs

| Method | Endpoint | Auth / Permission | Purpose |
| :--- | :--- | :--- | :--- |
| `POST` | `/agents` | `agents:manage` | Create custom agent definition |
| `GET` | `/agents` | `agents:read` | List system + org agents |
| `GET` | `/agents/{agentId}` | `agents:read` | Get agent configuration & allowed tools |
| `PATCH` | `/agents/{agentId}` | `agents:manage` | Update prompt, model tier, tools, budgets |
| `DELETE` | `/agents/{agentId}` | `agents:manage` | Archive/delete agent |
| `POST` | `/agents/{agentId}/execute` | `agents:execute` | Start stateful LangGraph execution (async or SSE stream) |
| `GET` | `/agents/executions/{executionId}` | Owner / `agents:audit` | Fetch status, plan subtasks, artifacts, cost, pending HITL |
| `GET` | `/agents/executions/{executionId}/stream` | Owner / `agents:audit` | Re-attach SSE stream to running execution |
| `POST` | `/agents/executions/{executionId}/resume` | Owner / Approver | Resume HITL-paused graph (`approve`/`edit`/`reject`) |
| `POST` | `/agents/executions/{executionId}/cancel` | Owner / Admin | Abort execution cleanly |

**Key Spec — `POST /api/v1/agents/{agentId}/execute`**
- **Request:** `{ "goal": "Analyze Q4_expenses.csv, compare against Travel_Policy.pdf, and email Finance if anomalies exist.", "conversation_id": "uuid", "input_document_ids": ["uuid"], "stream": true }`
- **Response (`202` async):** `{ "execution_id": "uuid", "status": "queued", "stream_url": "/api/v1/agents/executions/{id}/stream", "trace_id": "tr_..." }`
- **Errors:** `403 FORBIDDEN_TOOL_SCOPE`, `404 AGENT_NOT_FOUND`, `409 DUPLICATE_IDEMPOTENCY_KEY`, `429 BUDGET_EXCEEDED`.

**Key Spec — `POST /api/v1/agents/executions/{executionId}/resume`**
- **Request:** `{ "decision": "approve", "edited_args": null, "comment": "Looks accurate, send to finance." }`
- **Response (`200`):** `{ "execution_id": "uuid", "status": "running", "resumed_step": "email_send" }`
- **Errors:** `403 NOT_AUTHORIZED_APPROVER`, `409 EXECUTION_NOT_AWAITING_APPROVAL`.

---

### 9.9 Tool APIs

| Method | Endpoint | Auth / Permission | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/tools` | `tools:read` | List registered tools, schemas, risk tiers, org enablement |
| `PATCH` | `/tools/{toolName}/config` | `tools:manage` | Enable/disable tool or tune org risk/HITL policy |
| `GET` | `/tools/executions` | `tools:audit` | Filterable log of tool calls across org |
| `GET` | `/tools/executions/{toolExecId}` | Owner / `tools:audit` | Detailed redacted input, output summary, duration, approver |

**Key Spec — `GET /api/v1/tools`**
- **Response (`200`):** `{ "data": [{ "tool_name": "csv_analysis", "version": "1.2.0", "risk_tier": "read", "enabled_for_org": true, "required_permission": "tools:csv", "input_schema": { "type": "object", "..." : "..." } }] }`
- **Errors:** `403 FORBIDDEN`.

---

### 9.10 Memory APIs

| Method | Endpoint | Auth / Permission | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/memories` | Bearer JWT (self) | List current user's memories (`long_term` / `episodic`) |
| `POST` | `/memories` | Bearer JWT (self) | Manually add/pin a preference or fact |
| `PATCH` | `/memories/{memoryId}` | Owner | Edit content, importance, or pin status |
| `DELETE` | `/memories/{memoryId}` | Owner | Hard delete single memory + embedding |
| `DELETE` | `/memories` | Bearer JWT (self) | Wipe all memories for current user (`?memory_type=episodic\|all`) |
| `PATCH` | `/memories/settings` | Bearer JWT (self) | Toggle auto-extraction per layer |

**Key Spec — `POST /api/v1/memories`**
- **Request:** `{ "memory_type": "long_term", "category": "preference", "content": "Always present financial tables in USD with YoY delta.", "is_pinned": true }`
- **Response (`201`):** `{ "id": "uuid", "memory_type": "long_term", "content": "...", "is_pinned": true, "created_at": "..." }`
- **Errors:** `400 SECRET_DETECTED_IN_MEMORY`, `403 FORBIDDEN`.

---

### 9.11 Workflow APIs

| Method | Endpoint | Auth / Permission | Purpose |
| :--- | :--- | :--- | :--- |
| `POST` | `/workflows` | `workflows:manage` | Create workflow DAG definition + trigger config |
| `GET` | `/workflows` | `workflows:read` | List org workflows |
| `GET` | `/workflows/{workflowId}` | `workflows:read` | Get DAG definition & latest status |
| `PATCH` | `/workflows/{workflowId}` | `workflows:manage` | Update DAG (increments version) |
| `POST` | `/workflows/{workflowId}/trigger` | `workflows:execute` | Manually trigger run with payload |
| `POST` | `/webhooks/workflows/{workflowId}/{token}` | HMAC Signature | External webhook trigger |
| `GET` | `/workflows/{workflowId}/executions` | `workflows:read` | List execution history |
| `GET` | `/workflows/executions/{execId}` | `workflows:read` | Step-by-step task statuses & outputs |
| `POST` | `/workflows/executions/{execId}/cancel` | `workflows:execute` | Cancel in-flight workflow |

**Key Spec — `POST /api/v1/workflows/{workflowId}/trigger`**
- **Request:** `{ "input": { "report_period": "2026-Q4" }, "dry_run": false }`
- **Response (`202`):** `{ "workflow_execution_id": "uuid", "status": "queued", "workflow_version": 3 }`
- **Errors:** `400 INVALID_DAG_INPUT`, `403 FORBIDDEN`, `409 WORKFLOW_DISABLED`.

---

### 9.12 Analytics APIs

| Method | Endpoint | Auth / Permission | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/analytics/overview` | `analytics:read` | KPIs: active users, docs indexed, queries, agent success rate |
| `GET` | `/analytics/usage` | `analytics:read` | Token usage & estimated LLM cost by model/agent/day |
| `GET` | `/analytics/rag-quality` | `analytics:read` | Citation coverage, feedback ratios, latest RAGAS batch metrics |
| `GET` | `/analytics/agents` | `analytics:read` | Latency p50/p95, HITL approval rates, tool error rates |

**Key Spec — `GET /api/v1/analytics/usage?from=2026-12-01&to=2026-12-26&group_by=model`**
- **Response (`200`):**
  ```json
  {
    "currency": "USD",
    "total_cost": 142.85,
    "total_tokens": 28450120,
    "breakdown": [
      { "model": "gemini-flash", "tokens": 22100000, "cost": 31.40, "requests": 9412 },
      { "model": "gpt-4o", "tokens": 6350120, "cost": 111.45, "requests": 1180 }
    ]
  }
  ```
- **Errors:** `400 INVALID_DATE_RANGE`, `403 FORBIDDEN`.

---

## 10. Cross-Cutting Concerns & Phased Implementation Roadmap

### 10.1 Key Cross-Cutting Safeguards

- **Security:** TLS 1.3 everywhere, AES-256 encryption at rest (RDS + S3 SSE-KMS), Argon2id password hashing, CSRF protection for refresh cookie, strict CORS, CSP headers, parameterized SQL only, secret scanning in CI.
- **Cost & Abuse Controls:** Per-organization monthly token/cost quotas + per-execution agent budgets + Redis sliding-window rate limits per user/IP/org.
- **Evaluation Gate:** Maintain a versioned golden QA dataset per release; CI runs automated RAGAS metrics (`faithfulness`, `answer_relevancy`, `context_precision`, `context_recall`) before changing chunkers, embedding models, prompts, or rerankers.
- **CI/CD Pipeline (GitHub Actions):** Lint/Typecheck → Unit & Integration Tests (ephemeral Postgres+pgvector container) → Security Scan (Trivy/Bandit/npm audit) → Docker Build & Push (ECR) → DB Migrations (expand-and-contract) → Rolling Deploy to ECS Fargate → Smoke Test.

### 10.2 Recommended Build Sequence (Post-Phase 1)

| Phase | Milestone | Primary Deliverables |
| :--- | :--- | :--- |
| **Phase 2: Foundation** | Monorepo, DB, Auth, Multi-Tenant Shell | Docker Compose, PostgreSQL+pgvector+RLS schema & migrations, Node.js Gateway (auth/RBAC/orgs/audit), basic React shell, internal FastAPI skeleton + `LLMGateway`. |
| **Phase 3: Knowledge & RAG** | Document Ingestion & Grounded Q&A | S3 presigned upload, Celery ingestion (layout parser + parent-child chunker + embeddings + `tsvector`), hybrid RRF search, reranker, SSE RAG API, PDF side-by-side citation viewer, RAGAS baseline. |
| **Phase 4: Memory & Tools** | Personalization & Safe Actions | 3-layer memory service + deletion UI, modular `ToolRegistry`, Document/Web/Calculator/SQL/CSV/Report tools with sandbox & strict logging. |
| **Phase 5: LangGraph Agents** | Stateful Execution & HITL | PostgresSaver checkpointer, single-agent ReAct loop → Supervisor + specialists (Research, Doc, Data, Workflow), HITL approval flow & UI, external integrations (Email, Calendar, GitHub). |
| **Phase 6: Workflows & Hardening** | Automation, Observability & AWS Prod | Workflow DAG engine + Celery Beat/webhooks, Langfuse + OTel dashboards, analytics APIs, load/security testing, Terraform AWS deployment & CI/CD. |

### 10.3 Open Architectural Decisions to Confirm Before Phase 2

1. **Dual-Backend Confirmation:** Proceed with **Node.js/Express (Gateway) + Python/FastAPI (AI Service)** as specified, or consolidate onto FastAPI-only if the team prefers a single backend language?
2. **Primary Embedding Model & Dimension:** Lock initial model (e.g., `1536` dims for OpenAI `text-embedding-3-small` / Matryoshka-reduced `3-large` vs. `768`/`1536` for Gemini) so the initial `vector(N)` HNSW schema is optimized.
3. **CSV Sandbox Runtime:** Use **Docker/gVisor sidecar pool** (self-hosted AWS) or a managed microVM sandbox (**E2B**)?
4. **Target Region & Compliance Scope:** Any specific data residency (EU/US/India) or compliance requirements (SOC 2, HIPAA, GDPR) that constrain LLM provider endpoints or AWS regions?
