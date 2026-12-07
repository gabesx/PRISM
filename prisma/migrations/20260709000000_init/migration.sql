-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "users" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'manager',
    "extra_permissions" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "performance_roles_scope" TEXT,
    "performance_tribes_scope" TEXT,
    "performance_jira_user_ids_scope" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "jira_users" (
    "id" SERIAL NOT NULL,
    "app_user_id" INTEGER,
    "jira_account_id" TEXT,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "role" TEXT,
    "level" TEXT,
    "tribe" TEXT,
    "squad" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "jira_users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "jira_projects" (
    "id" SERIAL NOT NULL,
    "jira_project_id" TEXT,
    "project_key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "jira_projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "jira_issue_types" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "jira_reference_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "jira_issue_types_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "jira_statuses" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "jira_reference_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "jira_statuses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "jira_priorities" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "jira_priorities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "jira_severities" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "jira_severities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "jira_services" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "jira_services_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "jira_issues" (
    "id" SERIAL NOT NULL,
    "issue_key" TEXT NOT NULL,
    "summary" TEXT,
    "created_date" TIMESTAMP(3),
    "project_id" INTEGER,
    "issue_type_id" INTEGER,
    "status_id" INTEGER,
    "priority_id" INTEGER,
    "severity_id" INTEGER,
    "service_id" INTEGER,
    "assignee_id" INTEGER,
    "engineer_id" INTEGER,
    "tester_id" INTEGER,
    "owner_id" INTEGER,
    "story_point" DOUBLE PRECISION,
    "estimated_story_point" DOUBLE PRECISION,
    "in_progress_duration_seconds" BIGINT,
    "updated_date" TIMESTAMP(3),
    "resolution_date" TIMESTAMP(3),
    "sprint_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "jira_issues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "jira_table_history" (
    "id" SERIAL NOT NULL,
    "issuekey" TEXT NOT NULL,
    "summary" TEXT,
    "created_date" TIMESTAMP(3),
    "updated_date" TIMESTAMP(3),
    "resolved_date" TIMESTAMP(3),
    "issuetype" TEXT,
    "status" TEXT,
    "status_category" TEXT,
    "priority" TEXT,
    "project" TEXT,
    "story_points" DOUBLE PRECISION,
    "story_point_estimate" DOUBLE PRECISION,
    "assignee" TEXT,
    "engineer_assignee" TEXT,
    "tester_assignee" TEXT,
    "owner" TEXT,
    "reporter" TEXT,
    "sprint" TEXT,
    "sprint_count_raw" TEXT,
    "chart_time_in_status" TEXT,
    "actual_start" TIMESTAMP(3),
    "actual_end" TIMESTAMP(3),
    "raw_payload" TEXT,
    "synced_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "jira_table_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "squad_roster_members" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "jira_account_id" TEXT,
    "division" TEXT NOT NULL,
    "tribe" TEXT,
    "squad" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "squad_roster_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "settings" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "settings_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER,
    "action" TEXT NOT NULL,
    "details" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "jira_users_jira_account_id_key" ON "jira_users"("jira_account_id");

-- CreateIndex
CREATE INDEX "jira_users_role_tribe_squad_idx" ON "jira_users"("role", "tribe", "squad");

-- CreateIndex
CREATE UNIQUE INDEX "jira_projects_jira_project_id_key" ON "jira_projects"("jira_project_id");

-- CreateIndex
CREATE UNIQUE INDEX "jira_projects_project_key_key" ON "jira_projects"("project_key");

-- CreateIndex
CREATE UNIQUE INDEX "jira_issue_types_name_key" ON "jira_issue_types"("name");

-- CreateIndex
CREATE INDEX "jira_issue_types_jira_reference_id_idx" ON "jira_issue_types"("jira_reference_id");

-- CreateIndex
CREATE UNIQUE INDEX "jira_statuses_name_key" ON "jira_statuses"("name");

-- CreateIndex
CREATE INDEX "jira_statuses_jira_reference_id_idx" ON "jira_statuses"("jira_reference_id");

-- CreateIndex
CREATE UNIQUE INDEX "jira_priorities_name_key" ON "jira_priorities"("name");

-- CreateIndex
CREATE UNIQUE INDEX "jira_severities_name_key" ON "jira_severities"("name");

-- CreateIndex
CREATE UNIQUE INDEX "jira_services_name_key" ON "jira_services"("name");

-- CreateIndex
CREATE UNIQUE INDEX "jira_issues_issue_key_key" ON "jira_issues"("issue_key");

-- CreateIndex
CREATE INDEX "jira_issues_created_date_idx" ON "jira_issues"("created_date");

-- CreateIndex
CREATE INDEX "jira_issues_updated_date_resolution_date_idx" ON "jira_issues"("updated_date", "resolution_date");

-- CreateIndex
CREATE INDEX "jira_issues_assignee_id_status_id_idx" ON "jira_issues"("assignee_id", "status_id");

-- CreateIndex
CREATE INDEX "jira_issues_engineer_id_tester_id_owner_id_idx" ON "jira_issues"("engineer_id", "tester_id", "owner_id");

-- CreateIndex
CREATE INDEX "jira_table_history_issuekey_synced_at_idx" ON "jira_table_history"("issuekey", "synced_at");

-- CreateIndex
CREATE UNIQUE INDEX "squad_roster_members_name_jira_account_id_key" ON "squad_roster_members"("name", "jira_account_id");

-- CreateIndex
CREATE INDEX "audit_logs_action_created_at_idx" ON "audit_logs"("action", "created_at");

-- AddForeignKey
ALTER TABLE "jira_users" ADD CONSTRAINT "jira_users_app_user_id_fkey" FOREIGN KEY ("app_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jira_issues" ADD CONSTRAINT "jira_issues_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "jira_projects"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jira_issues" ADD CONSTRAINT "jira_issues_issue_type_id_fkey" FOREIGN KEY ("issue_type_id") REFERENCES "jira_issue_types"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jira_issues" ADD CONSTRAINT "jira_issues_status_id_fkey" FOREIGN KEY ("status_id") REFERENCES "jira_statuses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jira_issues" ADD CONSTRAINT "jira_issues_priority_id_fkey" FOREIGN KEY ("priority_id") REFERENCES "jira_priorities"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jira_issues" ADD CONSTRAINT "jira_issues_severity_id_fkey" FOREIGN KEY ("severity_id") REFERENCES "jira_severities"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jira_issues" ADD CONSTRAINT "jira_issues_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "jira_services"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jira_issues" ADD CONSTRAINT "jira_issues_assignee_id_fkey" FOREIGN KEY ("assignee_id") REFERENCES "jira_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jira_issues" ADD CONSTRAINT "jira_issues_engineer_id_fkey" FOREIGN KEY ("engineer_id") REFERENCES "jira_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jira_issues" ADD CONSTRAINT "jira_issues_tester_id_fkey" FOREIGN KEY ("tester_id") REFERENCES "jira_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jira_issues" ADD CONSTRAINT "jira_issues_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "jira_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

