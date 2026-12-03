-- Collaborative project course, Prompt 6: group chat, attachments and document
-- comments; ten activity actions and one security event type. Additive only.

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_CHAT_MESSAGE_SENT';
ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_CHAT_EDITED';
ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_CHAT_DELETED';
ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_ATTACHMENT_UPLOADED';
ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_ATTACHMENT_DOWNLOADED';
ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_ATTACHMENT_PINNED';
ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_ATTACHMENT_INSERTED';
ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_COMMENT_CREATED';
ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_COMMENT_REPLIED';
ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_COMMENT_RESOLVED';

-- AlterEnum
ALTER TYPE "SecurityEventType" ADD VALUE IF NOT EXISTS 'COLLAB_CONTENT_REMOVED';

-- CreateTable
CREATE TABLE "collab_chat_message" (
    "id" UUID NOT NULL,
    "seq" BIGSERIAL NOT NULL,
    "group_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "client_id" UUID NOT NULL,
    "body" TEXT NOT NULL,
    "body_format" TEXT NOT NULL DEFAULT 'md',
    "reply_to_id" UUID,
    "mentions" UUID[],
    "attachment_ids" UUID[],
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "edited_at" TIMESTAMPTZ,
    "deleted_at" TIMESTAMPTZ,
    "original_body" TEXT,
    "removed_by_staff_at" TIMESTAMPTZ,
    "removed_by" UUID,
    "removal_reason" TEXT,

    CONSTRAINT "collab_chat_message_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collab_chat_reaction" (
    "id" UUID NOT NULL,
    "message_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "emoji" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "collab_chat_reaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collab_chat_read" (
    "id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "last_read_seq" BIGINT NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "collab_chat_read_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collab_attachment" (
    "id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "uploaded_by" UUID NOT NULL,
    "object_key" TEXT,
    "original_name" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "scan_status" TEXT NOT NULL,
    "metadata_stripped" BOOLEAN NOT NULL DEFAULT false,
    "width" INTEGER,
    "height" INTEGER,
    "pinned_at" TIMESTAMPTZ,
    "pinned_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_at" TIMESTAMPTZ,
    "removed_by" UUID,
    "removal_reason" TEXT,

    CONSTRAINT "collab_attachment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collab_comment_thread" (
    "id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "anchor_start" BYTEA NOT NULL,
    "anchor_end" BYTEA NOT NULL,
    "quote" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ,
    "resolved_by" UUID,

    CONSTRAINT "collab_comment_thread_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collab_comment" (
    "id" UUID NOT NULL,
    "thread_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "body" TEXT NOT NULL,
    "starter" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "edited_at" TIMESTAMPTZ,
    "deleted_at" TIMESTAMPTZ,

    CONSTRAINT "collab_comment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "collab_chat_message_seq_key" ON "collab_chat_message"("seq");

-- CreateIndex
CREATE INDEX "collab_chat_message_group_id_seq_idx" ON "collab_chat_message"("group_id", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "collab_chat_message_group_id_client_id_key" ON "collab_chat_message"("group_id", "client_id");

-- CreateIndex
CREATE UNIQUE INDEX "collab_chat_reaction_message_id_user_id_emoji_key" ON "collab_chat_reaction"("message_id", "user_id", "emoji");

-- CreateIndex
CREATE UNIQUE INDEX "collab_chat_read_group_id_user_id_key" ON "collab_chat_read"("group_id", "user_id");

-- CreateIndex
CREATE INDEX "collab_attachment_group_id_created_at_idx" ON "collab_attachment"("group_id", "created_at");

-- CreateIndex
CREATE INDEX "collab_comment_thread_document_id_idx" ON "collab_comment_thread"("document_id");

-- CreateIndex
CREATE INDEX "collab_comment_thread_id_created_at_idx" ON "collab_comment"("thread_id", "created_at");

-- AddForeignKey
ALTER TABLE "collab_chat_message" ADD CONSTRAINT "collab_chat_message_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "collab_group"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collab_chat_message" ADD CONSTRAINT "collab_chat_message_reply_to_id_fkey" FOREIGN KEY ("reply_to_id") REFERENCES "collab_chat_message"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collab_chat_reaction" ADD CONSTRAINT "collab_chat_reaction_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "collab_chat_message"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collab_chat_read" ADD CONSTRAINT "collab_chat_read_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "collab_group"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collab_attachment" ADD CONSTRAINT "collab_attachment_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "collab_group"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collab_comment_thread" ADD CONSTRAINT "collab_comment_thread_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "collab_document"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collab_comment" ADD CONSTRAINT "collab_comment_thread_id_fkey" FOREIGN KEY ("thread_id") REFERENCES "collab_comment_thread"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

