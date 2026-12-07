# Final Remediation Report (Phase 2, 3 and 4)

No commits, pushes, PRs, branch changes, resets or discarded changes were made. Pre-existing uncommitted work was preserved. Details: `05-remediation-log.md` (per finding), `06-runtime-verification.md` (evidence and limits), `08-infrastructure-verification-checklist.md` (SEC-02/03/04).

## Phase 4 update (local-only work; nothing deployed, committed or pushed)

| | After Phase 3 | After Phase 4 (22 findings) |
|---|---|---|
| Fixed | 12 | **15** (+ DARK-01, FORM-01, UX-01) |
| Partially fixed | 4 | **3** (SEC-01, TEST-01, PERF-01) |
| Accepted (product decision) | 0 | **1** (A11Y-01, kept hidden) |
| Deferred | 5 | **3** (SEC-02, SEC-03, SEC-04) |

- **DARK-01 fixed:** System / Light / Dark control, live OS following, 5 browser tests.
- **FORM-01 fixed (automated):** Chrome IME-composition events drive the test; it fails without the guard. A manual OS-IME check is still recommended.
- **A11Y-01 accepted:** by product decision; no code change.
- **PERF-01 partially fixed:** GitHub Docs are not synced (read live with each person's token), so the size is probed when a document is rendered: bounded (24 pictures, 256 KB, 3 s each and 3.5 s in total, own tree only, GitHub host only), cached 10 minutes, and unknown sizes get no reservation (no default ratio). Verified by unit tests and a real-browser test (layout shift 0.12 to under 0.001 in a controlled page); **not** exercised against real GitHub Docs.
- **UX-01 fixed (new, reported by you):** the GitHub account popover could be cropped by the sidebar; it is now portalled to `<body>`, topmost and clamped to the window, with 9 placement tests (they fail on the old code).
- **Mermaid KaTeX:** the approved override was **not applied**: this app's Mermaid config renders math as plain text, so there is no mismatch (evidence in `05`). No dependency change in Phase 4.
- **Checks:** ESLint 0, tsc 0, Vitest **77 files / 802 tests**, build 0, `npm audit --omit=dev` 0, Playwright **36 passed**, `test:db` **130 passed** on a fresh throwaway database.
- **Final severity (22):** Critical 0, High 0, Medium 10 (6 fixed, 2 partial: SEC-01, TEST-01; 2 deferred: SEC-02, SEC-04), Low 12 (9 fixed, 1 partial: PERF-01, 1 accepted: A11Y-01, 1 deferred: SEC-03). Unresolved: 4 Medium, 2 Low, plus 1 accepted.
- **Blocked on others (unchanged):** infrastructure answers (`08`), CSP report delivery and enforcement in a deployed environment, the first run of the `e2e` job on GitHub.
- **Is a push needed?** Yes, one time: the CI workflow only runs on pull requests targeting `master`, so a pushed branch alone will not start the browser-test job; it needs a pull request, or a `workflow_dispatch` trigger (a CI change). **Waiting for your explicit approval; nothing pushed.**
- **Limitation I should state plainly:** these checks do not prove "nothing is visually wrong". axe cannot see clipping or stacking, and I had only tested the bell's behaviour, not both popovers' placement. Pointing out further visual defects will help; other floating panels have not been audited.

The sections below are the Phase 3 report; where numbers differ, this update supersedes them.

## Outcome in one table (21 findings)

| | After Phase 2 | After Phase 3 |
|---|---|---|
| Fixed | 8 | **12** |
| Partially fixed | 3 | **4** |
| Deferred | 9 | **5** |

## 1. Newly fixed findings (Phase 3)
- **DEP-01** KaTeX advisory: the renderer used by Markdown math is now the app's `katex@0.19.1`, outside the advisory range. `npm audit --omit=dev`: 0 vulnerabilities (was 4 low).
- **DEP-02** KaTeX renderer/stylesheet version split: one copy, verified in Chrome (7 formulas incl. matrices; scripts at 0.7 times base size; no overflow) and by a class-name guard test.
- **A11Y-06** page titles: observed in real Chrome on the list, settings and all five pull request tabs.
- **A11Y-11** (new, found by the browser tests): white-on-colour buttons below 4.5:1 (Save settings in light mode, Search in dark mode); fixed.
- Moved from deferred to **partially fixed:** **SEC-01** (nonce policy live in report-only, not enforced) and **TEST-01** (24-test browser suite green locally; CI job written but never run on GitHub).

## 2. Remaining deferred findings (5)
| ID | Why | What unblocks it |
|---|---|---|
| SEC-02 header identity | depends on proxy header stripping and network reachability | infrastructure owner, checklist #1-4 |
| SEC-03 HSTS scope and extra headers | depends on subdomain HTTPS and edge headers | infrastructure owner, checklist #5-9 |
| SEC-04 origin check on 9 mutating routes | depends on cookie `SameSite` and `Host` / `X-Forwarded-Host` handling; the existing check provably 403s legitimate requests behind a Host-rewriting proxy | infrastructure owner, checklist #10-14 |
| A11Y-01 hidden Settings | the hidden entry is an explicit product decision in the code and git history | product owner |
| PERF-01 image dimensions | image sizes are unknown at render time (needs probing or caching) | design decision, then Lighthouse on real docs |

Still partial beyond SEC-01 and TEST-01: **FORM-01** (no real IME run) and **DARK-01** (behaviour verified; a System/Light/Dark control awaits product scope).

## 3. Security verification evidence
- SEC-01 locally, in real Chrome against the built server: nonce unique per request; static enforced policy untouched; report-only policy produced **0 violations** on the list, settings and a 404 with hydration intact; a control proved violations are detected; with enforcement forced locally the same pages still worked and the control was **blocked**; the Docker image's standalone server sends the same headers; a real Chrome report was received and logged with the query string removed.
- Not verified: `report-to` delivery (queued but never delivered over HTTP locally), Docs pages under the policy, anything in production.
- SEC-02/03/04: local facts only (forged identity header accepted with no proxy; HSTS without `includeSubDomains`; 9 of 10 handlers without an origin check). No production evidence was fabricated or implied.

## 4. Browser accessibility results
24 Playwright tests in Chrome, all passing, repeated runs stable. axe-core (WCAG 2.0 to 2.2 A/AA): 0 violations on the list, five pull request tabs and settings in light and dark, after fixing two real contrast defects the suite found. Keyboard, skip link, focus indicators, emulated forced colors, notification panel, accessible names, image dialog and theme behaviour pass. Automated only: no screen reader, real High Contrast, IME or touch testing.

## 5. KaTeX compatibility results
See `06-runtime-verification.md`. Resolved tree: one `katex@0.19.1` for the app, `rehype-katex` and `micromark-extension-math`; `mermaid` keeps `katex@0.18.10` (not in the advisory range; math inside Mermaid diagrams was not tested). Breaking changes: the override is outside `rehype-katex@7`'s declared `^0.16.0`; both consumers only call `renderToString`, existing Markdown math tests pass unchanged, and class names now match the shipped CSS. Residual risk: low.

## 6. CI execution results
Run locally, same commands as CI: ESLint 0 problems, `tsc --noEmit` 0, Vitest **75 files / 787 tests passed**, `next build` 0, `npm audit --omit=dev --audit-level=high` passes (0 vulnerabilities). Playwright **24 passed**. The new `e2e` job was **not executed on GitHub Actions** (nothing pushed); the migration replay and `test:db` jobs were not re-run. Full `npm audit` (with dev dependencies) reports `cross-spawn` (critical, Windows-only) and `minimatch` advisories that **already exist at HEAD**, are dev-only and are not part of this work.

## 7. Final dependency changes
| Change | Detail |
|---|---|
| Added devDependency | `@playwright/test@^1.65.2` (brings `playwright`, `playwright-core` 1.65.2; no browser download) |
| Added devDependency | `axe-core@^4.14.1` (was transitive 4.14.0, now explicit; lockfile resolves 4.14.1) |
| `overrides` | `rehype-katex` and `micromark-extension-math`: `katex` = `$katex` (top-level 0.19.1) |
| Lockfile | removed nested `katex@0.16.47` and `commander@8.3.0` under the two packages; added the Playwright packages; nothing else upgraded |
| Scripts | `test:e2e`, `test:e2e:seed` |
| Not added | no `@axe-core/playwright`, no browser binaries, no database image beyond the existing `postgres:17` |

## 8. Updated severity distribution (21 findings)
| Severity | Total | Fixed | Partially fixed | Deferred |
|---|---|---|---|---|
| Critical / High | 0 | 0 | 0 | 0 |
| Medium | 10 | 6 (A11Y-02, -04, -05, -06, -09, DEP-02) | 2 (SEC-01, TEST-01) | 2 (SEC-02, SEC-04) |
| Low | 11 | 6 (A11Y-07, -08, -10, -11, TYPO-01, DEP-01) | 2 (FORM-01, DARK-01) | 3 (SEC-03, A11Y-01, PERF-01) |

Unresolved: **4 Medium** (SEC-01 partial, SEC-02, SEC-04, TEST-01 partial) and **5 Low** (SEC-03, A11Y-01, PERF-01, FORM-01, DARK-01).

## 9. Remaining production risks
1. **SEC-02 / SEC-04** (Medium): if the app is reachable around the proxy, or the proxy does not strip the identity header, anyone can be anyone; if the proxy cookie is sent cross-site, mutating routes lack an origin check. Unknown from the repository.
2. **SEC-01**: until enforced, an injected script still runs. Enforcing early could break a path nobody exercised (Docs pages).
3. **Report delivery**: `report-to` is untested outside plain-HTTP Chrome, and on Chrome it replaces `report-uri`. Watch the logs for `[csp:violation]` after deploy; silence is not proof until a deliberate test violation arrives in production.
4. **Proxy adds work to every document request** and the e2e job adds CI time; neither measured in production.
5. **CI job unproven** on GitHub (Chrome availability on the runner is assumed from GitHub's documentation, not tested).
6. Dark-theme `indigo-600` is still used for `text-indigo-600` in five places that no seeded page shows (axe could not check them).
7. SEC-03: HSTS without `includeSubDomains` protects only this host; adding it blindly could lock out an HTTP-only subdomain.
8. Pre-existing dev-only advisories (`cross-spawn`, `minimatch`) in the toolchain.
9. Visual changes (contrast, rem font sizes, two button colours) were not reviewed by a designer; zoom and 400% reflow untested.

## 10. Updated remediation backlog
See `03-improvement-backlog.md`.

## Approvals and decisions requested next
1. **Roll SEC-01 out in report-only** (deploy as is; decide who reads `[csp:violation]` logs and for how long, then approve `CSP_MODE=enforce`).
2. **Infrastructure owner:** answer checklist #1-14 (`08-infrastructure-verification-checklist.md`); then approve SEC-04's shared origin helper (log-only first) and any SEC-02 shared-secret scheme.
3. **Product owner:** A11Y-01 (a visible Settings entry, as the README implies, or keep the easter egg) and DARK-01 (System / Light / Dark control).
4. **Optional:** unify `mermaid`'s `katex` as well; choose a PERF-01 strategy (probe sizes at sync time, or author-supplied dimensions).
5. **Push a branch when you choose** so the `e2e` job runs once on GitHub; I did not push.
