# Prioritized Improvement Backlog (updated after Phase 4, second batch)

The **Status** column is the state after Phase 4 (details: `05-remediation-log.md`; infrastructure questions: `08-infrastructure-verification-checklist.md`). Rows marked Fixed are kept for the record. P0 is empty. The baseline backlog is preserved in `baseline-2026-12-07/`.
Guide IDs are Modern Web Guidance 1.0.3. "Verify" means a deployment or browser check comes before any code change.

| Priority | Category | Task | Related files | Guide | Expected impact | Effort | Dependencies | Status |
|---|---|---|---|---|---|---|---|---|
| P1 | Security | **SEC-04**: verify the proxy's cookie attributes; then add one shared origin and Fetch Metadata check to all 9 unprotected mutating handlers; require `application/json`; unit-test `requestOriginAllowed` | `src/lib/prism/origin.ts`, `src/lib/prism/gate.ts:45`, 8 route files (`config`, `health`, `repositories/[id]`, `notes`, `notes/[noteId]`, `executor`, `sync`, `notifications/read`) | `security` §3.7 | Closes a possible cross-site action path | Small | Verify (proxy owner) | Deferred: infrastructure owner (checklist #10-14) |
| P1 | Security | **SEC-01**: report-only CSP with `Reporting-Endpoints`, then nonce-based `script-src 'strict-dynamic'`, `base-uri 'none'`, then Trusted Types, from `proxy.ts` | `next.config.ts:7`, `src/app/layout.tsx:36`, new `src/proxy.ts` | `security` §2.2, §3.2, §3.3; `trusted-types` | Second layer against XSS on the main untrusted-input surface (PR text, Markdown) | Medium | Read Next 16 CSP docs; reporting endpoint | Partially fixed: report-only live; enforce after production reports |
| P1 | Accessibility | **A11Y-09**: global `:focus-visible` outline or `outline-hidden`; check in forced colors | 64 `outline-none` uses, `src/app/globals.css` | `accessibility` §5; `color` | Keyboard focus visible for High Contrast users | Small | Verify in a browser | Fixed (forced colors emulated, also on real pages) |
| P1 | Accessibility | **A11Y-04**: replace the custom image overlay with native `<dialog>` and `showModal()` | `src/components/prism/docs/ZoomImage.tsx` | `dialog`; `accessibility` §12; `html` §4 | Focus containment and focus return for free; removes manual scroll lock | Small to Medium | None | Fixed |
| P2 | Accessibility | **A11Y-06**: per-page titles with a `title.template` | `src/app/layout.tsx:15`, each `page.tsx` | `accessibility` §4; `html` §1 | WCAG 2.4.2 (Level A); distinguishable tabs and history | Small | None | Fixed (Docs titles unit-tested only) |
| P2 | Accessibility | **A11Y-05**: skip link to `<main>` | `PrismFrame.tsx:17`, `PrismSidebar.tsx:33` | `accessibility` §1 | WCAG 2.4.1 (Level A) | Small | None | Fixed |
| P2 | Security | **SEC-02**: confirm network isolation; consider a proxy shared secret or signed identity | `src/lib/auth.ts:15`, deploy config | `security` §3.7, §1.3 | Removes sole reliance on the network boundary | Medium | Verify (proxy owner) | Deferred: infrastructure owner (checklist #1-4) |
| P2 | Accessibility | **A11Y-02**: raise light-mode text contrast (`slate-400` to `slate-500`+) | `NotificationBell.tsx:126`, `DocsWorkspace.tsx:147`, `FilesView.tsx:42`, others | `color` | WCAG 1.4.3 | Small | Contrast pass over all 46 uses | Fixed |
| P2 | Testing | **TEST-01**: Playwright smoke suite with axe, plus keyboard tests for overlay, panels and tabs | new `e2e/`, `ci.yml` | `accessibility` §13 | Catches A11Y-04, -07, -09 class regressions | Medium | CI minutes budget; approval for new dev dependencies | Partially fixed: 24 tests green locally; CI job not yet run on GitHub |
| P2 | Accessibility | **A11Y-07**: remove `role="tree"` and `treeitem` from the native `<details>` list | `docs/FileTree.tsx:14,17,29` | `accessibility` §2 | No false tree semantics | Small | None | Fixed |
| P3 | Accessibility | **A11Y-01**: give Settings an assistive-tech-reachable entry | `PrismSidebar.tsx:27,35`, `PrismNotice.tsx:11` | `html` §1; `accessibility` §2, §5 | Discoverability | Small | Product decision on the easter egg | Accepted (Phase 4: product decision, stays hidden) |
| P3 | Accessibility | **A11Y-08**: drop `aria-haspopup="true"`; consider the Popover API | `NotificationBell.tsx:95`, `GithubProfileMenu.tsx:61` | `custom-button-actions`; `html` §4 | Correct ARIA | Small | None | Fixed |
| P3 | Accessibility | **A11Y-10**: name the enlarge button from the file name when alt is empty | `docs/DocMarkdown.tsx:114`, `ZoomImage.tsx:39` | `accessibility` §3 | Accessible name | Small | None | Fixed |
| P3 | Security | **SEC-03**: HSTS scope, COOP `same-origin-allow-popups`, CORP `same-origin` | `next.config.ts:21` | `security` companion policies | Header completeness | Small | Domain owner; verify | Deferred: infrastructure owner (checklist #5-9) |
| P3 | Dependencies | **DEP-02**: align KaTeX versions (CSS vs renderer) | `package.json:24` | none | Avoids math rendering drift | Small | Approval to change dependencies | Fixed (raised to Medium) |
| P3 | Dependencies | **DEP-01**: track the 4 low KaTeX advisories | `package.json` | none | Clean audit later | Small | Upstream; do not `npm audit fix --force` | Fixed |
| P3 | Forms | **FORM-01**: ignore Enter while `isComposing` in the mention picker | `pulls/detail/NoteForm.tsx:59` | `ime-safe-enter-submit` | Correct input for CJK users | Small | None | Fixed (Phase 4: Chrome IME events; OS IME manual check advised) |
| P3 | Typography | **TYPO-01**: convert 28 pixel font sizes to rem | `text-[9px]` to `text-[11px]` uses | `typography` | Honours browser font size | Small | None | Fixed |
| P3 | Visual | **DARK-01**: `<meta name="color-scheme">`, `:root` color-scheme, optional "system" state | `src/app/layout.tsx`, `globals.css:158`, `ThemeToggle.tsx` | `dark-mode`; `dark-mode-toggle` | Less flash, follows OS | Small | Product decision | Fixed (Phase 4: System / Light / Dark control) |
| P3 | Performance | **PERF-01**: measure CLS on docs with images; add dimensions if needed | `docs/ZoomImage.tsx:41`, `DocMarkdown.tsx:114` | `performance` (images) | Less layout shift | Small | Lighthouse run | Partially fixed (Phase 4: bounded size probe at render time; verified in isolation, not against real GitHub Docs) |

## Suggested order

1. Verify the deployment questions first (SEC-04, SEC-02, SEC-03): they change nothing in code and decide how urgent P1 is.
2. The accessibility P1/P2 items are all small and independent; A11Y-06 and A11Y-05 are Level A quick wins.
3. SEC-01 is the largest item; start in report-only mode so nothing breaks.
| P3 | Accessibility | **A11Y-11** (new in Phase 3): white-on-colour buttons under 4.5:1 | `SettingsUi.tsx`, `PrToolbar.tsx`, `FilesView.tsx` | `color` | WCAG 1.4.3 | Small | Found by the browser tests | Fixed |
| P3 | UX | **UX-01** (new in Phase 4, reported by the user): GitHub account popover clipped by the sidebar | `GithubProfileMenu.tsx` | `html` §4 | Nothing cropped or hidden | Small | n/a | Fixed (9 placement tests; other floating panels not audited) |

## Remaining order after Phase 4

1. Infrastructure owner answers `08-infrastructure-verification-checklist.md`; then SEC-04 (shared origin helper, log-only first), SEC-02 and SEC-03 as the answers dictate.
2. Deploy with the CSP in report-only, watch `[csp:violation]`, send one deliberate test violation, then decide on `CSP_MODE=enforce` (SEC-01).
3. Push a branch (your approval) so the `e2e` job runs once on GitHub (TEST-01).
4. PERF-01: confirm the size probe on a real GitHub Docs page (request count, latency, layout shift) once a linked account is available.
5. Manual passes that automation cannot give: an OS input method (FORM-01), a screen reader, Windows High Contrast.
