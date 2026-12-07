-- CreateTable
CREATE TABLE "jira_sync_lock" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "jira_sync_lock_pkey" PRIMARY KEY ("id")
);
