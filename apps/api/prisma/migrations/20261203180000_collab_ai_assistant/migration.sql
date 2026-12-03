-- Collaborative project course, Prompt 7: private AI assistant and AI
-- provenance links; five activity actions. Additive only.

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_AI_MESSAGE_SENT';
ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_AI_REPLY_RECEIVED';
ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_AI_INSERTED';
ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_AI_SHARED';
ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_AI_PASTE_MATCHED';

-- CreateTable
CREATE TABLE "collab_ai_conversation" (
    "id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "collab_ai_conversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collab_ai_message" (
    "id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "citations" JSONB,
    "llm_turn_id" UUID,
    "document_id" UUID,
    "resource_ids" UUID[],
    "model" TEXT,
    "prompt_tokens" INTEGER,
    "completion_tokens" INTEGER,
    "latency_ms" INTEGER,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "collab_ai_message_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collab_ai_link" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "ai_message_id" UUID NOT NULL,
    "llm_turn_id" UUID NOT NULL,
    "target" TEXT NOT NULL,
    "document_id" UUID,
    "position_rel" BYTEA,
    "chat_message_id" UUID,
    "method" TEXT NOT NULL,
    "similarity" REAL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "collab_ai_link_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "collab_ai_conversation_course_id_idx" ON "collab_ai_conversation"("course_id");

-- CreateIndex
CREATE UNIQUE INDEX "collab_ai_conversation_user_id_group_id_key" ON "collab_ai_conversation"("user_id", "group_id");

-- CreateIndex
CREATE UNIQUE INDEX "collab_ai_message_llm_turn_id_key" ON "collab_ai_message"("llm_turn_id");

-- CreateIndex
CREATE INDEX "collab_ai_message_conversation_id_created_at_idx" ON "collab_ai_message"("conversation_id", "created_at");

-- CreateIndex
CREATE INDEX "collab_ai_link_user_id_idx" ON "collab_ai_link"("user_id");

-- CreateIndex
CREATE INDEX "collab_ai_link_llm_turn_id_idx" ON "collab_ai_link"("llm_turn_id");

-- CreateIndex
CREATE INDEX "collab_ai_link_ai_message_id_idx" ON "collab_ai_link"("ai_message_id");

-- AddForeignKey
ALTER TABLE "collab_ai_conversation" ADD CONSTRAINT "collab_ai_conversation_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "collab_group"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collab_ai_message" ADD CONSTRAINT "collab_ai_message_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "collab_ai_conversation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collab_ai_link" ADD CONSTRAINT "collab_ai_link_ai_message_id_fkey" FOREIGN KEY ("ai_message_id") REFERENCES "collab_ai_message"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

