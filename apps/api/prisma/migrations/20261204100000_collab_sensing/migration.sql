-- Collaborative project course, Prompt 9: sessions joined to collab groups;
-- two activity actions. Additive only.

ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_WORKSPACE_OPENED';
ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_DOC_VIEWPORT';

-- CreateTable
CREATE TABLE "collab_session_link" (
    "id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "opened_count" INTEGER NOT NULL DEFAULT 1,
    "first_seen_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "collab_session_link_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "collab_session_link_session_id_group_id_key" ON "collab_session_link"("session_id", "group_id");

-- CreateIndex
CREATE INDEX "collab_session_link_group_id_first_seen_at_idx" ON "collab_session_link"("group_id", "first_seen_at");

-- CreateIndex
CREATE INDEX "collab_session_link_user_id_first_seen_at_idx" ON "collab_session_link"("user_id", "first_seen_at");
