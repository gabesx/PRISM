-- Phase 3D: explicit mapping from a Jira version to a Test Completion Report. Additive only: one new table, no change to any existing row.
-- Removing a version or a report removes only the link row, never the other side.

-- CreateTable
CREATE TABLE "jira_version_report_links" (
    "id" SERIAL NOT NULL,
    "jira_version_id" INTEGER NOT NULL,
    "test_report_id" INTEGER NOT NULL,
    "linked_by_user_id" INTEGER,
    "linked_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "jira_version_report_links_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "jira_version_report_links_jira_version_id_key" ON "jira_version_report_links"("jira_version_id");

-- CreateIndex
CREATE INDEX "jira_version_report_links_test_report_id_idx" ON "jira_version_report_links"("test_report_id");

-- AddForeignKey
ALTER TABLE "jira_version_report_links" ADD CONSTRAINT "jira_version_report_links_jira_version_id_fkey" FOREIGN KEY ("jira_version_id") REFERENCES "jira_versions"("jira_version_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jira_version_report_links" ADD CONSTRAINT "jira_version_report_links_test_report_id_fkey" FOREIGN KEY ("test_report_id") REFERENCES "test_reports"("id") ON DELETE CASCADE ON UPDATE CASCADE;
