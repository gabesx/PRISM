-- AlterTable
ALTER TABLE "test_reports" ADD COLUMN     "effort" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "effort_note" TEXT,
ADD COLUMN     "test_types" JSONB NOT NULL DEFAULT '[]';
