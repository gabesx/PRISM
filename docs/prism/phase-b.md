# PRISM Phase B: read-only pull request integration

Phase B lets people with a PRISM repository grant browse the pull requests of that repository inside the dashboard. It is **strictly read-only**: nothing is
ever written to GitHub. It ships as four independently reviewable pull requests, each behind a switch:

| PR | Content | Switch |
|---|---|---|
| 1 (this one) | Core: permission validation, schema, GitHub read client, synchronisation, webhook queue, reconciliation, retention | `prism.sync_enabled` (off) |
| 2 | Pull Request List, search, filters, personal views, identity mapping | PRISM page flag |
| 3 | Pull request detail: conversation, summary, commits, checks | PRISM page flag |
| 4 | Files changed, diff viewer, inline threads, hardening | PRISM page flag |

PR 1 adds **no user-facing page**. It fills the tables that PRs 2 to 4 read, and it is dark until an organisation owner approves the permissions below and an
administrator switches synchronisation on.

## GitHub App permissions (the approval request)

Exactly this set, all **read-only**, and nothing else:

| Permission | Level | Why |
|---|---|---|
| Metadata | Read | already held (Phase A) |
| Pull requests | Read | pull requests, reviews, review requests, conversation and review comments |
| Checks | Read | check runs of the head commit |
| Commit statuses | Read | commit statuses of the head commit |

Events to subscribe: `pull_request`, `pull_request_review`, `pull_request_review_comment`, `pull_request_review_thread`, `issue_comment`, `check_run`,
`check_suite`, `status` (the installation events keep arriving as before).

**Not requested, deliberately:** Contents (it exposes the whole repository; consequence: no "expand context" beyond the diff hunks, no single-commit
diffs), Issues, Members (team review requests cannot be tied to a person), Administration (required checks cannot be told apart), organisation Projects, and
any write level.

**Health validation.** An installation must hold exactly the Phase A set (`metadata: read`) or exactly the Phase B set above. Any write level, any extra
permission, or a Phase B set with a permission missing is reported as drift and turns health red. While synchronisation is on, an installation that still
holds only Phase A is red too ("needs the Phase B read permissions"). Installation tokens are minted down-scoped: scope A asks for `metadata: read`, scope B for
the four read permissions, never more than the installation itself holds.

### Manual approval checklist for the `allofresh` organisation owner

1. GitHub, the organisation, Settings, Developer settings, GitHub Apps, AlloFresh PRISM, **Permissions & events**.
2. Repository permissions: set **Pull requests**, **Checks** and **Commit statuses** to **Read-only**. Leave **Metadata** at Read-only. Change nothing else.
3. Subscribe to the eight events listed above (they can only be ticked once the permissions are saved). Save changes.
4. GitHub then asks the installation to accept the new permissions: organisation Settings, GitHub Apps, AlloFresh PRISM, **Review request**, **Accept new permissions**.
   Until it is accepted the installation keeps its old permissions and nothing changes.
5. Confirm the installation still covers only the selected repositories and the webhook URL is unchanged.
6. Tell the engineer. They verify read-only (installation permissions) and switch synchronisation on in Settings > PRISM Integration.

## What PR 1 does

**Data (additive migration `20261217000000_prism_pr_sync_core`).** `prism_pull_requests`, `prism_pr_labels`, `prism_pr_people` (assignees, requested reviewers, requested
teams), `prism_pr_reviews`, `prism_pr_comments` (conversation and inline review comments, with outdated and tombstone handling), `prism_checks` (check runs and statuses),
`prism_sync_state`, `prism_sync_runs`, `prism_sync_queue`; plus one nullable column on `prism_repositories` (`inaccessible_since`). Nothing is stored that could be a source
diff, patch, commit list or file content. Separate from, and sharing nothing with, the Delivery module's `delivery_*` tables (a test fails if PRISM touches them or Delivery imports PRISM).

**Reading GitHub.** Installation tokens only, server side. `PrismReader` is the one door: GraphQL **queries only** (the text is checked first and a mutation or
subscription is refused before any request is made) and GET requests under `/repos/`. It counts requests against a budget and reports a spent budget or a rate limit as such.

**Synchronisation.** GitHub is the source of truth; every write is idempotent and never moves data backwards.
- *Backfill* of a newly onboarded repository: every open pull request, then closed or merged ones updated in the last 180 days, page by page, resumable after every page.
- *Incremental* (hourly, cron): every open pull request (metadata, reviews, requested reviewers and the check rollup arrive with the list) plus closed ones changed since the last pass.
- *Sweep* (nightly): incremental plus a conversation refresh of every open pull request and a re-read of any pull request we hold as open that GitHub no longer lists.
- *Queue* (every minute, in-process ticker): webhook events only mark a pull request "dirty" (`prism_sync_queue`, one row per pull request, leased). A worker re-reads GitHub, so
  duplicate, delayed and out-of-order events collapse into one refresh and can never write stale data. An event that arrives during a refresh keeps the item for one more.
- *Rate limits:* a per-pass request budget; a rate limit that carries a wait pauses the repository (persisted, visible in Settings) and defers its queue without counting a failure.
- *Freshness:* every pull request carries `synced_at` and `conversation_synced_at`; every repository has `last_success_at`, a state, a backfill flag and a last error code.
- *Retention:* access stops the moment a repository is disabled, removed or its installation goes (the grant path checks status on every read). The data is purged 30 days after (`inaccessible_since`), audited, and re-onboarding clears the clock.

**Webhook intake.** The eight pull request events are accepted only while sync is on. Their stored payload is a hint (repository id, pull request numbers, head commit): no title, body, comment, sender or name.

**Settings > PRISM Integration** gains a "Pull request sync" section: the switch (off, and disabled until the installation holds the Phase B permissions), one line per repository (state,
backfill, pull request counts, last success, problem) and the queue.

## Unverified without a real installation

Everything above was tested against a **fake GitHub** (shapes taken from GitHub's documentation). None of the following has been observed against the real API:

1. The GraphQL fields used (`reviewDecision`, `reviewRequests.requestedReviewer`, `commits(last: 1).statusCheckRollup.contexts`, `mergedBy`, `headRepository`, `Bot.databaseId`, ...) exist and behave as written, with an installation token holding only the four read permissions. A single wrong field fails the whole query.
2. `statusCheckRollup` is returned for a token with Checks and Commit statuses read, and `contexts(first: 100)` and its `totalCount` mean what the code assumes.
3. `GET /repos/{o}/{r}/issues/{n}/comments` and `.../pulls/{n}/comments` are readable with Pull requests: read alone (no Issues permission), with `position` null for comments GitHub no longer places on the diff.
4. A token request with `permissions: {metadata, pull_requests, checks, statuses}` is accepted for an installation that holds exactly those, and refused (422) for one that does not.
5. GraphQL cost: 25 pull requests per page with nested connections stays within the node and rate limits for repositories of the size we have.
6. Webhook payloads: the field paths read for the eight events (`pull_request.number`, `issue.pull_request`, `check_run.pull_requests[].number`, `check_run.head_sha`, `check_suite...`, `status.sha`, `repository.id`).
7. Secondary rate limits and `Retry-After` behave as classified (see Phase A item 6).

Before the permission request is made, these are checked on a disposable test repository (with a separate test App, which needs its own approval); the first production run then repeats the check on one real repository.

## Validation of PR 1

Unit and integration tests (mappers with golden fixtures, the query-only reader, permission validation, webhook minimisation, boundaries), database tests (idempotent and monotonic writes, leased queue under concurrency,
backfill window and resumption, incremental and sweep, rate-limit pause and resume, force push and outdated comments, retention and revocation, isolation from Delivery), and the migration replay and drift check.

## PR 2: Pull Request List and personal views

Pages: `/prism` (all granted repositories), `/prism/authored`, `/prism/assigned`, `/prism/review-requests`, with the four-item PRISM sidebar (the same four in the global menu).

- **Authorization is the shape of the query.** `listPullRequests` takes its repositories from the person's active grants (`readableRepositories`: grant, onboarded repository, active installation, read from the database on every call) and EVERY query,
  list, tab counts, search, filters, facets, personal views, team-request section, freshness, is constrained to `repositoryId in <those ids>`. An administrator without a grant sees nothing. Revoking a grant, disabling a repository or suspending the installation takes effect on the next call.
- **Search** (`lib/prism/pulls/search.ts`): `is:`, `state:`, `author:`, `assignee:`, `review-requested:`, `label:`, `repo:`, `review:`, `sort:`, `in:title`, `@me`, free text (title, number, author, branch). Parsing is total and pure: an unknown operator, a bad value or too many terms is reported to the person and ignored.
  Values are validated (logins, repository names), bounded (500 characters, 20 terms, 10 values per operator) and become a structured filter; no SQL is built from text. A search made only of `%`/`_`/`\` matches nothing.
- **Identity** (`lib/prism/identity.ts`): the only source is the Team Roster mapping (`githubLogin`, `githubUserId`) reached through the existing exact-email account link. Matching prefers the numeric GitHub id (so a renamed login still matches). A display name is never used. Without a verified
  mapping the personal views and `@me` explain why instead of returning an empty list. Team review requests (membership cannot be established with the approved permissions) are listed apart in the Review Request view, not counted as the person's own.
- **Review state** is PRISM's reading of the reviews it holds (newest decisive review per reviewer), stored in `prism_pull_requests.review_state` (additive migration `20261218000000_prism_pr_review_state`) so the list can filter and sort on it. It is not GitHub's branch-rule decision (kept in `review_decision`).
- **Checks** are shown from GitHub's rollup of the head commit; pending, failing and missing results are never shown as passed.
- **States:** loading skeleton, empty, no access, unlinked GitHub identity, never synchronised, first sync running, stale or rate-limit paused, ignored search parts, page error (no detail leaked).
- Not in this PR: the detail page the rows link to (PR 3), remote-image and Markdown handling (PR 3), diffs (PR 4).


## PR 3: Pull request detail

Pages (all under `/prism/pull-requests/[id]`, read-only): **Conversation** (default), **Summary**, **Commits**, **Checks**. The Files changed tab arrives with PR 4 and is not shown yet.

- **Authorization comes first, always.** Every loader (`loadPullRequest`, `loadConversation`, `loadCommits`) resolves the pull request among the repositories the person holds an active grant on (read from the database on every call). A pull request outside those is `null` and the page is `notFound()`, identical to one that does not exist. Admin role alone grants nothing. Revoking a grant, disabling the repository or suspending the installation takes effect on the next request.
- **Conversation** is built from synchronised rows (`pulls/conversation.ts`): description, issue comments, reviews, and inline review threads grouped under their review with replies in order. Code locations (path, line, side, commit, outdated) are carried exactly as GitHub gave them, never guessed. Deleted comments are tombstones without text; pending (draft) reviews are never shown. Only the description, comments and reviews are shown: other timeline events (label changes, pushes, merges) are not synchronised, and the page says so. There is no composer, reply, edit, delete, approve or resolve control anywhere (tested).
- **Markdown** (`components/prism/Markdown.tsx`, `lib/prism/markdownSafety.ts`): raw HTML is dropped, only http/https/mailto links are links (opened with `noopener noreferrer`), images are never loaded (they appear as a labelled link), output is sanitized with `rehype-sanitize`, code is highlighted on the server with `highlight.js`. A hostile-input corpus asserts that no script, frame, style, event-handler or script-URL can appear.
- **Commits** are read from GitHub when the tab opens (not stored), with the same read-only reader and down-scoped token as the sync. The in-process cache (`cache.ts`, 5 minutes, 100 entries) is consulted only after authorization and is keyed by repository, pull request and head commit, so a force push is never answered with an old list. A failure shows a short reason (not configured, permissions, rate limit, not found, unavailable), never GitHub's response, and is not cached.
- **Checks** come from the stored check rows of the head commit. The headline says "passed" only when every reported check finished well and the list is known to be complete; none, running, incomplete or unknown results are never green. PRISM cannot tell which checks are required and says so.
- **Navigation context**: `from=` only ever carries one of four known values, so a crafted value cannot become a link or a redirect.
- **Activity log**: the route pattern `[pr]` is registered, so a pull request page is logged by pattern and never stores a Jira target.

### Dependencies added (approved)

`react-markdown`, `remark-gfm`, `rehype-sanitize`, `highlight.js`. Each is a mainstream, MIT or BSD-3 licensed, pure JavaScript package. No other package was added. `npm audit --omit=dev` reports 3 high findings, all in the existing Prisma toolchain chain (`prisma`, `@prisma/config`, `deepmerge-ts`); none involves the four new packages or their dependencies. The Prisma findings predate this change and are not addressed here.

### Verified how

Unit and server-render tests (conversation builder, checks summary, Markdown safety, read-only views, `from` validation, `notFound` behaviour), and database tests against a throwaway PostgreSQL (authorization, revocation, cache after authorization, force push, failures). GitHub's commits endpoint is exercised only through the fake GitHub: **not verified against real GitHub**.

## PR 4: Files changed

Page: `/prism/pull-requests/[id]/files` (the fifth tab). Read-only; the text of every diff is whatever GitHub's pull request files endpoint returns with the **Pull requests: read** permission. **No Contents permission is requested or used**, so there is no "expand context" beyond the hunks GitHub gives, and no single-commit diffs.

- **Authorization, cache.** `loadFiles` authorises first (active grant, read from the database now), then consults the cache (5 minutes, 20 entries, keyed by repository, pull request and head commit, so a force push is never answered with old files), then GitHub. A person without a grant gets `notFound()`, and GitHub is not called. Failures show a short reason, never GitHub's response, and are not cached.
- **Limits** (all stated on the page when they bite): at most 1000 files are read (the list says it is incomplete beyond that); a per-file patch above 400,000 characters and a total above 6,000,000 are dropped ("too large for PRISM to show"); a diff stops at 5,000 lines and a line at 2,000 characters; a file with more than 1,500 diff lines, or one that would push the page past 6,000 rendered lines, is **not rendered until asked for** (`show` link), so a huge pull request cannot produce a huge page.
- **Views.** File tree (directories folded, anchors), filter by file name and by status (one GET form, no script), per-file and total `+/-`, unified and side-by-side layouts (a run of removed lines is paired with the run of added lines that follows), old and new line numbers, syntax highlighting by file extension (per line, so a construct spanning lines, such as a block comment, may be coloured imperfectly), "no newline at end of file" notes. Renamed (old name shown), deleted, new, empty, binary and no-text-diff files each have their own explanation.
- **Inline threads.** A thread is shown under a diff line only when GitHub still gives it a `line` and a `side` (it is not outdated) and a line with that number exists on that side of the diff we hold: a RIGHT comment uses the new line number and never lands on a removed line, a LEFT comment uses the old number and never lands on an added line. Everything else (outdated, no line, line outside the hunks, file without a text diff) is **listed under its file with the reason** and never attached to a guessed line. A multi-line comment is anchored on its last line and shows its range.
- **From the Conversation.** The location of an inline comment links to its file (and line, when placed) on this tab; the link carries only a hash of the stored path, the fixed `from` value, and `show` for that file.
- **Safety.** Code, file names and comments are rendered as escaped text (the highlighter's output is escaped spans); the page contains no control that writes anything (no comment box, reply, resolve, review, or "viewed" box). Query parameters are validated: `view` (two values), `status` (fixed set), `q` (bounded, only filters loaded names), `show` (must look like a file anchor).

### Not verified against real GitHub

The pull request files endpoint (shape of `patch`, `status`, `previous_filename`, the 3000-file cap and omitted patches), the meaning of a review comment's `line`, `side` and `outdated` for multi-line and renamed-file comments, and GitHub's numbering for `LEFT`/`RIGHT` are taken from GitHub's documentation and exercised only against the fake GitHub and fixtures. Items to confirm on a disposable repository are listed in the overnight report.

## Executor: who actually did the work (dashboard-only)

GitHub knows the account whose key pushed (the **author**); the person who did the work can be someone else. A person who can open a pull request can set its **executor** to a Performance user. This is a mapping inside the dashboard only: nothing is sent to GitHub, and synchronisation never reads or writes it.

- **Data:** `prism_pr_executors` (migration `20261219000000_prism_pr_executor`, additive): one row per pull request (unique), the executor, who set it and when. Removed with the pull request row; removed with the account.
- **Display:** `by <GitHub author> / <executor>`, in the list rows and the pull request header. With nobody set, the executor shown is the author (`by fjrkurrniawan / fjrkurrniawan`); once set, `by fjrkurrniawan / qyaqya` (the Performance account name).
- **Who may set it:** anyone holding `prism_access` and an active grant on that repository (otherwise 404, as for a pull request that does not exist). **Who may be chosen:** active accounts with an active grant on the same repository, so the executor can open the pull request and nobody without access is revealed. Every change is audited (`prism.executor_set` / `prism.executor_cleared`: ids and repository/number only, no pull request text).
- **Assigned to me** (`/prism/assigned`): the pull requests whose executor is me: set explicitly, or, when nobody is set, the pull requests whose GitHub author is me (through the Team Roster link, as for Authored by me). It no longer uses the GitHub assignee. Explicit assignments work without a linked GitHub identity.
- **Search:** `assignee:` matches the GitHub assignee and the executor (by account name, any case); `assignee:@me` also matches pull requests where I am the executor.

## Dashboard comments (comments and replies kept only in this dashboard)

People can discuss a pull request inside PRISM without anything reaching GitHub. The Conversation page (`/prism/pull-requests/{id}`) shows GitHub's conversation read-only, then a **Dashboard comments** section.

- **Tied to the internal pull request id** (`prism_pull_requests.id`, the `{id}` in the address), never to the GitHub number, which repeats across repositories. Synchronisation never reads or writes them; removing the pull request from PRISM removes its comments (cascade).
- **Data:** `prism_pr_notes` (migration `20261225000000_prism_pr_notes`, additive): comment text, author, optional `parent_id` (a reply), created / edited / deleted times.
- **Replies** go one level deep: a reply to a comment, never to another reply. Oldest first. Text is Markdown, rendered through the same sanitising renderer as GitHub text (no raw HTML, no images).
- **Who may read:** anyone who can open the pull request (an active grant on its repository). **Who may write / reply / edit:** the `prism_comment` capability AND a `commenter` grant on that repository (the two-part rule from Phase A; the grant level `commenter` finally has an effect here, for dashboard comments only). **Edit and delete:** the author only. Delete erases the text and keeps the row, so replies keep their place; a deleted comment with no replies is simply not shown.
- **Limits:** 1 to 10,000 characters per comment.
- **Audit:** `prism.note_created`, `prism.note_edited`, `prism.note_deleted`: ids, repository and number only, never the text.
- **Routes:** `POST /api/prism/pull-requests/{id}/notes` (`{ body, parentId? }`), `PATCH` / `DELETE /api/prism/pull-requests/{id}/notes/{noteId}`. Writes need `prism_comment`; delete needs `prism_access`; all answer 404 for a pull request the caller may not open.
- **Still true:** nothing in PRISM writes to GitHub. The GitHub App keeps read-only permissions.

### Comments on a diff line (Files changed tab)

A dashboard comment can also be attached to a line of the diff, like a GitHub review comment, but kept only here.

- **How:** on **Files changed**, hover a line and click the **+** in the gutter (or tab to it): a box opens under the line. Visible only to someone who may comment (`prism_comment` + a `commenter` grant); everyone who can open the pull request sees the comments, under their line, labelled "Dashboard comment · only visible here, not on GitHub". Replies, edit and delete work as on the Conversation tab.
- **Anchor:** file path, line number and side. `L` is the old number of a removed line, `R` the new number of an added or unchanged line. The head commit at the time is recorded; a comment written on an earlier commit is marked "the line may have moved".
- **Never guessed:** a comment whose line is not in the diff shown (the file changed again, no text diff, diff not shown) is listed under its file as "Dashboard comments not shown on a line"; one on a file that is not in the diff is listed at the bottom. The Conversation tab lists every dashboard comment with its `path:line`.
- **Data:** `prism_pr_notes` gains `path`, `line`, `side`, `commit_sha` (migration `20261226000000_prism_pr_note_lines`, additive). A database CHECK keeps path/line/side all-or-nothing, line > 0, side `L`/`R`, and no location on a reply.
- **API:** `POST /api/prism/pull-requests/{id}/notes` accepts `location: { path, line, side }` for a top-level comment (a reply is refused one). Same gate as every comment.
- **Audit:** `prism.note_created` also records path, line and side, never the text.
- **Not on GitHub:** nothing here is sent to GitHub, and GitHub's own review threads stay read-only.

### @mentions and the notification bell

- **Mentioning:** type `@` in any dashboard comment box (a comment, a reply, an edit, a diff-line box) and a picker offers the people who can be mentioned; arrow keys and Enter / Tab insert the name, Escape closes it. The picker only types the name for you.
- **Who is notified is decided on the server, from the saved text.** A mention is `@` plus a person's exact account name (names with spaces work: `@Emile Francois`), case-insensitive, not inside a word or an email address, and the longest name wins (`@Ann Lee` is Ann Lee, not Ann). A name two accounts share is not mentionable: nobody is guessed. Only people who can open the pull request are ever mentioned or offered: an active account with an active grant on that repository AND the `prism_access` capability. The author is never notified about their own comment. A mention in the text of someone who cannot open the pull request does nothing.
- **Mentioned people are shown in bold** in the comment.
- **The bell** (header, for everyone with `prism_access`) lists what is waiting for you and shows the unread count (it checks every minute and when the tab comes back, and hides itself if PRISM is off): you were **@mentioned** in a dashboard comment, or someone **replied to your comment**. One notification per person per comment (a reply that also mentions the comment's author is one "mention"). Opening an item marks it read and takes you to the comment (the Files tab for a line comment); "Mark all as read" clears the count.
- **Edits:** only people newly mentioned are told; someone no longer named stops being listed as mentioned (what they were already told stays).
- **Privacy:** a notification row holds no text. The excerpt is read from the comment when the list is shown, and only for a pull request you can still open: losing the grant (or a disabled repository) hides its notifications and removes them from the count; getting it back restores them. A deleted comment shows no text. Removing the pull request removes its notifications.
- **Data:** `prism_pr_note_mentions` and `prism_notifications` (migration `20261227000000_prism_mentions_notifications`, additive; `kind` is CHECKed to `mention` / `reply`).
- **API:** `GET /api/prism/notifications` (mine only), `POST /api/prism/notifications/read` (`{ all: true }` or `{ ids }`; other people's ids are ignored). Both need `prism_access`.
- **Audit:** `prism.note_created` records how many people were mentioned, never their names or the text.
- **Not included:** email or chat delivery, GitHub review requests (those are GitHub's), and notifying everyone in a thread.
