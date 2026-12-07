-- CreateTable
CREATE TABLE "quality_source_mappings" (
    "id" SERIAL NOT NULL,
    "kind" VARCHAR(32) NOT NULL,
    "value" VARCHAR(120) NOT NULL,
    "created_by_user_id" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quality_source_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quality_evidence_refs" (
    "id" SERIAL NOT NULL,
    "subject_key" VARCHAR(40) NOT NULL,
    "source_key" VARCHAR(40) NOT NULL,
    "evidence_kind" VARCHAR(16) NOT NULL,
    "link_type" VARCHAR(80) NOT NULL,
    "state" VARCHAR(12) NOT NULL,
    "executed_at" TIMESTAMPTZ(3),
    "first_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_run_id" INTEGER,

    CONSTRAINT "quality_evidence_refs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quality_execution_snapshots" (
    "id" SERIAL NOT NULL,
    "scope_kind" VARCHAR(16) NOT NULL,
    "scope_ref" VARCHAR(80) NOT NULL,
    "test_type" VARCHAR(40) NOT NULL DEFAULT '',
    "taken_at" DATE NOT NULL,
    "planned" INTEGER,
    "executed" INTEGER,
    "passed" INTEGER,
    "failed" INTEGER,
    "blocked" INTEGER,
    "skipped" INTEGER,
    "evidence" VARCHAR(16) NOT NULL,
    "source" VARCHAR(40) NOT NULL,
    "ingested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quality_execution_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quality_release_links" (
    "id" SERIAL NOT NULL,
    "release_version_id" INTEGER NOT NULL,
    "ref_kind" VARCHAR(16) NOT NULL,
    "ref_key" VARCHAR(40) NOT NULL,
    "evidence" VARCHAR(16) NOT NULL,
    "created_by_user_id" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quality_release_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quality_defect_classifications" (
    "id" SERIAL NOT NULL,
    "defect_key" VARCHAR(40) NOT NULL,
    "stage" VARCHAR(20) NOT NULL,
    "production_impact" VARCHAR(12) NOT NULL,
    "release_version_id" INTEGER,
    "basis" VARCHAR(500) NOT NULL,
    "decided_by_user_id" INTEGER NOT NULL,
    "decided_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "superseded_at" TIMESTAMPTZ(3),

    CONSTRAINT "quality_defect_classifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quality_metric_snapshots" (
    "id" SERIAL NOT NULL,
    "scope_kind" VARCHAR(16) NOT NULL,
    "scope_ref" VARCHAR(100) NOT NULL,
    "metric" VARCHAR(40) NOT NULL,
    "period_from" DATE,
    "period_to" DATE,
    "value" JSONB NOT NULL,
    "evidence" VARCHAR(16) NOT NULL,
    "inputs_hash" VARCHAR(64) NOT NULL,
    "taken_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "taken_by_user_id" INTEGER,

    CONSTRAINT "quality_metric_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quality_sync_runs" (
    "id" SERIAL NOT NULL,
    "dataset" VARCHAR(24) NOT NULL,
    "mode" VARCHAR(12) NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "row_budget" INTEGER NOT NULL,
    "checkpoint" JSONB,
    "counters" JSONB NOT NULL DEFAULT '{}',
    "last_error" VARCHAR(500),
    "created_by_user_id" INTEGER,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "heartbeat_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),

    CONSTRAINT "quality_sync_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quality_source_coverage" (
    "id" SERIAL NOT NULL,
    "scope_key" VARCHAR(60) NOT NULL,
    "dataset" VARCHAR(24) NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "covered_from" TIMESTAMPTZ(3),
    "covered_to" TIMESTAMPTZ(3),
    "last_success_at" TIMESTAMPTZ(3),
    "last_attempt_at" TIMESTAMPTZ(3),
    "item_count" INTEGER NOT NULL DEFAULT 0,
    "note" VARCHAR(300),

    CONSTRAINT "quality_source_coverage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "quality_source_mappings_kind_value_key" ON "quality_source_mappings"("kind", "value");

-- CreateIndex
CREATE INDEX "quality_evidence_refs_subject_key_idx" ON "quality_evidence_refs"("subject_key");

-- CreateIndex
CREATE INDEX "quality_evidence_refs_executed_at_idx" ON "quality_evidence_refs"("executed_at");

-- CreateIndex
CREATE UNIQUE INDEX "quality_evidence_refs_source_key_subject_key_evidence_kind_key" ON "quality_evidence_refs"("source_key", "subject_key", "evidence_kind");

-- CreateIndex
CREATE INDEX "quality_execution_snapshots_scope_kind_scope_ref_idx" ON "quality_execution_snapshots"("scope_kind", "scope_ref");

-- CreateIndex
CREATE UNIQUE INDEX "quality_execution_snapshots_scope_kind_scope_ref_test_type__key" ON "quality_execution_snapshots"("scope_kind", "scope_ref", "test_type", "taken_at");

-- CreateIndex
CREATE INDEX "quality_release_links_ref_key_idx" ON "quality_release_links"("ref_key");

-- CreateIndex
CREATE UNIQUE INDEX "quality_release_links_release_version_id_ref_kind_ref_key_key" ON "quality_release_links"("release_version_id", "ref_kind", "ref_key");

-- CreateIndex
CREATE INDEX "quality_defect_classifications_defect_key_idx" ON "quality_defect_classifications"("defect_key");

-- CreateIndex
CREATE INDEX "quality_defect_classifications_stage_idx" ON "quality_defect_classifications"("stage");

-- CreateIndex
CREATE INDEX "quality_metric_snapshots_scope_kind_scope_ref_taken_at_idx" ON "quality_metric_snapshots"("scope_kind", "scope_ref", "taken_at");

-- CreateIndex
CREATE UNIQUE INDEX "quality_metric_snapshots_scope_kind_scope_ref_metric_inputs_key" ON "quality_metric_snapshots"("scope_kind", "scope_ref", "metric", "inputs_hash");

-- CreateIndex
CREATE INDEX "quality_sync_runs_dataset_started_at_idx" ON "quality_sync_runs"("dataset", "started_at");

-- CreateIndex
CREATE UNIQUE INDEX "quality_source_coverage_scope_key_dataset_key" ON "quality_source_coverage"("scope_key", "dataset");

-- AddForeignKey
ALTER TABLE "quality_release_links" ADD CONSTRAINT "quality_release_links_release_version_id_fkey" FOREIGN KEY ("release_version_id") REFERENCES "jira_versions"("jira_version_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quality_defect_classifications" ADD CONSTRAINT "quality_defect_classifications_release_version_id_fkey" FOREIGN KEY ("release_version_id") REFERENCES "jira_versions"("jira_version_id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ---------- Integrity rules the application also enforces (belt and braces) ----------
ALTER TABLE "quality_source_mappings" ADD CONSTRAINT "quality_source_mappings_kind_ck" CHECK ("kind" IN ('requirement_type', 'test_type', 'test_execution_type', 'defect_type', 'release_tracker_type', 'link_tests', 'link_defect_found', 'link_incident', 'severity_critical', 'label_production_impact', 'label_known_accepted'));
ALTER TABLE "quality_evidence_refs" ADD CONSTRAINT "quality_evidence_refs_kind_ck" CHECK ("evidence_kind" IN ('test_execution', 'test_case'));
ALTER TABLE "quality_evidence_refs" ADD CONSTRAINT "quality_evidence_refs_state_ck" CHECK ("state" IN ('planned', 'executed', 'cancelled', 'unknown'));
ALTER TABLE "quality_execution_snapshots" ADD CONSTRAINT "quality_execution_snapshots_scope_ck" CHECK ("scope_kind" IN ('test_report', 'external_run'));
ALTER TABLE "quality_execution_snapshots" ADD CONSTRAINT "quality_execution_snapshots_evidence_ck" CHECK ("evidence" IN ('reported', 'observed'));
ALTER TABLE "quality_execution_snapshots" ADD CONSTRAINT "quality_execution_snapshots_counts_ck" CHECK (
  coalesce("planned", 0) >= 0 AND coalesce("executed", 0) >= 0 AND coalesce("passed", 0) >= 0 AND coalesce("failed", 0) >= 0 AND coalesce("blocked", 0) >= 0 AND coalesce("skipped", 0) >= 0);
-- Executed can never exceed planned, and passed + failed can never exceed executed, when the source gave both numbers.
ALTER TABLE "quality_execution_snapshots" ADD CONSTRAINT "quality_execution_snapshots_order_ck" CHECK (
  ("planned" IS NULL OR "executed" IS NULL OR "executed" <= "planned") AND ("executed" IS NULL OR "passed" IS NULL OR "failed" IS NULL OR "passed" + "failed" <= "executed"));
ALTER TABLE "quality_release_links" ADD CONSTRAINT "quality_release_links_kind_ck" CHECK ("ref_kind" IN ('test_execution', 'defect'));
ALTER TABLE "quality_release_links" ADD CONSTRAINT "quality_release_links_evidence_ck" CHECK ("evidence" IN ('fix_version', 'link', 'explicit'));
ALTER TABLE "quality_defect_classifications" ADD CONSTRAINT "quality_defect_classifications_stage_ck" CHECK ("stage" IN ('pre_release', 'known_accepted', 'post_release', 'production_escape'));
ALTER TABLE "quality_defect_classifications" ADD CONSTRAINT "quality_defect_classifications_impact_ck" CHECK ("production_impact" IN ('confirmed', 'none', 'unknown'));
ALTER TABLE "quality_defect_classifications" ADD CONSTRAINT "quality_defect_classifications_basis_ck" CHECK (char_length(btrim("basis")) >= 10);
-- A confirmed production escape needs confirmed production impact AND a release (the exposure window). The person and the written basis are NOT NULL / checked above.
ALTER TABLE "quality_defect_classifications" ADD CONSTRAINT "quality_defect_classifications_escape_ck" CHECK ("stage" <> 'production_escape' OR ("production_impact" = 'confirmed' AND "release_version_id" IS NOT NULL));
-- A defect with confirmed production impact cannot be filed as pre-release.
ALTER TABLE "quality_defect_classifications" ADD CONSTRAINT "quality_defect_classifications_pre_ck" CHECK ("stage" <> 'pre_release' OR "production_impact" <> 'confirmed');
-- One current classification per defect.
CREATE UNIQUE INDEX "quality_defect_classifications_current" ON "quality_defect_classifications" ("defect_key") WHERE "superseded_at" IS NULL;
ALTER TABLE "quality_metric_snapshots" ADD CONSTRAINT "quality_metric_snapshots_scope_ck" CHECK ("scope_kind" IN ('release', 'project', 'squad'));
ALTER TABLE "quality_metric_snapshots" ADD CONSTRAINT "quality_metric_snapshots_evidence_ck" CHECK ("evidence" IN ('observed', 'reconstructed', 'inferred', 'incomplete', 'reported', 'unavailable'));
ALTER TABLE "quality_metric_snapshots" ADD CONSTRAINT "quality_metric_snapshots_period_ck" CHECK ("period_from" IS NULL OR "period_to" IS NULL OR "period_to" >= "period_from");
ALTER TABLE "quality_sync_runs" ADD CONSTRAINT "quality_sync_runs_dataset_ck" CHECK ("dataset" IN ('evidence_refs', 'execution_snapshots'));
ALTER TABLE "quality_sync_runs" ADD CONSTRAINT "quality_sync_runs_mode_ck" CHECK ("mode" IN ('execute', 'dry_run'));
ALTER TABLE "quality_sync_runs" ADD CONSTRAINT "quality_sync_runs_status_ck" CHECK ("status" IN ('running', 'completed', 'paused', 'failed', 'dry_run_done'));
ALTER TABLE "quality_sync_runs" ADD CONSTRAINT "quality_sync_runs_budget_ck" CHECK ("row_budget" BETWEEN 1 AND 200000);
CREATE UNIQUE INDEX "quality_sync_runs_one_running" ON "quality_sync_runs" ("dataset") WHERE "status" = 'running';
ALTER TABLE "quality_source_coverage" ADD CONSTRAINT "quality_source_coverage_status_ck" CHECK ("status" IN ('complete', 'partial', 'failed', 'unavailable'));
ALTER TABLE "quality_source_coverage" ADD CONSTRAINT "quality_source_coverage_dataset_ck" CHECK ("dataset" IN ('jira_links', 'test_executions', 'defects', 'history', 'test_reports', 'test_results'));

-- Historical snapshots are immutable: a published release picture must not change when Jira changes later. Corrections are a NEW row.
CREATE FUNCTION quality_snapshots_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% rows are append-only', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER quality_metric_snapshots_immutable BEFORE UPDATE OR DELETE ON "quality_metric_snapshots" FOR EACH ROW EXECUTE FUNCTION quality_snapshots_immutable();
CREATE TRIGGER quality_execution_snapshots_immutable BEFORE UPDATE OR DELETE ON "quality_execution_snapshots" FOR EACH ROW EXECUTE FUNCTION quality_snapshots_immutable();
