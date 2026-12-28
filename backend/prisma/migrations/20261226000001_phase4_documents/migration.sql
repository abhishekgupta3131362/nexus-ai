-- NEXUS AI Phase 4 Migration: Documents, Versions, Processing Jobs & Extracted Content

CREATE TYPE "DocumentProcessingStatus" AS ENUM (
  'UPLOADED', 'QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED', 'DELETING', 'DELETED'
);
CREATE TYPE "DocumentJobStatus" AS ENUM ('QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED');
CREATE TYPE "StorageProvider" AS ENUM ('LOCAL', 'S3');

CREATE TABLE "documents" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "uploaded_by" UUID,
    "name" VARCHAR(255) NOT NULL,
    "original_filename" VARCHAR(255) NOT NULL,
    "description" TEXT,
    "mime_type" VARCHAR(120) NOT NULL,
    "file_extension" VARCHAR(16) NOT NULL,
    "file_size" INTEGER NOT NULL,
    "storage_provider" "StorageProvider" NOT NULL DEFAULT 'LOCAL',
    "storage_key" VARCHAR(512) NOT NULL,
    "content_hash" CHAR(64) NOT NULL,
    "processing_status" "DocumentProcessingStatus" NOT NULL DEFAULT 'UPLOADED',
    "processing_error" TEXT,
    "processing_started_at" TIMESTAMPTZ(6),
    "processing_completed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(6),
    CONSTRAINT "documents_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "documents_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "documents_uploaded_by_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "documents_storage_key_key" ON "documents"("storage_key");
CREATE INDEX "documents_organization_id_deleted_at_created_at_idx" ON "documents"("organization_id", "deleted_at", "created_at");
CREATE INDEX "documents_organization_id_processing_status_idx" ON "documents"("organization_id", "processing_status");
CREATE INDEX "documents_organization_id_content_hash_idx" ON "documents"("organization_id", "content_hash");

CREATE TABLE "document_versions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "document_id" UUID NOT NULL,
    "version_number" INTEGER NOT NULL,
    "storage_key" VARCHAR(512) NOT NULL,
    "content_hash" CHAR(64) NOT NULL,
    "file_size" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "document_versions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "document_versions_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "document_versions_storage_key_key" ON "document_versions"("storage_key");
CREATE UNIQUE INDEX "document_versions_document_id_version_number_key" ON "document_versions"("document_id", "version_number");
CREATE INDEX "document_versions_document_id_idx" ON "document_versions"("document_id");

CREATE TABLE "document_processing_jobs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "document_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "status" "DocumentJobStatus" NOT NULL DEFAULT 'QUEUED',
    "job_type" VARCHAR(48) NOT NULL DEFAULT 'EXTRACT',
    "idempotency_key" VARCHAR(128),
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "progress" INTEGER NOT NULL DEFAULT 0,
    "error_message" TEXT,
    "started_at" TIMESTAMPTZ(6),
    "completed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "document_processing_jobs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "document_processing_jobs_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "document_processing_jobs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "document_processing_jobs_idempotency_key_key" ON "document_processing_jobs"("idempotency_key");
CREATE INDEX "document_processing_jobs_organization_id_status_idx" ON "document_processing_jobs"("organization_id", "status");
CREATE INDEX "document_processing_jobs_document_id_created_at_idx" ON "document_processing_jobs"("document_id", "created_at");

CREATE TABLE "document_contents" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "document_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "processing_version" INTEGER NOT NULL DEFAULT 1,
    "storage_provider" "StorageProvider" NOT NULL DEFAULT 'LOCAL',
    "content_storage_key" VARCHAR(512) NOT NULL,
    "inline_text_preview" TEXT NOT NULL,
    "page_count" INTEGER NOT NULL DEFAULT 0,
    "word_count" INTEGER NOT NULL DEFAULT 0,
    "char_count" INTEGER NOT NULL DEFAULT 0,
    "section_count" INTEGER NOT NULL DEFAULT 0,
    "metadata_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "document_contents_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "document_contents_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "document_contents_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "document_contents_content_storage_key_key" ON "document_contents"("content_storage_key");
CREATE UNIQUE INDEX "document_contents_document_id_processing_version_key" ON "document_contents"("document_id", "processing_version");
CREATE INDEX "document_contents_organization_id_document_id_idx" ON "document_contents"("organization_id", "document_id");

-- Defense-in-depth Row-Level Security for multi-tenant isolation
ALTER TABLE "documents" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "documents_tenant_isolation" ON "documents"
  USING ("organization_id" = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE "document_processing_jobs" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "document_jobs_tenant_isolation" ON "document_processing_jobs"
  USING ("organization_id" = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

ALTER TABLE "document_contents" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "document_contents_tenant_isolation" ON "document_contents"
  USING ("organization_id" = NULLIF(current_setting('app.current_org_id', true), '')::uuid);
