-- Auth phase 4d: external identities and link challenges. Additive only; inert until Google sign-in is enabled.
--
-- ROLLBACK: older builds ignore both tables. They also know nothing of identities, so an account that can sign in only through
-- Google (no password hash) cannot sign in under an older build (see `npm run perf:check-rollback-floor`). Accounts that still have
-- a password are unaffected.

-- CreateTable
CREATE TABLE "user_identities" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "provider" VARCHAR(16) NOT NULL,
    "subject" VARCHAR(255) NOT NULL,
    "email_at_link" VARCHAR(320) NOT NULL,
    "linked_at" TIMESTAMP(3) NOT NULL,
    "last_login_at" TIMESTAMP(3),

    CONSTRAINT "user_identities_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "user_identities_provider_check" CHECK ("provider" IN ('google')),
    CONSTRAINT "user_identities_subject_check" CHECK (length("subject") >= 1)
);

-- CreateTable
CREATE TABLE "link_challenges" (
    "id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "provider" VARCHAR(16) NOT NULL,
    "subject" VARCHAR(255) NOT NULL,
    "email" VARCHAR(320) NOT NULL,
    "hosted_domain" VARCHAR(255),
    "user_id" INTEGER NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "consumed_at" TIMESTAMP(3),

    CONSTRAINT "link_challenges_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "link_challenges_provider_check" CHECK ("provider" IN ('google')),
    CONSTRAINT "link_challenges_attempts_check" CHECK ("attempts" >= 0),
    -- a challenge lives at most 15 minutes, whatever the application asks for
    CONSTRAINT "link_challenges_lifetime_check" CHECK ("expires_at" > "created_at" AND "expires_at" <= "created_at" + interval '15 minutes')
);

-- CreateIndex
CREATE UNIQUE INDEX "user_identities_provider_subject_key" ON "user_identities"("provider", "subject");

-- CreateIndex
CREATE UNIQUE INDEX "user_identities_user_id_provider_key" ON "user_identities"("user_id", "provider");

-- CreateIndex
CREATE INDEX "user_identities_user_id_idx" ON "user_identities"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "link_challenges_token_hash_key" ON "link_challenges"("token_hash");

-- CreateIndex
CREATE INDEX "link_challenges_expires_at_idx" ON "link_challenges"("expires_at");

-- CreateIndex
CREATE INDEX "link_challenges_user_id_idx" ON "link_challenges"("user_id");

-- AddForeignKey
ALTER TABLE "user_identities" ADD CONSTRAINT "user_identities_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "link_challenges" ADD CONSTRAINT "link_challenges_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
