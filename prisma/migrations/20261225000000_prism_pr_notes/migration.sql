-- CreateTable
CREATE TABLE "prism_pr_notes" (
    "id" SERIAL NOT NULL,
    "pull_request_id" INTEGER NOT NULL,
    "parent_id" INTEGER,
    "author_id" INTEGER,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "edited_at" TIMESTAMP(3),
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "prism_pr_notes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "prism_pr_notes_pull_request_id_created_at_idx" ON "prism_pr_notes"("pull_request_id", "created_at");

-- CreateIndex
CREATE INDEX "prism_pr_notes_parent_id_idx" ON "prism_pr_notes"("parent_id");

-- AddForeignKey
ALTER TABLE "prism_pr_notes" ADD CONSTRAINT "prism_pr_notes_pull_request_id_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "prism_pull_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_pr_notes" ADD CONSTRAINT "prism_pr_notes_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "prism_pr_notes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_pr_notes" ADD CONSTRAINT "prism_pr_notes_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
