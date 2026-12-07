-- DropIndex
DROP INDEX "test_reports_release_key";

-- AlterTable
ALTER TABLE "test_reports" ADD COLUMN     "project_key" VARCHAR(20) NOT NULL DEFAULT '';

-- CreateIndex
CREATE UNIQUE INDEX "test_reports_project_key_release_key" ON "test_reports"("project_key", "release");
