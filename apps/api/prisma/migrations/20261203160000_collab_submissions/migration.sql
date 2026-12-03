-- Collaborative project course, Prompt 5: milestone submissions (immutable)
-- and three activity actions. Additive only.

ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_RESOURCE_OPENED';
ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_RESOURCE_DOWNLOADED';
ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_SUBMISSION_CREATED';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.



-- CreateTable
CREATE TABLE "collab_submission" (
    "id" UUID NOT NULL,
    "milestone_id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "snapshot_id" UUID NOT NULL,
    "submitted_by" UUID NOT NULL,
    "submitted_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "html" TEXT NOT NULL,
    "json" JSONB NOT NULL,

    CONSTRAINT "collab_submission_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "collab_submission_group_id_milestone_id_idx" ON "collab_submission"("group_id", "milestone_id");

-- AddForeignKey
ALTER TABLE "collab_submission" ADD CONSTRAINT "collab_submission_milestone_id_fkey" FOREIGN KEY ("milestone_id") REFERENCES "collab_milestone"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collab_submission" ADD CONSTRAINT "collab_submission_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "collab_group"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collab_submission" ADD CONSTRAINT "collab_submission_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "collab_document"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collab_submission" ADD CONSTRAINT "collab_submission_snapshot_id_fkey" FOREIGN KEY ("snapshot_id") REFERENCES "collab_doc_snapshot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- A submission is the group's record of what they handed in: never rewritten.
CREATE OR REPLACE FUNCTION collab_submission_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'collab_submission is append-only (% refused)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER collab_submission_no_update_delete
  BEFORE UPDATE OR DELETE ON "collab_submission"
  FOR EACH ROW EXECUTE FUNCTION collab_submission_append_only();
