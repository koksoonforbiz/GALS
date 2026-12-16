-- Per-student AI allowance in Singapore dollars, with staff alerts (16 December 2026).
-- Additive only: two new tables, no foreign keys into existing tables, plus
-- two new price rows (existing rows are kept; the newest effective_from wins).

CREATE TABLE "llm_student_limit" (
    "user_id" UUID NOT NULL,
    "limit_sgd" DECIMAL(10,2) NOT NULL,
    "updated_by" UUID,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "llm_student_limit_pkey" PRIMARY KEY ("user_id"),
    CONSTRAINT "llm_student_limit_positive_check" CHECK ("limit_sgd" > 0)
);

CREATE TABLE "llm_student_alert" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "threshold_pct" INTEGER NOT NULL,
    "limit_sgd" DECIMAL(10,2) NOT NULL,
    "spent_sgd" DECIMAL(10,4) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ,
    "resolved_by" UUID,
    "resolution" TEXT,
    CONSTRAINT "llm_student_alert_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "llm_student_alert_user_id_threshold_pct_limit_sgd_key" ON "llm_student_alert"("user_id", "threshold_pct", "limit_sgd");
CREATE INDEX "llm_student_alert_resolved_at_idx" ON "llm_student_alert"("resolved_at");

-- GPT-5.6 Terra had no price, so its calls were recorded at $0 and no dollar
-- limit could trigger. Global profile, standard tier, USD per 1,000 tokens:
-- Terra $2 / $12 per million (since 30 July 2026). Sol $5 / $30 per million is
-- its full price; AWS also ran a lower promotional price ($4 / $20) until at
-- least 21 November 2026, so this errs on the high side.
INSERT INTO "llm_model_pricing" ("id", "provider", "model", "input_price_per_1k", "output_price_per_1k", "is_active", "effective_from", "created_at", "updated_at")
VALUES
  (gen_random_uuid(), 'bedrock', 'global.openai.gpt-5.6-terra', 0.002, 0.012, true, NOW(), NOW(), NOW()),
  (gen_random_uuid(), 'bedrock', 'global.openai.gpt-5.6-sol', 0.005, 0.03, true, NOW(), NOW(), NOW())
ON CONFLICT DO NOTHING;
