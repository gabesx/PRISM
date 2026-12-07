-- CreateTable
CREATE TABLE "workload_person_merges" (
    "id" SERIAL NOT NULL,
    "alias_jira_user_id" INTEGER NOT NULL,
    "primary_jira_user_id" INTEGER NOT NULL,
    "created_by_user_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workload_person_merges_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "workload_person_merges_alias_jira_user_id_key" ON "workload_person_merges"("alias_jira_user_id");

-- CreateIndex
CREATE INDEX "workload_person_merges_primary_jira_user_id_idx" ON "workload_person_merges"("primary_jira_user_id");

-- AddForeignKey
ALTER TABLE "workload_person_merges" ADD CONSTRAINT "workload_person_merges_alias_jira_user_id_fkey" FOREIGN KEY ("alias_jira_user_id") REFERENCES "jira_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workload_person_merges" ADD CONSTRAINT "workload_person_merges_primary_jira_user_id_fkey" FOREIGN KEY ("primary_jira_user_id") REFERENCES "jira_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- An account is never merged into itself.
ALTER TABLE "workload_person_merges" ADD CONSTRAINT "workload_person_merges_not_self_check" CHECK ("alias_jira_user_id" <> "primary_jira_user_id");
