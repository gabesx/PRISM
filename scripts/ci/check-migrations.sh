#!/usr/bin/env bash
#
# Keep prisma/migrations honest, without touching any real database.
#
# Two checks (Prisma itself refuses to deploy an applied migration that was edited):
#
#   1. replay    every migration applies, in order, to an EMPTY PostgreSQL.
#   2. drift     the schema that replay produces equals prisma/schema.prisma. A model
#                change committed without its migration (or the reverse) fails here.
#
# They need a throwaway database. Pass its URL in REPLAY_DATABASE_URL. The script
# refuses anything that is not a local or CI-service host, and refuses a database that
# already has tables, so it cannot be pointed at a real one by mistake.
#
#   docker run --rm -d --name replay-pg -e POSTGRES_PASSWORD=replay -p 55432:5432 postgres:17
#   REPLAY_DATABASE_URL=postgresql://postgres:replay@127.0.0.1:55432/postgres \
#     bash scripts/ci/check-migrations.sh

set -euo pipefail
cd "$(dirname "$0")/../.."

MIGRATIONS=prisma/migrations
fail=0

# ---- replay and drift ---------------------------------------------------

if [ -z "${REPLAY_DATABASE_URL:-}" ]; then
  echo "replay: skipped (REPLAY_DATABASE_URL is not set)"
  exit "$fail"
fi

host=$(printf '%s' "$REPLAY_DATABASE_URL" | sed -E 's#^[a-z]+://([^@/]*@)?([^:/?]+|\[[^]]+\]).*#\2#')
case "$host" in
  localhost | 127.0.0.1 | '[::1]' | postgres) ;;
  *)
    echo "::error::Refusing to replay migrations on host '$host'. Only localhost, 127.0.0.1, [::1] or the CI service 'postgres' are accepted."
    exit 1
    ;;
esac

# Prisma reads these from the environment; both point at the throwaway database.
export DATABASE_URL="$REPLAY_DATABASE_URL" DIRECT_URL="$REPLAY_DATABASE_URL"

# Must be empty: replaying onto an existing schema proves nothing (and `migrate deploy`
# would apply whatever is pending to it).
if command -v psql >/dev/null 2>&1; then
  tables=$(psql "$REPLAY_DATABASE_URL" -Atc "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public';")
  if [ "$tables" != "0" ]; then
    echo "::error::The replay database is not empty ($tables tables in public). Use a fresh throwaway database."
    exit 1
  fi
else
  echo "replay: psql not found, relying on prisma migrate deploy to refuse a non-empty database (P3005)"
fi

echo "replay: applying every migration to the empty database"
if ! npx prisma migrate deploy; then
  echo "::error::A migration failed to apply to an empty database."
  exit 1
fi

echo "drift: comparing the migrated database with prisma/schema.prisma"
set +e
npx prisma migrate diff \
  --from-url "$REPLAY_DATABASE_URL" \
  --to-schema-datamodel prisma/schema.prisma \
  --script --exit-code
status=$?
set -e
if [ "$status" -eq 2 ]; then
  echo "::error::prisma/schema.prisma and prisma/migrations disagree (the SQL above would reconcile them). Add the missing migration, or revert the schema change."
  exit 1
elif [ "$status" -ne 0 ]; then
  echo "::error::prisma migrate diff failed."
  exit 1
fi

echo "migrations: replay and drift checks passed"
exit "$fail"
