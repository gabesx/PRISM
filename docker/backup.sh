#!/bin/bash
# Nightly, age-encrypted backup of the self-hosted Performance Postgres to Google Drive.
# Runs on the Mac host from launchd (see docs/ops/runbook.md). Plaintext never touches disk:
#   pg_dump | gzip | age -r <PUBLIC key> | rclone rcat gdrive:...
# Reuses the Momus age recipient (~/.config/momus-backup/recipient.txt, PUBLIC key only) and rclone
# remote `gdrive`. The matching age PRIVATE key must NOT live on this Mac.
#
# Each backup is a folder of two encrypted files:
#   db.sql.gz.age        full dump (schema + data, incl. _prisma_migrations)
#   manifest.txt.gz.age  exact row counts, used to verify a restore
# SETTINGS_ENCRYPTION_KEY is deliberately NOT in the backup: stored Jira/GitHub/webhook tokens are
# ciphertext without it. It lives in the password manager (runbook, section 7).
set -euo pipefail
export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin

CONF="${PERFORMANCE_BACKUP_CONF:-$HOME/.config/momus-backup}"
STATE="$HOME/.local/state/performance-backup"
REMOTE="${PERFORMANCE_BACKUP_REMOTE:-gdrive:performance-backups}"
DB="${PERFORMANCE_DB_CONTAINER:-performance-db-1}"
KEEP_DAYS="${PERFORMANCE_BACKUP_KEEP_DAYS:-30}"
mkdir -p "$STATE"

fail() {
  local msg="Performance backup FAILED ($1)"
  echo "$(date -u +%FT%TZ) $msg" >&2
  osascript -e "display notification \"$msg\" with title \"Performance backup\"" >/dev/null 2>&1 || true
  exit 1
}
trap 'fail "line $LINENO"' ERR

# Never let a bad config turn the retention delete below into "delete my whole Drive remote".
[[ "$REMOTE" == *:?* || "$REMOTE" == /?* ]] || fail "PERFORMANCE_BACKUP_REMOTE must include a folder, got '$REMOTE'"
REC=$(cat "$CONF/recipient.txt")
[[ "$REC" == age1* ]] || fail "recipient.txt is not an age public key"

STAMP=$(date -u +%Y%m%dT%H%M%SZ)
STAGING="$REMOTE/_incoming/$STAMP"
FINAL="$REMOTE/$STAMP"
put() { gzip -c | age -r "$REC" | rclone rcat "$STAGING/$1" --quiet; }

docker exec "$DB" pg_dump -U performance -d performance --no-owner --no-privileges --encoding=UTF8 | put db.sql.gz.age

MANIFEST=$(docker exec "$DB" psql -U performance -d performance -At -c "
  select table_name||' '||
    (xpath('/row/c/text()', query_to_xml('select count(*) as c from public.'||quote_ident(table_name), false, true, '')))[1]::text
  from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by 1")
TABLES=$(printf '%s\n' "$MANIFEST" | grep -c .)
printf '%s\n' "$MANIFEST" | put manifest.txt.gz.age

# Verify every piece landed and is non-trivial before promoting the folder.
for f in db.sql.gz.age manifest.txt.gz.age; do
  bytes=$(rclone lsl "$STAGING/$f" --quiet | awk '{print $1}')
  [[ "${bytes:-0}" -gt 100 ]] || fail "$f missing or too small ($bytes bytes)"
done
rclone moveto "$STAGING" "$FINAL" --quiet

# Retention: drop backups (and leftover failed staging folders) older than KEEP_DAYS.
rclone delete "$REMOTE" --min-age "${KEEP_DAYS}d" --quiet
rclone rmdirs "$REMOTE" --leave-root --quiet

date -u +%FT%TZ > "$STATE/last-success"
echo "$(date -u +%FT%TZ) backup ok: $FINAL ($TABLES tables)"
