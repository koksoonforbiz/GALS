-- Collaborative project course, Prompt 3: projects, resources, groups,
-- membership history, milestones, demo accounts. Additive only; user and
-- course references are plain uuid columns (DESIGN.md D1).

-- CreateTable
CREATE TABLE "collab_project" (
    "id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "topic" TEXT,
    "brief_html" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    "archived_at" TIMESTAMPTZ,

    CONSTRAINT "collab_project_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collab_resource" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "object_key" TEXT,
    "mime" TEXT,
    "size_bytes" INTEGER,
    "url" TEXT,
    "scan_status" TEXT NOT NULL DEFAULT 'clean',
    "uploaded_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "archived_at" TIMESTAMPTZ,

    CONSTRAINT "collab_resource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collab_group" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "archived_at" TIMESTAMPTZ,

    CONSTRAINT "collab_group_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collab_group_member" (
    "id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'member',
    "joined_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "left_at" TIMESTAMPTZ,
    "added_by" UUID,
    "removed_by" UUID,

    CONSTRAINT "collab_group_member_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collab_milestone" (
    "id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "due_at" TIMESTAMPTZ,
    "position" INTEGER NOT NULL DEFAULT 0,
    "peer_rating" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "archived_at" TIMESTAMPTZ,

    CONSTRAINT "collab_milestone_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collab_demo_account" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "label" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "collab_demo_account_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "collab_project_course_id_idx" ON "collab_project"("course_id");

-- CreateIndex
CREATE INDEX "collab_resource_project_id_idx" ON "collab_resource"("project_id");

-- CreateIndex
CREATE INDEX "collab_group_project_id_idx" ON "collab_group"("project_id");

-- CreateIndex
CREATE INDEX "collab_group_member_group_id_idx" ON "collab_group_member"("group_id");

-- CreateIndex
CREATE INDEX "collab_group_member_user_id_idx" ON "collab_group_member"("user_id");

-- CreateIndex
CREATE INDEX "collab_milestone_project_id_idx" ON "collab_milestone"("project_id");

-- CreateIndex
CREATE UNIQUE INDEX "collab_demo_account_user_id_key" ON "collab_demo_account"("user_id");

-- AddForeignKey
ALTER TABLE "collab_resource" ADD CONSTRAINT "collab_resource_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "collab_project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collab_group" ADD CONSTRAINT "collab_group_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "collab_project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collab_group_member" ADD CONSTRAINT "collab_group_member_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "collab_group"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collab_milestone" ADD CONSTRAINT "collab_milestone_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "collab_project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

