-- =============================================================================
-- NEXUS AI - Initial Normalized PostgreSQL + pgvector Schema (Migration 001)
-- Multi-tenant isolation via organization_id + Row-Level Security (RLS)
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS vector;

-- Dedicated schema for LangGraph persistent checkpoints
CREATE SCHEMA IF NOT EXISTS langgraph;

-- Helper function for tenant context inside RLS policies
CREATE OR REPLACE FUNCTION current_org_id() RETURNS UUID AS $$
    SELECT NULLIF(current_setting('app.current_org_id', true), '')::UUID;
$$ LANGUAGE SQL STABLE;

CREATE OR REPLACE FUNCTION current_app_user_id() RETURNS UUID AS $$
    SELECT NULLIF(current_setting('app.current_user_id', true), '')::UUID;
$$ LANGUAGE SQL STABLE;

-- Updated-at trigger helper
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- =============================================================================
-- 1. Identity, Organizations & RBAC
-- =============================================================================

CREATE TABLE organizations (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name            TEXT NOT NULL,
    slug            CITEXT UNIQUE NOT NULL,
    plan_tier       TEXT NOT NULL DEFAULT 'starter' CHECK (plan_tier IN ('starter', 'growth', 'enterprise')),
    quota_config    JSONB NOT NULL DEFAULT '{"max_storage_mb": 5120, "monthly_token_limit": 5000000}'::jsonb,
    settings        JSONB NOT NULL DEFAULT '{"allowed_models": ["gpt-4o-mini", "gpt-4o", "gemini-2.0-flash"], "hitl_default_risk": "write_high"}'::jsonb,
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE users (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email           CITEXT UNIQUE NOT NULL,
    password_hash   TEXT,
    auth_provider   TEXT NOT NULL DEFAULT 'local' CHECK (auth_provider IN ('local', 'google', 'microsoft', 'oidc')),
    full_name       TEXT NOT NULL,
    timezone        TEXT NOT NULL DEFAULT 'UTC',
    status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'invited', 'suspended')),
    last_login_at   TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE refresh_tokens (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash      TEXT UNIQUE NOT NULL,
    expires_at      TIMESTAMPTZ NOT NULL,
    revoked_at      TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE roles (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
    name            TEXT NOT NULL,
    description     TEXT,
    is_system       BOOLEAN NOT NULL DEFAULT FALSE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (organization_id, name)
);

CREATE TABLE permissions (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    key             TEXT UNIQUE NOT NULL,
    module          TEXT NOT NULL,
    description     TEXT
);

CREATE TABLE role_permissions (
    role_id         UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    permission_id   UUID NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
    PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE organization_members (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role_id         UUID NOT NULL REFERENCES roles(id),
    status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'invited', 'suspended')),
    joined_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (organization_id, user_id)
);

-- =============================================================================
-- 2. Documents, Chunks & Versioned Embeddings (RAG)
-- =============================================================================

CREATE TABLE embedding_models (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    provider        TEXT NOT NULL,
    model_name      TEXT NOT NULL,
    dimensions      INTEGER NOT NULL CHECK (dimensions > 0),
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (provider, model_name)
);

CREATE TABLE documents (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    uploaded_by       UUID REFERENCES users(id) ON DELETE SET NULL,
    active_version_id UUID,
    title             TEXT NOT NULL,
    mime_type         TEXT NOT NULL,
    source_type       TEXT NOT NULL DEFAULT 'upload' CHECK (source_type IN ('upload', 'drive', 'url', 'api')),
    status            TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'ready', 'failed', 'archived')),
    acl_scope         JSONB NOT NULL DEFAULT '{"visibility": "org"}'::jsonb,
    tags              TEXT[] NOT NULL DEFAULT '{}',
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at        TIMESTAMPTZ
);

CREATE TABLE document_versions (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    document_id       UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    version_number    INTEGER NOT NULL,
    s3_key            TEXT NOT NULL,
    file_size_bytes   BIGINT NOT NULL DEFAULT 0,
    sha256_hash       CHAR(64),
    page_count        INTEGER,
    parse_status      TEXT NOT NULL DEFAULT 'pending' CHECK (parse_status IN ('pending', 'parsing', 'chunking', 'embedding', 'indexed', 'failed')),
    error_message     TEXT,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (document_id, version_number)
);

ALTER TABLE documents
    ADD CONSTRAINT fk_documents_active_version
    FOREIGN KEY (active_version_id) REFERENCES document_versions(id) ON DELETE SET NULL;

CREATE TABLE document_chunks (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id     UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    document_id         UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    document_version_id UUID NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
    parent_chunk_id     UUID REFERENCES document_chunks(id) ON DELETE CASCADE,
    chunk_level         TEXT NOT NULL DEFAULT 'child' CHECK (chunk_level IN ('summary', 'parent', 'child')),
    chunk_index         INTEGER NOT NULL,
    page_start          INTEGER NOT NULL DEFAULT 1,
    page_end            INTEGER NOT NULL DEFAULT 1,
    char_start          INTEGER,
    char_end            INTEGER,
    section_path        TEXT[] NOT NULL DEFAULT '{}',
    bbox_json           JSONB,
    content             TEXT NOT NULL,
    token_count         INTEGER NOT NULL DEFAULT 0,
    search_tsv          TSVECTOR GENERATED ALWAYS AS (to_tsvector('english', coalesce(content, ''))) STORED,
    metadata            JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE embeddings (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id     UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    chunk_id            UUID NOT NULL REFERENCES document_chunks(id) ON DELETE CASCADE,
    document_version_id UUID NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
    embedding_model_id  UUID NOT NULL REFERENCES embedding_models(id),
    embedding           vector(1536) NOT NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (chunk_id, embedding_model_id)
);

-- =============================================================================
-- 3. Agents, Conversations, Messages & Executions
-- =============================================================================

CREATE TABLE agents (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    created_by      UUID REFERENCES users(id) ON DELETE SET NULL,
    name            TEXT NOT NULL,
    description     TEXT,
    agent_type      TEXT NOT NULL CHECK (agent_type IN ('supervisor', 'research', 'document', 'data', 'workflow', 'custom')),
    system_prompt   TEXT NOT NULL,
    model_tier      TEXT NOT NULL DEFAULT 'balanced' CHECK (model_tier IN ('fast', 'balanced', 'reasoning')),
    allowed_tools   TEXT[] NOT NULL DEFAULT '{}',
    knowledge_scope JSONB NOT NULL DEFAULT '{"mode": "org_all"}'::jsonb,
    budget_config   JSONB NOT NULL DEFAULT '{"max_steps": 8, "max_tokens": 32000, "max_cost_usd": 1.0}'::jsonb,
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE conversations (
    id                         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id            UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    user_id                    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    agent_id                   UUID REFERENCES agents(id) ON DELETE SET NULL,
    title                      TEXT NOT NULL DEFAULT 'New Conversation',
    scope_document_ids         UUID[] NOT NULL DEFAULT '{}',
    rolling_summary            TEXT,
    summary_through_message_id UUID,
    is_archived                BOOLEAN NOT NULL DEFAULT FALSE,
    created_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at                 TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE messages (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    conversation_id   UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role              TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system', 'tool')),
    content           TEXT NOT NULL,
    citations         JSONB NOT NULL DEFAULT '[]'::jsonb,
    model_used        TEXT,
    tokens_prompt     INTEGER DEFAULT 0,
    tokens_completion INTEGER DEFAULT 0,
    latency_ms        INTEGER,
    trace_id          TEXT,
    feedback_score    SMALLINT CHECK (feedback_score IN (-1, 1)),
    feedback_note     TEXT,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE agent_executions (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id       UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    agent_id              UUID NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    conversation_id       UUID REFERENCES conversations(id) ON DELETE SET NULL,
    user_id               UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    langgraph_thread_id   TEXT UNIQUE NOT NULL,
    status                TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'awaiting_approval', 'completed', 'failed', 'cancelled')),
    goal_input            TEXT NOT NULL,
    final_output          TEXT,
    state_summary         JSONB NOT NULL DEFAULT '{}'::jsonb,
    pending_approval_json JSONB,
    steps_used            INTEGER NOT NULL DEFAULT 0,
    tokens_total          INTEGER NOT NULL DEFAULT 0,
    cost_usd              NUMERIC(10, 5) NOT NULL DEFAULT 0,
    error_message         TEXT,
    trace_id              TEXT,
    started_at            TIMESTAMPTZ,
    completed_at          TIMESTAMPTZ,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- =============================================================================
-- 4. Memory (Long-Term & Episodic)
-- =============================================================================

CREATE TABLE memories (
    id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id        UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    user_id                UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    agent_id               UUID REFERENCES agents(id) ON DELETE SET NULL,
    memory_type            TEXT NOT NULL CHECK (memory_type IN ('long_term', 'episodic')),
    category               TEXT,
    content                TEXT NOT NULL,
    embedding              vector(1536),
    embedding_model_id     UUID REFERENCES embedding_models(id),
    importance_score       NUMERIC(3, 2) NOT NULL DEFAULT 0.50 CHECK (importance_score >= 0 AND importance_score <= 1),
    is_pinned              BOOLEAN NOT NULL DEFAULT FALSE,
    source_conversation_id UUID REFERENCES conversations(id) ON DELETE SET NULL,
    source_execution_id    UUID REFERENCES agent_executions(id) ON DELETE SET NULL,
    access_count           INTEGER NOT NULL DEFAULT 0,
    last_accessed_at       TIMESTAMPTZ,
    expires_at             TIMESTAMPTZ,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- =============================================================================
-- 5. Workflows, Tasks, Tool Executions & Audit Logs
-- =============================================================================

CREATE TABLE workflows (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    created_by      UUID REFERENCES users(id) ON DELETE SET NULL,
    name            TEXT NOT NULL,
    description     TEXT,
    trigger_type    TEXT NOT NULL DEFAULT 'manual' CHECK (trigger_type IN ('manual', 'schedule', 'webhook', 'event')),
    trigger_config  JSONB NOT NULL DEFAULT '{}'::jsonb,
    definition_dag  JSONB NOT NULL,
    version         INTEGER NOT NULL DEFAULT 1,
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE workflow_executions (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    workflow_id     UUID NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
    workflow_version INTEGER NOT NULL,
    triggered_by    UUID REFERENCES users(id) ON DELETE SET NULL,
    trigger_source  TEXT NOT NULL DEFAULT 'manual',
    status          TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'awaiting_approval', 'completed', 'failed', 'cancelled')),
    input_payload   JSONB NOT NULL DEFAULT '{}'::jsonb,
    context_state   JSONB NOT NULL DEFAULT '{}'::jsonb,
    output_payload  JSONB,
    error_message   TEXT,
    started_at      TIMESTAMPTZ,
    completed_at    TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE tool_executions (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id       UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    agent_execution_id    UUID REFERENCES agent_executions(id) ON DELETE SET NULL,
    workflow_execution_id UUID REFERENCES workflow_executions(id) ON DELETE SET NULL,
    user_id               UUID REFERENCES users(id) ON DELETE SET NULL,
    tool_name             TEXT NOT NULL,
    tool_version          TEXT NOT NULL DEFAULT '1.0.0',
    risk_tier             TEXT NOT NULL CHECK (risk_tier IN ('read', 'write_low', 'write_high')),
    idempotency_key       TEXT UNIQUE,
    status                TEXT NOT NULL CHECK (status IN ('pending_approval', 'running', 'succeeded', 'failed', 'rejected', 'timed_out')),
    input_redacted        JSONB NOT NULL DEFAULT '{}'::jsonb,
    output_summary        JSONB,
    output_artifact_s3_key TEXT,
    duration_ms           INTEGER,
    approved_by           UUID REFERENCES users(id) ON DELETE SET NULL,
    approved_at           TIMESTAMPTZ,
    error_code            TEXT,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE tasks (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id       UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    agent_execution_id    UUID REFERENCES agent_executions(id) ON DELETE CASCADE,
    workflow_execution_id UUID REFERENCES workflow_executions(id) ON DELETE CASCADE,
    parent_task_id        UUID REFERENCES tasks(id) ON DELETE CASCADE,
    task_type             TEXT NOT NULL CHECK (task_type IN ('ingestion', 'embedding', 'agent_step', 'workflow_node', 'eval', 'maintenance')),
    celery_task_id        TEXT,
    idempotency_key       TEXT UNIQUE,
    status                TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'retrying', 'succeeded', 'failed', 'cancelled')),
    retry_count           INTEGER NOT NULL DEFAULT 0,
    max_retries           INTEGER NOT NULL DEFAULT 3,
    payload               JSONB NOT NULL DEFAULT '{}'::jsonb,
    result                JSONB,
    error_message         TEXT,
    scheduled_for         TIMESTAMPTZ NOT NULL DEFAULT now(),
    started_at            TIMESTAMPTZ,
    completed_at          TIMESTAMPTZ,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE audit_logs (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    actor_user_id   UUID REFERENCES users(id) ON DELETE SET NULL,
    actor_type      TEXT NOT NULL DEFAULT 'user' CHECK (actor_type IN ('user', 'agent', 'system', 'api_key')),
    action          TEXT NOT NULL,
    resource_type   TEXT,
    resource_id     UUID,
    ip_address      INET,
    user_agent      TEXT,
    trace_id        TEXT,
    metadata        JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- =============================================================================
-- 6. Indexes (Vector HNSW, Lexical GIN, Tenant Composites)
-- =============================================================================

CREATE INDEX idx_embeddings_hnsw_cosine
    ON embeddings USING hnsw (embedding vector_cosine_ops)
    WITH (m = 16, ef_construction = 64);

CREATE INDEX idx_memories_embedding_hnsw
    ON memories USING hnsw (embedding vector_cosine_ops)
    WITH (m = 16, ef_construction = 64);

CREATE INDEX idx_chunks_search_tsv ON document_chunks USING GIN (search_tsv);
CREATE INDEX idx_chunks_org_doc_ver_level ON document_chunks (organization_id, document_version_id, chunk_level);
CREATE INDEX idx_embeddings_org_model_ver ON embeddings (organization_id, embedding_model_id, document_version_id);

CREATE INDEX idx_documents_org_status ON documents (organization_id, status) WHERE deleted_at IS NULL;
CREATE INDEX idx_documents_tags_gin ON documents USING GIN (tags);

CREATE INDEX idx_memories_org_user_type ON memories (organization_id, user_id, memory_type);
CREATE INDEX idx_memories_expires ON memories (expires_at) WHERE expires_at IS NOT NULL;

CREATE INDEX idx_messages_conv_created ON messages (conversation_id, created_at DESC);
CREATE INDEX idx_agent_exec_org_status ON agent_executions (organization_id, status, created_at DESC);
CREATE INDEX idx_tool_exec_org_agent ON tool_executions (organization_id, agent_execution_id, created_at DESC);
CREATE INDEX idx_tasks_status_sched ON tasks (status, scheduled_for) WHERE status IN ('pending', 'retrying');
CREATE INDEX idx_audit_org_created ON audit_logs (organization_id, created_at DESC);

-- =============================================================================
-- 7. Updated-At Triggers
-- =============================================================================

CREATE TRIGGER trg_organizations_updated_at BEFORE UPDATE ON organizations FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_users_updated_at BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_documents_updated_at BEFORE UPDATE ON documents FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_agents_updated_at BEFORE UPDATE ON agents FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_conversations_updated_at BEFORE UPDATE ON conversations FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_memories_updated_at BEFORE UPDATE ON memories FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER trg_workflows_updated_at BEFORE UPDATE ON workflows FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- =============================================================================
-- 8. Row-Level Security (Tenant Isolation)
-- Note: Enable RLS policies cleanly; superuser migrations bypass unless FORCE is set.
-- =============================================================================

ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE embeddings ENABLE ROW LEVEL SECURITY;
ALTER TABLE agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_executions ENABLE ROW LEVEL SECURITY;
ALTER TABLE memories ENABLE ROW LEVEL SECURITY;
ALTER TABLE workflows ENABLE ROW LEVEL SECURITY;
ALTER TABLE workflow_executions ENABLE ROW LEVEL SECURITY;
ALTER TABLE tool_executions ENABLE ROW LEVEL SECURITY;
ALTER TABLE tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_documents ON documents
    USING (organization_id = current_org_id());
CREATE POLICY tenant_isolation_doc_versions ON document_versions
    USING (organization_id = current_org_id());
CREATE POLICY tenant_isolation_doc_chunks ON document_chunks
    USING (organization_id = current_org_id());
CREATE POLICY tenant_isolation_embeddings ON embeddings
    USING (organization_id = current_org_id());
CREATE POLICY tenant_isolation_agents ON agents
    USING (organization_id = current_org_id());
CREATE POLICY tenant_isolation_conversations ON conversations
    USING (organization_id = current_org_id() AND user_id = current_app_user_id());
CREATE POLICY tenant_isolation_messages ON messages
    USING (organization_id = current_org_id());
CREATE POLICY tenant_isolation_agent_executions ON agent_executions
    USING (organization_id = current_org_id());
CREATE POLICY tenant_isolation_memories ON memories
    USING (organization_id = current_org_id() AND user_id = current_app_user_id());
CREATE POLICY tenant_isolation_workflows ON workflows
    USING (organization_id = current_org_id());
CREATE POLICY tenant_isolation_workflow_executions ON workflow_executions
    USING (organization_id = current_org_id());
CREATE POLICY tenant_isolation_tool_executions ON tool_executions
    USING (organization_id = current_org_id());
CREATE POLICY tenant_isolation_tasks ON tasks
    USING (organization_id = current_org_id());
CREATE POLICY tenant_isolation_audit_logs ON audit_logs
    USING (organization_id = current_org_id());
