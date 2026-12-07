-- Executors become "people" that are either linked to an account or free text.
CREATE TABLE "prism_executor_people" (
    "id" SERIAL NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "user_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "prism_executor_people_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "prism_executor_people_user_id_key" ON "prism_executor_people"("user_id");

ALTER TABLE "prism_executor_people" ADD CONSTRAINT "prism_executor_people_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Keep every existing executor: one linked person per account already used.
INSERT INTO "prism_executor_people" ("name", "user_id", "updated_at")
SELECT LEFT(u."name", 120), u."id", CURRENT_TIMESTAMP FROM "users" u WHERE u."id" IN (SELECT DISTINCT "user_id" FROM "prism_pr_executors");

ALTER TABLE "prism_pr_executors" ADD COLUMN "person_id" INTEGER;
UPDATE "prism_pr_executors" e SET "person_id" = p."id" FROM "prism_executor_people" p WHERE p."user_id" = e."user_id";
ALTER TABLE "prism_pr_executors" ALTER COLUMN "person_id" SET NOT NULL;

ALTER TABLE "prism_pr_executors" DROP CONSTRAINT "prism_pr_executors_user_id_fkey";
DROP INDEX "prism_pr_executors_user_id_idx";
ALTER TABLE "prism_pr_executors" DROP COLUMN "user_id";

CREATE INDEX "prism_pr_executors_person_id_idx" ON "prism_pr_executors"("person_id");
ALTER TABLE "prism_pr_executors" ADD CONSTRAINT "prism_pr_executors_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "prism_executor_people"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
