-- Security hardening before the penetration test (15 December 2026).
-- Additive only: one new enum value and three new tables, no foreign keys
-- into existing tables, no changes to existing columns.

ALTER TYPE "SecurityEventType" ADD VALUE IF NOT EXISTS 'REVOKED_TOKEN_REUSE';

-- One row per sign-in; the token carries the id. Ending the row ends the token.
CREATE TABLE "auth_session" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "ended_at" TIMESTAMPTZ,
    "ended_reason" TEXT,
    "ip_address" TEXT,
    "user_agent" TEXT,
    CONSTRAINT "auth_session_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "auth_session_user_id_ended_at_idx" ON "auth_session"("user_id", "ended_at");
CREATE INDEX "auth_session_expires_at_idx" ON "auth_session"("expires_at");

-- A teacher's own daily AI spending limit.
CREATE TABLE "llm_spend_cap" (
    "user_id" UUID NOT NULL,
    "daily_cap_usd" DECIMAL(10,2) NOT NULL,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "llm_spend_cap_pkey" PRIMARY KEY ("user_id"),
    CONSTRAINT "llm_spend_cap_positive_check" CHECK ("daily_cap_usd" > 0)
);

-- Backups recorded by deploy/ops/backup.sh.
CREATE TABLE "ops_backup_run" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "finished_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "db_bytes" BIGINT,
    "minio_bytes" BIGINT,
    "offsite" BOOLEAN NOT NULL DEFAULT false,
    "host" TEXT,
    CONSTRAINT "ops_backup_run_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ops_backup_run_finished_at_idx" ON "ops_backup_run"("finished_at");
