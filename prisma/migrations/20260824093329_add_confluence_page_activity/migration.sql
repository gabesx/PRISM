-- CreateTable
CREATE TABLE "confluence_page_activity" (
    "id" SERIAL NOT NULL,
    "page_id" TEXT NOT NULL,
    "title" TEXT,
    "webui" TEXT,
    "creator_account_id" TEXT,
    "page_created_at" TIMESTAMP(3),
    "last_updater_account_id" TEXT,
    "page_updated_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "confluence_page_activity_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "confluence_page_activity_page_id_key" ON "confluence_page_activity"("page_id");

-- CreateIndex
CREATE INDEX "confluence_page_activity_creator_account_id_page_created_at_idx" ON "confluence_page_activity"("creator_account_id", "page_created_at");

-- CreateIndex
CREATE INDEX "confluence_page_activity_last_updater_account_id_page_updat_idx" ON "confluence_page_activity"("last_updater_account_id", "page_updated_at");
