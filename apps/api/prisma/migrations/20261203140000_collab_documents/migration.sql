-- Collaborative project course, Prompt 4: shared documents, the append-only
-- Yjs update log, snapshots and the Yjs client map. Additive only.

-- CreateTable
CREATE TABLE "collab_document" (
    "id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'other',
    "created_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "archived_at" TIMESTAMPTZ,
    "last_update_at" TIMESTAMPTZ,

    CONSTRAINT "collab_document_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collab_doc_update" (
    "id" BIGSERIAL NOT NULL,
    "document_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "session_id" UUID,
    "yjs_client_id" BIGINT NOT NULL,
    "update" BYTEA NOT NULL,
    "byte_len" INTEGER NOT NULL,
    "server_ts" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "collab_doc_update_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collab_doc_snapshot" (
    "id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "state" BYTEA NOT NULL,
    "up_to_update_id" BIGINT NOT NULL,
    "reason" TEXT NOT NULL DEFAULT 'auto',
    "created_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "collab_doc_snapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collab_doc_client" (
    "id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "yjs_client_id" BIGINT NOT NULL,
    "user_id" UUID NOT NULL,
    "first_seen_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "collab_doc_client_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "collab_document_group_id_idx" ON "collab_document"("group_id");

-- CreateIndex
CREATE INDEX "collab_doc_update_document_id_id_idx" ON "collab_doc_update"("document_id", "id");

-- CreateIndex
CREATE INDEX "collab_doc_update_user_id_server_ts_idx" ON "collab_doc_update"("user_id", "server_ts");

-- CreateIndex
CREATE INDEX "collab_doc_snapshot_document_id_up_to_update_id_idx" ON "collab_doc_snapshot"("document_id", "up_to_update_id");

-- CreateIndex
CREATE UNIQUE INDEX "collab_doc_client_document_id_yjs_client_id_key" ON "collab_doc_client"("document_id", "yjs_client_id");

-- AddForeignKey
ALTER TABLE "collab_document" ADD CONSTRAINT "collab_document_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "collab_group"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collab_doc_update" ADD CONSTRAINT "collab_doc_update_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "collab_document"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collab_doc_snapshot" ADD CONSTRAINT "collab_doc_snapshot_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "collab_document"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collab_doc_client" ADD CONSTRAINT "collab_doc_client_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "collab_document"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- The update log is the research record of who wrote what: never rewritten.
CREATE OR REPLACE FUNCTION collab_doc_update_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'collab_doc_update is append-only (% refused)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER collab_doc_update_no_update_delete
  BEFORE UPDATE OR DELETE ON "collab_doc_update"
  FOR EACH ROW EXECUTE FUNCTION collab_doc_update_append_only();
