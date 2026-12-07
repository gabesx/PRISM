# Remediation Log (Phase 2 and Phase 3)

Guide IDs are Modern Web Guidance 1.0.3. Nothing was committed, pushed or branched; all edits sit in the working tree next to the pre-existing uncommitted changes. "Fixed" means the behaviour was validated (automated test and, where noted, a real browser), not only edited. The baseline in `baseline-2026-12-07/` is untouched.

Gate after every batch: `eslint` 0, `tsc --noEmit` 0, Vitest all green, `next build` exit 0, `npm audit`.

## Status after Phase 4, second batch (22 findings)

| Status | Count | IDs |
|---|---|---|
| Fixed | 15 | A11Y-02, -04, -05, -06, -07, -08, -09, -10, -11, TYPO-01, DEP-01, DEP-02, DARK-01, FORM-01, **UX-01 (new)** |
| Partially fixed | 3 | SEC-01, TEST-01, **PERF-01** |
| Accepted (product decision) | 1 | A11Y-01 |
| Deferred | 3 | SEC-02, SEC-03, SEC-04 |

Phase 4 (local-only work, as chosen) is the first section below; Phase 3 and Phase 2 follow, their statuses superseded by this table.

# Phase 4

## DARK-01 System / Light / Dark control: Fixed
- **Decision:** keep Settings hidden, add the theme control (user, Phase 4).
- **Root cause:** a two-state toggle; once clicked there was no way back to following the OS, and the OS was never followed live.
- **Fix (`src/components/prism/ThemeToggle.tsx`, rewritten):** one button cycling System, Light, Dark with a Monitor, Sun or Moon icon and the accessible name `Theme: <current>. Switch to <next>`. System removes the saved `prism-theme` value (the inline script in `layout.tsx` already treated "nothing saved" as the OS preference, so it needed no change). While System is chosen the page follows the OS live (`matchMedia` change listener); other tabs follow through the `storage` event. State is read with `useSyncExternalStore` (server and first client render show the System icon; the saved choice replaces it right after hydration).
- **Guidance reference:** `dark-mode`, `dark-mode-toggle`.
- **Tests:** `e2e/theme.spec.ts` (5 tests): OS preference applied before `<body>` exists, saved choice beats the OS, the cycle with labels, persistence across reload and pages, no cookie, System removes the key, live following in both directions, an explicit Light ignores later OS changes. The old "known limit" test was replaced.
- **Validation:** 25 of 25 browser tests pass; build, lint, tsc, Vitest pass.
- **Regression risk:** low. The icon is no longer pure CSS, so there can be a one-frame System icon before hydration for people with a saved choice.

## FORM-01 IME Enter: Fixed (automated IME events, not an OS input method)
- **Test:** `e2e/ime.spec.ts` drives Chrome's own composition path (`Input.imeSetComposition`, a keyCode 229 Enter, then a commit). A pinyin-style IME puts latin letters in the textarea while composing, so the picker is open for `@zed`; the IME's Enter must not pick the person, a plain Enter afterwards must.
- **Negative control:** with the guard removed from `NoteForm.tsx` (temporarily, then restored from a backup and re-verified) the test **fails**; with it, it passes.
- **Not verified:** a real OS input method with a candidate window (Japanese, Chinese, Korean) and Safari/Firefox behaviour; a manual 5-minute check is still recommended before calling it fully closed.

## A11Y-01 Hidden Settings entry: Accepted (product decision)
Decision: keep it hidden. No code change. Recorded as accepted, not fixed: the entry stays undiscoverable to people who do not know the seven-click route, including assistive-technology users, who can still open `/settings` by address.

## PERF-01 Layout shift from images: Partially fixed (implemented and verified in isolation; not yet run against real GitHub Docs)
- **Earlier finding:** a default 16:9 box was measured and rejected (wide image 0.1228 to 0.0078, small image 0.0213 to 0.1104), so no default ratio is used anywhere.
- **What the code paths turned out to be:** GitHub Docs are **not synced**. A document and its pictures are read live from GitHub with the signed-in person's own token, nothing is stored, and external images are not loaded at all (they render as "(not loaded)"). So there is no sync stage to probe in, and the only host ever contacted is the fixed GitHub API. The probe therefore runs when a Markdown document is rendered.
- **Fix:** `src/lib/prism/docs/imageSize.ts` reads the pixel size from the first bytes of a file (PNG, GIF, WebP in its three flavours, JPEG including EXIF rotation, SVG from `width`/`height`/`viewBox`; AVIF and anything uncertain give "unknown"; no dependency). `getRawFilePrefix` (`github.ts`) fetches only the first 256 KB and drops the connection. `readImageSizes` (`service.ts`) probes the pictures a document embeds, and `DocsView.tsx` passes the result to `DocMarkdown`, which gives `ZoomImage` real `width`/`height` attributes. A picture whose size is unknown gets **no attributes and no reservation** (the old behaviour).
- **Bounds:** only picture paths the document embeds **and** that exist in this person's own tree; at most 24 per view; 256 KB each; 3 s per picture and 3.5 s in total (the page never waits longer); 6 at a time; the same GitHub host, token and GET-only requests as every other docs read; the first rejected-token or rate-limit answer stops further probing; failures are not cached. Sizes are cached 10 minutes (max 2,000 entries) under repository, branch and path, never the person, and only after the person has been authorised for the repository and document. A stale entry can only cost a small shift, never a distorted picture (the browser uses the real ratio once the file loads).
- **Cost:** up to 24 extra GitHub requests per uncached view of an image-heavy document, from the person's own rate limit (5,000 per hour); repeat views within 10 minutes cost none. Not measured against the real API.
- **Guidance reference:** `performance` (images).
- **Files changed:** new `imageSize.ts`; `github.ts` (`getRawFilePrefix`, optional timeout on the internal `get`); `service.ts` (`readImageSizes`); `DocsView.tsx`; `DocMarkdown.tsx` (`imageSizes` in the context); `ZoomImage.tsx` (`width`, `height`).
- **Tests added:** `imageSize.test.ts` (every format, EXIF rotation, SVG units, truncated, wrong type, absurd sizes, noise), `imageSizes.service.test.ts` (own token, no guess, 24 cap, non-image paths, cache keys, failures not cached, stop on 401, wall-clock budget), `github.test.ts` (prefix only and connection dropped; folder; 401), `DocMarkdown.test.tsx` (attributes only when known); browser: `e2e/imageSpace.spec.ts` (the real component with an image served 900 ms late: with a size, the height is reserved before it loads, the text below does not move and layout shift is under 0.001; without a size nothing is reserved and the text jumps, as before).
- **Not verified (hence partial):** a real GitHub Docs page in a browser (it needs the GitHub API and a linked account), real GitHub response behaviour for the prefix read (cancelling the body mid-stream), and the request count and latency on real repositories. Also not covered: pictures opened directly from the file list, and PR-description images.
- **Regression risk:** low. Worst cases: up to 3.5 s extra on the first view of an image-heavy document when GitHub is slow, and the extra API requests above.

## UX-01 GitHub account popover clipped by other content (new, found by the user; Low): Fixed
- **Root cause:** `GithubProfileMenu.tsx` drew its panel `absolute` inside the sticky sidebar at `z-40`, so the sidebar's own stacking and overflow could crop or cover it. The notification bell already avoided this by portalling its panel to `<body>`.
- **Why the checks missed it:** axe-core does not test stacking or clipping, and my earlier tests only opened the notification panel and checked its behaviour, not where either popover is drawn.
- **Fix:** the panel is portalled to `<body>`, `fixed`, `z-[2147483000]`, placed from the button's rectangle and opening upward, clamped to the window on every side (at least 16 px from the bottom, with at least 120 px of height, its own maximum height scrolling inside). The first version of this fix failed the new test at phone width (the button can be scrolled out of view, which placed the panel partly above the window); the clamping above is the correction.
- **Tests added:** `e2e/popovers.spec.ts` (9): for both popovers in four layouts (desktop, collapsed sidebar, phone width 375 px, short window 420 px) the panel is a direct child of `<body>`, fully inside the window, and nothing else is on top at its corners or centre; plus Escape, click-outside and an inside click for the GitHub one. **Negative control:** with the old file from `HEAD` swapped in, the four GitHub cases fail (not portalled); with the fix they pass.
- **Guidance reference:** `html` §4, `dialog` (top-layer thinking; a non-modal panel is deliberately not a `<dialog>`).
- **Not verified:** with a linked account and the other panel states (the test sees the "not available yet" state because the seeded test database has no GitHub App); other places in the app that may position panels the same old way were not audited.

## Mermaid KaTeX alignment: not needed (approved, then disproved)
- **Check:** `mermaid@12.4.1` bundled as the app configures it (`htmlLabels: false`) and rendered a flowchart label `$$E=mc^2$$` in Chrome. The label comes out as literal text in an SVG `<tspan>`; "katex" appears only in a CSS rule. The app's Mermaid does **not** render math through KaTeX, so its nested `katex@0.18.10` never produces markup and there is no markup/CSS mismatch.
- **Also:** the override would put `mermaid` (declares `katex ^0.18.0`) outside its range for no benefit. **No `package.json` or lockfile change was made.** Revisit only if `htmlLabels` is ever turned on.

## Database tests (Phase 5 input)
`npm run test:db` on a fresh, empty, migrated database inside the throwaway container (the suite refuses a database that already holds data; it correctly refused the seeded one): 8 files, 130 tests passed.

# Phase 3

## DEP-01 and DEP-02 KaTeX: Fixed
- **Root cause:** `rehype-katex@7` and `micromark-extension-math@3` each carried a nested `katex@0.16.47` (inside advisory GHSA-238p-pmpm-9mq7, 0.11.0 to 0.18.1), while the app imports the stylesheet from top-level `katex@0.19.1`, whose class names differ (`katex-base`, `katex-strut`, `katex-sizing`). Result: markup from 0.16 styled by 0.19 CSS.
- **Dependency tree before:** `katex@0.19.1` (app), `rehype-katex > katex@0.16.47`, `micromark-extension-math > katex@0.16.47`, `mermaid > katex@0.18.10`.
- **Target version:** the app's own `katex@0.19.1` (outside the advisory range, and the version whose CSS the app ships). Both consumers only call `katex.renderToString`, and `rehype-katex@7` requires `katex ^0.16.0`, so this is an override beyond the declared range; it was verified, not assumed (below).
- **Files changed:** `package.json` (`overrides`: `rehype-katex` and `micromark-extension-math` each `{"katex": "$katex"}`), `package-lock.json` (only the four nested entries removed: two `katex`, two `commander`; verified by diff).
- **Guidance reference:** none (dependency management); `html` / `performance` not applicable.
- **Tests added:** `src/components/prism/docs/katexCompat.test.tsx` (no nested katex under either package; every `katex*` class that the rendered fraction, sub/superscript, matrix, sqrt and display formulas emit exists in the shipped `katex.min.css`; `katex-base` present, legacy `base` absent). Existing `DocMarkdown.test.tsx` math tests pass unchanged.
- **Validation:** `npm ls katex` shows one copy for the app, `rehype-katex` and `micromark-extension-math` (all "deduped"); `npm audit --omit=dev`: **0 vulnerabilities** (was 4 low); the CI gate `npm audit --omit=dev --audit-level=high` passes; headless Chrome (`runtime-harness/katex-after.mjs`, results in `runtime-harness/results/katex-after-0.19.1.*`): subscripts and superscripts render at 13.55 px against 19.36 px base (0.7 times, as designed; Phase 2 measured them at full size), no formula overflows a 380 px column, matrix, fraction, sum, long and display cases all use `katex-base` classes, KaTeX fonts load.
- **Regression risk:** low. `trust: false` still applies. Residual: `mermaid` keeps its own `katex@0.18.10` (outside the advisory range, so not flagged); if a Mermaid diagram contains math its markup is 0.18 against 0.19 CSS. Not measured, not changed (no unrelated upgrades); a one-line `mermaid` override would unify it if wanted.
- **Not touched:** the unrelated dev-only advisories (`cross-spawn`, `minimatch`) exist at HEAD too, are not in production dependencies, and are outside this task.

## SEC-01 CSP: Partially fixed (report-only live in code, not enforced)
- **Root cause:** the static policy had no `script-src`, so an injected script would run.
- **Review of inline scripts:** one inline script written by the app (`THEME_SCRIPT` in `src/app/layout.tsx`). Next's own bootstrap and RSC payload scripts receive the nonce automatically (verified: 11 to 13 `<script nonce>` per page in the built output). No inline event handlers or `eval` in application code (`script-src-attr 'none'` reports none). Inline `style` attributes exist but are untouched: this phase adds no `style-src`.
- **How the nonce travels (Next 16, `node_modules/next/dist/docs/app/guides/content-security-policy.md`, and `get-script-nonce-from-header.js`):** `src/proxy.ts` generates 16 random bytes (`crypto.getRandomValues`, base64) per request, puts the policy on the forwarded **request** headers (Next reads the nonce from `content-security-policy` or `content-security-policy-report-only` while rendering) and `x-nonce` (the layout reads it for the theme script), and on the response. Every route was already rendered on demand (`ƒ` in the build output), so no static page lost anything.
- **Policy sent (report-only by default):** `script-src 'self' 'nonce-…' 'strict-dynamic'; script-src-attr 'none'; object-src 'none'; base-uri 'self'; report-uri /api/csp-report; report-to csp` plus `Reporting-Endpoints: csp="/api/csp-report"`. No `unsafe-inline`; `unsafe-eval` only in development. **The existing enforced policy in `next.config.ts` is unchanged** and still sent (verified in the e2e test). Nothing was relaxed to hide a violation: there were none to hide.
- **Mode switch:** `CSP_MODE` = `report-only` (default, also for a typo), `enforce`, `off`.
- **Violation recording:** `POST /api/csp-report` (public by necessity, browsers send reports without identity) accepts both report formats, a 16 KB cap, 60 per minute per client, stores nothing, logs one `[csp:violation]` JSON line per violation with URLs reduced to origin and path (no query string or fragment), answers 204 always.
- **Files changed:** `src/app/layout.tsx` (async, reads `x-nonce`, `nonce` and `suppressHydrationWarning` on the script). **New:** `src/proxy.ts`, `src/lib/csp.ts`, `src/lib/cspReport.ts`, `src/app/api/csp-report/route.ts`.
- **Guidance reference:** `security` §2.2, §3.2, §3.3; `trusted-types` (not started).
- **Tests added:** `src/lib/csp.test.ts`, `src/lib/cspReport.test.ts`, `src/proxy.test.ts` (nonce unique per request, forwarded to the render, identity and cookie headers preserved, mode handling, matcher), `src/app/api/csp-report/route.test.ts`; browser: `e2e/csp.spec.ts` (nonce per document, static policy still enforced, hydration and theme script with zero violations on two pages, a control proving violations are detected, the endpoint).
- **Validation (real Chrome, built server):** report-only: 0 violations on `/prism`, `/settings`, a 404; theme script ran; React hydrated; the negative control (an injected inline handler) produced 3 `script-src-attr` violations, handler ran (nothing blocked). With `CSP_MODE=enforce` forced locally: same pages, 0 violations, hydration fine, control handler **blocked**. Standalone server (`node .next/standalone/server.js`, the Dockerfile's command) also sends the headers and nonces. A real Chrome legacy report reached the endpoint and was logged cleaned (`?secret=1` dropped).
- **Not validated:** delivery through `report-to` (Chrome queued the report but kept it `Pending` for over two minutes on plain HTTP; it needs HTTPS and the browser's own batching), so on Chrome the legacy `report-uri` is ignored when `report-to` is present and **production reports may arrive late or only over HTTPS: confirm in production**. Pages with real data beyond the seeded list, pull request pages and GitHub Docs (Mermaid, KaTeX, highlighting, images) were exercised by the e2e tests only where the seed allows (list, PR tabs, settings); the docs pages could not be loaded. Enforcement is therefore **not** switched on.
- **Regression risk if enforced:** a script path nobody exercised (Mermaid chunk loading under `strict-dynamic` is expected to work, unverified). That is why enforcement waits for production reports.
- **Status:** Partially fixed. To finish: deploy report-only, watch `[csp:violation]` for a representative period, exercise the Docs pages, then set `CSP_MODE=enforce`.

## TEST-01 Browser tests: Partially fixed (suite green locally; CI job written, not yet run on GitHub)
- **Architecture found:** Vitest in the `node` environment (renderToStaticMarkup style) for 70+ files, `test:db` for PostgreSQL tests, CI with `check`, `migrations`, `audit` jobs. No browser. Pages need PostgreSQL and a proxy identity header, so the browser tests use a real database, not a mock.
- **Dependencies added (approved):** `@playwright/test@^1.65.2` (resolved 1.65.2, with `playwright` and `playwright-core`), `axe-core@^4.14.1` (already present transitively at 4.14.0 via `eslint-plugin-jsx-a11y`; now explicit, and the lockfile moved it to 4.14.1). No browser download: system Chrome (`channel: "chrome"`; preinstalled on `ubuntu-latest`). `esbuild` (used by one spec) is already a dependency of `tsx` and Vite, not added.
- **Files added:** `playwright.config.ts`, `e2e/{helpers,seed,pages.spec,theme.spec,csp.spec,zoomImage.spec}.ts`, `e2e/README.md`; `package.json` scripts `test:e2e`, `test:e2e:seed`; `.gitignore` (`/test-results/`, `/playwright-report/`); job `e2e` in `.github/workflows/ci.yml`.
- **Test environment:** a throwaway `postgres:17` (locally a container on `127.0.0.1:5544` that this work created and removed; in CI a service), `prisma migrate deploy`, then `e2e/seed.ts`, which refuses any non-local host and is idempotent: one onboarded repository, an open and a merged pull request with a review and a comment, and `prism.enabled`. The tests send `x-forwarded-email` like the catalogue. The config never adopts a server it did not start (port 3100 was occupied by an unrelated container during this work, which is why).
- **Suite (24 tests, 4 files):** titles of the list, settings and all five pull request tabs; axe-core WCAG 2.0 to 2.2 A/AA on the list, every pull request tab and settings in light and dark; skip link and Tab order; a focus indicator on each Tab stop; the sidebar resizer; forced-colors focus outline (emulated); the notifications panel with the keyboard; accessible names on all controls; no `aria-haspopup="true"`; the image dialog (real component on a bare page: names, modal, focus on Close, focus containment, Escape, focus return, inert background, zoom keys); theme behaviour (below); CSP behaviour (above).
- **Results:** first runs failed on real defects (see A11Y-11 and an axe timing artefact fixed in the helper: colours were measured mid-transition after the theme switch); final: **24 passed in 14.9 s**, and `--repeat-each=3` of the earlier 18-test suite: 54 passed with no flake.
- **Not verified:** the CI job has **not** run on GitHub Actions (it was validated as YAML and mirrors the steps run locally); GitHub Docs pages are not covered (they need the GitHub API); no screen-reader, real High Contrast or IME coverage.
- **Resource needs:** about one extra `npm ci` and `next build` (about a minute) plus 15 s of tests, one Postgres service container, a 15-minute cap.
- **Guidance reference:** `accessibility` §13 (testing).

## A11Y-11 Contrast of coloured buttons (new, Low): Fixed
- **Found by:** the new axe tests on real pages. `Save settings` (`bg-emerald-600`, white text, 3.77:1 in light mode) and the PR list `Search` button (`bg-indigo-600`, 4.47:1 in dark mode, where the theme lifts that token to `#6366f1`) and the line-selection square in `FilesView` (changed for the same reason; axe did not flag it because it is visible only on hover).
- **Fix:** `SettingsUi.tsx` Save button to `bg-[#047857] hover:bg-[#065f46]` (literal hex, because the dark theme re-points the emerald scale); `PrToolbar.tsx` Search and `FilesView.tsx` selector to `bg-[#4f46e5]` (and hover `#4338ca`), the light-theme values, so they no longer follow the dark theme's lighter token (which also made white hover text unreadable on the Search button in dark mode).
- **Guidance reference:** `color` (contrast).
- **Tests:** the axe tests in `e2e/pages.spec.ts` (they failed before the change and pass after, in both themes).
- **Regression risk:** the Search button is darker indigo in dark mode. Other uses of the dark `indigo-600` token (`text-indigo-600` in five places) were deliberately not changed and are not covered by a rendered page in the seed.

## A11Y-06 Page titles: Fixed
Real titles now observed in Chrome on the built app with a database: `Pull Request List · PRISM`, `Settings · PRISM`, `Conversation · #1 Add the widget · PRISM`, and the Summary, Files changed, Commits and Checks tabs (5 titles asserted in `e2e/pages.spec.ts`). Caveat: the GitHub Docs page titles (`generateMetadata` with `docTitle`) remain covered by unit tests only.

## A11Y-09 Focus in forced colors: Fixed (emulation, now also on real pages)
`e2e/pages.spec.ts` emulates forced colors on the real list page and checks a sidebar control gets a solid outline of 2 px or more. Real Windows High Contrast is still untested.

## DARK-01 Theme preference: Partially fixed (investigated; no new control added)
Implementation found: `THEME_SCRIPT` in `layout.tsx` (saved `prism-theme` else the OS preference), `ThemeToggle.tsx` (two-state toggle persisted in `localStorage`), `.dark` class re-pointing colour tokens, `color-scheme` set by the `<meta>` (both) and by `:root` / `.dark`. Verified in Chrome (`e2e/theme.spec.ts`, 5 tests): with nothing saved the OS preference decides (dark and light, `<html>` already has the right class when `<body>` first exists, so no flash); a saved choice beats the OS in both directions; the toggle switches theme and `color-scheme` and survives a reload and another page; no cookie; the `color-scheme` meta is `light dark`. **Known limits (documented as a test):** no "system" state once a choice is saved, and the OS preference is not followed live while the page is open. A System / Light / Dark control is a new UI element: **not added, awaiting product scope**.

## A11Y-01 Settings discoverability: Deferred (product decision)
The sidebar has no Settings entry by design: `useSecretClicks.ts` states "Easter egg: the only way into /settings … Nothing about the element may look clickable", introduced in commit 68501c8 ("settings easter egg"), while `README.md` says every identified person can use PRISM "including its settings". Adding a visible entry reverses an explicit product choice, so nothing was changed. If approved: a `Settings` item with a gear icon after GitHub Docs in the `ITEMS` list fits the existing layout (the sidebar is a vertical list with an icon-only collapsed state, `PrismSidebar.tsx`), costs one more row at the same width, and the existing `settings` page and the seven-click route can stay. Not implemented, so no responsive check was needed.

## SEC-02, SEC-03, SEC-04: Deferred (infrastructure owner)
See `08-infrastructure-verification-checklist.md`: 14 numbered questions, each marked as verified locally or needing the infrastructure or product owner, with the command or place that answers it and the decision it unlocks. No deployment-dependent code was written.

# Phase 2 (unchanged; statuses in the table at the top supersede the ones below)

## Batch A: Security

All four are **Deferred**; none was changed in code. See the reasons under each.

### SEC-01 CSP without script-src: Deferred in Phase 2 (superseded: Partially fixed in Phase 3)
- **Root cause:** `next.config.ts` sends a static CSP with only `frame-ancestors`, `base-uri`, `form-action`, `object-src`. No `script-src`.
- **Why not changed:** a nonce CSP needs `src/proxy.ts` (Next 16 replacement for middleware, read in `node_modules/next/dist/docs/app/guides/content-security-policy.md`), forces dynamic rendering for every page, and the inline theme script in `layout.tsx` needs the nonce. Hydration under the policy cannot be verified in a real browser here because pages need the database. This is a significant architectural impact, so approval is requested (see 07).
- **Guidance:** `security` §2.2, §3.2, §3.3; `trusted-types`. **Tests:** none. **Regression risk if done:** broken hydration, slower pages. **Proposal:** start report-only.

### SEC-02 Header identity: Deferred (needs deployment evidence)
- **Root cause:** `src/lib/auth.ts` trusts `x-forwarded-email` from whoever reaches the server.
- **Local evidence only:** built server, no proxy: no header gives 401; a forged header passes the gate (500 afterwards only because the database is down). Whether the proxy strips the header and whether the container is reachable directly is unknown. `docker/Dockerfile.web` binds `HOSTNAME=0.0.0.0`.
- **Guidance:** `security` §3.7, §1.3. **Status reason:** a code change (shared secret or signed identity) would break login if the proxy is not configured to match.

### SEC-03 Headers/HSTS: Deferred (needs deployment evidence)
- **Local headers observed (not production):** HSTS `max-age=63072000` without `includeSubDomains`, X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy. Whether subdomains are HTTPS-only, and what the edge adds, is unknown. Adding `includeSubDomains` can lock out an HTTP-only subdomain, so it needs the domain owner. COOP/CORP additions are low risk but unverified against the OAuth popup flow.
- **Guidance:** `security` companion policies.

### SEC-04 Origin check on mutating routes: Deferred (needs deployment evidence)
Handler table (browser-facing mutating routes):

| Route | Method | `requestOriginAllowed` |
|---|---|---|
| `config` | PUT | no |
| `health` | POST | no |
| `repositories/[id]` | PATCH | no |
| `notes` | POST | no |
| `notes/[noteId]` | PATCH, DELETE | no |
| `executor` | PUT | no |
| `sync` | POST | no |
| `notifications/read` | POST | no |
| `docs/connection` | DELETE | **yes** |
| webhook | POST | HMAC signature (not browser-facing) |

- `readJson` ignores Content-Type, so a cross-site simple request can reach JSON handlers. The only cookie set in-repo is the httpOnly SameSite=Lax OAuth state cookie; the proxy session cookie attributes are unknown.
- **Test added:** `src/lib/prism/origin.test.ts` documents that the existing check rejects legitimate requests when a proxy rewrites `Host` without `X-Forwarded-Host`. That is why rollout to 9 handlers is gated on confirming the deployment (otherwise every save would return 403).
- **Guidance:** `security` §3.7.

## Batch B: Accessibility

### A11Y-05 Skip link: Fixed
- **Root cause:** no way to bypass the sidebar.
- **Files:** `src/components/prism/PrismFrame.tsx`, `PrismFrame.test.tsx`.
- **Fix:** "Skip to main content" link as first focusable element (`sr-only focus:not-sr-only`), `<main id="main-content" tabIndex={-1}>` in both layouts. Literal hex colour because the dark theme re-points the slate scale.
- **Guidance:** `accessibility` §1. **Tests:** frame test asserts link first, target id and tabindex.
- **Validation:** headless Chrome through the real `PrismFrame` at 1280 and 375 px: first Tab stop, visible on focus, Enter moves focus to `main-content`, next Tab reaches first link; axe 0 violations, light and dark.
- **Regression risk:** low (new element, no changed behaviour).

### A11Y-06 Page titles: Partially fixed in Phase 2 (superseded: Fixed in Phase 3)
- **Root cause:** one static title for every route.
- **Files:** `src/app/layout.tsx` (`title.default` + `%s · PRISM` template), `metadata`/`generateMetadata` on 11 pages, new `src/lib/prism/docs/title.ts`, `pulls/detail/pageContext.ts` (`React.cache` so metadata and page share one query).
- **Guidance:** `accessibility` §4; `html` §1. **Tests:** `src/app/pageTitles.test.ts`, `src/lib/prism/docs/title.test.ts`.
- **Validation:** tests and build pass; root title rendered `<title>PRISM</title>` from the built server. **Gap:** a rendered per-page title was not observed because pages need the database. Hence partial.
- **Regression risk:** low; PR pages now call `generateMetadata` (deduped by `cache`).

### A11Y-08 `aria-haspopup="true"`: Fixed
- **Files:** `NotificationBell.tsx`, `GithubProfileMenu.tsx`; tests `notificationBell.test.tsx`, `PrismSidebar.test.tsx` updated.
- **Fix:** attribute removed (it announced a "menu" role the panels do not implement). `aria-expanded` kept. **Guidance:** `custom-button-actions`; `html` §4. **Validation:** tests. **Risk:** none.

### A11Y-10 Unnamed enlarge button: Fixed
- **Files:** `ZoomImage.tsx`, `DocMarkdown.tsx`. **Fix:** name falls back to alt, then file name, then "image". **Guidance:** `accessibility` §3.
- **Validation:** Chrome: before "Enlarge: ", after "Enlarge: image". Test in `ZoomImage.test.tsx`.

### A11Y-02 Contrast: Fixed
- **Root cause:** `text-slate-400` on light surfaces (2.49-2.63:1) and on dark tinted rows (4.34:1).
- **Fix:** 28 text and placeholder usages in 14 files moved to `text-slate-500`; a follow-up measurement showed 500 on `#f1f5f9` was 4.34:1, so `--color-slate-500` is set to `#5c6e88` in `:root` (the `.dark` block re-points it). Decorative icons, separators, disabled states deliberately untouched.
- **Guidance:** `color`. **Test:** `globalsCss.test.ts` guards the token. **Validation:** axe colour-contrast clean in light and dark using the real class strings. **Risk:** slate-500 darkens other uses of that token slightly (visual only).

## Batch C

### A11Y-04 Image overlay: Fixed
- **Root cause:** hand-rolled `role="dialog"` with a document key handler: focus not contained, not returned, scroll lock manual.
- **Files:** `ZoomImage.tsx` (rewritten onto native modal `<dialog>`), `ZoomImage.test.tsx`.
- **Fix:** `showModal()` in an effect, focus Close, `onClose` syncs state, native Escape, `+ - 0` zoom keys kept.
- **Guidance:** `dialog`; `accessibility` §12; `prevent-page-scroll-under-modal-dialog`.
- **Validation (Chrome):** before: focus escaped to the background and was lost (`BODY`) on close. After: background inert, Escape closes, focus returns to the trigger.
- **Risk:** medium-low (behavioural rewrite); portal to `document.body` preserved. Not tested with a real screen reader.

### A11Y-07 False tree semantics: Fixed
- **Files:** `FileTree.tsx`, `FileTree.test.tsx`. **Fix:** removed `role=tree/treeitem/group/none`, `aria-selected/expanded/disabled`; native `<ul>` + `<details>`, `aria-current="page"` kept, unopenable rows keep sr-only text.
- **Guidance:** `accessibility` §2. **Test note:** I overwrote the existing test file by mistake, detected via `git status`, restored the original two tests and replaced only the `aria-disabled` assertion with the sr-only-text assertion. **Risk:** low.

### A11Y-09 Focus in forced colors: Fixed (emulation only)
- **Root cause:** 64 `outline-none` + ring (box-shadow) removed in forced-colors mode.
- **Fix:** unlayered `@media (forced-colors: active) { :focus-visible { outline: 2px solid Highlight; outline-offset: 2px } }` in `globals.css`. **Guidance:** `accessibility` §5; `color`. **Test:** `globalsCss.test.ts`.
- **Validation:** Chrome forced-colors **emulation**: before outline `none` and box-shadow `none`; after outline 2px solid. Real Windows High Contrast not tested.

### A11Y-01 Hidden Settings entry: Deferred (product decision)
The entry is an intentional easter egg. Options: visible link, keyboard chord, keep. No code changed.

## Batch D

### TYPO-01 Pixel font sizes: Fixed
- 28 `text-[9|10|11px]` to `0.5625rem|0.625rem|0.6875rem`, 4 `13px` to `0.8125rem`, 2 `15px` to `0.9375rem` (touches `PrismSidebar.tsx`). The aria-hidden decorative `text-[5px]` logo mark kept. Visually identical at default size. **Guidance:** `typography`; `respect-os-text-scale`. **Test:** `src/components/fontSizes.test.ts` fails on new px sizes. **Risk:** layouts with fixed heights could clip at large text sizes (not browser-tested).

### FORM-01 IME Enter: Partially fixed
- New `src/lib/imeKey.ts` (`isComposing || keyCode === 229`) used in `NoteForm.tsx` mention picker. **Guidance:** `ime-safe-enter-submit`. **Tests:** `imeKey.test.ts`. **Gap:** no real IME composition run, so partial.

### DARK-01 Colour scheme: Partially fixed
- `viewport.colorScheme = "light dark"` (rendered `<meta name="color-scheme" content="light dark"/>` in the built output), `:root { color-scheme: light }` so form controls match. **Guidance:** `dark-mode`; `dark-mode-toggle`. **Gap:** a three-state system/light/dark toggle is a product decision; not built.

### DEP-01 KaTeX advisories / DEP-02 KaTeX version split: Deferred in Phase 2 (superseded: both Fixed in Phase 3)
- **Root cause:** `rehype-katex@7` pulls its own `katex@0.16.47`; the app imports CSS from top-level `katex@0.19.1`, whose class names changed (`katex-base`, `katex-strut`, `katex-sizing`), so the nested renderer's markup is unstyled in places. Measured defect (see 06): subscripts full size, formulas up to ~23% wider. DEP-02 raised from Low to **Medium**.
- The nested 0.16.47 is also inside GHSA-238p-pmpm-9mq7 (0.11.0-0.18.1); `trust: false` mitigates. Top-level 0.19.1 is safe.
- **Proposed fix (needs approval and a lockfile change):** `"overrides": {"rehype-katex": {"katex": "$katex"}, "micromark-extension-math": {"katex": "$katex"}}`. Both consumers only call `renderToString`. Fixes both findings.

## Batch E

### TEST-01 Browser tests: Deferred in Phase 2 (superseded: Partially fixed in Phase 3)
Interim evidence: the archived CDP harness (`runtime-harness/`) and the new Vitest guards. Proposal: `playwright-core` or `@playwright/test` with system Chrome plus `axe-core` as explicit dev dependency.

### PERF-01 Image dimensions: Deferred (architectural)
Measured CLS with a delayed lazy image and about 14 paragraphs below: **0.1228 without dimensions, 0 with width/height**. Markdown images have no known dimensions at render time; a fix needs probing/caching or author-supplied sizes. **Guidance:** `performance`.
