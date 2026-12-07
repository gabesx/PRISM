-- Phase 3A: Jira sprint and version metadata. Additive only: five new tables, no change to any existing table or row, no data copied.
-- Rollback is described in the Stage 3A notes (remove the five new tables, children first); it is not part of the migration.

-- CreateTable
CREATE TABLE "jira_sprints" (
    "jira_sprint_id" INTEGER NOT NULL,
    "board_id" INTEGER,
    "name" TEXT NOT NULL,
    "state" VARCHAR(10) NOT NULL,
    "goal" TEXT,
    "start_at" TIMESTAMPTZ(3),
    "end_at" TIMESTAMPTZ(3),
    "complete_at" TIMESTAMPTZ(3),
    "first_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "jira_sprints_pkey" PRIMARY KEY ("jira_sprint_id"),
    CONSTRAINT "jira_sprints_state_check" CHECK ("state" IN ('future', 'active', 'closed'))
);

-- CreateTable
CREATE TABLE "jira_issue_identity" (
    "jira_issue_id" BIGINT NOT NULL,
    "issue_key" TEXT NOT NULL,
    "project_key" TEXT,
    "first_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "jira_issue_identity_pkey" PRIMARY KEY ("jira_issue_id")
);

-- CreateTable
CREATE TABLE "jira_issue_sprints" (
    "jira_issue_id" BIGINT NOT NULL,
    "jira_sprint_id" INTEGER NOT NULL,
    "is_current" BOOLEAN NOT NULL DEFAULT true,
    "first_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "left_seen_at" TIMESTAMPTZ(3),

    CONSTRAINT "jira_issue_sprints_pkey" PRIMARY KEY ("jira_issue_id","jira_sprint_id")
);

-- CreateTable
CREATE TABLE "jira_versions" (
    "jira_version_id" INTEGER NOT NULL,
    "jira_project_id" INTEGER,
    "project_key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "released" BOOLEAN NOT NULL DEFAULT false,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "start_date" DATE,
    "release_date" DATE,
    "first_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "jira_versions_pkey" PRIMARY KEY ("jira_version_id")
);

-- CreateTable
CREATE TABLE "jira_issue_versions" (
    "jira_issue_id" BIGINT NOT NULL,
    "jira_version_id" INTEGER NOT NULL,
    "is_current" BOOLEAN NOT NULL DEFAULT true,
    "first_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "left_seen_at" TIMESTAMPTZ(3),

    CONSTRAINT "jira_issue_versions_pkey" PRIMARY KEY ("jira_issue_id","jira_version_id")
);

-- CreateIndex
CREATE INDEX "jira_sprints_state_idx" ON "jira_sprints"("state");

-- CreateIndex
CREATE INDEX "jira_sprints_board_id_idx" ON "jira_sprints"("board_id");

-- CreateIndex
CREATE INDEX "jira_sprints_start_at_idx" ON "jira_sprints"("start_at");

-- CreateIndex
CREATE INDEX "jira_issue_identity_issue_key_idx" ON "jira_issue_identity"("issue_key");

-- CreateIndex
CREATE INDEX "jira_issue_identity_project_key_idx" ON "jira_issue_identity"("project_key");

-- CreateIndex
CREATE INDEX "jira_issue_sprints_jira_sprint_id_is_current_idx" ON "jira_issue_sprints"("jira_sprint_id", "is_current");

-- CreateIndex
CREATE INDEX "jira_versions_project_key_idx" ON "jira_versions"("project_key");

-- CreateIndex
CREATE INDEX "jira_versions_jira_project_id_idx" ON "jira_versions"("jira_project_id");

-- CreateIndex
CREATE INDEX "jira_issue_versions_jira_version_id_is_current_idx" ON "jira_issue_versions"("jira_version_id", "is_current");

-- AddForeignKey
ALTER TABLE "jira_issue_sprints" ADD CONSTRAINT "jira_issue_sprints_jira_issue_id_fkey" FOREIGN KEY ("jira_issue_id") REFERENCES "jira_issue_identity"("jira_issue_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jira_issue_sprints" ADD CONSTRAINT "jira_issue_sprints_jira_sprint_id_fkey" FOREIGN KEY ("jira_sprint_id") REFERENCES "jira_sprints"("jira_sprint_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jira_issue_versions" ADD CONSTRAINT "jira_issue_versions_jira_issue_id_fkey" FOREIGN KEY ("jira_issue_id") REFERENCES "jira_issue_identity"("jira_issue_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jira_issue_versions" ADD CONSTRAINT "jira_issue_versions_jira_version_id_fkey" FOREIGN KEY ("jira_version_id") REFERENCES "jira_versions"("jira_version_id") ON DELETE CASCADE ON UPDATE CASCADE;
