-- CreateTable
CREATE TABLE "workload_analysis_profiles" (
    "id" SERIAL NOT NULL,
    "jira_user_id" INTEGER NOT NULL,
    "departemen" TEXT NOT NULL DEFAULT '',
    "jabatan" TEXT NOT NULL DEFAULT '',
    "level" TEXT NOT NULL DEFAULT '',
    "remark" TEXT NOT NULL DEFAULT '',
    "creator" TEXT NOT NULL DEFAULT '',
    "verifier" TEXT NOT NULL DEFAULT '',
    "approver" TEXT NOT NULL DEFAULT '',
    "use_calendar" BOOLEAN NOT NULL DEFAULT false,
    "updated_by_user_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "workload_analysis_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workload_analysis_rows" (
    "id" SERIAL NOT NULL,
    "jira_user_id" INTEGER NOT NULL,
    "section_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "text" TEXT NOT NULL DEFAULT '',
    "hour" DOUBLE PRECISION,
    "remark" TEXT NOT NULL DEFAULT '',
    "source" TEXT NOT NULL DEFAULT 'manual',
    "updated_by_user_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "workload_analysis_rows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workload_analysis_project_hours" (
    "id" SERIAL NOT NULL,
    "jira_user_id" INTEGER NOT NULL,
    "year" INTEGER NOT NULL,
    "epic_name" TEXT NOT NULL,
    "hour" DOUBLE PRECISION,
    "remark" TEXT NOT NULL DEFAULT '',
    "updated_by_user_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "workload_analysis_project_hours_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "workload_analysis_profiles_jira_user_id_key" ON "workload_analysis_profiles"("jira_user_id");

-- CreateIndex
CREATE INDEX "workload_analysis_rows_section_id_idx" ON "workload_analysis_rows"("section_id");

-- CreateIndex
CREATE UNIQUE INDEX "workload_analysis_rows_jira_user_id_section_id_position_key" ON "workload_analysis_rows"("jira_user_id", "section_id", "position");

-- CreateIndex
CREATE INDEX "workload_analysis_project_hours_year_idx" ON "workload_analysis_project_hours"("year");

-- CreateIndex
CREATE UNIQUE INDEX "workload_analysis_project_hours_jira_user_id_year_epic_name_key" ON "workload_analysis_project_hours"("jira_user_id", "year", "epic_name");

-- AddForeignKey
ALTER TABLE "workload_analysis_profiles" ADD CONSTRAINT "workload_analysis_profiles_jira_user_id_fkey" FOREIGN KEY ("jira_user_id") REFERENCES "jira_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workload_analysis_rows" ADD CONSTRAINT "workload_analysis_rows_jira_user_id_fkey" FOREIGN KEY ("jira_user_id") REFERENCES "jira_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workload_analysis_project_hours" ADD CONSTRAINT "workload_analysis_project_hours_jira_user_id_fkey" FOREIGN KEY ("jira_user_id") REFERENCES "jira_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

