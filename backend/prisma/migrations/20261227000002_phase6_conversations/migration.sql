-- NEXUS AI Phase 6 Migration: Conversational RAG, Messages & Verifiable Source Citations

CREATE TYPE "ConversationStatus" AS ENUM ('ACTIVE', 'ARCHIVED');
CREATE TYPE "MessageRole" AS ENUM ('SYSTEM', 'USER', 'ASSISTANT', 'TOOL');
CREATE TYPE "MessageStatus" AS ENUM ('STREAMING', 'COMPLETED', 'FAILED', 'CANCELLED');

CREATE TABLE "conversations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "title" VARCHAR(200) NOT NULL DEFAULT 'New Conversation',
    "status" "ConversationStatus" NOT NULL DEFAULT 'ACTIVE',
    "summary" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_message_at" TIMESTAMPTZ(6),
    "deleted_at" TIMESTAMPTZ(6),
    CONSTRAINT "conversations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "conversations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "conversations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "conversations_organization_id_user_id_deleted_at_last_messa_idx"
  ON "conversations"("organization_id", "user_id", "deleted_at", "last_message_at");

CREATE TABLE "messages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "conversation_id" UUID NOT NULL,
    "role" "MessageRole" NOT NULL,
    "content" TEXT NOT NULL,
    "status" "MessageStatus" NOT NULL DEFAULT 'COMPLETED',
    "sequence_number" INTEGER NOT NULL,
    "rewritten_query" TEXT,
    "model_provider" VARCHAR(48),
    "model_name" VARCHAR(80),
    "input_tokens" INTEGER,
    "output_tokens" INTEGER,
    "total_tokens" INTEGER,
    "estimated_cost" DOUBLE PRECISION,
    "latency_ms" INTEGER,
    "first_token_ms" INTEGER,
    "evidence_status" VARCHAR(32),
    "feedback_score" INTEGER,
    "feedback_note" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "messages_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "messages_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "messages_conversation_id_sequence_number_key" ON "messages"("conversation_id", "sequence_number");
CREATE INDEX "messages_conversation_id_sequence_number_idx" ON "messages"("conversation_id", "sequence_number");

CREATE TABLE "message_citations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "message_id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "chunk_id" UUID NOT NULL,
    "document_version_id" UUID,
    "citation_index" INTEGER NOT NULL,
    "page_number" INTEGER NOT NULL DEFAULT 1,
    "section_title" VARCHAR(255),
    "quoted_text" TEXT NOT NULL,
    "relevance_score" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "message_citations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "message_citations_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "messages"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "message_citations_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "message_citations_chunk_id_fkey" FOREIGN KEY ("chunk_id") REFERENCES "document_chunks"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "message_citations_message_id_citation_index_key" ON "message_citations"("message_id", "citation_index");
CREATE INDEX "message_citations_message_id_idx" ON "message_citations"("message_id");
CREATE INDEX "message_citations_document_id_idx" ON "message_citations"("document_id");

-- Defense-in-depth Row-Level Security on conversations
ALTER TABLE "conversations" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "conversations_tenant_user_isolation" ON "conversations"
  USING (
    "organization_id" = NULLIF(current_setting('app.current_org_id', true), '')::uuid
    AND "user_id" = NULLIF(current_setting('app.current_user_id', true), '')::uuid
  );
