-- AlterTable
ALTER TABLE "prism_pr_notes" ADD COLUMN     "commit_sha" VARCHAR(64),
ADD COLUMN     "line" INTEGER,
ADD COLUMN     "path" VARCHAR(1024),
ADD COLUMN     "side" VARCHAR(1);


-- A line comment has its file, line and side together or none of them; replies never carry a location.
ALTER TABLE "prism_pr_notes" ADD CONSTRAINT "prism_pr_notes_location_ck" CHECK (
  (("path" IS NULL) AND ("line" IS NULL) AND ("side" IS NULL))
  OR (("path" IS NOT NULL) AND ("line" IS NOT NULL) AND ("line" > 0) AND ("side" IS NOT NULL) AND ("side" IN ('L', 'R')) AND ("parent_id" IS NULL))
);
