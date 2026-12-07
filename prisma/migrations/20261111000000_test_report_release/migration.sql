-- AlterTable
ALTER TABLE "test_reports" ADD COLUMN     "release_checklist" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "released_on" DATE;
