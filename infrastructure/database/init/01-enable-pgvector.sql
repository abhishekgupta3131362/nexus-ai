-- =============================================================================
-- NEXUS AI - PostgreSQL Initialization Script (Phase 2)
-- Runs automatically on first container startup via docker-entrypoint-initdb.d
-- Only enables required extensions; full business schema is created in later phases.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;

-- Verify pgvector availability during initialization
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') THEN
        RAISE EXCEPTION 'pgvector extension failed to initialize';
    END IF;
END
$$;
