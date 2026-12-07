-- CreateTable
CREATE TABLE "prism_pr_note_mentions" (
    "id" SERIAL NOT NULL,
    "note_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,

    CONSTRAINT "prism_pr_note_mentions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prism_notifications" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "kind" VARCHAR(12) NOT NULL,
    "pull_request_id" INTEGER NOT NULL,
    "note_id" INTEGER NOT NULL,
    "actor_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "read_at" TIMESTAMP(3),

    CONSTRAINT "prism_notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "prism_pr_note_mentions_user_id_idx" ON "prism_pr_note_mentions"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "prism_pr_note_mentions_note_id_user_id_key" ON "prism_pr_note_mentions"("note_id", "user_id");

-- CreateIndex
CREATE INDEX "prism_notifications_user_id_read_at_created_at_idx" ON "prism_notifications"("user_id", "read_at", "created_at");

-- CreateIndex
CREATE INDEX "prism_notifications_note_id_idx" ON "prism_notifications"("note_id");

-- AddForeignKey
ALTER TABLE "prism_pr_note_mentions" ADD CONSTRAINT "prism_pr_note_mentions_note_id_fkey" FOREIGN KEY ("note_id") REFERENCES "prism_pr_notes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_pr_note_mentions" ADD CONSTRAINT "prism_pr_note_mentions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_notifications" ADD CONSTRAINT "prism_notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_notifications" ADD CONSTRAINT "prism_notifications_pull_request_id_fkey" FOREIGN KEY ("pull_request_id") REFERENCES "prism_pull_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_notifications" ADD CONSTRAINT "prism_notifications_note_id_fkey" FOREIGN KEY ("note_id") REFERENCES "prism_pr_notes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_notifications" ADD CONSTRAINT "prism_notifications_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A notification is either a mention or a reply.
ALTER TABLE "prism_notifications" ADD CONSTRAINT "prism_notifications_kind_ck" CHECK ("kind" IN ('mention', 'reply'));
