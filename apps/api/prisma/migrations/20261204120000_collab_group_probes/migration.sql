-- Collaborative project course, Prompt 10: group pop-ups, meeting log and
-- peer ratings (docs/collab/DESIGN.md section 5). Additive only: new enum
-- values and new collab_ tables; foreign keys only to collab tables.

ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_GROUP_GOAL_SET';
ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_MEETING_LOG_ANSWERED';
ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_PEER_RATING_SUBMITTED';
ALTER TYPE "ActivityAction" ADD VALUE IF NOT EXISTS 'COLLAB_REFLECTION_SUBMITTED';

-- Group goal (and who was asked), milestone reflections.
CREATE TABLE "collab_probe_response" (
    "id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "milestone_id" UUID,
    "session_id" UUID,
    "week_start" DATE,
    "answers" JSONB NOT NULL,
    "affordance_id" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "collab_probe_response_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "collab_probe_response_kind_check" CHECK ("kind" IN ('group_goal_ask', 'group_goal', 'milestone_reflection'))
);
CREATE INDEX "collab_probe_response_group_id_kind_created_at_idx" ON "collab_probe_response"("group_id", "kind", "created_at");
CREATE INDEX "collab_probe_response_user_id_kind_idx" ON "collab_probe_response"("user_id", "kind");
ALTER TABLE "collab_probe_response" ADD CONSTRAINT "collab_probe_response_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "collab_group"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- "Has your group talked outside GALS since your last visit?"
CREATE TABLE "collab_meeting_log" (
    "id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "session_id" UUID,
    "met" BOOLEAN NOT NULL,
    "how" TEXT,
    "minutes" INTEGER,
    "decided" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "collab_meeting_log_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "collab_meeting_log_how_check" CHECK ("how" IS NULL OR "how" IN ('in_person', 'video_call', 'messaging', 'other')),
    CONSTRAINT "collab_meeting_log_minutes_check" CHECK ("minutes" IS NULL OR ("minutes" >= 0 AND "minutes" <= 1440))
);
CREATE INDEX "collab_meeting_log_group_id_created_at_idx" ON "collab_meeting_log"("group_id", "created_at");
CREATE UNIQUE INDEX "collab_meeting_log_user_id_session_id_group_id_key" ON "collab_meeting_log"("user_id", "session_id", "group_id");
ALTER TABLE "collab_meeting_log" ADD CONSTRAINT "collab_meeting_log_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "collab_group"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Peer and self ratings at milestones. Readable by staff only.
CREATE TABLE "collab_peer_rating" (
    "id" UUID NOT NULL,
    "milestone_id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "rater_id" UUID NOT NULL,
    "ratee_id" UUID NOT NULL,
    "contribution" SMALLINT NOT NULL,
    "quality" SMALLINT NOT NULL,
    "communication" SMALLINT NOT NULL,
    "reliability" SMALLINT NOT NULL,
    "comment" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "collab_peer_rating_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "collab_peer_rating_scores_check" CHECK (
        "contribution" BETWEEN 1 AND 5 AND "quality" BETWEEN 1 AND 5
        AND "communication" BETWEEN 1 AND 5 AND "reliability" BETWEEN 1 AND 5)
);
CREATE UNIQUE INDEX "collab_peer_rating_milestone_id_rater_id_ratee_id_key" ON "collab_peer_rating"("milestone_id", "rater_id", "ratee_id");
CREATE INDEX "collab_peer_rating_group_id_milestone_id_idx" ON "collab_peer_rating"("group_id", "milestone_id");
ALTER TABLE "collab_peer_rating" ADD CONSTRAINT "collab_peer_rating_milestone_id_fkey" FOREIGN KEY ("milestone_id") REFERENCES "collab_milestone"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "collab_peer_rating" ADD CONSTRAINT "collab_peer_rating_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "collab_group"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
