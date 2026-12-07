# Assessment Summary (second pass, updated after Phase 2 remediation)

> **Phase 4 update (second batch):** of 22 findings (UX-01 was added), **15 fixed, 3 partially fixed (SEC-01, TEST-01, PERF-01), 1 accepted by product decision (A11Y-01), 3 deferred (SEC-02, SEC-03, SEC-04)**; see `05` to `08`. Final severity: Critical 0, High 0, Medium 10 (4 unresolved: SEC-01, SEC-02, SEC-04, TEST-01), Low 12 (2 unresolved: SEC-03, PERF-01; 1 accepted). Gates: ESLint 0, tsc 0, Vitest 77 files / 802 tests (baseline 63 / 735), `next build` 0, `npm audit --omit=dev` 0 vulnerabilities (was 4), Playwright 36 passed, `test:db` 130 passed. The tables below are the **second-pass** assessment and are kept as written.

Against Modern Web Guidance 1.0.3. Read-only; nothing was changed in the application. The pre-install baseline is in `baseline-2026-12-07/`.

## Original findings versus validated findings

| | Baseline | Now |
|---|---|---|
| Findings | 10 | 8 validated + 12 new = **20 active**; 2 dismissed |
| Critical / High | 0 / 0 | 0 / 0 |
| Medium | 5 | **9** |
| Low | 4 | **11** |
| Informational | 1 | 0 (JS-01 dismissed) |

| Original | Verdict | Severity change |
|---|---|---|
| SEC-01 CSP | Confirmed | none |
| SEC-02 header identity | Needs deployment verification | none |
| A11Y-01 hidden Settings | Partially confirmed | Medium to **Low** |
| A11Y-02 contrast | Partially confirmed (light mode only) | none (scope narrowed) |
| A11Y-03 line comments | **Not reproducible, dismissed** | removed |
| SEC-03 HSTS | Partially confirmed; needs deployment verification | none (scope widened) |
| DEP-01 KaTeX advisories | Confirmed, with correction | none |
| PERF-01 image dimensions | Confirmed | none |
| TEST-01 no browser tests | Partially confirmed | none |
| JS-01 `toSorted` | **Not applicable, dismissed** (scanner rubric) | removed |

New findings: SEC-04, A11Y-04, A11Y-05, A11Y-06, A11Y-07, A11Y-08, A11Y-09, A11Y-10, FORM-01, TYPO-01, DARK-01, DEP-02.

## Findings by severity and category (20 active)

| Severity | Count | IDs |
|---|---|---|
| Critical | 0 | |
| High | 0 | |
| Medium | 9 | SEC-01, SEC-02, SEC-04, A11Y-02, A11Y-04, A11Y-05, A11Y-06, A11Y-09, TEST-01 |
| Low | 11 | A11Y-01, A11Y-07, A11Y-08, A11Y-10, SEC-03, DEP-01, DEP-02, PERF-01, FORM-01, TYPO-01, DARK-01 |

| Category | Count |
|---|---|
| Accessibility | 9 |
| Security | 4 |
| Dependencies | 2 |
| Visual design and typography | 2 |
| Forms | 1 |
| Performance | 1 |
| Testing | 1 |

Of these, 3 depend on something I could not see (SEC-02, SEC-03, SEC-04 need the deployment), and 2 need a real browser to confirm impact (A11Y-09, PERF-01).

## Top 10 recommended improvements

1. **SEC-04**: add an origin and Fetch Metadata check to the 9 unprotected mutating handlers (verify the proxy cookie first).
2. **SEC-01**: roll out a nonce-based CSP from `proxy.ts`, starting report-only.
3. **A11Y-09**: restore a visible focus indicator in forced-colors mode.
4. **A11Y-04**: use native `<dialog>` for the image overlay.
5. **A11Y-06**: unique page titles.
6. **A11Y-05**: a skip link.
7. **SEC-02**: confirm the app is only reachable through the proxy; consider defense in depth.
8. **A11Y-02**: raise light-mode text contrast.
9. **TEST-01**: a Playwright plus axe smoke suite.
10. **DEP-02**: align the two KaTeX versions.

## Overall health

Good. There is no Critical or High finding, the build, lint, typecheck and tests are green, and the security work is deliberate (sanitized Markdown, sandboxed SVG, encrypted secrets, rate limits, audited CI). The second pass found more accessibility gaps than the baseline showed, because the baseline was written without the guides. The one item that could matter more than its Medium label is SEC-04, and only if the proxy's session cookie is sent on cross-site requests; that is a question for the deployment, not the code.

## Validation results (read-only, before any change; working tree unchanged)

| Check | Result |
|---|---|
| `npm run lint` | Pass |
| `npx tsc --noEmit` | Pass |
| `npm test` | Pass |
| `next build` (CI placeholder env) | Pass (run in the first pass; no application code has changed since) |
| `npm audit --omit=dev` | 4 low, below the CI threshold |
| `test:db` | Not run (needs a throwaway PostgreSQL) |
| `legacy-scan src` | 2 hits, both `js/copying-array-methods`; dismissed by rubric |
| Plugin | Installed, enabled, validated, skill loaded, guides retrievable |

All of the above passed before this work started, so there are no pre-existing failures and none introduced by it. Lint, typecheck and tests were re-run at the end of this pass with the same result: lint 0 errors, `tsc` clean, 63 test files and 735 tests passed. `git status` shows only the new `docs/modern-web-guidance/` folder.

## Coverage and limits

- 69 of 214 guides retrieved (71 requested); about a dozen read closely and applied, the rest skimmed. 2 not retrievable: `restrict-outbound-connections` (volatile gate, not bypassed) and `user-experience` (a category name, not a guide).
- `legacy-scan` covers about 20% of the corpus and is not the main source of findings here.
- Not tested: runtime performance, forced-colors rendering, screen readers, the deployment and proxy, and server logic beyond the gate pattern and every mutating route.
- No compliance score is given, because no defensible rubric exists for one.

## Next steps

1. Answer the three deployment questions (proxy cookie attributes, network isolation, proxy-set headers). They decide the urgency of SEC-04, SEC-02 and SEC-03.
2. Choose which P1/P2 items to implement. The accessibility ones are small and independent.
3. Decide a browser-support policy for `AGENTS.md`, and whether to turn on AutoUpdate for the plugin.
