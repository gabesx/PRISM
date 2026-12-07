-- CreateTable
CREATE TABLE "person_calendars" (
    "id" SERIAL NOT NULL,
    "jira_user_id" INTEGER NOT NULL,
    "ical_url" TEXT NOT NULL,
    "last_fetched_at" TIMESTAMP(3),
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "person_calendars_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "person_calendars_jira_user_id_key" ON "person_calendars"("jira_user_id");

-- AddForeignKey
ALTER TABLE "person_calendars" ADD CONSTRAINT "person_calendars_jira_user_id_fkey" FOREIGN KEY ("jira_user_id") REFERENCES "jira_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
