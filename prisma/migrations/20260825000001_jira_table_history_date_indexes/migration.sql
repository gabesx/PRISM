-- CreateIndex
CREATE INDEX "jira_table_history_created_date_idx" ON "jira_table_history"("created_date");

-- CreateIndex
CREATE INDEX "jira_table_history_updated_date_resolved_date_idx" ON "jira_table_history"("updated_date", "resolved_date");
