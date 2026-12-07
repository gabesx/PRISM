-- AlterTable: the key an issue was moved to (NULL = not moved). Additive, nullable, no default: nothing to backfill, no table rewrite.
ALTER TABLE "jira_issues" ADD COLUMN "jira_moved_to_key" TEXT;
