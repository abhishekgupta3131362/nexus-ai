-- NEXUS AI Phase 5.1 Migration: True pgvector HNSW + FTS GIN Hybrid Search on document_chunks

CREATE EXTENSION IF NOT EXISTS vector;

ALTER TABLE "document_chunks"
  ADD COLUMN IF NOT EXISTS "section_title" VARCHAR(255),
  ADD COLUMN IF NOT EXISTS "embedding_model" VARCHAR(80),
  ADD COLUMN IF NOT EXISTS "embedding" vector(768),
  ADD COLUMN IF NOT EXISTS "search_tsv" tsvector
    GENERATED ALWAYS AS (to_tsvector('english', coalesce("content", ''))) STORED;

CREATE INDEX IF NOT EXISTS "idx_document_chunks_embedding_hnsw"
  ON "document_chunks" USING hnsw ("embedding" vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);

CREATE INDEX IF NOT EXISTS "idx_document_chunks_search_tsv"
  ON "document_chunks" USING GIN ("search_tsv");
