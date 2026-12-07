-- People · Bug & Defects breakdowns: epic/parent, labels (AC split), service.
-- All columns nullable + additive; existing rows and queries are unaffected.

ALTER TABLE "jira_issues" ADD COLUMN "parent_key" TEXT;
ALTER TABLE "jira_issues" ADD COLUMN "parent_summary" TEXT;
ALTER TABLE "jira_issues" ADD COLUMN "parent_type" TEXT;
ALTER TABLE "jira_issues" ADD COLUMN "labels" TEXT;

ALTER TABLE "jira_table_history" ADD COLUMN "service" TEXT;
ALTER TABLE "jira_table_history" ADD COLUMN "parent" TEXT;
ALTER TABLE "jira_table_history" ADD COLUMN "parent_summary" TEXT;
ALTER TABLE "jira_table_history" ADD COLUMN "parent_type" TEXT;
ALTER TABLE "jira_table_history" ADD COLUMN "labels" TEXT;
