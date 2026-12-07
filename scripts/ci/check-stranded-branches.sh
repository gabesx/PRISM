#!/usr/bin/env bash
#
# Catch the merge-order trap that stranded work twice in this repo.
#
# When a PR targets another branch instead of main, and that base branch reaches
# main *first*, merging the PR puts its commits on a branch nobody will merge
# again. GitHub reports the PR as MERGED either way, so nothing looks wrong:
#
#   #42  fix/daily-cron-schedule -> feat/security-correctness-hardening
#        base merged to main 04:38, PR merged into the base 04:58.
#        vercel.json sat at */15 * * * * on main for nine days.
#
#   #44  fix/actor-bootstrap-and-scan-mediums -> fix/people-page-bff-login-redirect
#        same shape, caught after 30 minutes only because someone diffed by hand.
#
# Two checks, because one prevents and one detects:
#
#   1. open PRs stacked on a base that has already landed  -> fix before merging
#   2. merged stacked PRs whose commits never reached main -> already stranded
#
# Both only consider PRs whose base is not main; a PR targeting main cannot
# strand. That narrowing also keeps the check honest under squash/rebase merges,
# where a head SHA is never an ancestor of main by design — those would produce
# false positives across the board if we checked every PR.
#
# Needs: full git history (fetch-depth: 0) and a GH_TOKEN for `gh`.

set -euo pipefail

MAIN=origin/main
git rev-parse --verify -q "$MAIN" >/dev/null || MAIN=main
git rev-parse --verify -q "$MAIN" >/dev/null || {
  echo "cannot resolve main; skipping" >&2
  exit 0
}

fail=0

# Fetch both lists up front and check `gh` actually succeeded.
#
# This is not ceremony. Reading them inline as `while … < <(gh …)` hides failure
# completely: process substitution's exit status escapes `set -e`, so a bad
# token makes both loops iterate zero times and the script reports a clean pass.
# A guard that cannot fail is worth nothing — and the counts below are printed
# so "examined nothing" is visible in the log rather than looking like success.
if ! open_prs=$(gh pr list --state open --limit 100 \
      --json number,headRefName,baseRefName \
      --jq '.[] | "\(.number)\t\(.headRefName)\t\(.baseRefName)"'); then
  echo "FAIL  could not list open PRs (gh error above)" >&2
  exit 1
fi
if ! merged_prs=$(gh pr list --state merged --limit 200 \
      --json number,headRefOid,headRefName,baseRefName \
      --jq '.[] | "\(.number)\t\(.headRefOid)\t\(.headRefName)\t\(.baseRefName)"'); then
  echo "FAIL  could not list merged PRs (gh error above)" >&2
  exit 1
fi
count() { if [ -z "$1" ]; then echo 0; else printf '%s\n' "$1" | wc -l | tr -d ' '; fi; }
echo "examined $(count "$open_prs") open and $(count "$merged_prs") merged PRs"

echo "== open PRs stacked on an already-merged base =="
while IFS=$'\t' read -r num head base; do
  [ -z "${num:-}" ] && continue
  [ "$base" = "main" ] && continue
  if ! git rev-parse --verify -q "origin/$base" >/dev/null; then
    echo "  FAIL  #$num ($head) targets '$base', which no longer exists on the remote."
    echo "        Retarget it at main before merging."
    fail=1
    continue
  fi
  if [ "$(git rev-list --count "$MAIN..origin/$base")" -eq 0 ]; then
    echo "  FAIL  #$num ($head) targets '$base', which is already fully merged into main."
    echo "        Merging as-is strands these commits. Retarget the PR at main."
    fail=1
  fi
done <<< "$open_prs"

echo "== merged stacked PRs whose commits never reached main =="
while IFS=$'\t' read -r num oid head base; do
  [ -z "${num:-}" ] && continue
  [ "$base" = "main" ] && continue
  if ! git cat-file -e "${oid}^{commit}" 2>/dev/null; then
    # the branch may be deleted; GitHub keeps the PR head ref
    git fetch -q origin "refs/pull/$num/head" 2>/dev/null || true
  fi
  if ! git cat-file -e "${oid}^{commit}" 2>/dev/null; then
    echo "  SKIP  #$num ($head) head $oid not fetchable; cannot verify"
    continue
  fi
  if git merge-base --is-ancestor "$oid" "$MAIN"; then
    continue
  fi
  # Merge commits alone are not work — only flag real commits absent from main.
  missing=$(git log --no-merges --format=%h "$MAIN..$oid" | wc -l | tr -d ' ')
  if [ "$missing" -gt 0 ]; then
    echo "  FAIL  #$num ($head -> $base) is MERGED but $missing commit(s) are absent from main:"
    git log --no-merges --oneline "$MAIN..$oid" | sed 's/^/          /'
    echo "        Open a PR from a branch containing them to main."
    fail=1
  fi
done <<< "$merged_prs"

if [ "$fail" -ne 0 ]; then
  echo
  echo "Stranded or strandable work found — see FAIL lines above."
  exit 1
fi
echo
echo "OK — no stranded work, no open PR stacked on a dead base."
