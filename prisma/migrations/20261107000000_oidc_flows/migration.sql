-- Auth phase 4c: short-lived, single-use OpenID Connect flow state. Additive only; inert until a flow is started.
--
-- ROLLBACK: older builds ignore this table. Nothing here changes who can sign in: no identity is linked, no user created and no
-- session issued by anything that uses it in this step.

-- CreateTable
CREATE TABLE "oidc_flows" (
    "id" UUID NOT NULL,
    "intent" VARCHAR(16) NOT NULL,
    "state_hash" CHAR(64) NOT NULL,
    "nonce" VARCHAR(64) NOT NULL,
    "code_verifier_enc" VARCHAR(512) NOT NULL,
    "binder_hash" CHAR(64) NOT NULL,
    "config_fingerprint" CHAR(64) NOT NULL,
    "user_id" INTEGER,
    "session_id" UUID,
    "next_path" VARCHAR(200) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "consumed_at" TIMESTAMP(3),

    CONSTRAINT "oidc_flows_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "oidc_flows_intent_check" CHECK ("intent" IN ('login', 'link', 'reauth', 'test')),
    -- a flow lives at most 15 minutes, whatever the application asks for
    CONSTRAINT "oidc_flows_lifetime_check" CHECK ("expires_at" > "created_at" AND "expires_at" <= "created_at" + interval '15 minutes')
);

-- CreateIndex
CREATE UNIQUE INDEX "oidc_flows_state_hash_key" ON "oidc_flows"("state_hash");

-- CreateIndex
CREATE INDEX "oidc_flows_expires_at_idx" ON "oidc_flows"("expires_at");

-- CreateIndex
CREATE INDEX "oidc_flows_user_id_consumed_at_idx" ON "oidc_flows"("user_id", "consumed_at");

-- AddForeignKey
ALTER TABLE "oidc_flows" ADD CONSTRAINT "oidc_flows_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
