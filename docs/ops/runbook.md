# Performance Dashboard: self-hosted operations

Runs on the Mac mini in the shared Colima VM, next to the Momus stack: web + Postgres + an hourly cron container, published only through an outbound Tailscale Funnel at `https://performance.tailcbaf64.ts.net`. Never restart Colima or touch the `momus` compose project from here.

```bash
alias dc='docker compose --env-file .env.production.local -f docker/docker-compose.yml'
dc up -d                    # start / apply changes (images must already be built, see Build)
dc ps                       # status
docker/health-check.sh      # full check, exit 0 = healthy; --wait 600 retries until green
```

## 1. Layout

| Service | Role | Networks |
|---|---|---|
| `db` | Postgres 17 (Debian trixie, ICU en-US like hosted; named volume `db-data`), no egress, no published port | backend |
| `web` | Next.js standalone, non-root, read-only fs, `cap_drop` ALL | backend, edge, egress |
| `cron` | Calls `http://web:3000/api/cron/sync` at minute 30 of every hour with the Bearer `CRON_SECRET` | backend |
| `tailscale` | Userspace, `tag:performance`, Funnel to `web:3000`, state in `ts-state` | edge, egress |
| `migrate` | One-off `dc run --rm migrate` (`prisma migrate deploy`) | backend |

`backend` and `edge` are internal (no egress); only `web` (Jira, GitHub, Confluence, webhooks) and `tailscale` reach the internet. The VM firewall (Momus `docker/colima.yaml`, VM-wide) blocks the Mac, the VM, the LAN, IPv6 and link-local from every container. Docker's own bridge isolation keeps this project away from the Momus containers; `docker/health-check.sh` re-proves both.

**Build** (the VM is shared; cap the build so it cannot starve Momus, and run it in a quiet period):

```bash
DOCKER_BUILDKIT=0 docker build --memory 3328m --memory-swap 3328m --cpu-quota 200000 -f docker/Dockerfile.web --target runner  -t performance-web:local .
DOCKER_BUILDKIT=0 docker build --memory 3328m --memory-swap 3328m --cpu-quota 200000 -f docker/Dockerfile.web --target migrate -t performance-migrate:local .
```

Measured: about 1m45s, load average peaking near 1.3 on 4 CPUs. The cap was 2560m until 2026-11-08, when `next build` was killed (SIGKILL) in its type-check step; `docker/deploy.sh` now uses 3328m (override with `PERFORMANCE_BUILD_MEMORY`; the VM has 6 GiB). Do not use `dc up --build` (BuildKit has no resource cap).

## 2. Environment

Compose strips quotes from values in the env file, but `docker run --env-file` does **not**: a quoted `SETTINGS_ENCRYPTION_KEY="..."` passed that way is a different (wrong) key. Pass such values with `-e NAME` from a shell variable instead.

Secrets live in the untracked, mode-600 `.env.production.local` at the repo root. Never print or commit it.

| Variable | Source |
|---|---|
| `SESSION_SECRET`, `CRON_SECRET`, `POSTGRES_PASSWORD` | Generated for this stack (`openssl rand`) |
| `SETTINGS_ENCRYPTION_KEY` | **Copied from Vercel by the owner.** Encrypts the stored Jira/GitHub/webhook tokens; a new key means re-entering them |
| `HOSTED_DB_URL` | Cutover only: hosted Supabase **session pooler** URL, port 5432. Remove after cutover |
| `TS_AUTHKEY` | Tailscale auth key tagged `tag:performance`; used on first start only (`TS_AUTH_ONCE`) |
| `PERFORMANCE_PUBLIC_URL` | `https://performance.tailcbaf64.ts.net` (used by `health-check.sh`, and passed to `web` as `APP_PUBLIC_URL` for the Google redirect URI) |
| `ALLOW_WEB_MIGRATE`, `APP_TIMEZONE` | Copied from the Vercel project |
| `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET`, `GITHUB_OAUTH_CALLBACK_URL` | Only if `github.auth_mode = oauth`. The callback becomes `https://performance.tailcbaf64.ts.net/api/settings/github/oauth/callback`; update it in the GitHub OAuth App |

`SETTINGS_ENCRYPTION_KEY` **must also live in the password manager**, never only on the Mac. It is not in the backups (ciphertext and key are kept apart on purpose).

## 3. Scheduling

Two things can fire jobs: the in-process ticker (every minute; it starts because the DB host `db` looks local) and the `cron` container (`30 * * * *`, UTC).

- Jira sync: guarded by the sync lock and `performance.last_sync_at`. SCM sync: running-lock and `scm.last_sync_at`.
- The KPI digest runs only from the cron endpoint, once per ISO week (`digest.last_sent_week`).
- The Jira sync, project digest and **KPI digest** all fire in the hour configured in Settings (Jakarta time); there is no fixed trigger hour. Hourly cron is what makes the configured hour deliverable.
- The project digest and the Confluence sync run from both the ticker and cron. Cron runs at minute 30, not 0, so the ticker (which fires at the top of the hour) has already set the last-sent marker and cron cannot send it twice.
- With the hosted settings (every schedule hour = 8 WIB), jobs fire in the same 08:xx WIB hour as on Vercel, only earlier (08:00 from the ticker instead of ~08:33); hourly cron sends nothing at any new hour.

Public protection of `/api/cron/sync`: the Funnel serves `/api/cron/` from a Tailscale `Text` handler (answers 200 `Not Found`, never reaches the app), including trailing paths and encoded or dot-segment variants (verified). `CRON_SECRET` (96 hex chars) still guards the route. The cron container calls `web:3000` directly.

## 4. Login security

- Sign-in limits: 5 failed attempts per email and 20 per IP per 15 minutes by default (bounded settings, never off). Counters are in the database (`auth_throttle`, hashed keys, purged hourly), so a restart or redeploy no longer resets them. A successful sign-in clears only that account's counter and gives back its own single attempt on the address's budget; it never clears the failures already counted against the address. Because the budget is taken before the password is checked, at most (limit - failures) sign-ins from one address can be in flight at the same instant.
- **Client address, and the documented proxy chain.** Published through one proxy of ours: **internet → Tailscale Funnel → `web:3000`** (the `web` container is reachable only on the internal Docker network and through the Funnel). The Funnel appends the connecting client's address as the LAST `X-Forwarded-For` entry, so `TRUSTED_PROXY_HOPS=1` (the default): the client is the last entry; anything the client wrote to its left is ignored. If a second proxy of ours is ever put in front, set `TRUSTED_PROXY_HOPS=2`; if the chain is changed and the setting is not, every visitor is charged to a proxy's address (one shared budget) or to the shared `unidentified` bucket, and `[auth:config]` is logged once. `0` trusts no proxy. A missing, short or malformed header is never guessed at. `X-Real-IP` and `X-Vercel-Forwarded-For` are ignored off Vercel. **To validate the setting against reality**: from a device with a known public address (a phone on mobile data) make ONE wrong sign-in on the live site, then on the host run `npx tsx scripts/performance/check-client-ip.ts --address <that address>`: FOUND means the app charged that device's own address (correct); NOT FOUND means it charged a different hop. `check-client-ip.ts --header "<captured X-Forwarded-For>"` shows what a header resolves to and warns when the result is a private address (usually one hop too low). The tests encode this chain, but they cannot prove what the live Funnel sends: that check is yours to run after any change to the chain.
- **Google sign-in (steps 4c to 4e; OFF until an administrator enables it, never enabled by a deploy).** `APP_PUBLIC_URL` (the origin the app is published at, https, no path) is required: the redirect URI registered with Google is `<APP_PUBLIC_URL>/api/auth/google/callback`, built from configuration and never from a request's Host. Admin API `GET/PUT /api/settings/auth/google` (admin only): client ID, client secret (write-only, encrypted, never returned), allowed domains (an empty list is allowed and shows a clear warning). A change to any of them clears the verification in the same transaction. **Verification** is a real Google sign-in started by a signed-in administrator (`POST /api/auth/google/start` with `{"intent":"test"}`): the flow is single-use, bound to that browser and that administrator's session, and creates no session, user or link; the outcome is recorded as verified, failed (with a reason code) or stale. A verification is good for 30 days and only while the configuration fingerprint (issuer, client ID, secret, redirect URI, allowed domains) is unchanged. Real Google has NOT been exercised: see docs/auth-foundation.md for the staging checklist. **Enabling** (Settings → Authentication & SSO): save the provider, run the test sign-in, connect your own Google account under My account, then switch Google on; the page refuses until all three are true. People sign in with Google only if their account is linked (by `sub`, never by email); the first link to an account that has a password needs that password; no account is created through Google. **Switching it off** without touching passwords: the switch on that page, or on the host set `AUTH_SSO_DISABLED=1` on `web` and restart `web` only (start, callback and link-confirm answer 404; remove it to restore). **Lost or compromised Google account:** an administrator disconnects it from the user's row (confirmed, audited, signs that user out everywhere); relinking needs the account's password. Changing the client ID, secret or allowed domains switches Google off and clears its verification. The page refuses any change that would leave no administrator able to sign in. Monitoring: `[auth:infra] stage=oidc_start|oidc_callback|link_challenge|identity` marks a database or provider-path failure; refusals are audited as `auth.sso_failed` with a reason code (never a token, code or state).
- **Monitoring.** `[auth:infra] stage=<stage> error=<name> code=<code>` marks the database failing in the sign-in/session path (stages: throttle, user_lookup, session_create, session_verify, session_touch, session_revoke, legacy_cutoff, audit, and for Google oidc_discovery, oidc_flow, oidc_start, oidc_callback, link_challenge, identity). Invalid credentials are never logged this way. While it happens: sign-in answers 503, signed-in requests fail as errors (never as "signed in"), and logout says when the server could not confirm. Alert on this prefix.
- **Recovering a locked-out administrator (break-glass).** Host only, in a terminal, with the app's database credentials in the environment; there is no HTTP endpoint for this and there must not be one. Use it only when no administrator can sign in.
  1. On the host, from the repo: `npx tsx scripts/performance/reset-admin-password.ts --email <the administrator's email>`. It takes no password and no `--yes`: unknown options are errors, so a credential cannot be put on a command line (it would sit in the process list and shell history).
  2. It will not run without a terminal (not from a pipe, a script or a cron job): the temporary password is shown once, to a person, and must not be capturable by a log collector or `> file`.
  3. It checks the account and shows what it will do: set a one-time temporary password (18 bytes from the operating system's CSPRNG, base64url, never stored or logged), force a change at next sign-in, end every session of that account, clear its lockout counter, write an audit event. **Type the account's email back to confirm.** Anything else, or Ctrl-D, cancels and is audited as `aborted_by_operator`.
  4. Read the password off the screen once and give it to the administrator over a channel you trust. They sign in normally (credential check, rate limits and session creation all still apply) and are forced to choose their own password.
  5. If email/password sign-in has been switched off in settings, the password cannot be used yet: set `AUTH_FORCE_PASSWORD_LOGIN=1` on `web` and restart `web` only; remove it afterwards. The override only re-enables the password method; it bypasses nothing else.
  6. It refuses a non-administrator, and a deactivated, pending, rejected or deleted account (recovery is not a way around account authorization): re-enable the account from the user screen first. Every attempt is audited as `auth.admin_recovery_cli` with the operating-system user, the target, and one of `completed`, `refused_not_found`, `refused_not_admin`, `refused_not_active`, `aborted_by_operator`. The Security Audit shows these; review them after any use.
- **Unlocking a sign-in lockout (routine).** Same conditions (host, terminal): `npx tsx scripts/performance/unlock-sign-in.ts --email <address> --reason "<why>"` clears the failure counter of ONE account, or `--ip <address>` clears ONE address's budget. `--reason` (at least 10 characters) is required and goes to the audit log; you confirm by typing the account or address back; no `--yes`. It cannot clear everything, cannot clear the shared `unidentified` budget (that one belongs to every request whose address could not be resolved; fix `TRUSTED_PROXY_HOPS` instead), and cannot change a password or an account. Audited as `auth.throttle_unlocked`. **Manual SQL on `auth_throttle` is an emergency procedure** (the database is the problem, or the command cannot run), not the routine path: `DELETE FROM auth_throttle WHERE key_hash = encode(sha256('login:email:<lower-cased email>'::bytea), 'hex');` for one account. Never `TRUNCATE` or delete the table: that hands every address a fresh guessing budget.
- **Rollback across server-side sessions** is a decision, not a routine step: run `npx tsx scripts/performance/check-rollback-floor.ts` (exit 1 blocks it; exit 3 means the session boundary has not been acknowledged; `--accept-session-boundary` acknowledges). See docs/auth-foundation.md.
- Counters are in the database, so a restart or redeploy does NOT reset them (Upstash is not involved).
- **The per-email limit still lets anyone lock out a known email** by failing five logins for it (15 minutes each time). Accepted; the account owner can wait out the window. Restarting `web` no longer clears it. For an administrator, the break-glass command below clears it; for anyone else an operator can delete that one counter: `DELETE FROM auth_throttle WHERE key_hash = encode(sha256('login:email:<lower-cased email>'::bytea), 'hex');`

## 4b. GitHub sync depends on one person's token

`github.auth_mode` is `oauth` and the stored `github.oauth_access_token` belongs to the account that clicked Connect (`github.oauth_connected_account`; scope `read:org,repo,user:email`). The org-wide SCM sync runs on that token, so it stops when that person leaves the org, revokes the app or their token is rotated (symptom: SCM sync runs fail with 401 / Bad credentials in Settings). The sync does not need any `GITHUB_OAUTH_*` variable; they are only used by the Connect flow, and none are set here.

If it dies, pick one:
- **Switch to a service-account PAT (preferred):** Settings > GitHub, set `auth_mode` to `pat` and save a PAT from a service account (read access to the org's repos). A `github.api_token` is already stored (it decrypts; its validity was not tested).
- **Reconnect OAuth:** add `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET` and `GITHUB_OAUTH_CALLBACK_URL=https://performance.tailcbaf64.ts.net/api/settings/github/oauth/callback` to `.env.production.local`, set the same callback URL in the GitHub OAuth App (it allows only one), `dc up -d --force-recreate --no-deps web`, then Settings > Connect GitHub as an org member.

## 5. Updating

```bash
git pull   # then build both images (section 1)
dc run --rm migrate && dc up -d --force-recreate --no-deps web cron
docker/health-check.sh --wait 300
```

## 5b. Release images and retention

`docker/deploy.sh` preserves the image that is running before it changes anything, and records each deploy. Manifest: `~/.local/state/performance-releases/manifest.json` (`PERFORMANCE_RELEASE_MANIFEST` overrides it). All commands: `npm run release:images -- <command>`.

- **Before the deploy** (fail-closed): the running `performance-web` (and `performance-migrate`) image gets an immutable tag `release-<sha7>-<yyyymmdd UTC>-<image id12>`. An existing release tag is never moved; a conflict aborts the deploy before anything changes. `performance-web:previous` is a convenience pointer only.
- **After a healthy deploy**: the new build is recorded as `deployed` (or `failed`). deploy.sh never deletes an image and never marks a release verified.
- **Verify** (human step, after checking production): `release:images -- verify --release <sha7> --confirmed-by "<name>" --yes-verified`. This tags the verified image with its own release tag.
- **Retention**: `retain` is a dry run unless `--execute`. It keeps the 3 most recent verified releases, the current and running images, `:previous`/`:local`, and anything under `hold --release <sha7> --reason "..."`. It removes only `release-*` tags of `performance-web`/`performance-migrate`, never an image any container (running or stopped) uses. With no verified release in the manifest it removes nothing.
- **Cleanup of untagged build-stage images**: `cleanup --ids <id>[,<id>...]` is a dry run unless `--execute`. Explicit ids only; each must be untagged, unused by any container, and provably a Performance build stage. Never a prune, never `-f`, never volumes. Momus and other projects' images are never candidates.
- **Roll back**: `docker tag performance-web:<release tag> performance-web:local && docker compose --env-file .env.production.local -f docker/docker-compose.yml up -d --force-recreate --no-deps web cron` (deploy.sh prints it with the real tag). Run `status` to list the tags.

## 6. Boot and the joint reboot window

Containers restart with Docker (`restart: unless-stopped`) and Docker starts after the firewall unit inside the VM. The Colima job (`id.allofresh.momus-colima`) is a **LaunchAgent**, so it only starts once a user session exists. `pmset autorestart 1` brings the Mac back after a power loss, but **auto-login is not enabled** (no `autoLoginUser`, no `/etc/kcpassword`; FileVault is off, so it could be): after a reboot or power cut, nothing starts until someone logs in at the console. Turn it on (System Settings > Users & Groups > Automatically log in as) or accept that downtime is open-ended.

Install on the Mac (outside the repo), only after the real import is verified: the backup job `id.allofresh.performance-backup` (daily 03:50, after Momus 03:30) running `~/.local/share/performance/backup.sh`, and a boot check `id.allofresh.performance-bootcheck` running `docker/health-check.sh --wait 900`. Copy the Momus plists and change the label, script and log names. After editing `docker/backup.sh` run `cp docker/backup.sh ~/.local/share/performance/`.

**One reboot window for both apps** (last measured boot, Momus only: kernel boot 22:13:05, Colima start 22:13:57, health check green 22:14:44, i.e. about 1m40s to healthy when the login is fast). Expected downtime for both apps: **about 4 to 6 minutes** (graceful stop 30 to 60 s, boot and login about 1 minute, VM, firewall, containers and both Funnels about 2 minutes), longer if the login is slow. Pick a window outside 07:30 to 09:00 WIB (sync and digests), 03:20 to 04:00 (backups) and minute 30 of any hour (cron). Order:

1. Both `docker/health-check.sh` runs are green; run both backup scripts by hand and confirm `last-success` for each; have the Mac login password at hand (or enable auto-login first).
2. Announce the window. Note the time.
3. `docker stop $(docker ps -q)` (10 s grace; Postgres shuts down cleanly), then `colima stop` (a deliberate stop exits 0, so launchd does not restart it).
4. Restart the Mac (Apple menu > Restart). Do not hold the login screen: log in as soon as it appears.
5. Do nothing while launchd starts Colima, the firewall unit, Docker and both stacks. Both boot checks run on their own and write `~/Library/Logs/momus-bootcheck.log` and `~/Library/Logs/performance-bootcheck.log`; a failure raises a notification.
6. Verify: both logs end with `HEALTHY: all checks passed`; both public URLs answer 200; `docker exec performance-cron-1 ...` internal call returns 200; the Performance cron container is running; nothing syncs or posts that was not already due.
7. Record the actual downtime in this file. Rollback: `colima start` by hand, then `docker/health-check.sh --wait 300` for each stack.

## 7. Backups and restore

`docker/backup.sh`: `pg_dump | gzip | age | rclone` to `gdrive:performance-backups/<stamp>/` (`db.sql.gz.age` and `manifest.txt.gz.age`), 30-day retention, notification on failure. It reuses the Momus age **public** key (`~/.config/momus-backup/recipient.txt`) and rclone remote; the private key is in the password manager and never on the Mac.

Restore test (rehearsed with a throwaway key: 26/26 tables matched the manifest, `_prisma_migrations` included; the activity log adds `user_activity`, so the manifest now lists 27 tables):

```bash
R=gdrive:performance-backups; S=<stamp from: rclone lsf $R --dirs-only>; K=<path to the age private key>
docker network create --internal perf-restore-test
docker run -d --rm --name perf-restore-db --network perf-restore-test --cap-drop ALL \
  --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add FOWNER --cap-add SETGID --cap-add SETUID \
  -e POSTGRES_USER=performance -e POSTGRES_PASSWORD=scratch -e POSTGRES_DB=performance postgres:17-trixie
rclone cat $R/$S/db.sql.gz.age | age -d -i "$K" | gunzip | docker exec -i perf-restore-db psql -U performance -d performance -v ON_ERROR_STOP=1 --single-transaction -q
rclone cat $R/$S/manifest.txt.gz.age | age -d -i "$K" | gunzip | sort   # compare with the same counts query on the scratch DB
docker stop perf-restore-db; docker network rm perf-restore-test
```

To restore the live stack: stop `web cron`, load the dump into `db` the same way (into an empty database), run `dc run --rm migrate`, run the activity prune (`docker exec performance-db-1 psql -U performance -d performance -c "delete from user_activity where created_at < now() - interval '90 days'"`), start `web cron`. The prune matters because a restored dump can hold rows older than 90 days that the app would otherwise only remove at the next minute-30 cron run. The stored tokens only decrypt with `SETTINGS_ENCRYPTION_KEY` from the password manager.

## 8. Shared hosted project

The hosted Supabase project also holds Momus's legacy tables (`bug_budget*`, `cron_schedules`, `user_permissions`, `indonesian_holidays`, `jira_field_mappings`, `qa_checker_names`, `cache_versions`) and legacy `settings` rows (`jira_*` plaintext, `bug_budget_*`, `gitlab.*`). `docker/import-hosted.sh` imports only the tables in `prisma/schema.prisma` plus `_prisma_migrations`. Freezing hosted writes affects both apps, and the hosted password reset (section 9) must be coordinated with the Momus cutover.

## 9. Cutover checklist (hosted Supabase + Vercel -> self-hosted)

Do not start until the owner says go. Everything that can write to hosted must be off before the import, and everything that can send or sync must stay off until go-live.

**A. Before the window**
- [ ] `docker/health-check.sh` green (the backup lines stay red until the backup job is installed after the import); `SETTINGS_ENCRYPTION_KEY` is in the password manager.
- [ ] `docker/import-hosted.sh --check`: user ends in the expected project ref, server version <= 17, the schema diff lists only Momus's tables (not this app's), migration status says up to date (one rolled-back-and-reapplied `20261027000000_add_workload_analysis_tables` row is expected, not an error).
- [ ] Rehearsal into a scratch container prints `IMPORT VERIFIED` and `POST-IMPORT DONE`; `prisma migrate deploy` against it says `No pending migrations`.
- [ ] Local DB collation matches hosted: ICU `en-US` (`datlocprovider = i`).

**B. Freeze hosted writes**
The Vercel deployment no longer exists, so nothing writes to hosted any more (done at the 2026-10-28 cutover without the Vercel cron / Deployment Protection steps). Prove it: three snapshots of every imported table, 60 s apart (row counts plus latest `updated_at`/`created_at`/`started_at`), all identical, with a guard that every snapshot is complete.
Then keep an encrypted safety copy outside the 30-day backup folder: `pg_dump` of the imported tables streamed `| gzip | age -r <recipient> | rclone rcat` to `gdrive:performance-pre-cutover/<stamp>/` plus an encrypted row-count manifest, and verify it decrypts with the private key (all tables present, counts match) before importing.

**C. Final import (assistant)**
- [ ] `dc stop web cron`. No rollback dump of the local DB: it is empty before the import, and the safety copy above replaces it.
- [ ] `docker/import-hosted.sh`: require `IMPORT VERIFIED` (any `DIFF` stops everything), then `POST-IMPORT DONE`. It deletes the 9 legacy Momus keys from the **local** `settings` (`jira_api_token`, `jira_url`, `jira_username`, `jira_enabled`, `bug_budget_last_sync_user`, `bug_budget_last_sync_user_id`, `gitlab.api_url`, `gitlab.enabled`, `gitlab.group`; the 72 `users.*` audit rows stay), resets every account still on `password123` to a random one-time password (file in `~/.local/state/performance/`, mode 600, never printed; `must_change_password` stays on, sessions are invalidated), and switches auto-sync, GitHub/Confluence sync and both digests OFF.
- [ ] Hand the one-time passwords to their owners out of band, then delete the file.
- [ ] `prisma migrate deploy` (`dc run --rm migrate`) says `No pending migrations`; `flag-seeded-passwords.ts` (no `--apply`) says no seeded password is left.
- [ ] `dc up -d db web cron` (Tailscale stays stopped). **Verify nothing syncs or sends**: `docker/cutover-settings.sh show`; call the cron endpoint from the cron container and expect every job `ran:false` with a disabled reason; no new `jira_sync_runs`/`digest_send_runs` row; no webhook post; web log quiet.
- [ ] `dc up -d tailscale` (Funnel on), `docker/health-check.sh --wait 300` green.

**D. Go live**
- [ ] Sign in as an admin with a one-time or existing password; open the dashboard and Settings.
- [ ] `docker/cutover-settings.sh on` (restores the hosted values), then trigger one Jira sync from Settings and confirm it completes.
- [ ] Install the backup job and boot check (section 6) and run one backup by hand; announce the new URL.
- [ ] Schedule the joint reboot window (section 6).

**E. Rollback**: the Vercel deployment is gone, so a rollback means a new Vercel project from this repo with the env vars re-entered, and the hosted Supabase project (untouched, read-only since cutover) as the data source. Data written locally since cutover is not merged back.
- From `.env.production.local`: `SESSION_SECRET`, `CRON_SECRET`, `SETTINGS_ENCRYPTION_KEY` (without it the stored tokens cannot be decrypted), `APP_TIMEZONE`, `ALLOW_WEB_MIGRATE`, and any other app setting the old project had.
- Not from the env file: the hosted DB credentials (`DATABASE_URL` / `DIRECT_URL` equivalents). They come from `HOSTED_DB_URL` (session pooler, port 5432) or the Supabase dashboard. The env file's `DATABASE_URL` for the local stack is internal to Docker and useless on Vercel.
- Recreate a Vercel cron for `/api/cron/sync` (the removed `vercel.json` is in git history; it ran daily at `0 1 * * *`, and the app now only sends a digest or sync when the configured Jakarta hour arrives, so use an hourly schedule), then `dc stop web cron tailscale` so two instances never sync or post at once.
- **Do not pause or delete the hosted project until the joint reboot test has passed and the stack has been stable for a week.** It is the rollback data source.

## 10. After cutover

- [ ] Rotate the Jira and GitHub tokens in Settings (the old ones sat in the hosted database; the hosted `settings` table also still holds Momus's plaintext Jira token: coordinate that rotation).
- [ ] Reset the hosted DB password, remove `HOSTED_DB_URL`, pause or delete the hosted project only after the reboot test has passed and the stack has been stable for a week.
- [ ] Delete `gdrive:performance-pre-cutover/<stamp>/` only once the hosted project is gone and the stack has been stable for weeks.
- [ ] Move the age private key into the password manager and delete any copy on the Mac.
- [x] Vercel cleanup: `@vercel/analytics`, `@vercel/speed-insights`, the `vercel-build` script, `vercel.json` and the `VERCEL`-gated runtime branches are removed. Remaining mentions in this runbook (section 9 rollback) are historical.

## 11. Activity log

Settings > My activity (`/settings/activity`; labelled "Activity log" for admins) records which page each signed-in user opens and for how long (route pattern, no query string, and the target Jira user id on the two per-person pages, i.e. which colleague's page was opened; admins can see it and the notice says so; a random per-tab session id, server-computed start time and active duration). No IP address and no user agent are stored; the IP is only a rate-limit key. Time counts only while the tab is visible and the user interacted in the last 5 minutes, capped at 2 hours per visit. Durations are reported by the browser, so they are approximate and can be wrong or manipulated by the client; the notice says so. The log measures page-open time, not work output, and should not be used as a measure of work output. The endpoint stores at most 2000 rows per user per rolling 24 hours (at most 10 requests per minute per user) and answers 429 beyond that.

- **Who is tracked.** Only users who can use the app: `access_performance` (admin, supervisor and manager by default; the `user` role only if granted through `extraPermissions`) and not waiting on a forced password change. Everyone else can sign in but sees the 403 page or the account page; the layout does not mount the tracker for them and the endpoint answers 403.
- **Off by default.** The setting `activity_log.enabled` lives in the `settings` table; an admin flips it on the Activity Log page, which writes an `activity.setting_updated` row to `audit_logs`. While off, the layout does not mount the tracker and `POST /api/activity` answers 204 without storing.
- **Toggling reaches other open tabs only after a full reload.** The tab where an admin flips the setting picks it up at once (the page refreshes its layout, which mounts or unmounts the tracker). Other tabs that are already open keep their state: turning it on does nothing there until they reload, and turning it off leaves them sending, but the endpoint stores nothing.
- **Who sees what.** Admins (`role = admin`) see everyone and may filter by user; every other role sees only their own rows. An admin opening someone else's timeline writes one `activity.view` row to `audit_logs` per admin, target user and hour. Viewing your own writes nothing.
- **Retention.** `/api/cron/sync` deletes rows older than 90 days in chunks of 10,000 at minute 30, also while the setting is off. Backups keep 30 days, so a row can survive up to about 120 days in a backup; the notice says so. After a restore, run the prune before starting `web cron` (section 7).
- **Import.** `docker/import-hosted.sh` treats `user_activity` as local-only (`LOCAL_ONLY_TABLES`): it is not dumped from hosted or verified against it. The import drops the `public` schema, so re-running it on a live database deletes all activity rows too, and `dc run --rm migrate` is needed afterwards to recreate the table.
- **Origin check.** `POST /api/activity` returns 403 unless the `Origin` host equals `Host` (or the last `X-Forwarded-Host` entry); a missing `Origin` is accepted only when `Sec-Fetch-Site` is `same-origin` or absent.

## 12. PRISM (GitHub App integration, Phase A)

Read-only GitHub App integration. Design, registration steps and acceptance criteria: [docs/prism/phase-a.md](../prism/phase-a.md).

- **Env (`.env.production.local`, never in git):** `PRISM_GITHUB_APP_ID`, `PRISM_GITHUB_APP_PRIVATE_KEY_B64`, `PRISM_GITHUB_WEBHOOK_SECRET` (and `..._PREVIOUS` only while rotating); GitHub Docs needs no value of its own (its client ID/secret are saved in Settings > GitHub; the callback URL comes from `APP_PUBLIC_URL`; see `docs/prism/github-docs.md`). Passed to `web` by the compose `environment:` block. Not stored in the database.
- **Off by default.** Settings > PRISM Integration has the switch (`prism.enabled`). While off, the PRISM pages say so, the APIs and the webhook answer 404, and the cron/ticker do nothing.
- **Webhook ingress:** `POST /api/prism/webhooks/github` is public at `proxy.ts` and goes through the Funnel's `/` handler (`/api/cron/` is the only blocked path). It verifies the HMAC itself and writes the delivery to `prism_webhook_deliveries` before it answers 202.
- **Processing:** the 1-minute in-process ticker drains the inbox (database only); the hourly `cron` container call to `/api/cron/sync` also reconciles installations and repositories with GitHub and prunes deliveries older than 30 days. A worker that dies leaves a lease that lapses after 5 minutes; the next pass takes the delivery over (at most 5 attempts, then `failed`).
- **Look at it:** Settings > PRISM Integration > Connection (health, inbox counts, last check), or `select status, count(*) from prism_webhook_deliveries group by 1;`. A `failed` row has a short `last_error` code, never a payload or a secret.
- **Rotate the webhook secret:** set the new value as `PRISM_GITHUB_WEBHOOK_SECRET` and the old one as `PRISM_GITHUB_WEBHOOK_SECRET_PREVIOUS`, redeploy, change the secret in the GitHub App, then remove `..._PREVIOUS` and redeploy.
- **Rotate the private key:** generate a new key in the GitHub App, put its base64 in `PRISM_GITHUB_APP_PRIVATE_KEY_B64`, redeploy, delete the old key in GitHub.
- **Emergency off:** untick PRISM enabled in Settings (immediate), or empty the three env values and redeploy.
