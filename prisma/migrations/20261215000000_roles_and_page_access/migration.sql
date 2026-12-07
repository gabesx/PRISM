-- CreateTable
CREATE TABLE "roles" (
    "key" VARCHAR(40) NOT NULL,
    "label" VARCHAR(60) NOT NULL,
    "base_role" VARCHAR(16) NOT NULL,
    "builtin" BOOLEAN NOT NULL DEFAULT false,
    "created_by_user_id" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "roles_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "role_page_access" (
    "role_key" VARCHAR(40) NOT NULL,
    "page_id" VARCHAR(60) NOT NULL,
    "allowed" BOOLEAN NOT NULL,

    CONSTRAINT "role_page_access_pkey" PRIMARY KEY ("role_key","page_id")
);

-- AddForeignKey
ALTER TABLE "role_page_access" ADD CONSTRAINT "role_page_access_role_key_fkey" FOREIGN KEY ("role_key") REFERENCES "roles"("key") ON DELETE CASCADE ON UPDATE CASCADE;

-- Integrity rules (CHECK constraints are not modelled by Prisma, as elsewhere in this schema).
ALTER TABLE "roles" ADD CONSTRAINT "roles_key_format_ck" CHECK ("key" ~ '^[a-z][a-z0-9_-]{1,39}$');
ALTER TABLE "roles" ADD CONSTRAINT "roles_base_role_ck" CHECK ("base_role" IN ('admin', 'manager', 'supervisor', 'user'));
-- A built-in role is its own base; a custom role can never be based on admin (no custom role can inherit administrator rights).
ALTER TABLE "roles" ADD CONSTRAINT "roles_builtin_base_ck" CHECK (("builtin" AND "key" = "base_role") OR (NOT "builtin" AND "base_role" <> 'admin'));
ALTER TABLE "role_page_access" ADD CONSTRAINT "role_page_access_page_id_ck" CHECK ("page_id" ~ '^[a-z][a-z0-9-]{1,59}$');

-- Seed: the four built-in roles. They keep their existing behaviour: no page rows means "allowed", and the existing capability checks still decide.
INSERT INTO "roles" ("key", "label", "base_role", "builtin") VALUES
  ('admin', 'Admin', 'admin', true),
  ('manager', 'Manager', 'manager', true),
  ('supervisor', 'Supervisor', 'supervisor', true),
  ('user', 'User', 'user', true);

-- Seed: two custom roles. Leads behaves like a manager (every page a manager can open, nothing more); Guest is based on a plain user and starts with only
-- Team Performance (always open) and the Activity log. A custom role has no access to a page without a row, so pages added later start closed for it.
INSERT INTO "roles" ("key", "label", "base_role", "builtin") VALUES
  ('leads', 'Leads', 'manager', false),
  ('guest', 'Guest', 'user', false);
INSERT INTO "role_page_access" ("role_key", "page_id", "allowed") VALUES
  ('leads', 'workload-analysis', true),
  ('leads', 'leaderboard', true),
  ('leads', 'trends', true),
  ('leads', 'kpi-alerts', true),
  ('leads', 'sprint-analytics', true),
  ('leads', 'release-analytics', true),
  ('leads', 'capacity', true),
  ('leads', 'forecast', true),
  ('leads', 'workload', true),
  ('leads', 'risks', true),
  ('leads', 'delivery-overview', true),
  ('leads', 'dora', true),
  ('leads', 'pr-flow', true),
  ('leads', 'ci-health', true),
  ('leads', 'delivery-reliability', true),
  ('leads', 'github-dashboard', true),
  ('leads', 'quality-overview', true),
  ('leads', 'test-coverage', true),
  ('leads', 'defect-intelligence', true),
  ('leads', 'release-quality', true),
  ('leads', 'test-report-completion', true),
  ('leads', 'qa-tracker', true),
  ('leads', 'qa-rituals', true),
  ('leads', 'team-roster', true),
  ('leads', 'kpi-alert-settings', true),
  ('leads', 'data-health', true),
  ('leads', 'delivery-sources', true),
  ('leads', 'quality-sources', true),
  ('leads', 'user-access', true),
  ('leads', 'activity', true),
  ('leads', 'workload-template', true),
  ('guest', 'activity', true);

-- AddForeignKey: a user's role must be a real role, and a role that accounts still hold cannot be removed.
ALTER TABLE "users" ADD CONSTRAINT "users_role_fkey" FOREIGN KEY ("role") REFERENCES "roles"("key") ON DELETE RESTRICT ON UPDATE CASCADE;
