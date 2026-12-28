-- Phase 7: Autonomous AI Agents, LangGraph Checkpoints, Tasks, Events & HITL Approvals

ALTER TABLE "agents"
  ADD COLUMN IF NOT EXISTS "require_approval_for" TEXT[] NOT NULL DEFAULT ARRAY['external_action', 'delete_resource', 'high_impact']::TEXT[],
  ADD COLUMN IF NOT EXISTS "configuration" JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS "status" VARCHAR(24) NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN IF NOT EXISTS "max_tasks" INTEGER NOT NULL DEFAULT 10,
  ADD COLUMN IF NOT EXISTS "timeout_seconds" INTEGER NOT NULL DEFAULT 120;

ALTER TABLE "agent_executions"
  ADD COLUMN IF NOT EXISTS "conversation_id" UUID,
  ADD COLUMN IF NOT EXISTS "interpreted_objective" TEXT,
  ADD COLUMN IF NOT EXISTS "current_step" VARCHAR(120),
  ADD COLUMN IF NOT EXISTS "checkpoint_thread_id" VARCHAR(128),
  ADD COLUMN IF NOT EXISTS "execution_state_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS "citations_json" JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS "decisions_json" JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS "retry_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "input_tokens" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "output_tokens" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "total_tokens" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "estimated_cost" DOUBLE PRECISION NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "duration_ms" INTEGER,
  ADD COLUMN IF NOT EXISTS "model_provider" VARCHAR(48),
  ADD COLUMN IF NOT EXISTS "model_name" VARCHAR(80),
  ADD COLUMN IF NOT EXISTS "cancel_requested" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "started_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now();

CREATE UNIQUE INDEX IF NOT EXISTS "agent_executions_checkpoint_thread_id_key"
  ON "agent_executions"("checkpoint_thread_id")
  WHERE "checkpoint_thread_id" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "agent_executions_organization_id_status_idx"
  ON "agent_executions"("organization_id", "status");

CREATE TABLE IF NOT EXISTS "agent_tasks" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "execution_id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "task_key" VARCHAR(64) NOT NULL,
  "task_description" TEXT NOT NULL,
  "task_type" VARCHAR(48) NOT NULL,
  "dependencies" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "completion_criteria" TEXT,
  "status" VARCHAR(32) NOT NULL DEFAULT 'pending',
  "attempt_count" INTEGER NOT NULL DEFAULT 0,
  "result" JSONB,
  "error_message" TEXT,
  "duration_ms" INTEGER,
  "started_at" TIMESTAMPTZ(6),
  "completed_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "agent_tasks_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "agent_tasks_execution_id_fkey" FOREIGN KEY ("execution_id") REFERENCES "agent_executions"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "agent_tasks_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "agent_tasks_execution_id_task_key_key"
  ON "agent_tasks"("execution_id", "task_key");
CREATE INDEX IF NOT EXISTS "agent_tasks_execution_id_status_idx"
  ON "agent_tasks"("execution_id", "status");
CREATE INDEX IF NOT EXISTS "agent_tasks_organization_id_idx"
  ON "agent_tasks"("organization_id");

CREATE TABLE IF NOT EXISTS "agent_execution_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "execution_id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "sequence_number" INTEGER NOT NULL DEFAULT 0,
  "event_type" VARCHAR(64) NOT NULL,
  "node_name" VARCHAR(64),
  "message" TEXT NOT NULL DEFAULT '',
  "event_data" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "agent_execution_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "agent_execution_events_execution_id_fkey" FOREIGN KEY ("execution_id") REFERENCES "agent_executions"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "agent_execution_events_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "agent_execution_events_execution_id_sequence_number_idx"
  ON "agent_execution_events"("execution_id", "sequence_number");
CREATE INDEX IF NOT EXISTS "agent_execution_events_organization_id_created_at_idx"
  ON "agent_execution_events"("organization_id", "created_at");

CREATE TABLE IF NOT EXISTS "agent_approvals" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "execution_id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "task_id" UUID,
  "requested_by" UUID,
  "approved_by" UUID,
  "operation_name" VARCHAR(120) NOT NULL,
  "risk_tier" VARCHAR(32) NOT NULL DEFAULT 'high',
  "status" VARCHAR(24) NOT NULL DEFAULT 'PENDING',
  "approval_reason" TEXT NOT NULL,
  "rejection_reason" TEXT,
  "args_preview" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "expires_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "resolved_at" TIMESTAMPTZ(6),
  CONSTRAINT "agent_approvals_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "agent_approvals_execution_id_fkey" FOREIGN KEY ("execution_id") REFERENCES "agent_executions"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "agent_approvals_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "agent_approvals_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "agent_tasks"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "agent_approvals_organization_id_status_created_at_idx"
  ON "agent_approvals"("organization_id", "status", "created_at");
CREATE INDEX IF NOT EXISTS "agent_approvals_execution_id_status_idx"
  ON "agent_approvals"("execution_id", "status");

CREATE TABLE IF NOT EXISTS "langgraph_checkpoints" (
  "thread_id" VARCHAR(128) NOT NULL,
  "checkpoint_ns" VARCHAR(128) NOT NULL DEFAULT '',
  "checkpoint_id" VARCHAR(128) NOT NULL,
  "parent_checkpoint_id" VARCHAR(128),
  "organization_id" UUID,
  "serde_type" VARCHAR(64) NOT NULL DEFAULT 'json',
  "checkpoint_blob" BYTEA NOT NULL,
  "metadata_blob" BYTEA NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "langgraph_checkpoints_pkey" PRIMARY KEY ("thread_id", "checkpoint_ns", "checkpoint_id")
);

CREATE INDEX IF NOT EXISTS "langgraph_checkpoints_organization_id_thread_id_idx"
  ON "langgraph_checkpoints"("organization_id", "thread_id");

CREATE TABLE IF NOT EXISTS "langgraph_checkpoint_writes" (
  "thread_id" VARCHAR(128) NOT NULL,
  "checkpoint_ns" VARCHAR(128) NOT NULL DEFAULT '',
  "checkpoint_id" VARCHAR(128) NOT NULL,
  "task_id" VARCHAR(128) NOT NULL,
  "idx" INTEGER NOT NULL,
  "channel" VARCHAR(128) NOT NULL,
  "serde_type" VARCHAR(64) NOT NULL DEFAULT 'json',
  "value_blob" BYTEA NOT NULL,
  CONSTRAINT "langgraph_checkpoint_writes_pkey" PRIMARY KEY ("thread_id", "checkpoint_ns", "checkpoint_id", "task_id", "idx")
);
