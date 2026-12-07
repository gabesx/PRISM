-- Source-control persistence (GitHub/GitLab activity + sync runs)

CREATE TABLE "scm_repositories" (
  "id" SERIAL NOT NULL,
  "provider" TEXT NOT NULL,
  "external_id" TEXT NOT NULL,
  "org_path" TEXT NOT NULL,
  "full_name" TEXT NOT NULL,
  "web_url" TEXT,
  "default_branch" TEXT,
  "is_archived" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "scm_repositories_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "scm_activities" (
  "id" SERIAL NOT NULL,
  "provider" TEXT NOT NULL,
  "repository_id" INTEGER,
  "external_id" TEXT,
  "kind" TEXT NOT NULL,
  "state" TEXT,
  "title" TEXT,
  "url" TEXT,
  "author_email" TEXT,
  "author_name" TEXT,
  "author_handle" TEXT,
  "occurred_at" TIMESTAMP(3) NOT NULL,
  "metadata" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "scm_activities_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "scm_sync_runs" (
  "id" SERIAL NOT NULL,
  "provider" TEXT NOT NULL,
  "scope" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "started_at" TIMESTAMP(3) NOT NULL,
  "finished_at" TIMESTAMP(3),
  "summary" TEXT,
  "error" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "scm_sync_runs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "scm_repositories_provider_external_id_key" ON "scm_repositories"("provider", "external_id");
CREATE INDEX "scm_repositories_provider_org_path_idx" ON "scm_repositories"("provider", "org_path");
CREATE INDEX "scm_repositories_full_name_idx" ON "scm_repositories"("full_name");

CREATE UNIQUE INDEX "scm_activities_provider_kind_external_id_key" ON "scm_activities"("provider", "kind", "external_id");
CREATE INDEX "scm_activities_occurred_at_idx" ON "scm_activities"("occurred_at");
CREATE INDEX "scm_activities_provider_occurred_at_idx" ON "scm_activities"("provider", "occurred_at");
CREATE INDEX "scm_activities_kind_occurred_at_idx" ON "scm_activities"("kind", "occurred_at");
CREATE INDEX "scm_activities_author_email_idx" ON "scm_activities"("author_email");

CREATE INDEX "scm_sync_runs_provider_started_at_idx" ON "scm_sync_runs"("provider", "started_at");
CREATE INDEX "scm_sync_runs_scope_started_at_idx" ON "scm_sync_runs"("scope", "started_at");

ALTER TABLE "scm_activities"
ADD CONSTRAINT "scm_activities_repository_id_fkey"
FOREIGN KEY ("repository_id") REFERENCES "scm_repositories"("id")
ON DELETE SET NULL ON UPDATE CASCADE;
