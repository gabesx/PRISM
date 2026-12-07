-- Auth phase 4a: server-side sessions and database-backed sign-in throttling. Additive only.
--
-- Nothing here changes who can sign in. Sessions already in browsers carry no session id; they keep working for a bounded
-- transition. The end of that transition (setting session.legacy_until) is NOT written here: it is anchored to when the new
-- build first runs, recorded once, atomically, by the application (ensureLegacyCutoff in src/lib/sessions.ts).
--
-- ROLLBACK ACROSS THIS BOUNDARY IS A CONTROLLED DECISION, not a routine step. Older builds ignore both tables, so under an
-- older build: per-session revocation no longer applies (a session ended by logout stays usable until its cookie expires,
-- unless sessionVersion is bumped), and the idle timeout is no longer enforced. sessionVersion revocation, active/status
-- checks and the cookie's own expiry still apply. Run `npm run perf:check-rollback-floor` first and follow docs/auth-foundation.md.

-- CreateTable
CREATE TABLE "user_sessions" (
    "id" UUID NOT NULL,
    "user_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL,
    "last_seen_at" TIMESTAMP(3) NOT NULL,
    "reauth_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "auth_method" VARCHAR(16) NOT NULL,

    CONSTRAINT "user_sessions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "user_sessions_auth_method_check" CHECK ("auth_method" IN ('password', 'google'))
);

-- CreateTable
CREATE TABLE "auth_throttle" (
    "key_hash" CHAR(64) NOT NULL,
    "window_start" TIMESTAMP(3) NOT NULL,
    "count" INTEGER NOT NULL,

    CONSTRAINT "auth_throttle_pkey" PRIMARY KEY ("key_hash"),
    CONSTRAINT "auth_throttle_count_check" CHECK ("count" >= 1)
);

-- CreateIndex
CREATE INDEX "user_sessions_user_id_revoked_at_idx" ON "user_sessions"("user_id", "revoked_at");

-- CreateIndex
CREATE INDEX "user_sessions_created_at_idx" ON "user_sessions"("created_at");

-- CreateIndex
CREATE INDEX "auth_throttle_window_start_idx" ON "auth_throttle"("window_start");

-- AddForeignKey
ALTER TABLE "user_sessions" ADD CONSTRAINT "user_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
