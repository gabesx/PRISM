-- AlterTable
ALTER TABLE "person_leave_days" ADD COLUMN "reason" TEXT NOT NULL DEFAULT 'annual';
ALTER TABLE "person_leave_days" ADD COLUMN "other_note" TEXT NOT NULL DEFAULT '';
