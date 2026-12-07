#!/bin/bash
# CUTOVER import: stream the hosted Supabase `public` schema (schema + data, incl. _prisma_migrations)
# straight into the self-hosted DB. No dump file is ever written, then verify row counts + content
# checksums against hosted. REPLACES all self-hosted app data. Hosted is only read, never written.
#
#   docker/import-hosted.sh --check             read-only: server version, schema vs prisma/schema.prisma, migration status
#   docker/import-hosted.sh [db-container] [otp-file]   import (default performance-db-1; use a scratch container to rehearse)
#
# Needs HOSTED_DB_URL in .env.production.local (Session pooler, port 5432). For the live DB, stop `web` and
# `cron` first (docs/ops/runbook.md, cutover checklist). Only this app's tables are imported (the models in
# prisma/schema.prisma plus _prisma_migrations): the hosted project is shared with Momus, whose bug_budget_*,
# cron_schedules, user_permissions... tables must not come along. After "IMPORT VERIFIED" it runs docker/post-import.sh (legacy Momus settings keys deleted, seeded passwords
# reset, auto-sync and digests OFF) so nothing syncs or posts until go-live.
set -euo pipefail
cd "$(dirname "$0")/.."

ENVFILE="${PERFORMANCE_ENV_FILE:-.env.production.local}"   # override only for rehearsals against a stand-in source
NET="${PERFORMANCE_IMPORT_NETWORK:-performance_egress}"
IMG=postgres:17-trixie
grep -q '^HOSTED_DB_URL=.' "$ENVFILE" || { echo "HOSTED_DB_URL missing in $ENVFILE" >&2; exit 1; }

# The URL goes in via --env-file (never on a command line). Every query runs read-only: the session is
# switched with SET (not pooler options) and pg_dump itself opens a READ ONLY transaction.
runner() { docker run --rm -i --network "$NET" --cap-drop ALL --security-opt no-new-privileges \
  --env-file <(grep '^HOSTED_DB_URL=' "$ENVFILE") --entrypoint sh "$@"; }
hosted() { runner "$IMG" -c "$1"; }
hq() { runner "$IMG" -c 'psql "$HOSTED_DB_URL" -X -q -At -c "set default_transaction_read_only = on" -c "$1"' _ "$1"; }

ref=$(grep '^HOSTED_DB_URL=' "$ENVFILE" | sed -E 's#^HOSTED_DB_URL=[a-z]+://([^:@/]+).*#\1#')
echo "hosted user: $ref   (project ref = part after 'postgres.')"
[[ "$(hq 'show transaction_read_only' | tail -1)" == on ]] || { echo "hosted session is not read-only" >&2; exit 1; }
echo "hosted server_version: $(hq 'show server_version' | tail -1)"

if [[ "${1:-}" == "--check" ]]; then
  echo "== schema vs prisma/schema.prisma (no shadow database)"
  runner performance-migrate:local -c 'npx prisma migrate diff --from-url "$HOSTED_DB_URL" --to-schema-datamodel prisma/schema.prisma --exit-code; echo "diff-exit=$?"' || true
  echo "== migration status"
  runner performance-migrate:local -c 'DATABASE_URL="$HOSTED_DB_URL" DIRECT_URL="$HOSTED_DB_URL" npx prisma migrate status' || true
  exit 0
fi

DB="${1:-performance-db-1}"
TABLE_LIST="_prisma_migrations $(grep -oE '@@map\("[a-z_]+"\)' prisma/schema.prisma | sed -E 's/@@map\("(.*)"\)/\1/')"
LOCAL_ONLY_TABLES="user_activity"
TABLE_LIST=$(for t in $TABLE_LIST; do [[ " $LOCAL_ONLY_TABLES " == *" $t "* ]] || echo "$t"; done)
DUMP_T=""; for t in $TABLE_LIST; do DUMP_T+=" -t public.$t"; done
lq() { docker exec "$DB" psql -U performance -d performance -Atc "$1"; }

echo "== dump hosted -> load into $DB (streamed, atomic)"
# With -t, pg_dump emits no CREATE SCHEMA; the line is filtered anyway in case a newer client adds it.
hosted "pg_dump \"\$HOSTED_DB_URL\" $DUMP_T --no-owner --no-privileges --encoding=UTF8" \
  | sed '/^CREATE SCHEMA public;$/d' | docker exec -i "$DB" psql -U performance -d performance -X -q -v ON_ERROR_STOP=1 --single-transaction \
      -c 'drop schema public cascade; create schema public;' -f - >/dev/null

echo "== verify against hosted (counts + content checksums)"
bad=0
TABLES=$(lq "select string_agg(tablename, ' ') from pg_tables where schemaname='public'")
for t in $TABLES; do
  q="select count(*)||':'||md5(coalesce(string_agg(x::text, '|' order by x::text collate \"C\"),'')) from public.\"$t\" x"
  h=$(hq "$q" | tail -1); l=$(lq "$q")
  if [[ "$h" == "$l" ]]; then echo "  ok    public.$t (${h%%:*} rows)"; else echo "  DIFF  public.$t  hosted=$h local=$l"; bad=$((bad+1)); fi
done
want=$(echo $TABLE_LIST | wc -w | tr -d ' '); lt=$(echo $TABLES | wc -w | tr -d ' ')
[[ "$want" == "$lt" ]] || { echo "  DIFF  table count expected=$want local=$lt"; bad=$((bad+1)); }
[[ $bad -eq 0 ]] || { echo "IMPORT HAS $bad DIFFERENCE(S) - do not go live" >&2; exit 1; }

echo "IMPORT VERIFIED"
docker/post-import.sh "$DB" ${2:+"$2"}
