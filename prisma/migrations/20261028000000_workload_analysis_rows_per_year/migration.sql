-- Typed/imported Daily..Year rows now belong to a year, because a person's
-- meetings differ from one year to the next. Rows saved before this change (if
-- any) are assigned to the current calendar year; the default is then dropped
-- so the column matches the Prisma model.
ALTER TABLE "workload_analysis_rows" ADD COLUMN "year" INTEGER NOT NULL DEFAULT EXTRACT(YEAR FROM CURRENT_DATE)::int;
ALTER TABLE "workload_analysis_rows" ALTER COLUMN "year" DROP DEFAULT;

-- The uniqueness key gains the year (index on this table only; no table is dropped).
DROP INDEX "workload_analysis_rows_jira_user_id_section_id_position_key";
CREATE UNIQUE INDEX "workload_analysis_rows_user_year_section_pos_key" ON "workload_analysis_rows"("jira_user_id", "year", "section_id", "position");
