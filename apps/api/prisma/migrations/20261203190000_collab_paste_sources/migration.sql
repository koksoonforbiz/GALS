-- Collaborative project course, Prompt 8: paste provenance, group sources,
-- browser-extension copy events (stub); two activity actions. Additive only.

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_PASTE_WITH_SOURCE';
ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_SOURCE_ADDED';

-- CreateTable
CREATE TABLE "collab_paste_provenance" (
    "id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "session_id" UUID,
    "position_rel" BYTEA,
    "end_rel" BYTEA,
    "length" INTEGER NOT NULL,
    "text_hash" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "source_url" TEXT,
    "source_title" TEXT,
    "source_domain" TEXT,
    "confidence" REAL NOT NULL,
    "internal_ref" TEXT,
    "ai_link_id" UUID,
    "source_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "collab_paste_provenance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collab_source" (
    "id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "url" TEXT,
    "domain" TEXT,
    "title" TEXT,
    "added_by" UUID NOT NULL,
    "added_via" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "collab_source_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collab_copy_event" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "url" TEXT NOT NULL,
    "title" TEXT,
    "domain" TEXT,
    "text_hash" TEXT NOT NULL,
    "length" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "collab_copy_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "collab_paste_provenance_document_id_idx" ON "collab_paste_provenance"("document_id");

-- CreateIndex
CREATE INDEX "collab_paste_provenance_user_id_created_at_idx" ON "collab_paste_provenance"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "collab_source_group_id_domain_idx" ON "collab_source"("group_id", "domain");

-- CreateIndex
CREATE UNIQUE INDEX "collab_source_group_id_url_key" ON "collab_source"("group_id", "url");

-- CreateIndex
CREATE INDEX "collab_copy_event_user_id_created_at_idx" ON "collab_copy_event"("user_id", "created_at");

-- AddForeignKey
ALTER TABLE "collab_paste_provenance" ADD CONSTRAINT "collab_paste_provenance_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "collab_document"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collab_paste_provenance" ADD CONSTRAINT "collab_paste_provenance_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "collab_source"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collab_source" ADD CONSTRAINT "collab_source_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "collab_group"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

