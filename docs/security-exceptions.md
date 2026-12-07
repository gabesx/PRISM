# Accepted security exceptions

Findings we have looked at and deliberately not fixed. Each has an owner and an
expiry; re-review by the date, or earlier if the conditions below change.

## deepmerge-ts via @prisma/config (npm audit: prisma, @prisma/config, deepmerge-ts)

- **Advisory:** GHSA-ggr8-5vv4-36mx, stack exhaustion when merging recursive object graphs (DoS).
- **Installed:** prisma 6.19.3 (CLI), through `prisma` -> `@prisma/config` -> `deepmerge-ts@7.1.5`; the fix (deepmerge-ts 8) only reaches us with prisma 7.x (major).
- **Why `npm audit --omit=dev` reports it:** `prisma` is a devDependency, but `@prisma/client` (a production dependency) lists it as an optional peer dependency, so npm keeps it in the production tree (`package-lock.json` marks all three `devOptional`). It is audited even though it is not deployed.
- **Production packaging (checked 2026-10-26 on a clean `next build`):** the traced server bundle contains `@prisma/client` only. There is no `prisma`, `@prisma/config` or `deepmerge-ts` in it.
- **Reachable use:** the only call is `@prisma/config` merging a `prisma.config.*` file through c12. This repo has no such file, and the advisory needs a self-referencing object graph, which JSON cannot express.
- **Why accepted:** the vulnerable code runs inside the Prisma CLI's config loader and needs an attacker-crafted config object. We run the CLI only in CI, on a developer machine, and in `postinstall`, against our own `prisma/schema.prisma`. It is never reachable from the running app or from user input.
- **Cost of fixing now:** Prisma 7 requires a driver adapter, a new generator and `prisma.config.ts`, and moves connection-pool sizing out of the URL (`src/lib/dbPool.ts`). That puts the pgbouncer/TLS setup and the request/sync pool split at risk for no security gain.
- **CI:** `scripts/ci/audit-gate.ts` fails on every high or critical production finding except this one advisory (GHSA-ggr8-5vv4-36mx) on this package, and only until `reviewBy` in `scripts/ci/auditGate.ts` (2027-01-25). A different advisory, a different package, a critical finding or an expired date fails the build. When this exception is removed, delete its entry from `ACCEPTED`.
- **Accepted:** 2026-10-25 by Emile Francois.
- **Review by:** 2027-01-25, or sooner if a Prisma 6.x release carries the fix, the finding becomes reachable, or we move to Prisma 7 for another reason.

## effect via @prisma/config (npm audit: prisma, @prisma/config, effect)

- **Advisory:** GHSA-7589-6fvf-x4pw (CVE-2026-121707, CWE-1333), high, published 2026-11-19. `Schema.TemplateLiteral` compiles each `Schema.String` span to a lazy wildcard, so a template with two or more `Schema.String` spans takes cubic time on a non-matching input (about 15 s for a 5,000-character string) and blocks the event loop. Only code that decodes untrusted input through such a schema is affected.
- **Affected / fixed:** effect `<= 3.22.0`; fixed in `3.22.1`.
- **Installed:** effect 3.21.0, through `prisma` -> `@prisma/config@6.19.3` -> `effect`. `@prisma/config` pins `effect` to exactly `3.21.0`, so the fix does not reach us with a normal install; npm's only offered fix is prisma 7.10.1 (major). `package-lock.json` marks `effect`, `@prisma/config` and `prisma` `devOptional`.
- **Why `npm audit --omit=dev` reports it:** same reason as the deepmerge-ts entry above: `prisma` is a devDependency, but `@prisma/client` lists it as an optional peer dependency, so npm keeps it in the production tree and audits it although it is not deployed.
- **Production packaging (checked 2026-11-20 on a clean `next build` of main a4ab6c8):** `.next/standalone/node_modules/@prisma` holds `client` only. There is no `effect`, `prisma`, `@prisma/config`, `deepmerge-ts` or `c12` in the traced server bundle, and the runtime image (`docker/Dockerfile.web`, `runner` stage) copies only that bundle.
- **Reachable use:** none that we can find. (1) The vulnerable API is `Schema.TemplateLiteral`; `@prisma/config` contains no use of it (it validates its config with `Struct`, `String`, `Literal`, `Union`, `optional` and similar). (2) Nothing in `src/` imports `effect` or `@prisma/config`, spawns a process, or invokes the Prisma CLI (the only matches are error-message strings). (3) This repo has no `prisma.config.*` file, so the config loader has no input of ours to decode.
- **Why accepted:** the dependency sits inside the Prisma CLI's config loader, which never uses the affected API and never sees user input. We run the CLI only in CI, on a developer machine, in `postinstall` (`prisma generate`) and in the one-off `migrate` job image (`prisma migrate deploy`), always against our own committed `prisma/schema.prisma`. It is never reachable from the running app, from a request, or from any endpoint, including `/api/performance/people-trendline`.
- **Compensating controls:** the runtime image has no Prisma CLI and no `effect`; the `migrate` job takes no request input and runs on demand; the worst case of the advisory is a stalled CLI process (availability of a one-off tool), with no effect on data confidentiality or integrity; the gate still fails on any other advisory on `effect` or any package, on a critical finding, and after the review date.
- **Remediation path:** a patched `effect@3.22.1` exists. Before the review date, in a separate change: try an npm `overrides` entry forcing `effect@3.22.1` for `@prisma/config` (a patch release inside 3.x; untested here), verify `prisma generate` and `prisma migrate deploy` against a scratch database plus the full local replica of CI, then delete this entry and its `ACCEPTED` line. If the override is not safe, move to Prisma 7 (which also clears the deepmerge-ts entry; see its cost above), or take a Prisma 6.x release that bumps `effect`.
- **CI:** `scripts/ci/audit-gate.ts` accepts this advisory (GHSA-7589-6fvf-x4pw) only on the package `effect`, and only until `reviewBy` in `scripts/ci/auditGate.ts` (2026-12-20). A different advisory on `effect`, the same advisory on another package, a critical finding or an expired date fails the build. When this exception is removed, delete its entry from `ACCEPTED`.
- **Owner:** Emile Francois.
- **Status:** proposed 2026-11-20. It takes effect only when the owner approves and merges the pull request that adds it; preparing it is not acceptance of the risk.
- **Review by:** 2026-12-20 (the ceiling is 2027-01-25, the deepmerge-ts review date), or sooner if the finding becomes reachable or a Prisma 6.x release carries the fix.

## Empty roster (decided: fail closed, with an explicit opt-in)

An account with no visibility scope is governed by the full-access pool (Settings → General). With the `squad` pool the visible people are the roster members that matched a Jira user.

- **No roster members at all:** scope-less non-admin accounts see **nobody**. An admin can make them see everyone with **Settings → General → "Let everyone see everyone while the roster is empty"** (`performance.unrestricted_when_roster_empty`). It is **off by default and never switched on automatically**, including on existing installations: deploying this release to an install whose roster is empty takes dashboard visibility away from scope-less non-admin accounts until a roster is imported, the pool is set to `all`, or the setting is turned on.
- **Admin accounts** (role `admin`) with **no stored scope** are organisation-wide, with or without a roster and whatever the pool says (changed 2026-11: the squad pool had made even admins roster-only, so no organisation-level record could be persisted or read by anyone). An administrator can already change the pool and read every setting, so this adds no real privilege. An admin with ANY stored scope (including `[]` or a malformed value) stays restricted. Managers, supervisors and users are unchanged.
- **Pool `all`** is the explicit "everyone sees everyone" and is unchanged.
- **Roster has members but none matched a Jira user:** nobody (also for the opt-in; it only addresses a roster with no members).
- **Never unrestricted:** an account with any scope set, including `[]` and a stored value that is not a JSON array.
- Where: `resolveVisibleIds` and `targetIsVisibleToActor` in `src/lib/performance/visibility.ts`; the person page, lists, exports and SCM pages all go through them. Tests: `visibility.test.ts` (the matrix, including that both paths agree for every combination of setting, role and roster).
- `/settings/squad` warns when the roster is empty and says what that means.
