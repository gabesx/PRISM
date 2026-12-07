# PRISM Phase B: overnight report

Written at the end of the autonomous run (2026-11-08). Phase B is read-only: nothing in it writes to GitHub. Labels used throughout:
**VERIFIED AGAINST REAL GITHUB** (nothing in this report has this label), **VERIFIED WITH MOCKS** (tests against the fake GitHub, fixtures, a real PostgreSQL, or a real browser on seeded data), **NOT VERIFIED**, **BLOCKED**.

## 1. Executive summary

- **All planned code is delivered**: PR 1 (core sync, merged earlier, not deployed), PR 2 (list and personal views), PR 3 (pull request detail), PR 4 (Files changed), as three stacked **Draft** PRs. Nothing was merged, deployed, migrated in production, or sent to GitHub beyond pushing branches and opening Draft PRs.
- **Completion**: implementation of the Phase B scope **100%**; validation with mocks **100% of what was planned**; validation against real GitHub **0%** (BLOCKED: no authorised disposable test App or repository exists, and creating them needs the owner). So Phase B is **feature-complete and mock-verified, not production-verified**.
- A real-GitHub checker (`scripts/prism/verify-github-shapes.ts`) and exact setup instructions (`docs/prism/github-integration-test.md`) are ready for the owner to run in about 15 minutes.
- Two defects were found by looking at the pages in a browser (not by tests) and fixed in PR 4: a review thread on a removed line was dropped in the side-by-side diff, and every PRISM page scrolled sideways on a phone. Both now have tests or a browser check.

## 2. Pull requests

| PR | Content | State | Base | CI at time of writing |
|---|---|---|---|---|
| [#172](https://github.com/gabesx/performance/pull/172) | PR 1: core sync (schema, reader, sync, queue, retention) | **Merged** (`4767a22`), not deployed | main | see the PR's checks |
| [#173](https://github.com/gabesx/performance/pull/173) | PR 2: list, search, personal views, identity | Draft | main | all 5 checks passed |
| [#174](https://github.com/gabesx/performance/pull/174) | PR 3: detail (conversation, summary, commits, checks) | Draft | #173's branch | all 5 checks passed |
| [#175](https://github.com/gabesx/performance/pull/175) | PR 4: Files changed, verification tool, this report | Draft | #174's branch | all 5 checks passed (on the commit before this wording change) |

Merge order: #173, then #174 (retarget to main after #173 merges), then #175. Each PR is additive; only #173 has a migration (`20261218000000_prism_pr_review_state`, one column and one index on `prism_pull_requests`). PR 1's migration (`20261217000000_prism_pr_sync_core`) is already on main but **not yet applied in production**.

## 3. Feature acceptance matrix

| Feature | Status | Evidence |
|---|---|---|
| Permission validation (Phase B set exactly, any write is drift), read-only guarded reader (query-only GraphQL, GET-only REST) | VERIFIED WITH MOCKS | unit tests; boundary tests |
| Synchronisation: backfill, incremental, nightly sweep, queue, rate-limit pause, retention | VERIFIED WITH MOCKS | DB tests (idempotence, monotonic writes, leased queue, resume, purge) against fake GitHub |
| Pull request list, tabs, counts, facets, search language, sort, pagination | VERIFIED WITH MOCKS | unit and DB tests; browser run |
| Personal views, identity from Team Roster, `@me`, team requests apart | VERIFIED WITH MOCKS | DB tests |
| Per-repository authorization on every query | VERIFIED WITH MOCKS | DB tests: nothing outside grants listed, counted, searched, faceted; revocation immediate; browser: 404 for ungranted pages and tabs |
| PR detail: conversation, summary, checks (honest headline) | VERIFIED WITH MOCKS | unit, server-render and DB tests; browser run |
| Markdown safety (no raw HTML, no remote images, safe links, sanitised, server-side highlight) | VERIFIED WITH MOCKS | hostile-input corpus (unit), browser: no injected element, no remote `<img>` |
| Commits tab (on demand, authorise-then-cache, force push, failures) | VERIFIED WITH MOCKS | DB tests with fake GitHub; browser shows the "not configured" state only |
| Files changed: tree, filters, unified and side-by-side, highlight, line numbers, large/binary/renamed/empty handling | VERIFIED WITH MOCKS | unit and server-render tests; screenshots of a seeded preview page (not committed) |
| Inline threads on diff lines; outdated and unplaceable listed per file with a reason | VERIFIED WITH MOCKS | unit placement tests, render tests; **NOT VERIFIED** that GitHub's `line`/`side`/`outdated` mean what the rule assumes |
| Jump from a Conversation thread to its file and line | VERIFIED WITH MOCKS | unit test and browser check of the link |
| Real GitHub behaviour of every endpoint and field used | **NOT VERIFIED / BLOCKED** | needs the test App; see section 6 |
| Full synchronisation with real data in the pages | **NOT VERIFIED / BLOCKED** | needs the test App |
| Files changed and Commits tabs rendering real GitHub data in a browser | **NOT VERIFIED** | the local app has no GitHub credentials; only the error state was seen in the browser |
| Webhook secret match with GitHub (Phase A item) | **NOT VERIFIED** | owner redelivers the `ping` |

## 4. Security review

Reviewed by reading the code and by tests; not by an independent party.

- **Authorization.** Every loader and route resolves the person's repositories from active grants in the database on each call (`readableRepositories`), including the on-demand reads. A pull request outside the grants is `null`/`notFound()`, identical to a missing one (browser: same page). The Admin role grants nothing. Cached on-demand data (commits, files) is consulted only after that check, and is keyed by repository, pull request and head commit, never by person. Tested: revoked grant, other person's cache, force push.
- **No GitHub writes.** The only non-GET request in the code is the installation-token POST (boundary test asserts exactly that). GraphQL mutations are refused before any request. The installation holds read permissions only; tokens are minted down-scoped; no Contents permission anywhere; no PATs; tokens never leave the server.
- **XSS and content injection.** Markdown: raw HTML dropped, only http/https/mailto links (with `noopener noreferrer`), images never loaded, sanitised, highlighter output is escaped spans. Diffs, file names, commit messages and comments render as escaped text. Hostile corpora in unit tests; the browser run confirms no injected element or remote image.
- **Parameters and links.** `from` is reduced to four known values; `view`, `status`, `show` are validated, `q` is bounded and only filters already-loaded names; no value reaches a path, a query or an external URL. Check and commit links are https-only; the GitHub links are built from stored, validated names.
- **Information leakage.** Failures show a short reason, never GitHub's response. The activity log records PRISM pages by route pattern (`[pr]`), so no pull request identity or Jira target is stored. Logs and this report contain no repository content and no secrets. The verification tool prints counts only.
- **Resource limits.** Per-request budget on GitHub reads; files capped (1000), patches capped (400 kB each, 6 MB total), diffs capped (5,000 lines, 2,000 chars/line), pages render at most 6,000 diff lines, caches bounded (5 minutes, 20-100 entries).
- **Known limitations, not fixed here.** No tightened Content-Security-Policy was added for PRISM pages (output is escaped, but a CSP would be a second layer). The cache is per server process. Syntax highlighting is per line (a block comment spanning lines may be coloured imperfectly). Team review requests cannot be attributed to people without the Members permission (by design). `npm audit --omit=dev` reports 3 high findings, all in the existing Prisma toolchain chain and unrelated to the four packages added for Phase B.

## 5. Validation performed

Local, on the PR 4 branch (superset of PRs 2 and 3), against a throwaway PostgreSQL on port 55432 and a production build:

- `tsc --noEmit`: clean. `eslint`: clean.
- Unit suite: 4,733 tests passed. Database suite: 680 tests passed on a fresh migrated database. Production build: succeeded.
- Migration history, replay and drift check: run by CI (`migrations` job) on each PR.
- Browser (headless Chromium over CDP, dev server on a throwaway database with seeded users and pull requests): 31 of 31 checks passed: list contents, no ungranted data, conversation content, no injected script or remote image, no composer, highlighting, no-store caching, every tab renders in the frame, calm "not configured" messages for the GitHub-backed tabs, 404 for ungranted pull requests and each tab, admin without grant refused, user without capability refused, signed-out redirect, hostile `from=`, immediate revocation, keyboard reachability of the tabs, no horizontal scroll at 390 px. The Files diff layouts were reviewed from screenshots of a temporary seeded preview page, which was deleted and is not in any PR.
- Not run: accessibility audit with a screen reader or an automated tool; load testing with a very large real pull request; any test against real GitHub.

## 6. Not verified (and exactly what would settle each)

Run `docs/prism/github-integration-test.md` (about 15 minutes, owner-only). `scripts/prism/verify-github-shapes.ts` settles: the GraphQL list fields and the permission-limited token, `statusCheckRollup`, reviews and review requests, issue comments without the Issues permission, inline comment `line`/`side`/`outdated`/multi-line semantics, commits and files endpoints (patch, status, `previous_filename`). By hand on a local copy: a full backfill, rate-limit and `Retry-After` behaviour, webhook payload paths.

## 7. Decisions

| Decision | Verdict | Condition |
|---|---|---|
| **Code review** of #173, #174, #175 | **GO** | review in order; each is a Draft |
| **Merge** of the PRs | **GO after review** | in order #173, #174, #175, CI green on each; PR 4's CI must be confirmed on the PR page |
| **GitHub permission upgrade** (Pull requests, Checks, Commit statuses: read) | **GO, owner only** | read-only set only; do not tick anything else; the installation accepts it in a second step. Sync stays off meanwhile |
| **Production migration** | **NO-GO until the PRs are merged and you say so** | additive only: PR 1's new tables and PR 2's new column; the deploy script applies them |
| **Activating synchronisation** | **NO-GO** | needs the permission upgrade accepted, the real-GitHub checks passing, then Settings > PRISM Integration > Pull request sync, watch one repository first |
| **Deployment** | **NO-GO until you approve** | merge first; deploy as before |

## 8. Owner-only actions (none of these was done)

1. Review and merge #173, #174, #175 in order (and approve deployment when ready).
2. Create the test App and the disposable repository and run the checker (`docs/prism/github-integration-test.md`); delete them afterwards.
3. Request and accept the read-only permission upgrade on the `allofresh` organisation (`docs/prism/phase-b.md`, "Manual approval checklist").
4. Switch synchronisation on (Settings > PRISM Integration) after items 2 and 3.
5. Confirm the webhook secret by redelivering the `ping` from the App's Advanced tab.
6. Delete `~/.local/share/performance/env-backups/` (they hold production secrets) and the downloaded `.pem` once PRISM is confirmed working; remove the stray `RISM_GITHUB_APP_ID` line from the dev checkout's env file.
7. Decide about the uncommitted work in the sprint-analytics worktree (left untouched; recommendation: keep as an archive branch).
