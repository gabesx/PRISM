-- Jira-confirmed deletion tracking for the QA Defect Tracker.
--
-- jira_issues.deleted_at already exists, but it means "archived: absent from raw history" (set only by `backfill --reset`) and ~30
-- readers depend on that meaning, so it is NOT reused. These three columns are separate and describe what Jira itself says:
--   jira_deleted_at     NULL = active. Set when a reconciliation CONFIRMED the issue no longer exists in Jira (never from a
--                       sync response simply omitting it). Cleared again if Jira shows the issue again.
--   jira_verified_at    when Jira last answered authoritatively about this issue (exists or missing); NULL = never verified.
--   jira_missing_since  first time a check found it missing. A deletion is confirmed only by a later check, at least a day on,
--                       that again finds it missing; any sighting clears this.
--
-- All nullable, no default, no backfill: a metadata-only change (no table rewrite), every existing row reads as active and
-- unverified exactly as today. No row is removed; the issue, its relationships and its history all stay.
ALTER TABLE "jira_issues" ADD COLUMN "jira_deleted_at" TIMESTAMP(3);
ALTER TABLE "jira_issues" ADD COLUMN "jira_verified_at" TIMESTAMP(3);
ALTER TABLE "jira_issues" ADD COLUMN "jira_missing_since" TIMESTAMP(3);

-- Active-vs-gone filtering for the tracker tabs, and the reconciliation queue (least recently verified first).
CREATE INDEX "jira_issues_jira_deleted_at_idx" ON "jira_issues"("jira_deleted_at");
CREATE INDEX "jira_issues_jira_verified_at_id_idx" ON "jira_issues"("jira_verified_at", "id");
