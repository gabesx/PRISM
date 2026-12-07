-- Add severity to the raw Jira history snapshot (customfield_10069).
ALTER TABLE "jira_table_history" ADD COLUMN "severity" TEXT;
