-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "users" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'user',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "settings" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "settings_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER,
    "action" TEXT NOT NULL,
    "details" TEXT,
    "category" VARCHAR(24) NOT NULL DEFAULT 'general',
    "resource_type" VARCHAR(40),
    "resource_id" VARCHAR(64),
    "before_state" TEXT,
    "after_state" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prism_installations" (
    "id" SERIAL NOT NULL,
    "github_id" BIGINT NOT NULL,
    "account_login" VARCHAR(100) NOT NULL,
    "account_type" VARCHAR(16) NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'active',
    "repository_selection" VARCHAR(16) NOT NULL DEFAULT 'selected',
    "permissions" TEXT,
    "last_checked_at" TIMESTAMPTZ(3),
    "last_ok_at" TIMESTAMPTZ(3),
    "last_error_code" VARCHAR(40),
    "last_reconciled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "prism_installations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prism_repositories" (
    "id" SERIAL NOT NULL,
    "github_id" BIGINT NOT NULL,
    "installation_id" INTEGER NOT NULL,
    "full_name" VARCHAR(200) NOT NULL,
    "is_private" BOOLEAN NOT NULL DEFAULT true,
    "is_archived" BOOLEAN NOT NULL DEFAULT false,
    "default_branch" VARCHAR(200),
    "status" VARCHAR(16) NOT NULL DEFAULT 'discovered',
    "onboarded_by_user_id" INTEGER,
    "onboarded_at" TIMESTAMPTZ(3),
    "inaccessible_since" TIMESTAMPTZ(3),
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "prism_repositories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prism_webhook_deliveries" (
    "id" SERIAL NOT NULL,
    "delivery_id" VARCHAR(64) NOT NULL,
    "event" VARCHAR(60) NOT NULL,
    "action" VARCHAR(60),
    "installation_github_id" BIGINT,
    "payload" TEXT NOT NULL,
    "payload_sha256" VARCHAR(64) NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'received',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lease_token" VARCHAR(36),
    "lease_expires_at" TIMESTAMPTZ(3),
    "last_error" VARCHAR(200),
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ(3),

    CONSTRAINT "prism_webhook_deliveries_pkey" PRIMARY KEY ("id")
);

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
    "review_state" VARCHAR(20) NOT NULL DEFAULT 'none',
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
CREATE TABLE "prism_pr_executors" (
    "id" SERIAL NOT NULL,
    "pull_request_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "assigned_by_id" INTEGER,
    "assigned_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "prism_pr_executors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prism_pr_notes" (
    "id" SERIAL NOT NULL,
    "pull_request_id" INTEGER NOT NULL,
    "parent_id" INTEGER,
    "author_id" INTEGER,
    "body" TEXT NOT NULL,
    "path" VARCHAR(1024),
    "line" INTEGER,
    "side" VARCHAR(1),
    "commit_sha" VARCHAR(64),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "edited_at" TIMESTAMP(3),
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "prism_pr_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prism_pr_note_mentions" (
    "id" SERIAL NOT NULL,
    "note_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,

    CONSTRAINT "prism_pr_note_mentions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prism_notifications" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "kind" VARCHAR(12) NOT NULL,
    "pull_request_id" INTEGER NOT NULL,
    "note_id" INTEGER NOT NULL,
    "actor_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "read_at" TIMESTAMP(3),

    CONSTRAINT "prism_notifications_pkey" PRIMARY KEY ("id")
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

-- CreateTable
CREATE TABLE "prism_github_connections" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "github_user_id" BIGINT NOT NULL,
    "github_login" VARCHAR(100) NOT NULL,
    "access_token_enc" TEXT NOT NULL,
    "refresh_token_enc" TEXT,
    "access_expires_at" TIMESTAMPTZ(3),
    "refresh_expires_at" TIMESTAMPTZ(3),
    "status" VARCHAR(16) NOT NULL DEFAULT 'active',
    "last_ok_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "prism_github_connections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "audit_logs_action_created_at_idx" ON "audit_logs"("action", "created_at");

-- CreateIndex
CREATE INDEX "audit_logs_category_created_at_idx" ON "audit_logs"("category", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "prism_installations_github_id_key" ON "prism_installations"("github_id");

-- CreateIndex
CREATE UNIQUE INDEX "prism_repositories_github_id_key" ON "prism_repositories"("github_id");

-- CreateIndex
CREATE INDEX "prism_repositories_installation_id_status_idx" ON "prism_repositories"("installation_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "prism_webhook_deliveries_delivery_id_key" ON "prism_webhook_deliveries"("delivery_id");

-- CreateIndex
CREATE INDEX "prism_webhook_deliveries_status_received_at_idx" ON "prism_webhook_deliveries"("status", "received_at");

-- CreateIndex
CREATE INDEX "prism_webhook_deliveries_status_lease_expires_at_idx" ON "prism_webhook_deliveries"("status", "lease_expires_at");

-- CreateIndex
CREATE INDEX "prism_pull_requests_repository_id_state_updated_at_src_idx" ON "prism_pull_requests"("repository_id", "state", "updated_at_src");

-- CreateIndex
CREATE INDEX "prism_pull_requests_repository_id_head_sha_idx" ON "prism_pull_requests"("repository_id", "head_sha");

-- CreateIndex
CREATE INDEX "prism_pull_requests_repository_id_state_review_state_idx" ON "prism_pull_requests"("repository_id", "state", "review_state");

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
CREATE UNIQUE INDEX "prism_pr_executors_pull_request_id_key" ON "prism_pr_executors"("pull_request_id");

-- CreateIndex
CREATE INDEX "prism_pr_executors_user_id_idx" ON "prism_pr_executors"("user_id");

-- CreateIndex
CREATE INDEX "prism_pr_notes_pull_request_id_created_at_idx" ON "prism_pr_notes"("pull_request_id", "created_at");

-- CreateIndex
CREATE INDEX "prism_pr_notes_parent_id_idx" ON "prism_pr_notes"("parent_id");

-- CreateIndex
CREATE INDEX "prism_pr_note_mentions_user_id_idx" ON "prism_pr_note_mentions"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "prism_pr_note_mentions_note_id_user_id_key" ON "prism_pr_note_mentions"("note_id", "user_id");

-- CreateIndex
CREATE INDEX "prism_notifications_user_id_read_at_created_at_idx" ON "prism_notifications"("user_id", "read_at", "created_at");

-- CreateIndex
CREATE INDEX "prism_notifications_note_id_idx" ON "prism_notifications"("note_id");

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

-- CreateIndex
CREATE UNIQUE INDEX "prism_github_connections_user_id_key" ON "prism_github_connections"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "prism_github_connections_github_user_id_key" ON "prism_github_connections"("github_user_id");

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_repositories" ADD CONSTRAINT "prism_repositories_installation_id_fkey" FOREIGN KEY ("installation_id") REFERENCES "prism_installations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_pull_requests" ADD CONSTRAINT "prism_pull_requests_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "prism_repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_pr_labels" ADD CONSTRAINT "prism_pr_labels_pull_request_id_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "prism_pull_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_pr_people" ADD CONSTRAINT "prism_pr_people_pull_request_id_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "prism_pull_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_pr_executors" ADD CONSTRAINT "prism_pr_executors_pull_request_id_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "prism_pull_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_pr_executors" ADD CONSTRAINT "prism_pr_executors_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_pr_executors" ADD CONSTRAINT "prism_pr_executors_assigned_by_id_fkey" FOREIGN KEY ("assigned_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_pr_notes" ADD CONSTRAINT "prism_pr_notes_pull_request_id_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "prism_pull_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_pr_notes" ADD CONSTRAINT "prism_pr_notes_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "prism_pr_notes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_pr_notes" ADD CONSTRAINT "prism_pr_notes_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_pr_note_mentions" ADD CONSTRAINT "prism_pr_note_mentions_note_id_fkey" FOREIGN KEY ("note_id") REFERENCES "prism_pr_notes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_pr_note_mentions" ADD CONSTRAINT "prism_pr_note_mentions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_notifications" ADD CONSTRAINT "prism_notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_notifications" ADD CONSTRAINT "prism_notifications_pull_request_id_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "prism_pull_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_notifications" ADD CONSTRAINT "prism_notifications_note_id_fkey" FOREIGN KEY ("note_id") REFERENCES "prism_pr_notes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_notifications" ADD CONSTRAINT "prism_notifications_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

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

-- AddForeignKey
ALTER TABLE "prism_github_connections" ADD CONSTRAINT "prism_github_connections_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Value rules Prisma cannot express in the schema.
-- Closed vocabularies, enforced in the database as well as in code.
ALTER TABLE "prism_installations" ADD CONSTRAINT "prism_installations_status_check" CHECK ("status" IN ('active', 'suspended', 'uninstalled'));
ALTER TABLE "prism_repositories" ADD CONSTRAINT "prism_repositories_status_check" CHECK ("status" IN ('discovered', 'onboarded', 'disabled', 'removed'));
ALTER TABLE "prism_webhook_deliveries" ADD CONSTRAINT "prism_webhook_deliveries_status_check" CHECK ("status" IN ('received', 'processing', 'done', 'failed'));
-- Closed vocabularies, enforced in the database as well as in code.
ALTER TABLE "prism_pull_requests" ADD CONSTRAINT "prism_pull_requests_state_check" CHECK ("state" IN ('open', 'closed', 'merged'));
ALTER TABLE "prism_pr_people" ADD CONSTRAINT "prism_pr_people_role_check" CHECK ("role" IN ('assignee', 'requested_reviewer', 'requested_team'));
ALTER TABLE "prism_pr_comments" ADD CONSTRAINT "prism_pr_comments_kind_check" CHECK ("kind" IN ('issue', 'review'));
ALTER TABLE "prism_checks" ADD CONSTRAINT "prism_checks_kind_check" CHECK ("kind" IN ('check_run', 'status'));
ALTER TABLE "prism_sync_state" ADD CONSTRAINT "prism_sync_state_status_check" CHECK ("status" IN ('idle', 'backfilling', 'ok', 'paused', 'error'));
ALTER TABLE "prism_sync_runs" ADD CONSTRAINT "prism_sync_runs_kind_check" CHECK ("kind" IN ('backfill', 'incremental', 'sweep'));
ALTER TABLE "prism_sync_runs" ADD CONSTRAINT "prism_sync_runs_status_check" CHECK ("status" IN ('running', 'ok', 'partial', 'failed', 'paused'));
ALTER TABLE "prism_sync_queue" ADD CONSTRAINT "prism_sync_queue_reason_check" CHECK ("reason" IN ('webhook', 'checks', 'sweep', 'backfill'));
ALTER TABLE "prism_pull_requests" ADD CONSTRAINT "prism_pull_requests_review_state_check" CHECK ("review_state" IN ('approved', 'changes_requested', 'commented', 'none'));
-- A line comment has its file, line and side together or none of them; replies never carry a location.
ALTER TABLE "prism_pr_notes" ADD CONSTRAINT "prism_pr_notes_location_ck" CHECK (
  (("path" IS NULL) AND ("line" IS NULL) AND ("side" IS NULL))
  OR (("path" IS NOT NULL) AND ("line" IS NOT NULL) AND ("line" > 0) AND ("side" IS NOT NULL) AND ("side" IN ('L', 'R')) AND ("parent_id" IS NULL))
);
-- A notification is either a mention or a reply.
ALTER TABLE "prism_notifications" ADD CONSTRAINT "prism_notifications_kind_ck" CHECK ("kind" IN ('mention', 'reply'));
