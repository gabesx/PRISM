-- CreateTable
CREATE TABLE "digest_send_runs" (
    "id" SERIAL NOT NULL,
    "digest" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "period" TEXT,
    "http_status" INTEGER,
    "message" TEXT NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL,
    "finished_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "digest_send_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "digest_send_runs_digest_started_at_idx" ON "digest_send_runs"("digest", "started_at");

-- CreateIndex
CREATE INDEX "digest_send_runs_digest_trigger_started_at_idx" ON "digest_send_runs"("digest", "trigger", "started_at");
