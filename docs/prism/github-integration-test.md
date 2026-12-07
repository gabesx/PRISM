# Verifying PRISM against real GitHub (disposable test repository)

Everything in Phase B was built and tested against a fake GitHub whose shapes come from GitHub's documentation. This page is how to find out, **without touching production**, whether the real API behaves that way. It needs actions only an account owner can take (creating a test App and a disposable repository). Nothing here has been done yet.

## Rules

- A **separate test GitHub App**, never the production `allofresh-prism` App, and never production credentials.
- A **disposable repository** that holds no real code (a new private repository such as `<your-user>/prism-test`). Delete it when done.
- The test App is installed on that repository only, with exactly the Phase B permission set, all read-only: **Metadata, Pull requests, Checks, Commit statuses: Read**. No Contents, no write level, no webhook needed for this check.
- Keep the test App's `.pem` outside the repository (for example `~/prism-test-app.pem`, `chmod 600`) and delete the App and the key when finished.

## 1. Create the test App (about 5 minutes, in the browser)

1. GitHub, your account, Settings, Developer settings, GitHub Apps, **New GitHub App**.
2. Name `prism-test-<something unique>`; Homepage URL anything; **untick Webhook, Active**.
3. Repository permissions: **Metadata: Read-only, Pull requests: Read-only, Checks: Read-only, Commit statuses: Read-only**. Nothing else.
4. "Where can this GitHub App be installed?": **Only on this account**. Create.
5. On the App page: note the **App ID**; **Generate a private key** (downloads a `.pem`); move it to `~/prism-test-app.pem`.
6. **Install App**, choose **Only select repositories**, select the disposable repository only. The installation id is the number at the end of the URL after installing (`.../settings/installations/<id>`).

## 2. Create the fixture (in the disposable repository, with your own `gh` login)

The point is to have each shape PRISM claims to handle. Suggested set (names are free):

| # | Pull request | What it exercises |
|---|---|---|
| 1 | open, plain, one commit, one TypeScript file changed | basics, commits, files, highlight |
| 2 | draft | draft state |
| 3 | open with labels, an assignee, a milestone, a requested reviewer | people, labels |
| 4 | merged (merge it yourself) | merged state, `mergedBy` |
| 5 | closed unmerged | closed state |
| 6 | a file renamed (`git mv`), one deleted, one new, one binary (a small PNG), one empty file | file statuses, `previous_filename`, no patch |
| 7 | inline review comment on a line, a reply to it, a multi-line comment, a comment on a **removed** line, then **push another commit that changes the commented line** | `line`/`side`/`startLine`, replies, `outdated`, `line` null |
| 8 | an approval and a "changes requested" review (from a second account, or comment-only if you have one account) | review state |
| 9 | a workflow (any `on: pull_request` job that passes) and one that fails, plus a commit status via `gh api` | check run and status contexts in `statusCheckRollup` |
| 10 | force-push over the branch of pull request 1 | head commit changes |

## 3. Run the read-only checker

From a clean checkout of the PR branch (it does not read production variables and does not touch any database):

```bash
PRISM_TEST_APP_ID=<app id> \
PRISM_TEST_INSTALLATION_ID=<installation id> \
PRISM_TEST_APP_KEY_FILE=$HOME/prism-test-app.pem \
PRISM_TEST_REPO=<your-user>/prism-test \
npx tsx scripts/prism/verify-github-shapes.ts
```

It prints one line per check with **counts and error codes only** (no titles, bodies, file names or diffs), so the output can be pasted into the report. Exit code 0 means no check failed; INFO lines mean "nothing in the fixture exercised this", not failure.

What each line settles (these are items 1 to 6 of "Unverified without a real installation" in `phase-b.md`, plus the PR 3 and PR 4 endpoints):

| Check | Settles |
|---|---|
| `graphql-list` | every field of the list query exists and the mapper accepts the result; the token with only the four read permissions is accepted |
| `rollup` | `statusCheckRollup.contexts` is returned for that token |
| `reviews` | reviews and `reviewRequests.requestedReviewer` come back |
| `issue-comments#N` | issue comments are readable with Pull requests: read and no Issues permission |
| `review-comments#N` | inline comments: counts of outdated, line-less, left-side and multi-line comments show whether `line`/`side`/`outdated` behave as the placement rule assumes |
| `commits#N`, `files#N` | the commit and file endpoints return the fields PRISM reads; files without a patch; renamed files carry `previous_filename` |

Not covered by the script (do by hand against a **local** copy of the app pointed at a throwaway database, with the test App's credentials in that local environment): the full synchronisation (`/prism/pull-requests/...` pages filled by a real backfill), the rate-limit and `Retry-After` behaviour (item 7), and webhook payload paths (item 6; needs the webhook enabled on the test App and a tunnel).

## 4. Clean up

Delete the disposable repository, uninstall and delete the test App, delete `~/prism-test-app.pem`.

## What to do with the result

Paste the output into `docs/prism/phase-b-overnight-report.md` under "Verified against real GitHub". Every FAIL is a bug in PRISM's assumptions: fix the code and the fixture-based tests, never loosen a check to make it pass.
