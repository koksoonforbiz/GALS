-- CreateEnum
CREATE TYPE "KcMapLevel" AS ENUM ('TARGET', 'PREREQUISITE');

-- CreateEnum
CREATE TYPE "KcMapPriority" AS ENUM ('CORE', 'STANDARD', 'SUPPORTING');

-- CreateEnum
CREATE TYPE "KcModelDependence" AS ENUM ('NO', 'LOW', 'HIGH');

-- CreateEnum
CREATE TYPE "KcEdgeStrength" AS ENUM ('NECESSARY', 'HELPFUL');

-- CreateEnum
CREATE TYPE "BatteryForm" AS ENUM ('A', 'B', 'C', 'T1', 'T2');

-- CreateEnum
CREATE TYPE "BatteryItemFormat" AS ENUM ('SELECT', 'VERIFY', 'SEQUENCE', 'FIX', 'SCENARIO');

-- CreateEnum
CREATE TYPE "BatterySoloLevel" AS ENUM ('UNISTRUCTURAL', 'MULTISTRUCTURAL', 'RELATIONAL', 'EXTENDED_ABSTRACT');

-- CreateEnum
CREATE TYPE "BatteryItemStatus" AS ENUM ('DRAFT', 'SME_REVIEWED', 'PILOTED', 'RETIRED');

-- CreateEnum
CREATE TYPE "BatteryRole" AS ENUM ('PRE', 'POST_IMMEDIATE', 'R_DELAYED', 'T_NEAR', 'MODULE_CHECK', 'PRACTICE');

-- CreateEnum
CREATE TYPE "BatteryAssignmentSource" AS ENUM ('NEW', 'LEGACY_PRE');

-- CreateTable
CREATE TABLE "kc_map_versions" (
    "id" UUID NOT NULL,
    "study_key" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "source_file" TEXT NOT NULL,
    "source_sha256" TEXT NOT NULL,
    "kc_count" INTEGER NOT NULL,
    "edge_count" INTEGER NOT NULL,
    "report" JSONB NOT NULL,
    "imported_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "kc_map_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "kc_map_kcs" (
    "id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "kc_code" TEXT NOT NULL,
    "level" "KcMapLevel" NOT NULL,
    "session" INTEGER NOT NULL,
    "priority" "KcMapPriority" NOT NULL,
    "statement" TEXT NOT NULL,
    "kc_type" TEXT NOT NULL,
    "target_solo" "BatterySoloLevel" NOT NULL,
    "model_dependent" "KcModelDependence" NOT NULL,
    "assess_note" TEXT,
    "stem_terms" TEXT,
    "misconceptions" JSONB NOT NULL,
    "exclusions" TEXT,
    "assessed_in" TEXT,
    "sme_decision" TEXT,
    "sme_notes" TEXT,

    CONSTRAINT "kc_map_kcs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "kc_map_edges" (
    "id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "kc_id" UUID NOT NULL,
    "prerequisite_kc_id" UUID NOT NULL,
    "strength" "KcEdgeStrength" NOT NULL,
    "sme1_rating" TEXT,
    "sme2_rating" TEXT,
    "notes" TEXT,

    CONSTRAINT "kc_map_edges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "battery_items" (
    "id" UUID NOT NULL,
    "item_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "kc_map_version_id" UUID NOT NULL,
    "form" "BatteryForm" NOT NULL,
    "isomorph_set" INTEGER NOT NULL,
    "kc_role" "KcMapLevel" NOT NULL,
    "solo_level" "BatterySoloLevel" NOT NULL,
    "format" "BatteryItemFormat" NOT NULL,
    "family" TEXT,
    "stem" TEXT NOT NULL,
    "options" JSONB NOT NULL,
    "answer_key" JSONB,
    "distractor_rationale" JSONB,
    "scenario_domain" TEXT,
    "t_near" BOOLEAN NOT NULL DEFAULT false,
    "model_dependent" "KcModelDependence" NOT NULL DEFAULT 'NO',
    "est_difficulty" DOUBLE PRECISION,
    "est_seconds" INTEGER,
    "rubric" JSONB,
    "status" "BatteryItemStatus" NOT NULL DEFAULT 'DRAFT',
    "content_sha256" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "battery_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "battery_item_kcs" (
    "item_id" UUID NOT NULL,
    "kc_id" UUID NOT NULL,

    CONSTRAINT "battery_item_kcs_pkey" PRIMARY KEY ("item_id","kc_id")
);

-- CreateTable
CREATE TABLE "battery_studies" (
    "id" UUID NOT NULL,
    "study_key" TEXT NOT NULL,
    "study_version" TEXT NOT NULL,
    "course_id" UUID NOT NULL,
    "kc_map_version_id" UUID NOT NULL,
    "config" JSONB NOT NULL,
    "config_sha256" TEXT NOT NULL,
    "allocation_version" TEXT NOT NULL,
    "seed" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "battery_studies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "battery_assessments" (
    "id" UUID NOT NULL,
    "study_id" UUID NOT NULL,
    "role" "BatteryRole" NOT NULL,
    "form_rule" TEXT NOT NULL,
    "attempt_policy" TEXT NOT NULL DEFAULT 'FIRST_ONLY',
    "scoring_version" TEXT NOT NULL,
    "ai_lock" BOOLEAN NOT NULL DEFAULT true,
    "max_score" DOUBLE PRECISION,
    "window" JSONB,
    "due_from" TIMESTAMPTZ,
    "due_to" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "battery_assessments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "battery_allocation_blocks" (
    "id" UUID NOT NULL,
    "study_id" UUID NOT NULL,
    "stratum" TEXT NOT NULL,
    "block_no" INTEGER NOT NULL,
    "size" INTEGER NOT NULL,
    "sequence" JSONB NOT NULL,
    "claimed" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "battery_allocation_blocks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "battery_assignments" (
    "id" UUID NOT NULL,
    "study_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "study_version" TEXT NOT NULL,
    "form_order" TEXT NOT NULL,
    "pre_half" TEXT[],
    "pre_prereqs" TEXT[],
    "age_years" INTEGER NOT NULL,
    "age_source" TEXT NOT NULL,
    "age_band" TEXT NOT NULL,
    "stratum" TEXT NOT NULL,
    "block_id" UUID NOT NULL,
    "block_position" INTEGER NOT NULL,
    "seed" TEXT NOT NULL,
    "allocation_version" TEXT NOT NULL,
    "source" "BatteryAssignmentSource" NOT NULL DEFAULT 'NEW',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "battery_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "kc_map_versions_study_key_version_key" ON "kc_map_versions"("study_key", "version");

-- CreateIndex
CREATE UNIQUE INDEX "kc_map_kcs_version_id_kc_code_key" ON "kc_map_kcs"("version_id", "kc_code");

-- CreateIndex
CREATE UNIQUE INDEX "kc_map_edges_version_id_kc_id_prerequisite_kc_id_key" ON "kc_map_edges"("version_id", "kc_id", "prerequisite_kc_id");

-- CreateIndex
CREATE INDEX "battery_items_kc_map_version_id_form_isomorph_set_idx" ON "battery_items"("kc_map_version_id", "form", "isomorph_set");

-- CreateIndex
CREATE UNIQUE INDEX "battery_items_item_id_version_key" ON "battery_items"("item_id", "version");

-- CreateIndex
CREATE INDEX "battery_item_kcs_kc_id_idx" ON "battery_item_kcs"("kc_id");

-- CreateIndex
CREATE INDEX "battery_studies_course_id_idx" ON "battery_studies"("course_id");

-- CreateIndex
CREATE UNIQUE INDEX "battery_studies_study_key_study_version_key" ON "battery_studies"("study_key", "study_version");

-- CreateIndex
CREATE UNIQUE INDEX "battery_assessments_study_id_role_key" ON "battery_assessments"("study_id", "role");

-- CreateIndex
CREATE UNIQUE INDEX "battery_allocation_blocks_study_id_stratum_block_no_key" ON "battery_allocation_blocks"("study_id", "stratum", "block_no");

-- CreateIndex
CREATE INDEX "battery_assignments_student_id_idx" ON "battery_assignments"("student_id");

-- CreateIndex
CREATE UNIQUE INDEX "battery_assignments_study_id_student_id_key" ON "battery_assignments"("study_id", "student_id");

-- CreateIndex
CREATE UNIQUE INDEX "battery_assignments_block_id_block_position_key" ON "battery_assignments"("block_id", "block_position");

-- AddForeignKey
ALTER TABLE "kc_map_kcs" ADD CONSTRAINT "kc_map_kcs_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "kc_map_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kc_map_edges" ADD CONSTRAINT "kc_map_edges_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "kc_map_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kc_map_edges" ADD CONSTRAINT "kc_map_edges_kc_id_fkey" FOREIGN KEY ("kc_id") REFERENCES "kc_map_kcs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kc_map_edges" ADD CONSTRAINT "kc_map_edges_prerequisite_kc_id_fkey" FOREIGN KEY ("prerequisite_kc_id") REFERENCES "kc_map_kcs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "battery_items" ADD CONSTRAINT "battery_items_kc_map_version_id_fkey" FOREIGN KEY ("kc_map_version_id") REFERENCES "kc_map_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "battery_item_kcs" ADD CONSTRAINT "battery_item_kcs_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "battery_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "battery_item_kcs" ADD CONSTRAINT "battery_item_kcs_kc_id_fkey" FOREIGN KEY ("kc_id") REFERENCES "kc_map_kcs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "battery_studies" ADD CONSTRAINT "battery_studies_kc_map_version_id_fkey" FOREIGN KEY ("kc_map_version_id") REFERENCES "kc_map_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "battery_assessments" ADD CONSTRAINT "battery_assessments_study_id_fkey" FOREIGN KEY ("study_id") REFERENCES "battery_studies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "battery_allocation_blocks" ADD CONSTRAINT "battery_allocation_blocks_study_id_fkey" FOREIGN KEY ("study_id") REFERENCES "battery_studies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "battery_assignments" ADD CONSTRAINT "battery_assignments_study_id_fkey" FOREIGN KEY ("study_id") REFERENCES "battery_studies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "battery_assignments" ADD CONSTRAINT "battery_assignments_block_id_fkey" FOREIGN KEY ("block_id") REFERENCES "battery_allocation_blocks"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Assignments are append-only (IMPLEMENTATION_PLAN.md §3.4): written once per
-- learner and study, never updated or deleted.
CREATE OR REPLACE FUNCTION battery_assignments_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'battery_assignments is append-only (% refused)', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER battery_assignments_no_update_delete
  BEFORE UPDATE OR DELETE ON "battery_assignments"
  FOR EACH ROW EXECUTE FUNCTION battery_assignments_append_only();
