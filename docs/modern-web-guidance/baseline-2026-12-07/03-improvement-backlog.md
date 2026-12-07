> **HISTORICAL BASELINE (2026-12-07), superseded.** Written before the plugin was installed, without guide IDs. Kept unchanged for comparison; the current documents are one level up. Known errors in this baseline are listed in `../02-project-assessment.md` (section "Corrections to the baseline").

# Prioritized Improvement Backlog

Nothing here has been implemented. P0 is empty: no critical issue was found.

| Priority | Category | Task | Related files | Expected impact | Effort | Dependencies |
|---|---|---|---|---|---|---|
| P1 | Accessibility | A11Y-01: give Settings a keyboard- and screen-reader-reachable entry | `src/components/prism/PrismSidebar.tsx`, `useSecretClicks.ts` | Removes a WCAG keyboard failure | Small | Product decision: is hiding Settings intentional? |
| P1 | Security | SEC-01: nonce-based `script-src` in CSP | `next.config.ts`, `src/app/layout.tsx` (theme inline script) | Contains any XSS that bypasses the sanitizer | Large | Read the Next 16 CSP docs; needs a proxy or middleware equivalent |
| P2 | Security | SEC-02: add a defense-in-depth check on the identity header (shared secret or signed token) | `src/lib/auth.ts`, deploy config | Removes the single point of trust | Medium | Proxy owner agreement |
| P2 | Accessibility | A11Y-02: raise text contrast for `slate-300/400` text; verify both themes | `NotificationBell.tsx`, `DocsWorkspace.tsx`, others (46 uses) | AA readability | Small | None |
| P2 | Testing | TEST-01: Playwright smoke suite with axe checks on list, detail, docs and settings pages | new `e2e/`, `ci.yml` | Catches keyboard and focus regressions | Medium | CI minutes budget (the workflow mentions keeping them low) |
| P2 | Accessibility | A11Y-03: verify and fix keyboard access to line comments | `pulls/detail/LineCommentLayer.tsx`, `FilesView.tsx` | Keyboard users can comment | Small | TEST-01 helps |
| P3 | Dependencies | DEP-01: review the 4 low katex-chain advisories | `package.json` | Cleaner audit | Small | Upstream fix |
| P3 | Security | SEC-03: decide HSTS `includeSubDomains` | `next.config.ts` | Subdomain coverage | Small | Domain owner |
| P3 | Performance | PERF-01: measure CLS on docs pages, add image dimensions if needed | `docs/ZoomImage.tsx` | Less layout shift | Small | Lighthouse run |
| P3 | Web standards | JS-01: `toSorted()` | `src/lib/prism/health.ts:37` | Style only | Small | None |
| Next | Process | Install the plugin (see report 01), then re-run the assessment so each finding cites a guide ID | n/a | Closes the evidence gap | Small | Your approval |
