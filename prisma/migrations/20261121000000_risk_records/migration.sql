-- Phase 4D: risk records and their event trail. Additive only: two new tables, no existing table or row changes.
-- Rollback (not part of the migration): drop risk_events, then risk_records.

-- CreateTable
CREATE TABLE "risk_records" (
    "id" SERIAL NOT NULL,
    "dedupe_key" VARCHAR(200) NOT NULL,
    "rule_id" VARCHAR(40) NOT NULL,
    "scope_type" VARCHAR(16) NOT NULL,
    "scope_name" VARCHAR(100) NOT NULL,
    "severity" VARCHAR(16) NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'open',
    "value" DOUBLE PRECISION,
    "threshold" DOUBLE PRECISION NOT NULL,
    "unit" VARCHAR(16) NOT NULL,
    "explanation" TEXT NOT NULL,
    "evidence" JSONB NOT NULL,
    "evaluation_period" VARCHAR(100) NOT NULL,
    "data_as_of" DATE NOT NULL,
    "data_age_hours" DOUBLE PRECISION,
    "recommendation" TEXT NOT NULL,
    "occurrences" INTEGER NOT NULL DEFAULT 1,
    "version" INTEGER NOT NULL DEFAULT 1,
    "dismissed_reason" VARCHAR(500),
    "handled_by_user_id" INTEGER,
    "handled_at" TIMESTAMPTZ(3),
    "first_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(3),

    CONSTRAINT "risk_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "risk_events" (
    "id" SERIAL NOT NULL,
    "risk_id" INTEGER NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor_user_id" INTEGER,
    "kind" VARCHAR(24) NOT NULL,
    "from_status" VARCHAR(16),
    "to_status" VARCHAR(16),
    "from_severity" VARCHAR(16),
    "to_severity" VARCHAR(16),
    "note" VARCHAR(500),

    CONSTRAINT "risk_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "risk_records_scope_name_status_idx" ON "risk_records"("scope_name", "status");

-- CreateIndex
CREATE INDEX "risk_records_rule_id_status_idx" ON "risk_records"("rule_id", "status");

-- CreateIndex
CREATE INDEX "risk_events_risk_id_at_idx" ON "risk_events"("risk_id", "at");

-- AddForeignKey
ALTER TABLE "risk_events" ADD CONSTRAINT "risk_events_risk_id_fkey" FOREIGN KEY ("risk_id") REFERENCES "risk_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- One LIVE (not resolved) record per rule and scope: repeated evaluations update it instead of adding duplicates, even when two run at once.
CREATE UNIQUE INDEX "risk_records_live_dedupe_key" ON "risk_records"("dedupe_key") WHERE "status" <> 'resolved';

ALTER TABLE "risk_records"
  ADD CONSTRAINT "risk_records_status_check" CHECK ("status" IN ('open', 'acknowledged', 'dismissed', 'resolved')),
  ADD CONSTRAINT "risk_records_severity_check" CHECK ("severity" IN ('informational', 'warning', 'critical')),
  ADD CONSTRAINT "risk_records_dismissed_reason_check" CHECK ("status" <> 'dismissed' OR ("dismissed_reason" IS NOT NULL AND length(btrim("dismissed_reason")) >= 10)),
  ADD CONSTRAINT "risk_records_resolved_check" CHECK (("status" = 'resolved') = ("resolved_at" IS NOT NULL));

ALTER TABLE "risk_events"
  ADD CONSTRAINT "risk_events_kind_check" CHECK ("kind" IN ('raised', 'updated', 'severity_changed', 'acknowledged', 'dismissed', 'resolved', 'reopened'));
