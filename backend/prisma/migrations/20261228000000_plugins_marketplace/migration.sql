-- Plugins Marketplace & Custom Connectors (Foundation for Phase 8 Tool Registry)

CREATE TABLE IF NOT EXISTS "plugins" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "created_by" UUID,
  "name" VARCHAR(100) NOT NULL,
  "slug" VARCHAR(80) NOT NULL,
  "description" TEXT NOT NULL DEFAULT '',
  "category" VARCHAR(48) NOT NULL DEFAULT 'custom',
  "plugin_type" VARCHAR(32) NOT NULL DEFAULT 'BUILTIN',
  "endpoint_url" VARCHAR(500),
  "auth_type" VARCHAR(32) NOT NULL DEFAULT 'NONE',
  "secret_hint" VARCHAR(64),
  "encrypted_secret" TEXT,
  "capabilities" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "requires_approval" BOOLEAN NOT NULL DEFAULT true,
  "is_enabled" BOOLEAN NOT NULL DEFAULT true,
  "is_verified" BOOLEAN NOT NULL DEFAULT false,
  "config_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "plugins_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "plugins_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "plugins_organization_id_slug_key"
  ON "plugins"("organization_id", "slug");

CREATE INDEX IF NOT EXISTS "plugins_organization_id_is_enabled_idx"
  ON "plugins"("organization_id", "is_enabled");
