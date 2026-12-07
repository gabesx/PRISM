-- AlterTable
ALTER TABLE "prism_pull_requests" ADD COLUMN     "review_state" VARCHAR(20) NOT NULL DEFAULT 'none';

-- CreateIndex
CREATE INDEX "prism_pull_requests_repository_id_state_review_state_idx" ON "prism_pull_requests"("repository_id", "state", "review_state");


ALTER TABLE "prism_pull_requests" ADD CONSTRAINT "prism_pull_requests_review_state_check" CHECK ("review_state" IN ('approved', 'changes_requested', 'commented', 'none'));
