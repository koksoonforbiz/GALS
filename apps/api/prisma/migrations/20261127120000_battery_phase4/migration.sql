-- CreateEnum
CREATE TYPE "BatteryRaterRole" AS ENUM ('RATER', 'ADJUDICATOR');

-- AlterTable
ALTER TABLE "battery_attempts" ADD COLUMN     "final_score" DOUBLE PRECISION,
ADD COLUMN     "scored_at" TIMESTAMPTZ;

-- AlterTable
ALTER TABLE "battery_responses" ADD COLUMN     "final_score" DOUBLE PRECISION,
ADD COLUMN     "final_scorer" TEXT,
ADD COLUMN     "scored_at" TIMESTAMPTZ;

-- CreateTable
CREATE TABLE "battery_fix_scores" (
    "id" UUID NOT NULL,
    "response_id" UUID NOT NULL,
    "rater_id" UUID NOT NULL,
    "role" "BatteryRaterRole" NOT NULL DEFAULT 'RATER',
    "score" INTEGER NOT NULL,
    "rubric_version" TEXT NOT NULL,
    "shown_at" TIMESTAMPTZ NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "battery_fix_scores_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "battery_fix_scores_response_id_idx" ON "battery_fix_scores"("response_id");

-- CreateIndex
CREATE INDEX "battery_fix_scores_rater_id_idx" ON "battery_fix_scores"("rater_id");

-- AddForeignKey
ALTER TABLE "battery_fix_scores" ADD CONSTRAINT "battery_fix_scores_response_id_fkey" FOREIGN KEY ("response_id") REFERENCES "battery_responses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Rater scores are history: never changed or removed (a correction is a new row).
CREATE OR REPLACE FUNCTION battery_fix_scores_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'battery_fix_scores is append-only (% refused)', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER battery_fix_scores_no_update_delete
  BEFORE UPDATE OR DELETE ON "battery_fix_scores"
  FOR EACH ROW EXECUTE FUNCTION battery_fix_scores_append_only();

ALTER TABLE "battery_fix_scores" ADD CONSTRAINT "battery_fix_scores_score_range" CHECK ("score" BETWEEN 0 AND 3);
