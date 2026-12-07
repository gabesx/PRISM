> **HISTORICAL BASELINE (2026-12-07), superseded.** Written before the plugin was installed, without guide IDs. Kept unchanged for comparison; the current documents are one level up. Known errors in this baseline are listed in `../02-project-assessment.md` (section "Corrections to the baseline").

# Assessment Summary

## Counts

Total findings: **10**. Critical 0, High 0, Medium 5, Low 4, Informational 1.
By category: Security 3, Accessibility 3, Testing 1, Dependencies 1, Performance 1, Web standards 1.

No compliance score is given. A score would need a defined rubric, and only about 20% of the guide corpus can be scanned automatically.

## Top recommended improvements

1. A11Y-01: keyboard path to Settings.
2. SEC-01: nonce-based `script-src`.
3. SEC-02: defense in depth for header-based identity.
4. A11Y-02: text contrast.
5. TEST-01: Playwright plus axe smoke suite.
6. A11Y-03: keyboard access to diff line comments.
7. DEP-01: review the 4 low katex-chain advisories.
8. SEC-03: HSTS scope.
9. PERF-01: measure CLS, then add image dimensions if needed.
10. JS-01: `toSorted()` when touching `health.ts`.

## Overall health

Good. Fewer than ten improvement items exist, none critical. The codebase has clear security and accessibility intent. The weakest area is verification: nothing tests the browser behavior that the accessibility findings concern.

## Baseline validation (before any change, working tree clean)

| Check | Result |
|---|---|
| `npm run lint` | Pass, no warnings |
| `npx tsc --noEmit` | Pass |
| `npm test` | Pass: 63 files, 735 tests |
| `next build` (CI placeholder env) | Pass |
| `npm audit --omit=dev` | 4 low (below the CI threshold) |
| `test:db` | Not run (needs a throwaway PostgreSQL) |

No failures existed before this work, and none were introduced. The only change is the four new files in this folder.

## Next steps

1. Choose an install path (report 01), then run `/reload-plugins`.
2. Re-run the review with the plugin loaded to attach guide IDs.
3. Pick which P1/P2 items to implement. Fixes are a separate phase.
