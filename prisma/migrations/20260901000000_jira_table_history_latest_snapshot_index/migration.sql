-- Serves the "latest snapshot per issue" subquery in issues.ts
-- (`WHERE id IN (SELECT MAX(id) FROM jira_table_history GROUP BY issuekey)`),
-- which was seq-scanning the whole table on every cache miss. With this index
-- the planner switches to a GroupAggregate over an index-only scan.
--
-- Plain CREATE INDEX (not CONCURRENTLY): prisma migrate runs each migration in
-- a transaction, which CONCURRENTLY cannot join. It takes a write lock on
-- jira_table_history for the duration of the build — seconds at the retention
-- sizes this table is pruned to, and syncs are the only writers.

-- CreateIndex
CREATE INDEX "jira_table_history_issuekey_id_idx" ON "jira_table_history"("issuekey", "id");
