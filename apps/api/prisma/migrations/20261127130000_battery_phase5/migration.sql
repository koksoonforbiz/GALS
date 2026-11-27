-- Battery Phase 5 (additive): KC evidence from the pre-test (source PRE_TEST),
-- for a later mastery model to use as priors. Derived from battery_responses.

-- CreateEnum
CREATE TYPE "BatteryEvidenceSource" AS ENUM ('PRE_TEST');

-- CreateTable
CREATE TABLE "battery_kc_evidence" (
    "id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "study_id" UUID NOT NULL,
    "kc_id" UUID NOT NULL,
    "kc_code" TEXT NOT NULL,
    "response_id" UUID NOT NULL,
    "item_id" TEXT NOT NULL,
    "item_version" INTEGER NOT NULL,
    "source" "BatteryEvidenceSource" NOT NULL,
    "score" DOUBLE PRECISION NOT NULL,
    "max_score" DOUBLE PRECISION NOT NULL,
    "ihlty" BOOLEAN NOT NULL DEFAULT false,
    "scorer" TEXT NOT NULL,
    "scoring_version" TEXT NOT NULL,
    "observed_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "battery_kc_evidence_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "battery_kc_evidence_student_id_idx" ON "battery_kc_evidence"("student_id");

-- CreateIndex
CREATE INDEX "battery_kc_evidence_study_id_kc_id_idx" ON "battery_kc_evidence"("study_id", "kc_id");

-- CreateIndex
CREATE UNIQUE INDEX "battery_kc_evidence_response_id_kc_id_key" ON "battery_kc_evidence"("response_id", "kc_id");

-- AddForeignKey
ALTER TABLE "battery_kc_evidence" ADD CONSTRAINT "battery_kc_evidence_study_id_fkey" FOREIGN KEY ("study_id") REFERENCES "battery_studies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "battery_kc_evidence" ADD CONSTRAINT "battery_kc_evidence_kc_id_fkey" FOREIGN KEY ("kc_id") REFERENCES "kc_map_kcs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "battery_kc_evidence" ADD CONSTRAINT "battery_kc_evidence_response_id_fkey" FOREIGN KEY ("response_id") REFERENCES "battery_responses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

