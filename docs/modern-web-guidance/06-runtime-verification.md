# Runtime Verification (Phase 2, 3 and 4)

## What kind of evidence this is

- **Automated only.** Headless Google Chrome 158 driven over the DevTools protocol (Node 24 built-in `WebSocket`), `axe-core` (already in `node_modules`, transitive) and `esbuild` 0.28.1 (already installed). No dependency was added.
- **Not real assistive-technology evidence.** No screen reader (VoiceOver, NVDA, JAWS), no switch device, no real Windows High Contrast, no real IME. Forced colors was **emulated** through CDP. Automated axe results cover only the rules axe can test (roughly a third of WCAG issues).
- **The real app pages were not run in a browser:** they need a database and a proxy-supplied identity. Instead the real components (`PrismFrame`, `ZoomImage`, real class strings read from the source) were bundled into static pages next to the CSS from `next build`. Harness and raw results: `runtime-harness/`.
- **No production access.** Every security observation below is from a local build.

## Security

| Check | Method | Result |
|---|---|---|
| SEC-02 identity header | Built server (`next build` standalone), no proxy: request without header, and with forged `x-forwarded-email` | No header: **401**. Forged header: **passes the gate** (then 500 because the database is unavailable). The app trusts whoever reaches it. |
| SEC-02 deployment | n/a | **Not verified:** whether the proxy strips client-supplied headers and whether the container is reachable directly. `HOSTNAME=0.0.0.0` in `docker/Dockerfile.web`. |
| SEC-03 headers (local) | `curl -I` on built server | CSP `frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'` only; `Strict-Transport-Security: max-age=63072000` (no `includeSubDomains`); X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy present. `X-Powered-By: Next.js` present (observation, not a finding). |
| SEC-03 production | n/a | **Not verified** (edge or CDN may add or replace headers). |
| SEC-04 handlers | Source read, handler by handler (table in `05-remediation-log.md`) | 9 of 10 browser-facing mutating handlers lack `requestOriginAllowed`; `readJson` ignores Content-Type. |
| SEC-04 behaviour | Vitest `origin.test.ts` | The existing check rejects legitimate requests behind a proxy that rewrites Host without `X-Forwarded-Host`. |
| SEC-04 exploitability | n/a | **Not verified:** the proxy session cookie's SameSite attribute is unknown. |
| SEC-01 | Header observation | No `script-src`; confirmed. Hydration under a nonce CSP **not testable** here. |

## Accessibility (headless Chrome + axe, emulation)

| Finding | Before | After |
|---|---|---|
| A11Y-04 overlay | Focus escaped to background controls; on close focus was lost (`BODY`) | Native modal `<dialog>`: background inert, Escape closes, focus returns to the trigger |
| A11Y-10 name | Button named "Enlarge: " | "Enlarge: image" |
| A11Y-09 focus, forced-colors emulation | outline `none`, box-shadow `none`: no indicator | outline 2px solid `Highlight` |
| A11Y-02 contrast | axe: 2.49-2.63:1 in light; 4.34:1 for dark-mode line numbers on tinted rows | axe colour-contrast clean, light and dark (after also adjusting the `--color-slate-500` token, since plain 500 measured 4.34:1 on `#f1f5f9`) |
| A11Y-05 skip link | none | first Tab stop; visible on focus; Enter moves focus to `main-content`; next Tab reaches the first link; at 1280 and 375 px; axe 0 violations, light and dark |
| A11Y-06 titles | n/a | Not observed per page (database). Root render `<title>PRISM</title>`; template and `generateMetadata` validated by tests and build |
| A11Y-07, A11Y-08 | n/a | Validated by markup tests only |

Note: in the "after" overlay run a `focusEscapedDialog: true` flag appeared; it came from the `BODY` (browser chrome) tab stop, not from page controls. No background control was reachable.

**Not verified:** screen reader announcements for any change, real Windows High Contrast, IME composition (FORM-01), mobile touch, zoom to 400% reflow after TYPO-01.

## Performance

| Check | Method | Result |
|---|---|---|
| PERF-01 CLS | Local server delaying a lazy image, about 14 paragraphs below it | **0.1228** without width/height; **0** with them |
| PERF-01 in the app | n/a | Not measured on real docs; image sizes unknown at render time. |
| DEP-02 KaTeX | Chrome, same formulas, renderer 0.16.47 with app CSS 0.19.1 vs matched CSS | Subscripts render full size, formulas up to **~23% wider** with the mismatch (screenshots in `runtime-harness/results/`) |
| Bundle/LCP | not run | Not measured; no Lighthouse run. |

## Build and output check

`next build` exit 0. The built root document renders `<html lang="en">`, `<meta name="color-scheme" content="light dark"/>`, `<title>PRISM</title>`.


---

# Phase 3

## What changed in the method

- Phase 2 used a throwaway harness on static pages. Phase 3 runs the **built application** (`next start`, and once the standalone `node server.js` the Dockerfile uses) in **real Google Chrome driven by Playwright 1.65.2**, against a **real PostgreSQL 17** (a throwaway container on `127.0.0.1:5544`, created for this work and removed afterwards; the developer's own databases on ports 5432 and 5433 were not touched, and an unrelated container on port 3100 was not touched). Data is seeded deterministically by `e2e/seed.ts`. The identity header is sent by the test, as the catalogue would.
- Still **automated only**: axe-core 4.14.1 (WCAG 2.0 to 2.2 A and AA rules, which catches a minority of real problems), Chrome's emulated forced colors, no screen reader, no real Windows High Contrast, no IME, no mobile device. GitHub Docs pages cannot run (they need the GitHub API); the image dialog is tested on the real component mounted on a bare page.
- Reproduce: `e2e/README.md`. Suite: 24 tests, 4 spec files, 14.9 s; the earlier 18-test version also ran three times in a row (54 of 54).

## Security verification (SEC-01, local)

| Check | Method | Result |
|---|---|---|
| Nonce per request | unit test and `e2e/csp.spec.ts` (two requests) | different 128-bit nonce each time; the same value is on the document's scripts |
| Existing static policy kept | e2e (`content-security-policy` still has `frame-ancestors 'none'`) | yes; the new policy is a separate `Content-Security-Policy-Report-Only` header |
| Report-only, real pages | `runtime-harness/csp-run.mjs`, results `results/csp-report-only-local.json` | `/prism`, `/settings`, a 404: **0 violations**, theme script ran, React hydrated, 11 to 13 nonced scripts per page |
| Negative control | injected `<img onload=…>` | 3 `script-src-attr` violations reported, handler still ran (report-only) |
| Enforced, forced locally (`CSP_MODE=enforce`) | same script, `results/csp-enforce-local.json` | same pages: **0 violations**, hydrated; the control handler was **blocked** |
| Production runtime path | `node .next/standalone/server.js` | `proxy.ts` is bundled and sends the headers and nonces |
| Report endpoint with a real Chrome report | a page with `report-uri` to the endpoint | received, parsed, logged with the query string removed |
| `report-to` delivery | Chrome with the Reporting API enabled over CDP | report generated and **queued**, never delivered in 130 s over plain HTTP (**not verified**: needs HTTPS and production) |
| Enforcement readiness | n/a | **Not ready**: no production reports yet, Docs pages not exercised |

## Security (SEC-02, SEC-03, SEC-04)
No new production evidence. Local facts and the 14 questions for the infrastructure owner are in `08-infrastructure-verification-checklist.md`. One new local observation: with the seeded database, any made-up `x-forwarded-email` yields a working session of the app (as in Phase 2), which is exactly what question 1 and 2 of the checklist must rule out in production.

## Accessibility (real pages)

| Check | Result |
|---|---|
| Titles (list, settings, five pull request tabs) | all as designed (A11Y-06 closed for these pages) |
| axe-core, light and dark, list + 5 PR tabs + settings | initially **2 real failures** (Save settings white on emerald 3.77:1; Search button white on dark-theme indigo 4.47:1) and one measurement artefact (colours read mid-transition); after fixing A11Y-11 and waiting for transitions in the helper: **0 violations in both themes** |
| Skip link | first Tab stop, visible, Enter focuses `<main id="main-content">`, next Tab reaches a control inside it (needed to wait for the streamed list) |
| Focus indicator on 25 Tab stops | all have an outline or ring; the sidebar resizer draws its indicator on a child line (checked separately) |
| Forced colors (emulated) | focused control has a solid outline of at least 2 px |
| Notifications panel | opens with Enter, `aria-expanded` follows, Escape closes |
| Accessible names | no unnamed button, link or field on the list and the pull request page |
| Image dialog (real component, bare page) | modal, focus on Close, Tab stays inside, Escape closes, focus returns to the trigger, page behind not clickable, `+` and `0` zoom |
| Theme (`e2e/theme.spec.ts`) | OS preference applied before `<body>` exists, saved choice wins both ways, toggle persists across reload and pages, no cookie, `color-scheme` meta `light dark`; known limit: no "system" state |

Not verified: screen readers, real High Contrast, IME, 400% zoom reflow after TYPO-01, touch, GitHub Docs pages.

## KaTeX (DEP-01, DEP-02)

`runtime-harness/katex-after.mjs`, 7 formulas in a 380 px column with the app's own katex 0.19.1 markup and CSS (full data: `runtime-harness/results/katex-after-0.19.1.json`, screenshot beside it):

| Case | Width (px) | Overflows column |
|---|---|---|
| fraction + sqrt | 104 | no |
| sub + superscripts | 150 | no |
| sum with fractions | 133 | no |
| pmatrix + bmatrix | 131 | no |
| inline `E=mc^2` | 74 | no |
| long (many subscripts) | 375 (wraps to two lines) | no |
| display integral | 380 | no |

Script font size 13.55 px against 19.36 px base (0.7 times; Phase 2 measured script size equal to base with the mismatched versions). Markup has `katex-base`, none has the legacy `base`. `npm audit --omit=dev`: 0 vulnerabilities.

## Performance
No new measurement. PERF-01 (CLS 0.1228 without image dimensions in a synthetic page) stands. Phase 3 note on cost: `proxy.ts` adds a nonce per document request; all routes were already dynamic, so no static page was lost. Time cost of the proxy was not measured.

## CI execution
The `e2e` job in `.github/workflows/ci.yml` parses as YAML (`js-yaml`) and runs the same steps as the local run. **It has not been executed on GitHub Actions**, since nothing was pushed. The existing jobs' commands were run locally: lint, tsc, Vitest, `next build`, `npm audit --omit=dev --audit-level=high` all pass; `test:db` and the migration replay were not re-run (no change touches them).


---

# Phase 4 (local only; no deployment, no production, no push)

Same method as Phase 3: built app in real Chrome via Playwright against a throwaway PostgreSQL 17 (recreated for this phase, removed afterwards). Results: Playwright **25 passed** (15.3 s); Vitest 75 files / 787 tests; `test:db` 8 files / 130 tests on a separate empty database; lint, tsc, build clean; `npm audit --omit=dev` 0 vulnerabilities.

| Item | Evidence | Limit |
|---|---|---|
| Theme control (DARK-01) | 5 browser tests: cycle System, Light, Dark with accessible names; saved choice; reload and other page; System removes the saved key; follows OS changes live (both directions) only while System; explicit Light ignores the OS; no cookie | single browser (Chrome); not tested in Safari or Firefox |
| IME Enter (FORM-01) | `Input.imeSetComposition` plus keyCode 229 Enter: mention not picked while composing, picked by a plain Enter afterwards; test fails when the guard is removed | not an OS input method |
| Image layout shift (PERF-01) | wide image 0.1228 to 0.0078 with a 16:9 reservation; small image 0.0213 to 0.1104 | synthetic page; no real documents; not shipped |
| Mermaid math (DEP) | Mermaid with this app's config renders `$$…$$` as literal text, not KaTeX | one flowchart label; other diagram types not tried |
| Database tests | 130 tests pass on an empty migrated database | throwaway container only |

**Still not verified (needs deployment, an owner, or a device):** CSP report delivery over HTTPS and enforcement readiness; SEC-02, SEC-03, SEC-04 (checklist `08`); the `e2e` job on GitHub Actions; screen readers, real Windows High Contrast, an OS input method, touch.


## Phase 4, second batch

Playwright now **36 passed** (23.4 s); Vitest 77 files / 802 tests; `test:db` 8 files / 130 tests on a fresh database; lint, tsc, build clean; `npm audit --omit=dev` 0 vulnerabilities.

| Item | Evidence | Limit |
|---|---|---|
| Image space (PERF-01), browser | real `ZoomImage` with the document renderer's classes and an image served 900 ms late: with width/height the reserved height is above 300 px before load, the text below moves by under 1 px, CLS under 0.001; without a size the box is under 10 px high, the text moves by more than 100 px, CLS above 0.01 | bare page and a stubbed image; not a real GitHub document |
| Image size probe (PERF-01), unit | all formats, bounds, cache, error handling (see `05`) | fake GitHub responses only |
| Popover placement (UX-01) | 8 placement checks plus 1 behaviour check, 4 layouts; fails on the old file, passes on the new | the seeded database has no GitHub App, so the panel's "not available yet" state is the one measured |

**Method note (why this was missed before):** axe-core checks semantics and contrast, not stacking order or clipping. Those need geometry checks like the ones above. Other floating UI in the app (menus, tooltips) has not been audited for the same class of problem.

**CI:** the workflow runs only on pull requests targeting `master`. A pushed branch alone does not start it; the `e2e` job would need either a pull request or a `workflow_dispatch` trigger (a CI change). Nothing was pushed or opened.
