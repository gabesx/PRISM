#!/bin/bash
# Deploy the self-hosted Performance stack from main, run from the Mac host (runbook section 5):
#   docker/deploy.sh [--dry-run] [--allow-destructive]
# Checks the checkout and the pending migrations, takes a backup, tags the current image as :previous,
# frees untagged build leftovers and checks disk space, builds both images, migrates, recreates web + cron and runs the health check.
# --dry-run does every check and prints the plan; it builds, backs up and changes nothing.
# --allow-destructive lets pending migrations that drop, truncate, delete or retype data go ahead.
# PERFORMANCE_SKIP_IMAGE_PRUNE=1 skips the `docker image prune -f` step: it is daemon-wide (every project on the shared Docker daemon, not just this one).
# The free-space check that follows it still runs. Default 0 keeps the previous behaviour.
# Release images: before anything changes, the exact image running in production is preserved under an immutable release-<sha7>-<date>-<id12> tag and
# recorded in a local manifest (scripts/release/images.ts); after the health check the new build is recorded as "deployed". This script never deletes an
# image and never marks a release verified: that needs a human to run the printed `verify` command after checking production.
set -euo pipefail
ORIG_PATH="$PATH"   # what the caller started with: node/npx often live only here (nvm, asdf, ...), not in the fixed PATH below
export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin
cd "$(dirname "$0")/.."

DRY=0
ALLOW_DESTRUCTIVE=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    --allow-destructive) ALLOW_DESTRUCTIVE=1 ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

DB="${PERFORMANCE_DB_CONTAINER:-performance-db-1}"
BACKUP="$HOME/.local/share/performance/backup.sh"
[[ -x "$BACKUP" ]] || BACKUP="docker/backup.sh"
# shellcheck source=lib/destructive-sql.sh
. docker/lib/destructive-sql.sh
# The memory cap of the image build. 2560m was enough until the app grew: `next build` was then killed (SIGKILL) in its type-check step. The VM has 6 GiB and
# the other stacks use under 2 GiB, so 3328m leaves room; override with PERFORMANCE_BUILD_MEMORY if it ever needs to change.
BUILD_MEMORY="${PERFORMANCE_BUILD_MEMORY:-3328m}"
[[ "$BUILD_MEMORY" =~ ^[0-9]+m$ ]] || { echo "ABORT: PERFORMANCE_BUILD_MEMORY must look like 3328m" >&2; exit 1; }
SKIP_IMAGE_PRUNE="${PERFORMANCE_SKIP_IMAGE_PRUNE:-0}"
[[ "$SKIP_IMAGE_PRUNE" =~ ^[01]$ ]] || { echo "ABORT: PERFORMANCE_SKIP_IMAGE_PRUNE must be 0 or 1" >&2; exit 1; }
ROLLBACK="docker tag performance-web:previous performance-web:local && docker compose --env-file .env.production.local -f docker/docker-compose.yml up -d --force-recreate --no-deps web cron"

# The release-image helper is TypeScript run through npx/tsx. node and npx are resolved from the caller's original PATH (no version or install path is
# hardcoded) and used ONLY here: docker and every other command keep resolving from the fixed PATH. The node directory is appended, not prepended, so it
# can never shadow docker, and the helper's own children (`#!/usr/bin/env node`, tsx) can still find node.
NODE_BIN=$(PATH="$ORIG_PATH" type -P node || true)
NPX_BIN=$(PATH="$ORIG_PATH" type -P npx || true)
release_images() { PATH="$PATH:$(dirname "$NODE_BIN"):$(dirname "$NPX_BIN")" "$NPX_BIN" --no-install tsx scripts/release/images.ts "$@"; }

die() { echo "ABORT: $1" >&2; exit 1; }
say() { echo "==> $1"; }
dc() { docker compose --env-file .env.production.local -f docker/docker-compose.yml "$@"; }
do_or_say() { if [[ $DRY -eq 1 ]]; then echo "    would run: $*"; else "$@"; fi; }

# Fail before anything (docker, git, backup) is touched if the helper cannot run: without it there is no preserved rollback image, so there is no deploy.
say "release image tooling"
[[ -n "$NODE_BIN" ]] || die "node was not found on the PATH deploy.sh was started with; it is needed only for the release-image helper. Start deploy.sh from a shell where 'node -v' works (e.g. nvm use)"
[[ -n "$NPX_BIN" ]] || die "npx was not found on the PATH deploy.sh was started with; it is needed only for the release-image helper. Start deploy.sh from a shell where 'npx -v' works"
[[ -x node_modules/.bin/tsx ]] || die "node_modules/.bin/tsx is missing in $PWD: run 'npm ci' there (the release-image helper runs through tsx)"
echo "    node $NODE_BIN, npx $NPX_BIN, tsx node_modules/.bin/tsx"

say "checkout"
[[ -f .env.production.local ]] || die ".env.production.local is missing"
[[ "$(git branch --show-current)" == "main" ]] || die "not on main (on '$(git branch --show-current)')"
[[ -z "$(git status --porcelain)" ]] || die "working tree is not clean"
LOCAL_SHA=$(git rev-parse HEAD)
REMOTE_SHA=$(git ls-remote origin refs/heads/main | cut -f1)
[[ -n "$REMOTE_SHA" ]] || die "could not read origin/main"
[[ "$LOCAL_SHA" == "$REMOTE_SHA" ]] || die "main ($LOCAL_SHA) does not match origin/main ($REMOTE_SHA); git pull first"
echo "    main = origin/main = ${LOCAL_SHA:0:7}"

say "pending migrations"
UNFINISHED=$(docker exec "$DB" psql -U performance -d performance -At -c "select migration_name from _prisma_migrations where finished_at is null and rolled_back_at is null") \
  || die "could not read _prisma_migrations from $DB"
[[ -z "$UNFINISHED" ]] || die "a migration is recorded but not finished: $UNFINISHED"
APPLIED=$(docker exec "$DB" psql -U performance -d performance -At -c "select migration_name from _prisma_migrations where finished_at is not null")
PENDING=()
for dir in prisma/migrations/*/; do
  name=$(basename "$dir")
  grep -qxF "$name" <<<"$APPLIED" || PENDING+=("$name")
done
if [[ ${#PENDING[@]} -eq 0 ]]; then
  echo "    none"
else
  printf '    %s\n' "${PENDING[@]}"
  FOUND=0
  for name in "${PENDING[@]}"; do
    hits=$(destructive_sql_hits "prisma/migrations/$name/migration.sql")
    if [[ -n "$hits" ]]; then
      FOUND=1
      echo "    destructive statements in $name:"
      sed 's/^/      /' <<<"$hits"
    fi
  done
  if [[ $FOUND -eq 1 && $ALLOW_DESTRUCTIVE -eq 0 ]]; then
    die "pending migrations contain destructive statements; review them, then re-run with --allow-destructive"
  fi
  [[ $FOUND -eq 0 ]] && echo "    no destructive statements"
fi

# Fail closed: without a preserved, recorded rollback image there is no deploy. The dry run only reads.
say "release image (rollback target)"
if [[ $DRY -eq 1 ]]; then
  release_images preserve --dry-run | sed 's/^/    /' || die "cannot determine the running production image to preserve"
else
  PRESERVE_OUT=$(release_images preserve) || die "could not preserve the running production image under a release tag; nothing was changed"
  echo "$PRESERVE_OUT" | sed 's/^/    /'
  PRESERVED_TAG=$(sed -n 's/^PRESERVE_TAG=//p' <<<"$PRESERVE_OUT" | head -n 1)
  [[ -n "$PRESERVED_TAG" ]] || die "release preservation printed no PRESERVE_TAG; nothing was changed"
fi

if [[ $DRY -eq 1 ]]; then
  say "dry run: nothing below is executed"
  echo "    0. release image: preserve the running performance-web image as an immutable release-<sha>-<date>-<id> tag + manifest record (above)"
  echo "    1. backup:        $BACKUP (one retry on a Drive rate limit, abort if it fails)"
  echo "    2. tag:           docker tag performance-web:local performance-web:previous"
  if [[ "$SKIP_IMAGE_PRUNE" == 1 ]]; then
    echo "    3. prune:         SKIPPED (PERFORMANCE_SKIP_IMAGE_PRUNE=1, no docker image prune), then require >= 4 GiB free on the database volume"
  else
    echo "    3. prune:         docker image prune -f (untagged leftovers only; :local and :previous are tagged and kept), then require >= 4 GiB free on the database volume"
  fi
  echo "    3b. build:        performance-migrate:local, performance-web:local (capped at $BUILD_MEMORY, no BuildKit)"
  echo "    4. migrate:       dc run --rm migrate (${#PENDING[@]} pending)"
  echo "    5. recreate:      dc up -d --force-recreate --no-deps web cron"
  echo "    6. health check:  docker/health-check.sh --wait 300"
  echo "    rollback command: $ROLLBACK"
  exit 0
fi

say "backup"
if ! out=$("$BACKUP" 2>&1); then
  if grep -qi "rateLimitExceeded" <<<"$out"; then
    echo "    Drive rate limit, retrying once in 60s"
    sleep 60
    out=$("$BACKUP" 2>&1) || die "backup failed again: $(tail -n 2 <<<"$out")"
  else
    die "backup failed: $(tail -n 2 <<<"$out")"
  fi
fi
tail -n 1 <<<"$out" | sed 's/^/    /'

say "tag the current image as :previous"
docker image inspect performance-web:local >/dev/null 2>&1 && docker tag performance-web:local performance-web:previous || echo "    no current performance-web:local to tag"

# Every deploy leaves the previous build's layers behind as untagged images. Left alone they filled the database volume and made a migration fail with
# "No space left on device" (the database went into recovery). Only untagged images are removed: performance-web:local/:previous and every other
# tagged image, including the rollback tags, stay. Then refuse to build or migrate without room to work.
say "free untagged build leftovers"
if [[ "$SKIP_IMAGE_PRUNE" == 1 ]]; then
  echo "    skipped (PERFORMANCE_SKIP_IMAGE_PRUNE=1): docker image prune is daemon-wide, and the free-space check below still applies"
else
  docker image prune -f 2>&1 | tail -n 1 | sed 's/^/    /' || echo "    prune skipped"
fi
say "database volume free space"
FREE_KB=$(docker exec "$DB" df -Pk /var/lib/postgresql/data 2>/dev/null | awk 'NR==2 {print $4}')
[[ "$FREE_KB" =~ ^[0-9]+$ ]] || die "could not read free space on the database volume"
echo "    $((FREE_KB / 1048576)) GiB free"
[[ $FREE_KB -ge 4194304 ]] || die "less than 4 GiB free on the database volume: free space before deploying (docker image ls, docker system df)"

say "build"
for target in migrate runner; do
  tag=$([[ $target == runner ]] && echo web || echo migrate)
  DOCKER_BUILDKIT=0 docker build --memory "$BUILD_MEMORY" --memory-swap "$BUILD_MEMORY" --cpu-quota 200000 \
    --label "org.opencontainers.image.revision=$LOCAL_SHA" \
    -f docker/Dockerfile.web --target "$target" -t "performance-$tag:local" .
done

say "migrate"
dc run --rm migrate

say "recreate web and cron"
dc up -d --force-recreate --no-deps web cron

say "health check"
STATUS=0
docker/health-check.sh --wait 300 || STATUS=$?
if [[ $STATUS -eq 0 ]]; then
  release_images record --status deployed --sha "$LOCAL_SHA" --previous-tag "$PRESERVED_TAG" || echo "WARNING: deployed, but the release manifest was not updated; run: npx tsx scripts/release/images.ts record --status deployed --sha $LOCAL_SHA --previous-tag $PRESERVED_TAG" >&2
  echo "Deployed ${LOCAL_SHA:0:7}. Roll back the app with:"
else
  release_images record --status failed --sha "$LOCAL_SHA" --previous-tag "$PRESERVED_TAG" || echo "WARNING: the release manifest was not updated" >&2
  echo "Health check FAILED. Roll back the app with:"
fi
echo "  $ROLLBACK"
echo "  Preserved rollback image: performance-web:$PRESERVED_TAG"
exit $STATUS
