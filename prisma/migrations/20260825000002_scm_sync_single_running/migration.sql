-- Clean up any orphaned "running" rows before adding the constraint that
-- prevents more than one at a time. A genuinely in-flight run wouldn't
-- survive a deploy anyway, so anything still "running" here is stale.
UPDATE "scm_sync_runs"
SET "status" = 'failed', "finished_at" = CURRENT_TIMESTAMP, "error" = 'orphaned: superseded by concurrency-lock migration'
WHERE "status" = 'running';

-- CreateIndex
-- Partial unique index: at most one row may have status = 'running' at a
-- time, so cron, the local ticker, and a manual sync trigger can't overlap.
CREATE UNIQUE INDEX "scm_sync_runs_single_running" ON "scm_sync_runs"("status") WHERE "status" = 'running';
