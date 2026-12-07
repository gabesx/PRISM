-- AlterTable
ALTER TABLE "prism_repositories" ADD COLUMN     "inaccessible_since" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "prism_pull_requests" (
    "id" SERIAL NOT NULL,
    "repository_id" INTEGER NOT NULL,
    "number" INTEGER NOT NULL,
    "github_id" BIGINT NOT NULL,
    "node_id" VARCHAR(64),
    "title" VARCHAR(500) NOT NULL,
    "state" VARCHAR(8) NOT NULL,
    "is_draft" BOOLEAN NOT NULL DEFAULT false,
    "url" VARCHAR(300),
    "body" TEXT,
    "author_login" VARCHAR(100),
    "author_key" VARCHAR(100),
    "author_github_id" BIGINT,
    "author_type" VARCHAR(16),
    "base_ref" VARCHAR(255),
    "head_ref" VARCHAR(255),
    "head_sha" VARCHAR(64),
    "head_repo_full_name" VARCHAR(200),
    "additions" INTEGER,
    "deletions" INTEGER,
    "changed_files" INTEGER,
    "commit_count" INTEGER,
    "comment_count" INTEGER,
    "review_decision" VARCHAR(24),
    "milestone_title" VARCHAR(255),
    "milestone_number" INTEGER,
    "merged_by_login" VARCHAR(100),
    "check_state" VARCHAR(16),
    "check_total" INTEGER,
    "check_partial" BOOLEAN NOT NULL DEFAULT false,
    "created_at_src" TIMESTAMPTZ(3) NOT NULL,
    "updated_at_src" TIMESTAMPTZ(3) NOT NULL,
    "closed_at" TIMESTAMPTZ(3),
    "merged_at" TIMESTAMPTZ(3),
    "synced_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "conversation_synced_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "prism_pull_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prism_pr_labels" (
    "id" SERIAL NOT NULL,
    "pull_request_id" INTEGER NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "color" VARCHAR(8),

    CONSTRAINT "prism_pr_labels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prism_pr_people" (
    "id" SERIAL NOT NULL,
    "pull_request_id" INTEGER NOT NULL,
    "role" VARCHAR(20) NOT NULL,
    "login" VARCHAR(100) NOT NULL,
    "login_key" VARCHAR(100) NOT NULL,
    "github_id" BIGINT,

    CONSTRAINT "prism_pr_people_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prism_pr_reviews" (
    "id" SERIAL NOT NULL,
    "pull_request_id" INTEGER NOT NULL,
    "github_id" BIGINT NOT NULL,
    "author_login" VARCHAR(100),
    "author_github_id" BIGINT,
    "author_type" VARCHAR(16),
    "state" VARCHAR(20) NOT NULL,
    "body" TEXT,
    "commit_sha" VARCHAR(64),
    "submitted_at" TIMESTAMPTZ(3),

    CONSTRAINT "prism_pr_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prism_pr_comments" (
    "id" SERIAL NOT NULL,
    "pull_request_id" INTEGER NOT NULL,
    "kind" VARCHAR(8) NOT NULL,
    "github_id" BIGINT NOT NULL,
    "review_github_id" BIGINT,
    "in_reply_to_github_id" BIGINT,
    "path" VARCHAR(1000),
    "line" INTEGER,
    "original_line" INTEGER,
    "start_line" INTEGER,
    "side" VARCHAR(5),
    "commit_sha" VARCHAR(64),
    "original_commit_sha" VARCHAR(64),
    "diff_hunk" TEXT,
    "outdated" BOOLEAN NOT NULL DEFAULT false,
    "body" TEXT,
    "author_login" VARCHAR(100),
    "author_github_id" BIGINT,
    "author_type" VARCHAR(16),
    "created_at_src" TIMESTAMPTZ(3) NOT NULL,
    "updated_at_src" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "prism_pr_comments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prism_checks" (
    "id" SERIAL NOT NULL,
    "repository_id" INTEGER NOT NULL,
    "head_sha" VARCHAR(64) NOT NULL,
    "kind" VARCHAR(10) NOT NULL,
    "external_id" VARCHAR(120) NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "conclusion" VARCHAR(20),
    "details_url" VARCHAR(500),
    "started_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),
    "synced_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "prism_checks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prism_sync_state" (
    "id" SERIAL NOT NULL,
    "repository_id" INTEGER NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'idle',
    "backfill_complete" BOOLEAN NOT NULL DEFAULT false,
    "backfill_cursor" VARCHAR(200),
    "backfill_stage" VARCHAR(8),
    "backfill_cutoff" TIMESTAMPTZ(3),
    "last_incremental_at" TIMESTAMPTZ(3),
    "last_sweep_at" TIMESTAMPTZ(3),
    "last_success_at" TIMESTAMPTZ(3),
    "last_error_code" VARCHAR(40),
    "paused_until" TIMESTAMPTZ(3),
    "run_lease_token" VARCHAR(36),
    "run_lease_expires_at" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "prism_sync_state_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prism_sync_runs" (
    "id" SERIAL NOT NULL,
    "repository_id" INTEGER NOT NULL,
    "kind" VARCHAR(12) NOT NULL,
    "status" VARCHAR(10) NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "finished_at" TIMESTAMPTZ(3),
    "pr_count" INTEGER NOT NULL DEFAULT 0,
    "request_count" INTEGER NOT NULL DEFAULT 0,
    "error_code" VARCHAR(40),

    CONSTRAINT "prism_sync_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prism_sync_queue" (
    "id" SERIAL NOT NULL,
    "repository_id" INTEGER NOT NULL,
    "pr_number" INTEGER NOT NULL,
    "reason" VARCHAR(20) NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 5,
    "enqueued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "available_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lease_token" VARCHAR(36),
    "lease_expires_at" TIMESTAMPTZ(3),
    "last_error" VARCHAR(60),

    CONSTRAINT "prism_sync_queue_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "prism_pull_requests_repository_id_state_updated_at_src_idx" ON "prism_pull_requests"("repository_id", "state", "updated_at_src");

-- CreateIndex
CREATE INDEX "prism_pull_requests_repository_id_head_sha_idx" ON "prism_pull_requests"("repository_id", "head_sha");

-- CreateIndex
CREATE INDEX "prism_pull_requests_author_github_id_idx" ON "prism_pull_requests"("author_github_id");

-- CreateIndex
CREATE INDEX "prism_pull_requests_author_key_idx" ON "prism_pull_requests"("author_key");

-- CreateIndex
CREATE UNIQUE INDEX "prism_pull_requests_repository_id_number_key" ON "prism_pull_requests"("repository_id", "number");

-- CreateIndex
CREATE INDEX "prism_pr_labels_name_idx" ON "prism_pr_labels"("name");

-- CreateIndex
CREATE UNIQUE INDEX "prism_pr_labels_pull_request_id_name_key" ON "prism_pr_labels"("pull_request_id", "name");

-- CreateIndex
CREATE INDEX "prism_pr_people_role_github_id_idx" ON "prism_pr_people"("role", "github_id");

-- CreateIndex
CREATE INDEX "prism_pr_people_role_login_key_idx" ON "prism_pr_people"("role", "login_key");

-- CreateIndex
CREATE UNIQUE INDEX "prism_pr_people_pull_request_id_role_login_key_key" ON "prism_pr_people"("pull_request_id", "role", "login_key");

-- CreateIndex
CREATE INDEX "prism_pr_reviews_pull_request_id_submitted_at_idx" ON "prism_pr_reviews"("pull_request_id", "submitted_at");

-- CreateIndex
CREATE UNIQUE INDEX "prism_pr_reviews_pull_request_id_github_id_key" ON "prism_pr_reviews"("pull_request_id", "github_id");

-- CreateIndex
CREATE INDEX "prism_pr_comments_pull_request_id_created_at_src_idx" ON "prism_pr_comments"("pull_request_id", "created_at_src");

-- CreateIndex
CREATE INDEX "prism_pr_comments_pull_request_id_path_idx" ON "prism_pr_comments"("pull_request_id", "path");

-- CreateIndex
CREATE UNIQUE INDEX "prism_pr_comments_pull_request_id_kind_github_id_key" ON "prism_pr_comments"("pull_request_id", "kind", "github_id");

-- CreateIndex
CREATE INDEX "prism_checks_repository_id_head_sha_idx" ON "prism_checks"("repository_id", "head_sha");

-- CreateIndex
CREATE UNIQUE INDEX "prism_checks_repository_id_head_sha_kind_external_id_key" ON "prism_checks"("repository_id", "head_sha", "kind", "external_id");

-- CreateIndex
CREATE UNIQUE INDEX "prism_sync_state_repository_id_key" ON "prism_sync_state"("repository_id");

-- CreateIndex
CREATE INDEX "prism_sync_runs_repository_id_started_at_idx" ON "prism_sync_runs"("repository_id", "started_at");

-- CreateIndex
CREATE INDEX "prism_sync_queue_priority_available_at_idx" ON "prism_sync_queue"("priority", "available_at");

-- CreateIndex
CREATE UNIQUE INDEX "prism_sync_queue_repository_id_pr_number_key" ON "prism_sync_queue"("repository_id", "pr_number");

-- AddForeignKey
ALTER TABLE "prism_pull_requests" ADD CONSTRAINT "prism_pull_requests_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "prism_repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_pr_labels" ADD CONSTRAINT "prism_pr_labels_pull_request_id_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "prism_pull_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_pr_people" ADD CONSTRAINT "prism_pr_people_pull_request_id_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "prism_pull_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_pr_reviews" ADD CONSTRAINT "prism_pr_reviews_pull_request_id_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "prism_pull_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_pr_comments" ADD CONSTRAINT "prism_pr_comments_pull_request_id_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "prism_pull_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_checks" ADD CONSTRAINT "prism_checks_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "prism_repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_sync_state" ADD CONSTRAINT "prism_sync_state_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "prism_repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_sync_runs" ADD CONSTRAINT "prism_sync_runs_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "prism_repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_sync_queue" ADD CONSTRAINT "prism_sync_queue_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "prism_repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Closed vocabularies, enforced in the database as well as in code.
ALTER TABLE "prism_pull_requests" ADD CONSTRAINT "prism_pull_requests_state_check" CHECK ("state" IN ('open', 'closed', 'merged'));
ALTER TABLE "prism_pr_people" ADD CONSTRAINT "prism_pr_people_role_check" CHECK ("role" IN ('assignee', 'requested_reviewer', 'requested_team'));
ALTER TABLE "prism_pr_comments" ADD CONSTRAINT "prism_pr_comments_kind_check" CHECK ("kind" IN ('issue', 'review'));
ALTER TABLE "prism_checks" ADD CONSTRAINT "prism_checks_kind_check" CHECK ("kind" IN ('check_run', 'status'));
ALTER TABLE "prism_sync_state" ADD CONSTRAINT "prism_sync_state_status_check" CHECK ("status" IN ('idle', 'backfilling', 'ok', 'paused', 'error'));
ALTER TABLE "prism_sync_runs" ADD CONSTRAINT "prism_sync_runs_kind_check" CHECK ("kind" IN ('backfill', 'incremental', 'sweep'));
ALTER TABLE "prism_sync_runs" ADD CONSTRAINT "prism_sync_runs_status_check" CHECK ("status" IN ('running', 'ok', 'partial', 'failed', 'paused'));
ALTER TABLE "prism_sync_queue" ADD CONSTRAINT "prism_sync_queue_reason_check" CHECK ("reason" IN ('webhook', 'checks', 'sweep', 'backfill'));
