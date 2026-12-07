# PRISM Phase B: final review and merge gate

Review of 2026-11-08 of PRs #173, #174 and #175 (and the merged #172 foundation where relevant). Evidence labels for GitHub checks: REAL GITHUB PASS, REAL GITHUB FAIL, MOCK ONLY, NOT RUN, BLOCKED. **No check in this document has a REAL GITHUB result**: no authorised disposable test App or repository exists (no `PRISM_TEST_*` variables, no test key file), and creating them is an owner action. Nothing was merged, deployed, migrated, or sent to GitHub other than pushes to the three Draft branches.

## 1. Executive summary

- **Overall.** The implementation is internally consistent, read-only, and authorisation is enforced per repository grant on every API route, page loader and on-demand read. The stack is correctly built. **No release-blocking defect remains.**
- **Defects found and fixed in this review** (both by reading the code, neither covered by earlier tests): a page-level authorisation gap on client-side navigation (Medium, fixed in #173/#174), and review threads silently omitted from the Files tab when their file is not in the file list (Medium, fixed in #175). Details in section 4.
- **Remaining blockers** are all about *activation*, not about merging the code: nothing has been checked against real GitHub; the GitHub permission upgrade has not been requested; the webhook secret match is unconfirmed; the production migrations are not applied.
- **Recommendation.** Code review: GO. Merge in order: GO. Request the exact read-only permission set: GO (owner action). Production migration, sync activation, deployment: NO-GO, separate decisions.

## 2. PR review matrix

| PR | Base | Head SHA | CI (5 checks, at that SHA) | Findings | Merge readiness |
|---|---|---|---|---|---|
| #173 | `main` (4767a22) | `5f9840510` | all pass | F1 fixed here (list pages) | **GO** (first) |
| #174 | `feat/prism-phase-b-pr-list` | `6b75c1ad6` | all pass | F1 fixed here (detail pages); no other | **GO** (after #173) |
| #175 | `feat/prism-phase-b-pr-detail` | `72ac1a8b6` | all pass | F2 fixed here; checker tightened | **GO** (after #174) |

The three branches are a linear stack: each head contains the previous one (#175 ⊃ #174 ⊃ #173 ⊃ main 4767a22), `main` has not moved since #172, all three PRs report MERGEABLE/CLEAN, there are no duplicate or foreign commits (one merge commit per forward-merge of a fix). Because `main` is an ancestor of the #175 head, the #175 head **is** the eventual combined state, and it was validated as such locally (section 6) and by CI on that head, so green CI on the individual stack levels is not the only evidence.

Migrations: only #173 adds one (`20261218000000_prism_pr_review_state`: one `NOT NULL DEFAULT` column, one index, one CHECK on `prism_pull_requests`). It sorts after PR 1's `20261217000000_prism_pr_sync_core`, which is on `main` but **not yet applied in production**. CI's migration history, replay and drift job passes on each PR. All additive.

Production state: read-only inspection of the production host was not performed in this review; the last confirmed state (Phase A deployed, PRISM on, one repository onboarded, Phase B code and migrations not deployed) comes from the project record, not from a fresh observation.

## 3. GitHub integration matrix

| # | Check | Result | Reason |
|---|---|---|---|
| 1 | Installation token generation and down-scoping | MOCK ONLY | the fake records the requested permission body (`metadata, pull_requests, checks, statuses: read`); GitHub's acceptance/422 behaviour not observed. BLOCKED: no test App |
| 2 | GraphQL PR list query | MOCK ONLY | statically reviewed against the documented schema (fields, fragments, `commits(last: 1)`, `statusCheckRollup.contexts`, node count about 25 x 300, well under GitHub's limit); never executed |
| 3 | Author, assignee, reviewer fields (`Bot.databaseId` included) | MOCK ONLY | as above |
| 4 | Review request representation (`requestedReviewer` User/Team) | MOCK ONLY | as above; other reviewer types (bot, mannequin) are ignored by design |
| 5 | Description and metadata | MOCK ONLY | |
| 6 | Issue and review comments | MOCK ONLY | readability with Pull requests: read and no Issues permission not observed |
| 7 | Threads and replies | MOCK ONLY | relies on `in_reply_to_id` pointing at the thread root, with chains followed to a bounded depth |
| 8 | Inline `path`, `line`, `original_line`, `side`, `start_line`, `commit_id` | MOCK ONLY | `start_side` is not read: a multi-line range is anchored on `line`/`side` and shows `start_line` only as a label |
| 9 | Outdated behaviour | MOCK ONLY | PRISM treats a missing `position` as outdated and places only comments with `line` and `side`; if GitHub ever stops sending `position`, every comment degrades to "listed with a reason", never to a wrong line |
| 10 | Commits | MOCK ONLY | |
| 11 | Check runs and statuses | MOCK ONLY | |
| 12 | Pagination | MOCK ONLY | cursor and `per_page`/`page` loops with explicit caps and an "incomplete" flag |
| 13 | Rate-limit handling | MOCK ONLY | primary and secondary limits, `Retry-After`, persisted pause |
| 14 | Webhook event shapes | NOT RUN | signature verification itself is unit-tested (HMAC SHA-256 over the raw body, constant time, all secrets compared, bounded size, bad-signature rate limit); real payload field paths not observed |
| 15 | App permission requirements | MOCK ONLY | derived from the code: Pull requests read (pulls, reviews, comments, commits, files), Checks read and Commit statuses read (rollup), Metadata read. Nothing needs Contents, Issues or Members |

To settle rows 1 to 13 and 15: run `docs/prism/github-integration-test.md` (about 15 minutes, owner-only) with `scripts/prism/verify-github-shapes.ts`. The script was inspected: it is read-only (the guarded reader, GET and query-only), reads only `PRISM_TEST_*` variables, never touches a database, and prints counts and error codes, never titles, bodies, file names or diffs (a unit test asserts this). This review tightened it: it now also **fails** when a comment's `line`, `position` and `side` disagree with the assumptions behind the placement rule (line without position, position without line, line without side), which is exactly the part most worth confirming. Row 14 needs the webhook enabled on the test App.

## 4. Findings

| ID | Severity | Where | Impact | Evidence | Resolution | Remaining risk |
|---|---|---|---|---|---|---|
| F1 | Medium | `src/components/prism/pulls/ViewPage.tsx:10`, `src/components/prism/pulls/detail/pageContext.ts:15`, new helper `src/lib/prism/gate.ts:59` | The `prism_access` and `prism.enabled` checks lived only in the PRISM layout. Next.js does not re-run a layout on a client-side navigation, so in an already open tab a revoked capability, or an administrator switching PRISM off, did not stop the next page render. Data was still limited by repository grants (read every call), so no repository outside the grants was reachable. | code reading: pages called `getCurrentUser()` only; loaders check grants, not the capability | pages now call `prismPageUser()` (session + capability + switch) before reading anything. Tests: `gate.test.ts` (signed out, no capability, manager-only, switch off), `views.test.tsx` (`notFound()`) | none known; a hard load was already covered by the layout |
| F2 | Medium | `src/components/prism/pulls/detail/FilesView.tsx:179` (fix), threads were only consumed inside the per-file loop | A review thread on a file not in the file list (reverted by a later push, beyond the 1000 files read, or without a path) appeared nowhere on the Files tab, contrary to "never silently drop review comments" (the Conversation tab still showed it) | code reading; reproduced by the new test (thread on `src/reverted.ts` with other files present) | such threads get their own section ("Comments on files that are not in this diff") whatever the filters. Regression tests cover empty file list, filter on, split layout, null path | threads whose comments are all deleted on GitHub are not shown on this tab (the Conversation shows a tombstone): deliberate |
| I1 | Info | `src/lib/prism/sync/mapper.ts:165` | `outdated` is derived from a missing REST `position`, a field GitHub documents as "closing down" | documentation | safe degradation (see matrix row 9); checker now verifies the assumption on real data | until the checker is run against real GitHub the assumption is documented, not observed |
| I2 | Info | Markdown, diffs, commit text | none found | hostile-input corpora in unit tests; browser run found no injected element and no remote image; code, file names and comments are escaped text | n/a | no Content-Security-Policy tightened for PRISM pages (second layer, not a defect) |

Reviewed with no finding: every `/api/prism/**` route is behind `prismGate` (manage routes need `prism_manage`, content routes `prism_access`; the webhook is signature-verified and rate-limited on failures); list, count, facet, search and detail queries are constrained to `repositoryId in <granted ids>`; the cache is consulted only after the grant check and keyed by repository, pull request and head commit; the Admin role grants no repository access; the only non-GET request in the code is the installation-token POST and GraphQL mutations are refused before sending (boundary tests); sync writes are idempotent and monotonic, force pushes change the head commit and invalidate the on-demand caches; Delivery tables are untouched (structural tests); logs and error responses carry short codes only.

### Dependency audit (`npm audit --omit=dev`, 3 high)

All three are one chain: `deepmerge-ts` < 8.0.0 (GHSA-ggr8-5vv4-36mx, stack exhaustion when merging recursive object graphs) pulled in by `@prisma/config`, pulled in by `prisma`. Installed: `prisma` 6.19.3, `@prisma/config` 6.19.3, `deepmerge-ts` 7.1.5.
- **Exposure.** `prisma` is a devDependency here; `@prisma/config` uses `deepmerge-ts` when the **Prisma CLI** merges its configuration (`dist/index.js`, a dynamic import in the config loader). The application's runtime client (`@prisma/client`) does not load it. The deployment runs the CLI only for `migrate deploy`; no `prisma.config.*` file exists and no request data reaches the merger.
- **Reachable?** No path from any user input; an attacker would need to control the operator's Prisma configuration.
- **Fix.** `npm audit` offers `prisma` 7.10.1, a **major** upgrade (Prisma 7 changes configuration and client generation).
- **Regression risk.** High for a major ORM upgrade at this point.
- **Release-blocking?** **No.** Not dismissed because it predates Phase B: it is recorded as technical debt to schedule (Prisma 7 migration) or to revisit when a patched 6.x appears; it should not ride along with this release.

### Backups and keys (status only, contents not read)

`~/.local/share/performance/env-backups/` (mode 700) holds two production env backups (`.env.production.local.20261107-190330`, 2,499 bytes, and `...-190824`, 4,928 bytes), both mode 600. The GitHub App private key is at `~/Downloads/AlloFresh PRISM Private Key Nov 07 2026.pem`. Nothing was deleted. Safe cleanup, **owner's decision**: once PRISM is confirmed working, delete both backups, delete the downloaded `.pem` (the key lives in the production env; GitHub can issue a new one), and remove the stray `RISM_GITHUB_APP_ID` line from the dev checkout env file.

## 5. Inline comment correctness (release-critical area)

Placement rule (`placeThreads`, `src/lib/prism/pulls/diff.ts`): a thread goes under a diff line only if GitHub still gives it a `line` and a `side` and a line with that number exists on that side of the diff held (RIGHT = new-file numbers, never on a removed line; LEFT = old-file numbers, never on an added line). Anything else is listed under its file with the reason and its original location (outdated, no line, not in the shown diff, no text diff). Threads on files not in the list are listed separately (F2).

| Case | Covered by |
|---|---|
| new-line comment, removed-line comment, same number on both sides | `diff.test.ts` (placement), `FilesView.test.tsx` |
| removed-line thread paired with an added line in side-by-side (the earlier bug) | `diff.test.ts` ("keeps the unified position of BOTH lines"), `FilesView.test.tsx` (both layouts) |
| multi-line (anchored on `line`, range shown) | render test |
| replies (one thread, order kept, chains followed) | `conversation.test.ts`, DB test |
| outdated, force-pushed (line null) | placement and render tests |
| renamed file (new path), deleted file (LEFT) | `FilesView.test.tsx` |
| missing hunk, file without a text diff | placement (`no_diff`) and render tests |
| truncated patch (line beyond the cut) | render test: listed with "not part of the diff shown" |
| unified and side-by-side | all of the above in both where relevant, plus browser screenshots of a seeded preview |

All of this is **MOCK ONLY**: the semantics of `line`, `side` and `position` on real data are unobserved (matrix rows 8 and 9).

## 6. Validation summary

On the #175 head (the combined state), against a throwaway PostgreSQL 17 on 127.0.0.1:55432 and a fresh migrated database:

| Command | Result |
|---|---|
| `npx tsc --noEmit` | clean |
| `npx eslint src scripts/prism` | clean |
| `npm test` | 281 files, **4,740 tests passed** |
| `npx prisma migrate deploy` then `npm run test:db` | 42 files, **680 tests passed** |
| `npx next build` (CI placeholder environment) | compiled successfully |
| Targeted: `gate.test.ts`, `FilesView.test.tsx`, `views.test.tsx`, `diff.test.ts`, `verify/shapes.test.ts`, `detail.db.test.ts` | pass (inside the totals above) |
| CI at current heads (#173 `5f9840510`, #174 `6b75c1ad6`, #175 `72ac1a8b6`) | all five checks pass on each: GitGuardian, dependency audit, lint/types/test, merge order, migrations |
| Browser | **not re-run**: the fixes change page gating and a section that renders only for orphaned threads, both covered by server-render and unit tests; the earlier 31/31 browser run predates them. Not run: screen-reader audit, load test on a very large real pull request, anything against real GitHub |

Docs-only commits pushed after the CI table above (this file) trigger one more CI run on #175.

## 7. Merge procedure (stacked, merge commits, nothing rebased)

The repository merges with merge commits; keep that, because squashing #173 would rewrite its commits and make #174 conflict.

1. Review #173, then mark it ready, confirm CI, **merge #173 into `main`** (merge commit).
2. `gh pr edit 174 --base main` (GitHub does this itself if "delete branch on merge" is on). No rebase is needed: #174's branch already contains #173's commits, so its diff against `main` shrinks to its own changes. Confirm the diff shows only PR 3 files, wait for CI on the new base, mark ready, **merge #174**.
3. `gh pr edit 175 --base main`, confirm the diff is PR 4 + tooling + docs only, wait for CI, mark ready, **merge #175**.
4. Merging changes no production behaviour: the new code is dormant until deployed, synchronisation is off, and the permissions are not upgraded. Deploying later applies PR 1's and PR 2's migrations (additive).
5. If a conflict ever appears, resolve it by merging `main` into the affected branch (a normal push), never a force-push.

## 8. Production readiness: separate gates

| Gate | Decision | Why |
|---|---|---|
| 1. Code review | **GO** | internally correct, relevant tests pass, no unresolved critical or high defect (two medium defects found and fixed) |
| 2. Merge readiness | **GO** | stack correct, CI green at each head, additive migrations, no blocking security finding. The real-GitHub gap does not block *merging* because the merged code is inert until synchronisation is switched on; it blocks gate 5 |
| 3. GitHub permissions | **GO to request, owner only** | exactly Pull requests: Read, Checks: Read, Commit statuses: Read (Metadata: Read already held); nothing else, no Contents, no write level, events as listed in `phase-b.md`. This is not authorisation to change the App automatically |
| 4. Production migration | **NO-GO** until separately authorised | applies two additive migrations on deploy |
| 5. Synchronisation activation | **NO-GO** until: permissions accepted; the real-GitHub checks (matrix rows 1 to 13, 15) pass; webhook signature verification confirmed by redelivering the `ping`; production migration approved and applied; repository grants and sync scope verified; then one repository first |
| 6. Deployment | **NO-GO** until separately authorised | merge first |

## 9. Owner actions (only those that need you)

1. Review and merge #173, #174, #175 in that order (section 7), and decide when to deploy.
2. Create the disposable test App and repository and run the checker (`docs/prism/github-integration-test.md`); paste the output into this file's matrix; delete the App, repository and key afterwards.
3. Request the exact read-only permission set on the `allofresh` organisation and accept it on the installation.
4. Redeliver the webhook `ping` from the App's Advanced tab to confirm the secret.
5. After steps 2 to 4 and the production migration and deployment you authorise: switch synchronisation on in Settings > PRISM Integration, one repository first.
6. Clean up the backups and the downloaded key when PRISM is confirmed working (section 4); decide about the sprint-analytics worktree (untouched).
7. Schedule the Prisma 7 upgrade separately (clears the audit chain).

## Addendum 2026-11-08: first real-GitHub data

After deployment and the first backfill (one repository, 127 pull requests, status ok) a counts-only query of the stored review comments showed comments with no `line` (and an `original_line` and a `side`) that PRISM had **not** flagged outdated, i.e. GitHub still sends a `position` for them. The assumption in matrix row 9 and finding I1 (outdated = no `position`) was therefore **wrong on real data**. Nothing was dropped or mis-placed (the placement rule needs a `line` and already listed these as "GitHub no longer places this comment on a line"), but the "Outdated" label was missing. Corrected: a review comment is outdated when it has no `line` (`mapper.ts`, and at read time in `conversation.ts` so rows already stored are shown correctly without a re-sync). Also observed: for most placed comments `commit_id` differs from `original_commit_id`, confirming that comparing commits would have been wrong. The matrix rows 6 to 8 and 10 to 12 remain MOCK ONLY for the other fields; this single finding came from production data, not from the test App.
