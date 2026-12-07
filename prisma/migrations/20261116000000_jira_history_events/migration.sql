-- Phase 3B-1: Jira changelog events. Additive only: three new tables, no change to any existing table or row.
-- event_at is Jira's own history timestamp; captured_at is when this app stored it. Nothing here is ever removed implicitly.


-- CreateTable
CREATE TABLE "jira_issue_sprint_events" (
    "id" BIGSERIAL NOT NULL,
    "jira_issue_id" BIGINT NOT NULL,
    "jira_sprint_id" INTEGER NOT NULL,
    "history_id" BIGINT NOT NULL,
    "action" VARCHAR(7) NOT NULL,
    "event_at" TIMESTAMPTZ(3) NOT NULL,
    "source" VARCHAR(24) NOT NULL,
    "captured_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "jira_issue_sprint_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "jira_issue_sprint_events_action_check" CHECK ("action" IN ('added', 'removed')),
    CONSTRAINT "jira_issue_sprint_events_source_check" CHECK ("source" IN ('changelog_endpoint', 'changelog_expand'))
);

-- CreateTable
CREATE TABLE "jira_issue_field_events" (
    "id" BIGSERIAL NOT NULL,
    "jira_issue_id" BIGINT NOT NULL,
    "history_id" BIGINT NOT NULL,
    "item_index" SMALLINT NOT NULL,
    "field_key" VARCHAR(24) NOT NULL,
    "from_value" TEXT,
    "to_value" TEXT,
    "event_at" TIMESTAMPTZ(3) NOT NULL,
    "source" VARCHAR(24) NOT NULL,
    "captured_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "jira_issue_field_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "jira_issue_field_events_field_check" CHECK ("field_key" IN ('status', 'resolution', 'story_points', 'story_point_estimate')),
    CONSTRAINT "jira_issue_field_events_source_check" CHECK ("source" IN ('changelog_endpoint', 'changelog_expand'))
);

-- CreateTable
CREATE TABLE "jira_issue_history_coverage" (
    "jira_issue_id" BIGINT NOT NULL,
    "status" VARCHAR(12) NOT NULL,
    "histories_total" INTEGER,
    "histories_fetched" INTEGER NOT NULL,
    "source" VARCHAR(24) NOT NULL,
    "last_error" TEXT,
    "captured_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "jira_issue_history_coverage_pkey" PRIMARY KEY ("jira_issue_id"),
    CONSTRAINT "jira_issue_history_coverage_status_check" CHECK ("status" IN ('complete', 'partial', 'unavailable')),
    CONSTRAINT "jira_issue_history_coverage_source_check" CHECK ("source" IN ('changelog_endpoint', 'changelog_expand'))
);

-- CreateIndex
CREATE INDEX "jira_issue_sprint_events_jira_sprint_id_event_at_idx" ON "jira_issue_sprint_events"("jira_sprint_id", "event_at");

-- CreateIndex
CREATE INDEX "jira_issue_sprint_events_jira_issue_id_event_at_idx" ON "jira_issue_sprint_events"("jira_issue_id", "event_at");

-- CreateIndex
CREATE UNIQUE INDEX "jira_issue_sprint_events_jira_issue_id_history_id_jira_spri_key" ON "jira_issue_sprint_events"("jira_issue_id", "history_id", "jira_sprint_id", "action");

-- CreateIndex
CREATE INDEX "jira_issue_field_events_jira_issue_id_field_key_event_at_idx" ON "jira_issue_field_events"("jira_issue_id", "field_key", "event_at");

-- CreateIndex
CREATE UNIQUE INDEX "jira_issue_field_events_jira_issue_id_history_id_item_index_key" ON "jira_issue_field_events"("jira_issue_id", "history_id", "item_index", "field_key");

-- CreateIndex
CREATE INDEX "jira_issue_history_coverage_status_idx" ON "jira_issue_history_coverage"("status");

-- AddForeignKey
ALTER TABLE "jira_issue_sprint_events" ADD CONSTRAINT "jira_issue_sprint_events_jira_issue_id_fkey" FOREIGN KEY ("jira_issue_id") REFERENCES "jira_issue_identity"("jira_issue_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jira_issue_field_events" ADD CONSTRAINT "jira_issue_field_events_jira_issue_id_fkey" FOREIGN KEY ("jira_issue_id") REFERENCES "jira_issue_identity"("jira_issue_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jira_issue_history_coverage" ADD CONSTRAINT "jira_issue_history_coverage_jira_issue_id_fkey" FOREIGN KEY ("jira_issue_id") REFERENCES "jira_issue_identity"("jira_issue_id") ON DELETE CASCADE ON UPDATE CASCADE;

