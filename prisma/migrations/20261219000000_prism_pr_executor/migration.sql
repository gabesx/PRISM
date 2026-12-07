-- CreateTable
CREATE TABLE "prism_pr_executors" (
    "id" SERIAL NOT NULL,
    "pull_request_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "assigned_by_id" INTEGER,
    "assigned_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "prism_pr_executors_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "prism_pr_executors_pull_request_id_key" ON "prism_pr_executors"("pull_request_id");

-- CreateIndex
CREATE INDEX "prism_pr_executors_user_id_idx" ON "prism_pr_executors"("user_id");

-- AddForeignKey
ALTER TABLE "prism_pr_executors" ADD CONSTRAINT "prism_pr_executors_pull_request_id_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "prism_pull_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_pr_executors" ADD CONSTRAINT "prism_pr_executors_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_pr_executors" ADD CONSTRAINT "prism_pr_executors_assigned_by_id_fkey" FOREIGN KEY ("assigned_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
