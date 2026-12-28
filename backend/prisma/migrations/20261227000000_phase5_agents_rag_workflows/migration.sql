-- NEXUS AI Phase 5 Migration: Document Chunks, Stateful AI Agents & Automated Workflows

CREATE TABLE "document_chunks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "chunk_index" INTEGER NOT NULL,
    "page_number" INTEGER NOT NULL DEFAULT 1,
    "content" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "document_chunks_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "document_chunks_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "document_chunks_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "document_chunks_document_id_chunk_index_key" ON "document_chunks"("document_id", "chunk_index");
CREATE INDEX "document_chunks_organization_id_document_id_idx" ON "document_chunks"("organization_id", "document_id");

CREATE TABLE "agents" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "created_by" UUID,
    "name" VARCHAR(120) NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "agent_type" VARCHAR(48) NOT NULL DEFAULT 'custom',
    "system_prompt" TEXT NOT NULL,
    "model_tier" VARCHAR(32) NOT NULL DEFAULT 'balanced',
    "allowed_tools" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "max_steps" INTEGER NOT NULL DEFAULT 8,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "agents_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "agents_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "agents_organization_id_is_active_idx" ON "agents"("organization_id", "is_active");

CREATE TABLE "agent_executions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "agent_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "goal" TEXT NOT NULL,
    "status" VARCHAR(32) NOT NULL DEFAULT 'queued',
    "plan_json" JSONB NOT NULL DEFAULT '[]'::jsonb,
    "pending_approval_json" JSONB,
    "final_output" TEXT,
    "steps_used" INTEGER NOT NULL DEFAULT 0,
    "error_message" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(6),
    CONSTRAINT "agent_executions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "agent_executions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "agent_executions_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "agent_executions_organization_id_created_at_idx" ON "agent_executions"("organization_id", "created_at");
CREATE INDEX "agent_executions_agent_id_created_at_idx" ON "agent_executions"("agent_id", "created_at");

CREATE TABLE "workflows" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "created_by" UUID,
    "name" VARCHAR(120) NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "trigger_type" VARCHAR(32) NOT NULL DEFAULT 'manual',
    "steps_json" JSONB NOT NULL DEFAULT '[]'::jsonb,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "last_run_status" VARCHAR(32),
    "last_run_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "workflows_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "workflows_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "workflows_organization_id_created_at_idx" ON "workflows"("organization_id", "created_at");

CREATE TABLE "workflow_executions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "workflow_id" UUID NOT NULL,
    "triggered_by" UUID,
    "status" VARCHAR(32) NOT NULL DEFAULT 'completed',
    "input_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "output_json" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(6),
    CONSTRAINT "workflow_executions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "workflow_executions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "workflow_executions_workflow_id_fkey" FOREIGN KEY ("workflow_id") REFERENCES "workflows"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "workflow_executions_organization_id_workflow_id_created_at_idx" ON "workflow_executions"("organization_id", "workflow_id", "created_at");

-- Row-Level Security policies for multi-tenant isolation
ALTER TABLE "document_chunks" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "chunks_tenant_isolation" ON "document_chunks"
  USING ("organization_id" = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE "agents" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "agents_tenant_isolation" ON "agents"
  USING ("organization_id" = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE "agent_executions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "agent_execs_tenant_isolation" ON "agent_executions"
  USING ("organization_id" = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE "workflows" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "workflows_tenant_isolation" ON "workflows"
  USING ("organization_id" = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE "workflow_executions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "workflow_execs_tenant_isolation" ON "workflow_executions"
  USING ("organization_id" = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
