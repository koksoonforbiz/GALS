-- Collaborative project course (docs/collab/DESIGN.md): first collab table.
-- Additive only; course_id has no foreign key to courses (DESIGN.md D1).

-- CreateTable
CREATE TABLE "collab_course_config" (
    "id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "consent_text_version" TEXT,
    "attachment_max_mb" INTEGER NOT NULL DEFAULT 20,
    "ai_daily_cap" INTEGER,
    "webcam_kbps" INTEGER,
    "snapshot_mode" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "collab_course_config_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "collab_course_config_course_id_key" ON "collab_course_config"("course_id");

