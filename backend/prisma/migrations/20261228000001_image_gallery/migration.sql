-- Persistent AI Image Gallery (Multi-Tenant Saved Creations)

CREATE TABLE IF NOT EXISTS "generated_images" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "prompt" TEXT NOT NULL,
  "aspect_ratio" VARCHAR(16) NOT NULL DEFAULT '1:1',
  "provider" VARCHAR(48) NOT NULL,
  "model" VARCHAR(120) NOT NULL,
  "mime_type" VARCHAR(64) NOT NULL,
  "width" INTEGER NOT NULL DEFAULT 1024,
  "height" INTEGER NOT NULL DEFAULT 1024,
  "latency_ms" INTEGER NOT NULL DEFAULT 0,
  "image_data_url" TEXT NOT NULL,
  "is_favorite" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "generated_images_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "generated_images_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "generated_images_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "generated_images_organization_id_created_at_idx"
  ON "generated_images"("organization_id", "created_at");

CREATE INDEX IF NOT EXISTS "generated_images_organization_id_is_favorite_created_at_idx"
  ON "generated_images"("organization_id", "is_favorite", "created_at");

CREATE INDEX IF NOT EXISTS "generated_images_organization_id_user_id_created_at_idx"
  ON "generated_images"("organization_id", "user_id", "created_at");
