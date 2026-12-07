-- CreateTable
CREATE TABLE "delivery_repo_mappings" (
    "id" SERIAL NOT NULL,
    "repository_id" INTEGER NOT NULL,
    "squad" VARCHAR(100) NOT NULL,
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,
    "created_by_user_id" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_repo_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_pull_requests" (
    "id" SERIAL NOT NULL,
    "repository_id" INTEGER NOT NULL,
    "number" INTEGER NOT NULL,
    "external_id" VARCHAR(64) NOT NULL,
    "title" VARCHAR(500),
    "author_handle" VARCHAR(100),
    "state" VARCHAR(12) NOT NULL,
    "is_draft" BOOLEAN,
    "base_branch" VARCHAR(200),
    "head_sha" VARCHAR(64),
    "merge_commit_sha" VARCHAR(64),
    "additions" INTEGER,
    "deletions" INTEGER,
    "changed_files" INTEGER,
    "created_at_src" TIMESTAMPTZ(3) NOT NULL,
    "merged_at" TIMESTAMPTZ(3),
    "closed_at" TIMESTAMPTZ(3),
    "source_updated_at" TIMESTAMPTZ(3) NOT NULL,
    "evidence" VARCHAR(16) NOT NULL DEFAULT 'observed',
    "first_ingested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ingested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_run_id" INTEGER,

    CONSTRAINT "delivery_pull_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_pr_events" (
    "id" SERIAL NOT NULL,
    "pull_request_id" INTEGER NOT NULL,
    "kind" VARCHAR(24) NOT NULL,
    "external_id" VARCHAR(100) NOT NULL,
    "actor_handle" VARCHAR(100),
    "actor_is_bot" BOOLEAN NOT NULL DEFAULT false,
    "review_state" VARCHAR(24),
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "ingested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_pr_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_commits" (
    "id" SERIAL NOT NULL,
    "repository_id" INTEGER NOT NULL,
    "sha" VARCHAR(64) NOT NULL,
    "authored_at" TIMESTAMPTZ(3),
    "committed_at" TIMESTAMPTZ(3) NOT NULL,
    "author_handle" VARCHAR(100),
    "subject" VARCHAR(300),
    "ingested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_commits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_pr_commits" (
    "pull_request_id" INTEGER NOT NULL,
    "commit_id" INTEGER NOT NULL,

    CONSTRAINT "delivery_pr_commits_pkey" PRIMARY KEY ("pull_request_id","commit_id")
);

-- CreateTable
CREATE TABLE "delivery_issue_links" (
    "id" SERIAL NOT NULL,
    "pull_request_id" INTEGER NOT NULL,
    "issue_key" VARCHAR(40) NOT NULL,
    "evidence" VARCHAR(16) NOT NULL,
    "jira_known" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_issue_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_pipeline_runs" (
    "id" SERIAL NOT NULL,
    "repository_id" INTEGER NOT NULL,
    "external_id" VARCHAR(64) NOT NULL,
    "run_attempt" INTEGER NOT NULL DEFAULT 1,
    "workflow_name" VARCHAR(200),
    "event" VARCHAR(40),
    "branch" VARCHAR(200),
    "head_sha" VARCHAR(64),
    "status" VARCHAR(16) NOT NULL,
    "conclusion" VARCHAR(24),
    "created_at_src" TIMESTAMPTZ(3) NOT NULL,
    "started_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),
    "ingested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_pipeline_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_pipeline_jobs" (
    "id" SERIAL NOT NULL,
    "run_id" INTEGER NOT NULL,
    "external_id" VARCHAR(64) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "conclusion" VARCHAR(24),
    "created_at_src" TIMESTAMPTZ(3),
    "started_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),

    CONSTRAINT "delivery_pipeline_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_deployments" (
    "id" SERIAL NOT NULL,
    "repository_id" INTEGER NOT NULL,
    "provider" VARCHAR(24) NOT NULL,
    "external_id" VARCHAR(64) NOT NULL,
    "environment_raw" VARCHAR(120) NOT NULL,
    "service" VARCHAR(120),
    "sha" VARCHAR(64) NOT NULL,
    "ref" VARCHAR(200),
    "created_at_src" TIMESTAMPTZ(3) NOT NULL,
    "rollback_of_external_id" VARCHAR(64),
    "ingested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_deployments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_deployment_statuses" (
    "id" SERIAL NOT NULL,
    "deployment_id" INTEGER NOT NULL,
    "external_id" VARCHAR(64) NOT NULL,
    "state" VARCHAR(16) NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "ingested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_deployment_statuses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_deployment_commits" (
    "deployment_id" INTEGER NOT NULL,
    "sha" VARCHAR(64) NOT NULL,
    "evidence" VARCHAR(16) NOT NULL,

    CONSTRAINT "delivery_deployment_commits_pkey" PRIMARY KEY ("deployment_id","sha")
);

-- CreateTable
CREATE TABLE "delivery_incidents" (
    "id" SERIAL NOT NULL,
    "source" VARCHAR(40) NOT NULL,
    "external_id" VARCHAR(100) NOT NULL,
    "repository_id" INTEGER,
    "service" VARCHAR(120),
    "title" VARCHAR(300),
    "severity" VARCHAR(24),
    "status" VARCHAR(16) NOT NULL,
    "opened_at" TIMESTAMPTZ(3) NOT NULL,
    "resolved_at" TIMESTAMPTZ(3),
    "ingested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_incidents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_incident_events" (
    "id" SERIAL NOT NULL,
    "incident_id" INTEGER NOT NULL,
    "external_id" VARCHAR(100) NOT NULL,
    "kind" VARCHAR(24) NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "ingested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_incident_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_incident_deployments" (
    "incident_id" INTEGER NOT NULL,
    "deployment_id" INTEGER NOT NULL,
    "evidence" VARCHAR(24) NOT NULL,
    "qualifying" BOOLEAN NOT NULL DEFAULT false,
    "linked_by_user_id" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_incident_deployments_pkey" PRIMARY KEY ("incident_id","deployment_id")
);

-- CreateTable
CREATE TABLE "delivery_sync_runs" (
    "id" SERIAL NOT NULL,
    "dataset" VARCHAR(24) NOT NULL,
    "repository_id" INTEGER,
    "mode" VARCHAR(12) NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "window_from" TIMESTAMPTZ(3) NOT NULL,
    "window_to" TIMESTAMPTZ(3) NOT NULL,
    "request_budget" INTEGER NOT NULL,
    "checkpoint" JSONB,
    "counters" JSONB NOT NULL DEFAULT '{}',
    "last_error" VARCHAR(500),
    "created_by_user_id" INTEGER,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "heartbeat_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),

    CONSTRAINT "delivery_sync_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_source_coverage" (
    "id" SERIAL NOT NULL,
    "scope_key" VARCHAR(80) NOT NULL,
    "dataset" VARCHAR(24) NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "covered_from" TIMESTAMPTZ(3),
    "covered_to" TIMESTAMPTZ(3),
    "last_success_at" TIMESTAMPTZ(3),
    "last_attempt_at" TIMESTAMPTZ(3),
    "item_count" INTEGER NOT NULL DEFAULT 0,
    "note" VARCHAR(300),

    CONSTRAINT "delivery_source_coverage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "delivery_repo_mappings_squad_idx" ON "delivery_repo_mappings"("squad");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_repo_mappings_repository_id_squad_effective_from_key" ON "delivery_repo_mappings"("repository_id", "squad", "effective_from");

-- CreateIndex
CREATE INDEX "delivery_pull_requests_repository_id_created_at_src_idx" ON "delivery_pull_requests"("repository_id", "created_at_src");

-- CreateIndex
CREATE INDEX "delivery_pull_requests_repository_id_merged_at_idx" ON "delivery_pull_requests"("repository_id", "merged_at");

-- CreateIndex
CREATE INDEX "delivery_pull_requests_state_created_at_src_idx" ON "delivery_pull_requests"("state", "created_at_src");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_pull_requests_repository_id_number_key" ON "delivery_pull_requests"("repository_id", "number");

-- CreateIndex
CREATE INDEX "delivery_pr_events_pull_request_id_occurred_at_idx" ON "delivery_pr_events"("pull_request_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_pr_events_pull_request_id_kind_external_id_key" ON "delivery_pr_events"("pull_request_id", "kind", "external_id");

-- CreateIndex
CREATE INDEX "delivery_commits_repository_id_committed_at_idx" ON "delivery_commits"("repository_id", "committed_at");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_commits_repository_id_sha_key" ON "delivery_commits"("repository_id", "sha");

-- CreateIndex
CREATE INDEX "delivery_pr_commits_commit_id_idx" ON "delivery_pr_commits"("commit_id");

-- CreateIndex
CREATE INDEX "delivery_issue_links_issue_key_idx" ON "delivery_issue_links"("issue_key");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_issue_links_pull_request_id_issue_key_key" ON "delivery_issue_links"("pull_request_id", "issue_key");

-- CreateIndex
CREATE INDEX "delivery_pipeline_runs_repository_id_created_at_src_idx" ON "delivery_pipeline_runs"("repository_id", "created_at_src");

-- CreateIndex
CREATE INDEX "delivery_pipeline_runs_repository_id_head_sha_idx" ON "delivery_pipeline_runs"("repository_id", "head_sha");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_pipeline_runs_repository_id_external_id_run_attemp_key" ON "delivery_pipeline_runs"("repository_id", "external_id", "run_attempt");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_pipeline_jobs_run_id_external_id_key" ON "delivery_pipeline_jobs"("run_id", "external_id");

-- CreateIndex
CREATE INDEX "delivery_deployments_repository_id_created_at_src_idx" ON "delivery_deployments"("repository_id", "created_at_src");

-- CreateIndex
CREATE INDEX "delivery_deployments_environment_raw_created_at_src_idx" ON "delivery_deployments"("environment_raw", "created_at_src");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_deployments_repository_id_provider_external_id_key" ON "delivery_deployments"("repository_id", "provider", "external_id");

-- CreateIndex
CREATE INDEX "delivery_deployment_statuses_deployment_id_occurred_at_idx" ON "delivery_deployment_statuses"("deployment_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_deployment_statuses_deployment_id_external_id_key" ON "delivery_deployment_statuses"("deployment_id", "external_id");

-- CreateIndex
CREATE INDEX "delivery_deployment_commits_sha_idx" ON "delivery_deployment_commits"("sha");

-- CreateIndex
CREATE INDEX "delivery_incidents_opened_at_idx" ON "delivery_incidents"("opened_at");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_incidents_source_external_id_key" ON "delivery_incidents"("source", "external_id");

-- CreateIndex
CREATE INDEX "delivery_incident_events_incident_id_occurred_at_idx" ON "delivery_incident_events"("incident_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_incident_events_incident_id_kind_external_id_key" ON "delivery_incident_events"("incident_id", "kind", "external_id");

-- CreateIndex
CREATE INDEX "delivery_incident_deployments_deployment_id_idx" ON "delivery_incident_deployments"("deployment_id");

-- CreateIndex
CREATE INDEX "delivery_sync_runs_dataset_started_at_idx" ON "delivery_sync_runs"("dataset", "started_at");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_source_coverage_scope_key_dataset_key" ON "delivery_source_coverage"("scope_key", "dataset");

-- AddForeignKey
ALTER TABLE "delivery_repo_mappings" ADD CONSTRAINT "delivery_repo_mappings_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "scm_repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_pull_requests" ADD CONSTRAINT "delivery_pull_requests_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "scm_repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_pr_events" ADD CONSTRAINT "delivery_pr_events_pull_request_id_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "delivery_pull_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_commits" ADD CONSTRAINT "delivery_commits_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "scm_repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_pr_commits" ADD CONSTRAINT "delivery_pr_commits_pull_request_id_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "delivery_pull_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_pr_commits" ADD CONSTRAINT "delivery_pr_commits_commit_id_fkey" FOREIGN KEY ("commit_id") REFERENCES "delivery_commits"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_issue_links" ADD CONSTRAINT "delivery_issue_links_pull_request_id_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "delivery_pull_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_pipeline_runs" ADD CONSTRAINT "delivery_pipeline_runs_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "scm_repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_pipeline_jobs" ADD CONSTRAINT "delivery_pipeline_jobs_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "delivery_pipeline_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_deployments" ADD CONSTRAINT "delivery_deployments_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "scm_repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_deployment_statuses" ADD CONSTRAINT "delivery_deployment_statuses_deployment_id_fkey" FOREIGN KEY ("deployment_id") REFERENCES "delivery_deployments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_deployment_commits" ADD CONSTRAINT "delivery_deployment_commits_deployment_id_fkey" FOREIGN KEY ("deployment_id") REFERENCES "delivery_deployments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_incidents" ADD CONSTRAINT "delivery_incidents_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "scm_repositories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_incident_events" ADD CONSTRAINT "delivery_incident_events_incident_id_fkey" FOREIGN KEY ("incident_id") REFERENCES "delivery_incidents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_incident_deployments" ADD CONSTRAINT "delivery_incident_deployments_incident_id_fkey" FOREIGN KEY ("incident_id") REFERENCES "delivery_incidents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_incident_deployments" ADD CONSTRAINT "delivery_incident_deployments_deployment_id_fkey" FOREIGN KEY ("deployment_id") REFERENCES "delivery_deployments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_sync_runs" ADD CONSTRAINT "delivery_sync_runs_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "scm_repositories"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ---------- Integrity rules the application also enforces (belt and braces) ----------
ALTER TABLE "delivery_repo_mappings" ADD CONSTRAINT "delivery_repo_mappings_range_ck" CHECK ("effective_to" IS NULL OR "effective_to" >= "effective_from");
ALTER TABLE "delivery_pull_requests" ADD CONSTRAINT "delivery_pull_requests_state_ck" CHECK ("state" IN ('open', 'closed', 'merged'));
ALTER TABLE "delivery_pull_requests" ADD CONSTRAINT "delivery_pull_requests_evidence_ck" CHECK ("evidence" IN ('observed', 'reconstructed'));
ALTER TABLE "delivery_pull_requests" ADD CONSTRAINT "delivery_pull_requests_merged_ck" CHECK ("state" <> 'merged' OR "merged_at" IS NOT NULL);
ALTER TABLE "delivery_pr_events" ADD CONSTRAINT "delivery_pr_events_kind_ck" CHECK ("kind" IN ('opened', 'ready_for_review', 'review_requested', 'review_submitted', 'commented', 'merged', 'closed', 'reopened'));
ALTER TABLE "delivery_pr_events" ADD CONSTRAINT "delivery_pr_events_review_state_ck" CHECK ("review_state" IS NULL OR "review_state" IN ('approved', 'changes_requested', 'commented', 'dismissed'));
ALTER TABLE "delivery_issue_links" ADD CONSTRAINT "delivery_issue_links_evidence_ck" CHECK ("evidence" IN ('branch_name', 'title', 'commit_subject', 'explicit'));
ALTER TABLE "delivery_pipeline_runs" ADD CONSTRAINT "delivery_pipeline_runs_status_ck" CHECK ("status" IN ('queued', 'in_progress', 'completed'));
ALTER TABLE "delivery_pipeline_runs" ADD CONSTRAINT "delivery_pipeline_runs_attempt_ck" CHECK ("run_attempt" >= 1);
ALTER TABLE "delivery_pipeline_runs" ADD CONSTRAINT "delivery_pipeline_runs_times_ck" CHECK ("completed_at" IS NULL OR "started_at" IS NULL OR "completed_at" >= "started_at");
ALTER TABLE "delivery_deployment_statuses" ADD CONSTRAINT "delivery_deployment_statuses_state_ck" CHECK ("state" IN ('queued', 'pending', 'in_progress', 'success', 'failure', 'error', 'inactive'));
ALTER TABLE "delivery_deployment_commits" ADD CONSTRAINT "delivery_deployment_commits_evidence_ck" CHECK ("evidence" IN ('direct_sha', 'compare_range', 'explicit'));
ALTER TABLE "delivery_incidents" ADD CONSTRAINT "delivery_incidents_status_ck" CHECK ("status" IN ('open', 'acknowledged', 'resolved'));
ALTER TABLE "delivery_incidents" ADD CONSTRAINT "delivery_incidents_times_ck" CHECK ("resolved_at" IS NULL OR "resolved_at" >= "opened_at");
ALTER TABLE "delivery_incident_events" ADD CONSTRAINT "delivery_incident_events_kind_ck" CHECK ("kind" IN ('opened', 'acknowledged', 'severity_changed', 'mitigated', 'resolved', 'reopened'));
-- A time-window candidate is shown to people but can never qualify a deployment as having caused a failure.
ALTER TABLE "delivery_incident_deployments" ADD CONSTRAINT "delivery_incident_deployments_evidence_ck" CHECK ("evidence" IN ('explicit_link', 'source_reference', 'time_window_candidate'));
ALTER TABLE "delivery_incident_deployments" ADD CONSTRAINT "delivery_incident_deployments_qualifying_ck" CHECK (NOT "qualifying" OR "evidence" <> 'time_window_candidate');
ALTER TABLE "delivery_sync_runs" ADD CONSTRAINT "delivery_sync_runs_dataset_ck" CHECK ("dataset" IN ('pull_requests', 'commits', 'pipelines', 'deployments', 'incidents'));
ALTER TABLE "delivery_sync_runs" ADD CONSTRAINT "delivery_sync_runs_mode_ck" CHECK ("mode" IN ('execute', 'dry_run'));
ALTER TABLE "delivery_sync_runs" ADD CONSTRAINT "delivery_sync_runs_status_ck" CHECK ("status" IN ('running', 'completed', 'paused', 'failed', 'dry_run_done'));
ALTER TABLE "delivery_sync_runs" ADD CONSTRAINT "delivery_sync_runs_window_ck" CHECK ("window_to" >= "window_from");
ALTER TABLE "delivery_sync_runs" ADD CONSTRAINT "delivery_sync_runs_budget_ck" CHECK ("request_budget" BETWEEN 1 AND 5000);
-- One running ingestion per dataset and repository: a second manual trigger fails on the index instead of racing.
CREATE UNIQUE INDEX "delivery_sync_runs_one_running" ON "delivery_sync_runs" ("dataset", COALESCE("repository_id", 0)) WHERE "status" = 'running';
ALTER TABLE "delivery_source_coverage" ADD CONSTRAINT "delivery_source_coverage_status_ck" CHECK ("status" IN ('complete', 'partial', 'failed', 'unavailable'));
ALTER TABLE "delivery_source_coverage" ADD CONSTRAINT "delivery_source_coverage_dataset_ck" CHECK ("dataset" IN ('pull_requests', 'commits', 'pipelines', 'deployments', 'incidents'));

-- A link made by a person is an attribution claim: it needs the supporting evidence in words and the time it was made.
-- (Added in the same unreleased migration: nothing has applied it anywhere yet.)
ALTER TABLE "delivery_incident_deployments" ADD COLUMN "attribution_note" VARCHAR(500);
ALTER TABLE "delivery_incident_deployments" ADD COLUMN "attributed_at" TIMESTAMPTZ(3);
ALTER TABLE "delivery_incident_deployments" ADD CONSTRAINT "delivery_incident_deployments_attribution_ck" CHECK ("linked_by_user_id" IS NULL OR ("attribution_note" IS NOT NULL AND char_length(btrim("attribution_note")) >= 10 AND "attributed_at" IS NOT NULL));
