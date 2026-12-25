-- Seen markers, saved views, resolved comment threads, notifications that are not about a comment, and recent / pinned documents.
-- Additive: no row is changed or removed. Widening "kind" and allowing a null "note_id" rewrite no data.
-- AlterTable
ALTER TABLE "prism_pr_notes" ADD COLUMN     "resolved_at" TIMESTAMP(3),
ADD COLUMN     "resolved_by_id" INTEGER;

-- AlterTable
ALTER TABLE "prism_notifications" ADD COLUMN     "dedupe_key" VARCHAR(120),
ALTER COLUMN "kind" SET DATA TYPE VARCHAR(24),
ALTER COLUMN "note_id" DROP NOT NULL;

-- The baseline allows only 'mention' and 'reply' (a CHECK Prisma's schema cannot show, so the drift check cannot see it either). Keep in step with NOTIFICATION_KINDS.
ALTER TABLE "prism_notifications" DROP CONSTRAINT "prism_notifications_kind_ck";
ALTER TABLE "prism_notifications" ADD CONSTRAINT "prism_notifications_kind_ck" CHECK ("kind" IN ('mention', 'reply', 'executor', 'review_requested', 'checks_failed'));

-- CreateTable
CREATE TABLE "prism_pr_seen" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "pull_request_id" INTEGER NOT NULL,
    "seen_updated_at_src" TIMESTAMPTZ(3) NOT NULL,
    "head_sha" VARCHAR(64),
    "seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "prism_pr_seen_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prism_saved_views" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "view" VARCHAR(24) NOT NULL,
    "query" VARCHAR(500) NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "prism_saved_views_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prism_doc_entries" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "repository_github_id" BIGINT NOT NULL,
    "repo_full_name" VARCHAR(200) NOT NULL,
    "path" VARCHAR(1024) NOT NULL,
    "ref" VARCHAR(250) NOT NULL DEFAULT '',
    "location_key" CHAR(64) NOT NULL,
    "opened_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "pinned_at" TIMESTAMPTZ(3),

    CONSTRAINT "prism_doc_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "prism_pr_seen_pull_request_id_idx" ON "prism_pr_seen"("pull_request_id");

-- CreateIndex
CREATE UNIQUE INDEX "prism_pr_seen_user_id_pull_request_id_key" ON "prism_pr_seen"("user_id", "pull_request_id");

-- CreateIndex
CREATE UNIQUE INDEX "prism_saved_views_user_id_name_key" ON "prism_saved_views"("user_id", "name");

-- CreateIndex
CREATE INDEX "prism_doc_entries_user_id_opened_at_idx" ON "prism_doc_entries"("user_id", "opened_at");

-- CreateIndex
CREATE UNIQUE INDEX "prism_doc_entries_user_id_repository_github_id_location_key_key" ON "prism_doc_entries"("user_id", "repository_github_id", "location_key");

-- CreateIndex
CREATE UNIQUE INDEX "prism_notifications_user_id_dedupe_key_key" ON "prism_notifications"("user_id", "dedupe_key");

-- AddForeignKey
ALTER TABLE "prism_pr_notes" ADD CONSTRAINT "prism_pr_notes_resolved_by_id_fkey" FOREIGN KEY ("resolved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_pr_seen" ADD CONSTRAINT "prism_pr_seen_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_pr_seen" ADD CONSTRAINT "prism_pr_seen_pull_request_id_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "prism_pull_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_saved_views" ADD CONSTRAINT "prism_saved_views_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_doc_entries" ADD CONSTRAINT "prism_doc_entries_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

