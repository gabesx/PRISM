#!/bin/bash
# Switch every automatic outbound job OFF (or restore it) in the self-hosted DB, before `web` ever starts
# against freshly imported data. The hosted settings come across with the import, and the 1-minute
# in-process ticker plus the hourly cron container would otherwise sync Jira/GitHub/Confluence and
# post digests as soon as web boots.
#
#   docker/cutover-settings.sh off [db-container]   save current values, then switch jobs off
#   docker/cutover-settings.sh on  [db-container]   put the saved values back (go-live), drop the save table
#   docker/cutover-settings.sh show [db-container]  print the current values
# Default container: performance-db-1. A key that had no row before `off` is deleted again by `on`
# (it returns to the app default).
set -euo pipefail
MODE="${1:?off|on|show}"; DB="${2:-performance-db-1}"
psql_() { docker exec -i "$DB" psql -U performance -d performance -v ON_ERROR_STOP=1 -X -q "$@"; }
KEYS="'performance.auto_sync_enabled','performance.digest.enabled','performance.digest.project.enabled','scm.auto_sync_frequency','confluence.enabled'"

case "$MODE" in
  off)
    psql_ <<SQL
begin;
create table if not exists public._cutover_saved_settings (key text primary key, value text not null);
insert into public._cutover_saved_settings select key, value from public.settings where key in ($KEYS) on conflict do nothing;
insert into public.settings(key, value, updated_at) values
  ('performance.auto_sync_enabled', 'false', now()),
  ('performance.digest.enabled', 'false', now()),
  ('performance.digest.project.enabled', 'false', now()),
  ('scm.auto_sync_frequency', '"off"', now()),
  ('confluence.enabled', 'false', now())
on conflict (key) do update set value = excluded.value, updated_at = now();
commit;
SQL
    ;;
  on)
    psql_ <<SQL
begin;
delete from public.settings where key in ($KEYS) and key not in (select key from public._cutover_saved_settings);
update public.settings s set value = v.value, updated_at = now() from public._cutover_saved_settings v where s.key = v.key;
drop table public._cutover_saved_settings;
commit;
SQL
    ;;
  show) ;;
  *) echo "usage: $0 off|on|show [db-container]" >&2; exit 2 ;;
esac
psql_ -At -c "select key||' = '||value from public.settings where key in ($KEYS) order by key"
