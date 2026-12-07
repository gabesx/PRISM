-- Phase 3B-3: run log for the manual history backfill. Additive only: one new table. Nothing starts a run automatically.

-- CreateTable
CREATE TABLE "jira_history_backfill_runs" (
    "id" SERIAL NOT NULL,
    "mode" VARCHAR(8) NOT NULL,
    "status" VARCHAR(12) NOT NULL,
    "pause_reason" VARCHAR(24),
    "scope" JSONB NOT NULL,
    "request_budget" INTEGER NOT NULL,
    "time_budget_sec" INTEGER NOT NULL,
    "checkpoint" JSONB,
    "stop_requested" VARCHAR(5),
    "counters" JSONB NOT NULL DEFAULT '{}',
    "last_error" TEXT,
    "created_by_user_id" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(3),
    "heartbeat_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),

    CONSTRAINT "jira_history_backfill_runs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "jira_history_backfill_runs_mode_check" CHECK ("mode" IN ('dry_run', 'execute')),
    CONSTRAINT "jira_history_backfill_runs_status_check" CHECK ("status" IN ('running', 'paused', 'stopped', 'completed', 'failed', 'dry_run_done')),
    CONSTRAINT "jira_history_backfill_runs_stop_check" CHECK ("stop_requested" IS NULL OR "stop_requested" IN ('pause', 'stop'))
);

-- CreateIndex
CREATE INDEX "jira_history_backfill_runs_status_idx" ON "jira_history_backfill_runs"("status");


-- At most one run may be executing at a time; the database enforces it, not application code.
CREATE UNIQUE INDEX "jira_history_backfill_runs_one_running" ON "jira_history_backfill_runs"("status") WHERE "status" = 'running';
