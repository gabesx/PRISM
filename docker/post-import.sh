#!/bin/bash
# Run by import-hosted.sh right after "IMPORT VERIFIED", on the freshly imported local DB only (never on hosted):
#   1. delete the legacy Momus rows that live in the shared hosted `settings` table
#   2. reset every account still on the seeded password (password123) to a random one-time password,
#      keeping must_change_password and signing the account out everywhere; the one-time passwords go to a
#      mode-600 file outside the repo and are never printed
#   3. switch auto-sync, GitHub/Confluence sync and both digests OFF (docker/cutover-settings.sh)
#
#   docker/post-import.sh [db-container] [one-time-password-file]
set -euo pipefail
cd "$(dirname "$0")/.."
DB="${1:-performance-db-1}"
OTP="${2:-$HOME/.local/state/performance/one-time-passwords-$(date +%Y%m%dT%H%M%S).txt}"
psql_() { docker exec -i "$DB" psql -U performance -d performance -v ON_ERROR_STOP=1 -X -q -At "$@"; }

# Momus-owned rows the hosted project still carries; this app never reads them.
LEGACY="'jira_api_token','jira_url','jira_username','jira_enabled','bug_budget_last_sync_user','bug_budget_last_sync_user_id','gitlab.api_url','gitlab.enabled','gitlab.group'"
echo "== deleting legacy Momus settings keys"
deleted=$(psql_ -c "delete from public.settings where key in ($LEGACY) returning key" | sort)
for k in $deleted; do echo "  deleted settings key: $k"; done
[[ $(echo "$deleted" | grep -c .) -eq 9 ]] || echo "  note: expected 9 keys, deleted $(echo "$deleted" | grep -c .)" >&2

echo "== resetting seeded passwords (one-time passwords -> $OTP)"
mkdir -p "$(dirname "$OTP")"; chmod 700 "$(dirname "$OTP")"
( umask 077; psql_ <<'SQL' > "$OTP" )
begin;
create schema _pgc;
create extension pgcrypto schema _pgc;
with seeded as materialized (
  -- bcryptjs writes $2b$, pgcrypto reads $2a$ (identical for passwords under 72 bytes)
  select id from public.users
   where _pgc.crypt('password123', regexp_replace(password_hash, '^[$]2b[$]', '$2a$')) = regexp_replace(password_hash, '^[$]2b[$]', '$2a$')
), otp as materialized (
  select id, translate(encode(_pgc.gen_random_bytes(18), 'base64'), '+/=', '-_') as pw from seeded
)
update public.users u
   set password_hash = _pgc.crypt(o.pw, _pgc.gen_salt('bf', 10)),
       must_change_password = true,
       session_version = u.session_version + 1,
       updated_at = now()
  from otp o where u.id = o.id
returning u.email || E'\t' || o.pw;
drop extension pgcrypto;
drop schema _pgc;
commit;
SQL
chmod 600 "$OTP"
echo "  reset $(grep -c . "$OTP") account(s):"
cut -f1 "$OTP" | sed 's/^/    /'

echo "== switching automatic jobs OFF"
docker/cutover-settings.sh off "$DB"
echo "POST-IMPORT DONE"
