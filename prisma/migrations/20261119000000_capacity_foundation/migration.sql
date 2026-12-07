-- Phase 4A: capacity planning inputs. Additive only: five new tables, no change to any existing table or row, no data copied or inferred.
-- Rollback (not part of the migration): drop capacity_snapshots, capacity_adjustments, capacity_holidays, capacity_schedules, capacity_memberships.

-- CreateTable
CREATE TABLE "capacity_memberships" (
    "id" SERIAL NOT NULL,
    "jira_user_id" INTEGER NOT NULL,
    "squad" VARCHAR(100) NOT NULL,
    "allocation_pct" INTEGER NOT NULL,
    "valid_from" DATE NOT NULL,
    "valid_to" DATE,
    "source" VARCHAR(40) NOT NULL DEFAULT 'manual',
    "note" VARCHAR(200),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by_user_id" INTEGER,
    "updated_by_user_id" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "capacity_memberships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "capacity_schedules" (
    "id" SERIAL NOT NULL,
    "jira_user_id" INTEGER NOT NULL,
    "hours_per_day" DOUBLE PRECISION NOT NULL,
    "work_days" INTEGER[],
    "holiday_region" VARCHAR(16),
    "valid_from" DATE NOT NULL,
    "valid_to" DATE,
    "source" VARCHAR(40) NOT NULL DEFAULT 'manual',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by_user_id" INTEGER,
    "updated_by_user_id" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "capacity_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "capacity_holidays" (
    "id" SERIAL NOT NULL,
    "region" VARCHAR(16) NOT NULL,
    "on_date" DATE NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "source" VARCHAR(40) NOT NULL DEFAULT 'manual',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "capacity_holidays_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "capacity_adjustments" (
    "id" SERIAL NOT NULL,
    "jira_user_id" INTEGER NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "hours" DOUBLE PRECISION NOT NULL,
    "basis" VARCHAR(10) NOT NULL DEFAULT 'total',
    "squad" VARCHAR(100),
    "project_key" VARCHAR(20),
    "label" VARCHAR(100),
    "justification" VARCHAR(500),
    "source" VARCHAR(40) NOT NULL DEFAULT 'manual',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by_user_id" INTEGER,
    "updated_by_user_id" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "capacity_adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "capacity_snapshots" (
    "id" SERIAL NOT NULL,
    "squad" VARCHAR(100) NOT NULL,
    "period_start" DATE NOT NULL,
    "period_end" DATE NOT NULL,
    "inputs_hash" VARCHAR(64) NOT NULL,
    "complete" BOOLEAN NOT NULL,
    "payload" JSONB NOT NULL,
    "created_by_user_id" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "capacity_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "capacity_memberships_squad_valid_from_idx" ON "capacity_memberships"("squad", "valid_from");

-- CreateIndex
CREATE UNIQUE INDEX "capacity_memberships_jira_user_id_squad_valid_from_key" ON "capacity_memberships"("jira_user_id", "squad", "valid_from");

-- CreateIndex
CREATE UNIQUE INDEX "capacity_schedules_jira_user_id_valid_from_key" ON "capacity_schedules"("jira_user_id", "valid_from");

-- CreateIndex
CREATE UNIQUE INDEX "capacity_holidays_region_on_date_key" ON "capacity_holidays"("region", "on_date");

-- CreateIndex
CREATE INDEX "capacity_adjustments_jira_user_id_start_date_idx" ON "capacity_adjustments"("jira_user_id", "start_date");

-- CreateIndex
CREATE INDEX "capacity_adjustments_squad_start_date_idx" ON "capacity_adjustments"("squad", "start_date");

-- CreateIndex
CREATE INDEX "capacity_snapshots_squad_period_start_idx" ON "capacity_snapshots"("squad", "period_start");

-- CreateIndex
CREATE UNIQUE INDEX "capacity_snapshots_squad_period_start_period_end_inputs_has_key" ON "capacity_snapshots"("squad", "period_start", "period_end", "inputs_hash");

-- AddForeignKey
ALTER TABLE "capacity_memberships" ADD CONSTRAINT "capacity_memberships_jira_user_id_fkey" FOREIGN KEY ("jira_user_id") REFERENCES "jira_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "capacity_schedules" ADD CONSTRAINT "capacity_schedules_jira_user_id_fkey" FOREIGN KEY ("jira_user_id") REFERENCES "jira_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "capacity_adjustments" ADD CONSTRAINT "capacity_adjustments_jira_user_id_fkey" FOREIGN KEY ("jira_user_id") REFERENCES "jira_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Integrity rules the schema DSL cannot express.
ALTER TABLE "capacity_memberships"
  ADD CONSTRAINT "capacity_memberships_pct_check" CHECK ("allocation_pct" BETWEEN 1 AND 100),
  ADD CONSTRAINT "capacity_memberships_range_check" CHECK ("valid_to" IS NULL OR "valid_to" >= "valid_from"),
  ADD CONSTRAINT "capacity_memberships_source_check" CHECK (length(btrim("source")) > 0);

ALTER TABLE "capacity_schedules"
  ADD CONSTRAINT "capacity_schedules_hours_check" CHECK ("hours_per_day" > 0 AND "hours_per_day" <= 24),
  ADD CONSTRAINT "capacity_schedules_days_check" CHECK (cardinality("work_days") BETWEEN 1 AND 7 AND "work_days" <@ ARRAY[1,2,3,4,5,6,7]),
  ADD CONSTRAINT "capacity_schedules_range_check" CHECK ("valid_to" IS NULL OR "valid_to" >= "valid_from"),
  ADD CONSTRAINT "capacity_schedules_source_check" CHECK (length(btrim("source")) > 0);

ALTER TABLE "capacity_adjustments"
  ADD CONSTRAINT "capacity_adjustments_kind_check" CHECK ("kind" IN ('non_delivery', 'override', 'planned')),
  ADD CONSTRAINT "capacity_adjustments_basis_check" CHECK ("basis" IN ('per_day', 'total')),
  ADD CONSTRAINT "capacity_adjustments_hours_check" CHECK ("hours" >= 0 AND "hours" <= 100000),
  ADD CONSTRAINT "capacity_adjustments_range_check" CHECK ("end_date" >= "start_date"),
  ADD CONSTRAINT "capacity_adjustments_override_justification_check" CHECK ("kind" <> 'override' OR ("justification" IS NOT NULL AND length(btrim("justification")) >= 10)),
  ADD CONSTRAINT "capacity_adjustments_source_check" CHECK (length(btrim("source")) > 0);

ALTER TABLE "capacity_snapshots"
  ADD CONSTRAINT "capacity_snapshots_range_check" CHECK ("period_end" >= "period_start");
