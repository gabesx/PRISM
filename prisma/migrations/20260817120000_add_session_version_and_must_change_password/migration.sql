-- Session invalidation on password change (§2.1 hardening).
ALTER TABLE "users" ADD COLUMN "session_version" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "users" ADD COLUMN "must_change_password" BOOLEAN NOT NULL DEFAULT false;

-- Existing accounts still on the seeded password must rotate it at next login.
-- The seeded hash is per-install, so flag by a marker the seed script sets
-- instead: nothing to backfill here, the seed sets the column going forward.
