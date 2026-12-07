-- Phase 4C: saved what-if scenarios. Additive only: one new table; no existing table or row changes. Rollback (not part of the migration): drop planning_scenarios.

-- CreateTable
CREATE TABLE "planning_scenarios" (
    "id" SERIAL NOT NULL,
    "squad" VARCHAR(100) NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "target" JSONB NOT NULL,
    "ops" JSONB NOT NULL,
    "created_by_user_id" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "planning_scenarios_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "planning_scenarios_squad_idx" ON "planning_scenarios"("squad");

-- CreateIndex
CREATE UNIQUE INDEX "planning_scenarios_squad_name_key" ON "planning_scenarios"("squad", "name");


ALTER TABLE "planning_scenarios" ADD CONSTRAINT "planning_scenarios_name_check" CHECK (length(btrim("name")) > 0);
