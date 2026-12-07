-- Bug/defect attribution reads the issue reporter. raw_history has always
-- carried it, but the star schema had no column, so `use_jira_table_history=off`
-- (the `database` read mode) returned zero for every quality count.
--
-- Nullable and unbackfilled: existing rows read exactly as they do today until
-- a re-backfill populates them.
ALTER TABLE "jira_issues" ADD COLUMN "reporter_id" INTEGER;

ALTER TABLE "jira_issues"
  ADD CONSTRAINT "jira_issues_reporter_id_fkey"
  FOREIGN KEY ("reporter_id") REFERENCES "jira_users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "jira_issues_reporter_id_idx" ON "jira_issues"("reporter_id");
