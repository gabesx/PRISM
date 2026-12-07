-- CreateTable
CREATE TABLE "prism_installations" (
    "id" SERIAL NOT NULL,
    "github_id" BIGINT NOT NULL,
    "account_login" VARCHAR(100) NOT NULL,
    "account_type" VARCHAR(16) NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'active',
    "repository_selection" VARCHAR(16) NOT NULL DEFAULT 'selected',
    "permissions" TEXT,
    "last_checked_at" TIMESTAMPTZ(3),
    "last_ok_at" TIMESTAMPTZ(3),
    "last_error_code" VARCHAR(40),
    "last_reconciled_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "prism_installations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prism_repositories" (
    "id" SERIAL NOT NULL,
    "github_id" BIGINT NOT NULL,
    "installation_id" INTEGER NOT NULL,
    "full_name" VARCHAR(200) NOT NULL,
    "is_private" BOOLEAN NOT NULL DEFAULT true,
    "is_archived" BOOLEAN NOT NULL DEFAULT false,
    "default_branch" VARCHAR(200),
    "status" VARCHAR(16) NOT NULL DEFAULT 'discovered',
    "onboarded_by_user_id" INTEGER,
    "onboarded_at" TIMESTAMPTZ(3),
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "prism_repositories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prism_repository_grants" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "repository_id" INTEGER NOT NULL,
    "level" VARCHAR(12) NOT NULL,
    "granted_by_user_id" INTEGER,
    "granted_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(3),
    "revoked_by_user_id" INTEGER,

    CONSTRAINT "prism_repository_grants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prism_webhook_deliveries" (
    "id" SERIAL NOT NULL,
    "delivery_id" VARCHAR(64) NOT NULL,
    "event" VARCHAR(60) NOT NULL,
    "action" VARCHAR(60),
    "installation_github_id" BIGINT,
    "payload" TEXT NOT NULL,
    "payload_sha256" VARCHAR(64) NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'received',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lease_token" VARCHAR(36),
    "lease_expires_at" TIMESTAMPTZ(3),
    "last_error" VARCHAR(200),
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ(3),

    CONSTRAINT "prism_webhook_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "prism_installations_github_id_key" ON "prism_installations"("github_id");

-- CreateIndex
CREATE UNIQUE INDEX "prism_repositories_github_id_key" ON "prism_repositories"("github_id");

-- CreateIndex
CREATE INDEX "prism_repositories_installation_id_status_idx" ON "prism_repositories"("installation_id", "status");

-- CreateIndex
CREATE INDEX "prism_repository_grants_user_id_revoked_at_idx" ON "prism_repository_grants"("user_id", "revoked_at");

-- CreateIndex
CREATE INDEX "prism_repository_grants_repository_id_revoked_at_idx" ON "prism_repository_grants"("repository_id", "revoked_at");

-- CreateIndex
CREATE UNIQUE INDEX "prism_webhook_deliveries_delivery_id_key" ON "prism_webhook_deliveries"("delivery_id");

-- CreateIndex
CREATE INDEX "prism_webhook_deliveries_status_received_at_idx" ON "prism_webhook_deliveries"("status", "received_at");

-- CreateIndex
CREATE INDEX "prism_webhook_deliveries_status_lease_expires_at_idx" ON "prism_webhook_deliveries"("status", "lease_expires_at");

-- AddForeignKey
ALTER TABLE "prism_repositories" ADD CONSTRAINT "prism_repositories_installation_id_fkey" FOREIGN KEY ("installation_id") REFERENCES "prism_installations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_repository_grants" ADD CONSTRAINT "prism_repository_grants_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prism_repository_grants" ADD CONSTRAINT "prism_repository_grants_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "prism_repositories"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- At most one ACTIVE grant per person and repository (a revoked grant is history and may be followed by a new one). A partial index
-- cannot be written in the Prisma schema, so it lives only here (like scm_sync_runs_single_running).
CREATE UNIQUE INDEX "prism_repository_grants_one_active" ON "prism_repository_grants"("user_id", "repository_id") WHERE "revoked_at" IS NULL;

-- Closed vocabularies, enforced in the database as well as in code.
ALTER TABLE "prism_installations" ADD CONSTRAINT "prism_installations_status_check" CHECK ("status" IN ('active', 'suspended', 'uninstalled'));
ALTER TABLE "prism_repositories" ADD CONSTRAINT "prism_repositories_status_check" CHECK ("status" IN ('discovered', 'onboarded', 'disabled', 'removed'));
ALTER TABLE "prism_repository_grants" ADD CONSTRAINT "prism_repository_grants_level_check" CHECK ("level" IN ('viewer', 'commenter'));
ALTER TABLE "prism_webhook_deliveries" ADD CONSTRAINT "prism_webhook_deliveries_status_check" CHECK ("status" IN ('received', 'processing', 'done', 'failed'));
