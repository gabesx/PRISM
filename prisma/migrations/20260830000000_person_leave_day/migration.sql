-- CreateTable
CREATE TABLE "person_leave_days" (
    "id" SERIAL NOT NULL,
    "jira_user_id" INTEGER NOT NULL,
    "on_date" DATE NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "person_leave_days_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "person_leave_days_jira_user_id_on_date_key" ON "person_leave_days"("jira_user_id", "on_date");
CREATE INDEX "person_leave_days_on_date_idx" ON "person_leave_days"("on_date");

ALTER TABLE "person_leave_days" ADD CONSTRAINT "person_leave_days_jira_user_id_fkey" FOREIGN KEY ("jira_user_id") REFERENCES "jira_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
