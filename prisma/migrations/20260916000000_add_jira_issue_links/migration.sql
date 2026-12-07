-- CreateTable
CREATE TABLE "jira_issue_links" (
    "id" SERIAL NOT NULL,
    "from_key" TEXT NOT NULL,
    "to_key" TEXT NOT NULL,
    "link_type" TEXT NOT NULL,
    "outward_label" TEXT NOT NULL,
    "inward_label" TEXT NOT NULL,
    "synced_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "jira_issue_links_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "jira_issue_links_from_key_idx" ON "jira_issue_links"("from_key");

-- CreateIndex
CREATE INDEX "jira_issue_links_to_key_idx" ON "jira_issue_links"("to_key");

-- CreateIndex
CREATE UNIQUE INDEX "jira_issue_links_from_key_to_key_link_type_key" ON "jira_issue_links"("from_key", "to_key", "link_type");
