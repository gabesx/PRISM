#!/usr/bin/env bash
#
# Keep prisma/migrations honest, without touching any real database.
#
# Three checks:
#
#   1. history   applied migrations are immutable: a migration that already exists
#                on the base branch may not be edited, renamed or deleted, and a new
#                one must sort AFTER every existing one. Prisma replays by name, so a
#                new migration that sorts before an old one runs before the table it
#                alters exists on any fresh database (CI, a new developer, staging).
#   2. replay    every migration applies, in order, to an EMPTY PostgreSQL.
#   3. drift     the schema that replay produces equals prisma/schema.prisma. A model
#                change committed without its migration (or the reverse) fails here.
#
# 2 and 3 need a throwaway database. Pass its URL in REPLAY_DATABASE_URL. The script
# refuses anything that is not a local or CI-service host, and refuses a database that
# already has tables, so it cannot be pointed at a real one by mistake.
#
#   docker run --rm -d --name replay-pg -e POSTGRES_PASSWORD=replay -p 55432:5432 postgres:17
#   REPLAY_DATABASE_URL=postgresql://postgres:replay@127.0.0.1:55432/postgres \
#     bash scripts/ci/check-migrations.sh
#
# BASE_REF (default origin/main) is what check 1 compares against; in CI it is the branch the
# pull request targets. It is skipped, with a note, when that ref is the same commit as HEAD
# (a push to main). With REQUIRE_BASE=1 (set on pull requests) a ref that cannot be found, for
# example from a shallow clone, fails instead of silently skipping the check.

set -euo pipefail
cd "$(dirname "$0")/../.."

MIGRATIONS=prisma/migrations
BASE_REF="${BASE_REF:-origin/main}"
fail=0

# ---- 1. history -------------------------------------------------------------

if git rev-parse --verify --quiet "$BASE_REF" >/dev/null && [ "$(git rev-parse HEAD)" != "$(git rev-parse "$BASE_REF")" ]; then
  base=$(git merge-base "$BASE_REF" HEAD)
  echo "history: comparing $MIGRATIONS with $BASE_REF (merge base ${base:0:7})"

  # Anything but an addition to an existing migration directory.
  changed=$(git diff --name-status --no-renames "$base" HEAD -- "$MIGRATIONS" | awk '$1 != "A" { print }')
  if [ -n "$changed" ]; then
    echo "::error::Applied migrations must not be edited, renamed or deleted:"
    echo "$changed"
    fail=1
  fi

  existing=$(git ls-tree --name-only "$base" "$MIGRATIONS/" | sed "s#^$MIGRATIONS/##" | grep -E '^[0-9]{14}_' | sort || true)
  newest=$(printf '%s\n' "$existing" | tail -n 1)
  added=$(git diff --name-only --diff-filter=A "$base" HEAD -- "$MIGRATIONS" | awk -F/ 'NF >= 4 { print $3 }' | sort -u)
  for dir in $added; do
    if ! [[ "$dir" =~ ^[0-9]{14}_[a-z0-9_]+$ ]]; then
      echo "::error::$dir is not named <14-digit timestamp>_<snake_case_name>."
      fail=1
    elif [ -n "$newest" ] && ! [[ "$dir" > "$newest" ]]; then
      echo "::error::$dir sorts before or equal to the newest existing migration ($newest). Rename the NEW migration so it sorts last; never rename an applied one."
      fail=1
    fi
  done
elif [ -n "${REQUIRE_BASE:-}" ] && ! git rev-parse --verify --quiet "$BASE_REF" >/dev/null; then
  echo "::error::history: $BASE_REF is not available, so the migration history cannot be checked (shallow clone? the checkout needs fetch-depth: 0)."
  fail=1
else
  echo "history: skipped (no distinct $BASE_REF to compare with)"
fi

# ---- 2 + 3. replay and drift ---------------------------------------------------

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

echo "migrations: history, replay and drift checks passed"
exit "$fail"
