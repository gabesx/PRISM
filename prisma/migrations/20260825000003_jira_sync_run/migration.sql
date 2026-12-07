-- DropTable
-- Replaced by jira_sync_runs below, which gives run history in addition to
-- the mutex this table only provided.
DROP TABLE IF EXISTS "jira_sync_lock";

-- CreateTable
CREATE TABLE "jira_sync_runs" (
    "id" SERIAL NOT NULL,
    "mode" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL,
    "finished_at" TIMESTAMP(3),
    "summary" TEXT,
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "jira_sync_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "jira_sync_runs_status_started_at_idx" ON "jira_sync_runs"("status", "started_at");

-- CreateIndex
-- Partial unique index: at most one row may have status = 'running' at a
-- time, mirroring scm_sync_runs_single_running.
CREATE UNIQUE INDEX "jira_sync_runs_single_running" ON "jira_sync_runs"("status") WHERE "status" = 'running';
