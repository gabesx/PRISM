#!/bin/bash
# End-to-end health check of the self-hosted Performance stack, run from the Mac host.
# Used after every reboot (launchd, see docs/ops/runbook.md) and any time you want a one-shot answer:
#   docker/health-check.sh [--wait SECONDS]     exit 0 = all checks pass
# --wait keeps retrying until everything is green or the time is up (cold boot: Colima VM -> firewall
# unit -> Docker -> containers -> Funnel). The VM firewall unit is the Momus one (shared, VM-wide).
set -uo pipefail
export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin
cd "$(dirname "$0")/.."

WAIT=0; [[ "${1:-}" == "--wait" ]] && WAIT="${2:-600}"
URL=$(grep '^PERFORMANCE_PUBLIC_URL=' .env.production.local | cut -d= -f2-)
SERVICES="db web cron tailscale"
fails=0; out=""

# NB: never `cmd | grep -q` under pipefail (SIGPIPE makes a passing check fail); capture, then compare.
pass() { out+="  ok    $1"$'\n'; }
bad()  { out+="  FAIL  $1"$'\n'; fails=$((fails+1)); }
chk()  { if bash -c "$2" >/dev/null 2>&1; then pass "$1"; else bad "$1"; fi; }
blocked() { # container host port label: a TCP connect must FAIL (the firewall or network isolation drops it)
  if docker exec "$1" nc -z -w 3 "$2" "$3" >/dev/null 2>&1; then bad "$4 (reachable!)"; else pass "$4"; fi; }

run_checks() {
  fails=0; out=""
  chk "Colima VM running" "colima status"
  chk "egress firewall unit active in the VM" "colima ssh -- systemctl is-active --quiet momus-egress"
  chk "firewall rules present (DOCKER-USER, MOMUS-INPUT)" \
    "colima ssh -- sh -c '[ \$(sudo iptables -S DOCKER-USER | grep -c \"^-A\") -ge 20 ] && [ \$(sudo iptables -S MOMUS-INPUT | grep -c \"^-A\") -ge 4 ]'"
  chk "IPv6 disabled in the VM" "colima ssh -- sh -c '[ \"\$(cat /proc/sys/net/ipv6/conf/all/disable_ipv6)\" = 1 ]'"
  for s in $SERVICES; do
    st=$(docker inspect -f '{{.State.Status}}/{{if .State.Health}}{{.State.Health.Status}}{{else}}-{{end}}' "performance-$s-1" 2>/dev/null)
    case "$st" in running/healthy|running/-) pass "container $s ($st)";; *) bad "container $s (${st:-missing})";; esac
  done
  # Only this stack's containers: another stack on the same Colima VM may publish a (loopback) port of its own.
  chk "no published host ports" "[ -z \"\$(docker ps --filter name='^performance-' --format '{{.Ports}}' | grep -- '->')\" ]"
  chk "no Colima/Lima listener on the Mac except loopback" \
    "! lsof -nP -iTCP -sTCP:LISTEN | grep -E 'limactl|colima|docker' | grep -vE '127\.0\.0\.1:|\[::1\]:'"
  blocked performance-web-1 192.168.5.2 22 "web cannot reach the Mac host (192.168.5.2)"
  blocked performance-web-1 192.168.5.1 22 "web cannot reach the VM (192.168.5.1)"
  blocked performance-db-1 1.1.1.1 443 "db has no outbound access"
  for m in momus-kong-1:8000 momus-db-1:5432 momus-web-1:3000; do
    for ip in $(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' "${m%%:*}" 2>/dev/null); do
      blocked performance-web-1 "$ip" "${m##*:}" "web cannot reach another stack (${m%%:*} $ip)"
    done
  done
  chk "web resolves DNS" "docker exec performance-web-1 nslookup example.com"
  chk "migrations all applied" \
    "[ \"\$(docker exec performance-db-1 psql -U performance -d performance -Atc 'select count(*) from _prisma_migrations where finished_at is null and rolled_back_at is null')\" = 0 ]"
  chk "Tailscale node Running, tag:performance" \
    "docker exec performance-tailscale-1 tailscale status --json | python3 -c \"import sys,json;d=json.load(sys.stdin);sys.exit(0 if d['BackendState']=='Running' and 'tag:performance' in (d['Self'].get('Tags') or []) else 1)\""
  chk "Funnel on" "[[ \"\$(docker exec performance-tailscale-1 tailscale funnel status)\" == *'Funnel on'* ]]"
  chk "public URL serves the app ($URL/login = 200)" "[ \"\$(curl -s -o /dev/null -m 20 -w '%{http_code}' $URL/login)\" = 200 ]"
  chk "public /api/cron/sync never reaches the app" "[ \"\$(curl -s -m 20 --path-as-is $URL/api/cron/sync)\" = 'Not Found' ]"
  chk "cron container reaches /api/cron/sync internally (200)" \
    "docker exec performance-cron-1 node -e \"fetch('http://web:3000/api/cron/sync',{headers:{authorization:'Bearer '+process.env.CRON_SECRET}}).then(r=>process.exit(r.status===200?0:1)).catch(()=>process.exit(1))\""
  chk "backup job loaded in launchd" "launchctl print gui/$(id -u)/id.allofresh.performance-backup"
  chk "last backup is younger than 26h" \
    "python3 -c \"import datetime as d,sys,os;t=open(os.path.expanduser('~/.local/state/performance-backup/last-success')).read().strip();a=d.datetime.now(d.timezone.utc)-d.datetime.fromisoformat(t.replace('Z','+00:00'));sys.exit(0 if a.total_seconds()<26*3600 else 1)\""
}

deadline=$(( $(date +%s) + WAIT ))
while :; do
  run_checks
  [[ $fails -eq 0 || $(date +%s) -ge $deadline ]] && break
  sleep 20
done
echo "$(date '+%F %T %Z')  uptime: $(uptime | sed -E 's/.*up ([^,]+),.*/\1/')"
printf '%s' "$out"
if [[ $fails -eq 0 ]]; then echo "HEALTHY: all checks passed"; else echo "UNHEALTHY: $fails check(s) failed"; fi
exit $(( fails > 0 ))
