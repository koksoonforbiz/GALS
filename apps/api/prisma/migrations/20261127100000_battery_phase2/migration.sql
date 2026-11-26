-- CreateEnum
CREATE TYPE "BatteryAttemptStatus" AS ENUM ('IN_PROGRESS', 'SUBMITTED', 'SCORED');

-- CreateEnum
CREATE TYPE "BatteryDeclaration" AS ENUM ('NO', 'NOTES', 'AI', 'BOTH');

-- AlterEnum
ALTER TYPE "CourseGateKind" ADD VALUE IF NOT EXISTS 'BATTERY';

-- CreateTable
CREATE TABLE "battery_attempts" (
    "id" UUID NOT NULL,
    "assignment_id" UUID NOT NULL,
    "assessment_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "student_session_id" UUID,
    "status" "BatteryAttemptStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "form" "BatteryForm" NOT NULL,
    "order_mode" TEXT NOT NULL,
    "order_seed" TEXT NOT NULL,
    "item_count" INTEGER NOT NULL,
    "max_score" DOUBLE PRECISION NOT NULL,
    "scoring_version" TEXT NOT NULL,
    "started_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submitted_at" TIMESTAMPTZ,
    "active_ms" INTEGER,
    "declaration" "BatteryDeclaration",
    "flags" JSONB,
    "auto_score" DOUBLE PRECISION,

    CONSTRAINT "battery_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "battery_deliveries" (
    "id" UUID NOT NULL,
    "attempt_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "item_pk" UUID NOT NULL,
    "item_id" TEXT NOT NULL,
    "item_version" INTEGER NOT NULL,
    "form" "BatteryForm" NOT NULL,
    "isomorph_set" INTEGER NOT NULL,
    "kc_codes" TEXT[],
    "format" "BatteryItemFormat" NOT NULL,
    "max_score" DOUBLE PRECISION NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "battery_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "battery_responses" (
    "id" UUID NOT NULL,
    "delivery_id" UUID NOT NULL,
    "response" JSONB,
    "ihlty" BOOLEAN NOT NULL DEFAULT false,
    "confidence" INTEGER,
    "first_shown_at" TIMESTAMPTZ,
    "first_interaction_at" TIMESTAMPTZ,
    "answered_at" TIMESTAMPTZ,
    "active_ms" INTEGER NOT NULL DEFAULT 0,
    "auto_score" DOUBLE PRECISION,
    "max_score" DOUBLE PRECISION NOT NULL,
    "scorer" TEXT,
    "scoring_version" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "battery_responses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "battery_attempts_student_id_idx" ON "battery_attempts"("student_id");

-- CreateIndex
CREATE INDEX "battery_attempts_assessment_id_idx" ON "battery_attempts"("assessment_id");

-- CreateIndex
CREATE UNIQUE INDEX "battery_attempts_assignment_id_assessment_id_key" ON "battery_attempts"("assignment_id", "assessment_id");

-- CreateIndex
CREATE INDEX "battery_deliveries_item_pk_idx" ON "battery_deliveries"("item_pk");

-- CreateIndex
CREATE UNIQUE INDEX "battery_deliveries_attempt_id_position_key" ON "battery_deliveries"("attempt_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "battery_deliveries_attempt_id_item_pk_key" ON "battery_deliveries"("attempt_id", "item_pk");

-- CreateIndex
CREATE UNIQUE INDEX "battery_responses_delivery_id_key" ON "battery_responses"("delivery_id");

-- AddForeignKey
ALTER TABLE "battery_attempts" ADD CONSTRAINT "battery_attempts_assignment_id_fkey" FOREIGN KEY ("assignment_id") REFERENCES "battery_assignments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "battery_attempts" ADD CONSTRAINT "battery_attempts_assessment_id_fkey" FOREIGN KEY ("assessment_id") REFERENCES "battery_assessments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "battery_deliveries" ADD CONSTRAINT "battery_deliveries_attempt_id_fkey" FOREIGN KEY ("attempt_id") REFERENCES "battery_attempts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "battery_deliveries" ADD CONSTRAINT "battery_deliveries_item_pk_fkey" FOREIGN KEY ("item_pk") REFERENCES "battery_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "battery_responses" ADD CONSTRAINT "battery_responses_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "battery_deliveries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- What was delivered is never changed or removed (IMPLEMENTATION_PLAN.md §3.5).
CREATE OR REPLACE FUNCTION battery_deliveries_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'battery_deliveries is append-only (% refused)', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER battery_deliveries_no_update_delete
  BEFORE UPDATE OR DELETE ON "battery_deliveries"
  FOR EACH ROW EXECUTE FUNCTION battery_deliveries_append_only();
