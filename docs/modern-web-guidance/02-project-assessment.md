# PRISM: Project Assessment Report (guidance-backed)

Date: 2026-12-07 (second pass). Read-only: no application code was changed and no fix was applied.
The pre-install baseline is preserved unchanged in `baseline-2026-12-07/`.

## 1. Executive summary

PRISM is in good shape and shows deliberate security and accessibility work. With Modern Web Guidance (MWG) 1.0.3 loaded, I found **20 active findings: 0 Critical, 0 High, 9 Medium, 11 Low**. Two baseline findings were dismissed and the other eight were validated (one with a lower severity).

What changed from the baseline:
- **The most important new finding is SEC-04.** Of 10 browser-facing mutating API handlers, only 1 checks the request origin. The identity comes from a proxy header, so if the proxy authenticates with a cookie, a cross-site request may carry it. This needs deployment verification.
- **Accessibility moved from "three small items" to nine.** The custom image overlay, missing skip link, identical page titles, a tree role with no tree keyboard model, and no focus indicator in forced-colors mode are new.
- **Two baseline items fell away.** A11Y-03 was wrong (the code uses real buttons). JS-01 is dropped by the scanner's own rubric.
- **Baseline errors are corrected** in section 9.

Everything cites a real MWG guide ID where one applies. Where no MWG guide covers a topic (dependencies, test strategy), the finding says so.

## 2. Architecture and technology (unchanged from baseline, with corrections)

- Next.js 16.5.0 App Router (`output: "standalone"`), React 19.3, TypeScript 5 strict, Tailwind 4, Prisma 6 / PostgreSQL 17, Node 24, npm.
- 241 source files. **25** API `route.ts` files (the baseline said 33; see section 9). All pages are `force-dynamic`.
- No in-app login: identity is the `x-forwarded-email` header set by an upstream proxy (`src/lib/auth.ts:15`).
- The server renders Markdown, diffs and syntax highlighting; 25 client components handle interaction. Mermaid is a dynamic import.
- CI: lint, typecheck, unit tests, `next build`, migration replay with drift check, DB tests, `npm audit --audit-level=high`.

## 3. Guidance coverage

MWG 1.0.3 has 214 guide files in 17 categories. I attempted 71 guide IDs relevant to a server-rendered dashboard with forms, overlays, tables, diffs and Markdown.

**Retrieved: 69. Not retrieved: 2.**
- `restrict-outbound-connections`: gated as a volatile feature. I did not bypass the gate.
- `user-experience`: not a guide ID (it is a category); `natural-interactions` and the others were retrieved.

**Read in full or in the relevant sections and applied** (these are the ones findings cite): `security`, `trusted-types`, `sanitize-untrusted-html`, `accessibility`, `html`, `performance`, `color`, `dark-mode`, `dark-mode-toggle`, `dialog`, `custom-button-actions`, `ime-safe-enter-submit`, `typography`, `respect-os-text-scale`, and the `js` guide through the `legacy-scan` rules.

**Retrieved but only skimmed** (headings and targeted greps, because the app lacks the feature or the guide did not change a conclusion): `menu`, `tabs`, `forms`, `required-field-feedback`, `motion`, `css`, `css-layout`, `responsive-design`, `responsive-table`, `sortable-table`, `scroll-target-on-load`, `highlight-text-ranges`, `breadcrumbs`, `navbar`, `app-menus`, `accordion`, `spinner`, `progress`, `copy-button` and similar UI-component guides.

**Not assessed because the application has no such feature:** all of `built-in-ai`, `webmcp`, `wasm`, `pwa`, passkey and sign-in guides, carousels, drag-and-drop, scrollytelling, view transitions, web components, canvas/WebGL and similar. PRISM has no login of its own, so the authentication guides do not apply.

**Not assessed for lack of a runtime:** anything that needs a real browser (Core Web Vitals, forced-colors rendering, screen readers). See section 8.

`legacy-scan` (52 deterministic rules across 38 guides, about 20% of the corpus) found 2 hits, both for `js/copying-array-methods`. It is a curated subset, so the other findings come from guide-by-guide review against the code.

## 4. Validation of the 10 original findings

| ID | Baseline | Verdict | New severity | Why |
|---|---|---|---|---|
| SEC-01 | CSP has no `script-src` (Medium) | **Confirmed** | Medium (unchanged), effort Large to Medium | `next.config.ts:7`. Next 16 docs support nonces through `proxy.ts`, and every page is already `force-dynamic`, so it is feasible. The inline theme script (`layout.tsx:36`) will need the nonce. Widened to cover the rest of the guide's CSP set. |
| SEC-02 | Header-only identity (Medium) | **Requires deployment verification** | Medium (unchanged) | The code trusts the header by design, as documented. Whether the app is reachable around the proxy cannot be seen from the repo. Now paired with the new SEC-04. |
| A11Y-01 | Settings reachable only by 7 clicks on a `<span>` (Medium) | **Partially confirmed** | **Low** (down from Medium) | Confirmed at `PrismSidebar.tsx:35`, and a second instance at `PrismNotice.tsx:11`. But the README documents typing `/settings`, every signed-in person may open it, and the hiding is a stated easter egg. It is a discoverability issue, not a locked feature. |
| A11Y-02 | `text-slate-400` contrast (Medium) | **Partially confirmed** | Medium (scope narrowed) | Fails in **light mode only**: 2.56:1 on white, 2.45:1 on `slate-50`. In dark mode the inverted palette gives 5.19:1 and passes. Still 46 uses, some of them icons (lower bar). |
| A11Y-03 | `<div onClick>` line comments may be mouse-only (Low) | **Not reproducible** | Dismissed | `LineCommentLayer.tsx` delegates to real `<button data-add-comment>` elements. Those are focusable, have `aria-label`, and become visible on focus (`FilesView.tsx:47-49`). Keyboard activation fires `click`. My baseline guess was wrong. |
| SEC-03 | HSTS lacks `includeSubDomains` (Low) | **Partially confirmed; needs deployment verification** | Low | `next.config.ts:21` is `max-age=63072000` with no `includeSubDomains`/`preload`. The security guide recommends 31536000 with both, and warns about the permanence of preload. The proxy may set its own HSTS. Widened to include `base-uri`, COOP and CORP. |
| DEP-01 | 4 low katex-chain advisories (Low) | **Confirmed, with a correction** | Low | `npm audit` shows GHSA-238p-pmpm-9mq7 (prototype pollution can bypass KaTeX `trust`). Only the nested `katex@0.16.47` under `rehype-katex` and `micromark-extension-math` is in the vulnerable range (0.11.0 to 0.18.1). Top-level 0.19.1 is outside it. PRISM sets `trust: false` (`DocMarkdown.tsx:203`) and renders on the server, so exploitability is low. The "fix" npm offers is a downgrade (semver-major), so do not run it. |
| PERF-01 | Images lack dimensions (Low) | **Confirmed** | Low | `DocMarkdown.tsx:114` and `FileViewers.tsx:87` pass no dimensions; only Mermaid does (`MermaidDiagram.tsx:54`). Impact unmeasured. |
| TEST-01 | No browser or a11y tests (Medium) | **Partially confirmed** | Medium (unchanged) | No Playwright/axe/jsdom confirmed. But 71 test files exist, including cross-route authorization suites (`prism.authorization.test.ts`, `docs.access.test.ts`). The gap is browser-level, and the new interaction defects (A11Y-04, A11Y-07, A11Y-09) are exactly what such tests catch. |
| JS-01 | `[...x].sort()` in `health.ts:37` (Info) | **Not applicable** | Dismissed | The scanner's own `dropWhen` says to drop it when tsconfig targets older than ES2023, and `tsconfig.json:3` has `"target": "ES2017"`. It is server code on Node 24, so it is harmless either way. The second hit is in a test file. |

Summary of validation: 6 confirmed or partially confirmed as reported, 1 needing deployment verification (SEC-02), 1 severity downgrade (A11Y-01), 2 dismissed (A11Y-03, JS-01).

## 5. Findings

Status key: **Confirmed** (code evidence, behaviour follows from it), **Potential risk** (depends on something I could not verify), **Opportunity** (improvement against guidance, not a defect).
Guide references are MWG guide IDs, with the section where useful.

### Security

**SEC-01: CSP does not restrict scripts, and has none of the guide's other core directives.** Medium. Confirmed. Effort Medium. Confidence High.
- Evidence: `next.config.ts:3-7`. The policy is `frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'`. No `script-src`, no `require-trusted-types-for`, no `report-to`/`Reporting-Endpoints`. The comment says this was deliberate.
- Guide: `security` §3.2 (mandatory `script-src 'nonce-…' 'strict-dynamic' 'report-sample'`, `base-uri 'none'`, `report-to`), §3.3 and `trusted-types` (Trusted Types), §2.2 (deploy report-only first). The guide calls this "the highest-leverage security work".
- Why it matters here: PRISM renders GitHub pull request text and Markdown written by other people. Sanitization is strong (`rehype-sanitize` plus tests, `sanitize-untrusted-html` principle met server-side), but the guide treats CSP as the second layer for exactly this case.
- Recommendation: start with `Content-Security-Policy-Report-Only` and a `Reporting-Endpoints` header, then enforce a nonce policy from `proxy.ts` (Next 16 docs: `app/guides/content-security-policy.md`; pages must be dynamic, which they already are). The inline theme script (`src/app/layout.tsx:36`) needs the nonce. Trusted Types comes last. The four `dangerouslySetInnerHTML` sinks (`layout.tsx:36`, `Markdown.tsx:49`, `DocMarkdown.tsx:132`, `FilesView.tsx:35`) all inject escaped highlight.js output or a constant, are server-rendered, and are unlikely to trip enforcement, but test them in report-only first.

**SEC-04 (new): Mutating API routes do not check where the request came from.** Medium. Potential risk, needs deployment verification. Effort Small. Confidence Medium.
- Evidence: `requestOriginAllowed` exists (`src/lib/prism/origin.ts:9`) but is used by one route, `docs/connection/route.ts:21`. These handlers do not call it: `config` PUT (`:20`), `health` POST (`:15`), `repositories/[id]` PATCH (`:7`), `notes` POST (`:7`), `notes/[noteId]` PATCH/DELETE (`:9`, `:21`), `executor` PUT (`:7`), `sync` POST (`:9`), `notifications/read` POST (`:6`). That is 9 of 10 browser-facing mutating handlers (the webhook is signature-checked and not browser-facing). `readJson` (`src/lib/prism/gate.ts:45`) calls `req.json()` regardless of `Content-Type`, so a cross-site `text/plain` form post is parsed.
- Guide: `security` §3.7 Fetch Metadata (reject cross-site non-navigational requests before authentication; add `Vary: Sec-Fetch-*`) and §1.3 for cookie attributes.
- Impact: identity is a header added by the proxy. If the proxy authenticates with a session cookie that is sent on cross-site or same-site-subdomain requests, a hostile page could trigger actions as the signed-in person, including `config` PUT, which saves GitHub App settings. If the proxy cookie is `SameSite=Lax` or `Strict` and there are no untrusted sibling subdomains, the risk is low. I cannot see that.
- Recommendation: apply one origin/Fetch Metadata check in a shared helper used by every mutating handler, require `application/json`, and add a test (there is no `origin.test.ts` today). Verify the proxy's cookie attributes.

**SEC-02: Identity is trusted from a header with no in-app confirmation.** Medium. Potential risk, needs deployment verification. Effort Medium. Confidence Medium.
- Evidence: `src/lib/auth.ts:15-16`, README "Identity". Dev fallback is correctly disabled in production (`auth.ts:24`).
- Guide: `security` §3.7 and §1.3 (Fetch Metadata, strict session cookies) apply to the proxy boundary. MWG has no guide on proxy-asserted identity, so this is general hardening.
- Impact: any path to the app that bypasses the proxy allows impersonation, including administrators.
- Recommendation: confirm network isolation. If cheap, add defense in depth: a shared secret header from the proxy or a signed identity (`jose` is already a dependency).

**SEC-03: Header hardening is partial against the guide's companion set.** Low. Opportunity. Effort Small. Confidence Medium. Needs deployment verification.
- Evidence: `next.config.ts:21` (HSTS `max-age=63072000`, no `includeSubDomains`/`preload`); no `Cross-Origin-Opener-Policy` or `Cross-Origin-Resource-Policy`; `base-uri 'self'`.
- Guide: `security` "Companion policies" (HSTS, COOP `same-origin-allow-popups`, CORP `same-origin`) and §3.2 (`base-uri 'none'`).
- Recommendation: decide HSTS scope with the domain owner (the guide warns preload is hard to reverse). COOP `same-origin-allow-popups` and CORP `same-origin` are low risk for this app.

### Accessibility

**A11Y-09 (new): Focus indicators disappear in forced-colors mode.** Medium. Confirmed by code and Tailwind semantics. Effort Small. Confidence Medium.
- Evidence: 64 uses of `outline-none` (for example `PrismSettings.tsx:30`, `SettingsUi.tsx:12`, `GithubProfileMenu.tsx:63`) replaced by `focus-visible:ring-2`, which is a `box-shadow`. `src/` has no `forced-colors` rule. (Verified in the installed Tailwind 4.3.5: `outline-none` only sets `outline-style: none`; `outline-hidden` adds a transparent 2px outline under `@media (forced-colors: active)`.)
- Guide: `accessibility` §5 Focus indicators ("don't disable native focus indicators without a replacement… prefer `outline`; if `box-shadow` is used, provide an `outline` fallback for `forced-colors`"; WCAG 2.4.7) and `color` "Forced Colors Mode".
- Impact: keyboard users on Windows High Contrast see no focus on most controls.
- Recommendation: one global `:focus-visible` outline rule, or switch to `outline-hidden` plus an outline-based ring. Verify in a real forced-colors browser.

**A11Y-04 (new): The image overlay is a hand-built dialog.** Medium. Confirmed. Effort Small to Medium. Confidence High.
- Evidence: `ZoomImage.tsx:44` (`role="dialog" aria-modal="true"` on a `div` portalled to `body`), manual `Escape` and body-scroll handling (`:23-33`), `autoFocus` on Close (`:52`). Nothing makes the page `inert`, nothing contains focus, and nothing returns focus to the trigger after close. The repo's `globals.css:144` already has `dialog:modal` rules but no `<dialog>` exists in `src/`.
- Guide: `dialog` ("DON'T add `role="dialog"`, `aria-modal`, a focus trap, `inert` toggling or an `Esc` handler"; the browser returns focus to the invoker), `accessibility` §12, `html` §4.
- Impact: Tab can leave the overlay into the page behind it. After closing, focus falls to `body`. WCAG 2.4.3.
- Recommendation: replace with `<dialog>` and `showModal()`. This also removes the manual scroll lock (`prevent-page-scroll-under-modal-dialog` is handled natively).

**A11Y-06 (new): Every page has the same title, "PRISM".** Medium. Confirmed. Effort Small. Confidence High.
- Evidence: `src/app/layout.tsx:15` is the only `metadata`; `generateMetadata` and per-page `metadata` do not exist.
- Guide: `accessibility` §4 Titles ("unique page titles", "update SPA titles on navigation"; WCAG 2.4.2 Level A) and `html` §1.
- Recommendation: a `title.template` in the root layout plus a page-level title (list view name, PR number and title, document name).

**A11Y-05 (new): No skip link before the sidebar.** Medium. Confirmed. Effort Small. Confidence High.
- Evidence: the `<nav aria-label="PRISM">` sidebar (`PrismSidebar.tsx:33`) precedes `<main>` (`PrismFrame.tsx:17`); no skip link exists in `src/`.
- Guide: `accessibility` §1 Skip links (WCAG 2.4.1 Level A; target the first heading with `tabindex="-1"`).
- Recommendation: add one skip link to the shell. Landmarks, `lang` and one `<h1>` per page are already right.

**A11Y-02: Low-contrast informational text in light mode.** Medium. Partially confirmed (see section 4). Effort Small. Confidence Medium.
- Evidence: `NotificationBell.tsx:126` (timestamp), `DocsWorkspace.tsx:147`, `FilesView.tsx:42` (diff line numbers). `slate-400` on white is 2.56:1. Also `text-slate-500` on the page background `#f1f5f9` is 4.34:1, just under 4.5:1; I did not enumerate which uses sit directly on that background.
- Guide: `color` "Contrast" (4.5:1 normal text, 3:1 large text and icons; WCAG 1.4.3, 1.4.11).
- Recommendation: use `slate-500` or darker for text; leave icons at 3:1. Re-check both themes (dark mode passes today).

**A11Y-01: The Settings page has no keyboard- or screen-reader-reachable entry.** Low. Partially confirmed. Effort Small. Confidence High.
- Evidence: `PrismSidebar.tsx:27,35` (`<span onClick>`), `PrismNotice.tsx:11` (`<h1 onClick>`).
- Guide: `html` §1 ("DON'T use generic `div`/`span` when semantic elements exist"), `accessibility` §2 and §5 (custom interactive elements need role, tabindex and key handlers).
- Recommendation: if the easter egg stays, expose a real link for assistive tech and keyboard, or document the URL where people look. Not urgent.

**A11Y-07 (new): `role="tree"` without the tree keyboard model.** Low. Confirmed. Effort Small. Confidence Medium.
- Evidence: `FileTree.tsx:14,17,29`: `role="tree"/"treeitem"` on `<ul>`, `<li>` and `<a>`, around native `<details>/<summary>` folders. There is no arrow-key navigation.
- Guide: `accessibility` §2 ("match ARIA implementations to actual behavior… prefer native HTML", `role="tab"` must behave like a tab; the same applies to `tree`).
- Impact: screen readers announce a tree and users expect Arrow/Home/End.
- Recommendation: drop the tree roles and keep the native nested list with `<details>`, which already works without script.

**A11Y-08 (new): `aria-haspopup="true"` on buttons that open a `region`.** Low. Confirmed. Effort Small. Confidence High.
- Evidence: `NotificationBell.tsx:95,105` and `GithubProfileMenu.tsx:61,68`. `true` means "menu", but the panels are `role="region"`.
- Guide: `custom-button-actions` (the value of `aria-haspopup` must be the role of the element the control opens); `accessibility` §2 (toggle state via `aria-expanded`).
- Recommendation: remove `aria-haspopup`, keep `aria-expanded`, and consider the Popover API (`html` §4) so light-dismiss and Escape come natively.

**A11Y-10 (new): Markdown images without alt text get the button name "Enlarge: ".** Low. Confirmed. Effort Small. Confidence High.
- Evidence: `DocMarkdown.tsx:114` passes `alt={alt ?? ""}`; `ZoomImage.tsx:39` builds `aria-label={`Enlarge: ${alt}`}`.
- Guide: `accessibility` §3 Accessible names; `html` §1 ("all interactive elements have accessible names").
- Recommendation: fall back to the file name. The `<img>` itself may keep an empty alt.

### Forms, typography and visual design

**FORM-01 (new): Enter confirms a mention without an IME check.** Low. Confirmed in code, narrow trigger. Effort Small. Confidence Medium.
- Evidence: `NoteForm.tsx:59`: when the mention picker is open, `Enter` selects an item with no `isComposing` check.
- Guide: `ime-safe-enter-submit` (check `event.isComposing` before acting on Enter; applies to any custom keydown that acts on Enter).
- Impact: for Japanese, Chinese or Korean input, the key that confirms a candidate would also pick a mention. Only while the picker is open.

**TYPO-01 (new): 28 fixed pixel font sizes.** Low. Confirmed. Effort Small. Confidence High.
- Evidence: `text-[9px]`, `text-[10px]` and `text-[11px]` in `src/` (28 uses). Tailwind's named sizes use `rem` and are fine.
- Guide: `typography` ("DON'T use `px` for font-size; prefer `rem`"; allow 200% text resize).
- Recommendation: convert to `rem`-based sizes. A decorative 5px logo mark is `aria-hidden` and excluded.

**DARK-01 (new): Theme is a manual class with no `color-scheme` declaration at the root.** Low. Opportunity. Effort Small. Confidence Medium.
- Evidence: `<html>` has no `<meta name="color-scheme">`; `color-scheme: dark` appears only under `.dark` (`globals.css:158`). `ThemeToggle.tsx` has two states and pins the choice in `localStorage`; there is no way back to "follow the system". The inline script reads the system preference only when nothing is stored (`layout.tsx:22`).
- Guide: `dark-mode` (mandatory `<meta name="color-scheme">` and `:root { color-scheme }`), `dark-mode-toggle` (three states: system, light, dark; most sites need no persistent toggle).
- Impact: minor: native controls and the canvas can flash before the class is applied; a person who toggled once never follows the OS again. The current approach works.

### Performance

**PERF-01: Document images carry no intrinsic size.** Low. Confirmed; impact unmeasured. Effort Small. Confidence Low.
- Evidence: `ZoomImage.tsx:41` (`loading="lazy"`, no width/height unless the caller passes a style); only `MermaidDiagram.tsx:54` does. `DocMarkdown.tsx:114` and `FileViewers.tsx:87` do not.
- Guide: `performance` "Modern Image & Media Optimization" (explicit `width`/`height`; don't lazy-load above-the-fold images).
- Recommendation: measure CLS on a document with images first. If it matters, record dimensions when the image route loads the bytes.

### Dependencies

**DEP-01: Four low-severity advisories through KaTeX.** Low. Confirmed. Effort Small. Confidence High. No MWG guide applies. See section 4 for the correction: only nested `katex@0.16.47` is affected, `trust` is off, rendering is server-side. Track upstream instead of running the offered `npm audit fix --force`.

**DEP-02 (new): Two KaTeX versions, with CSS from one and markup from the other.** Low. Potential risk. Effort Small. Confidence Medium. No MWG guide applies.
- Evidence: `package.json:24` pins top-level `katex@^0.19.1`; `DocMarkdown.tsx:16` imports its CSS. `rehype-katex@7.0.1` renders with its own nested `katex@0.16.47`, and `mermaid` carries `0.18.10` (`npm ls katex`).
- Impact: KaTeX documents that its CSS and JS versions should match; mismatches can cause subtle spacing or glyph differences in math.
- Recommendation: align versions with a `package.json` `overrides` entry (this changes dependencies, so it needs approval) and look at a document with math.

### Testing

**TEST-01: No browser-level or accessibility testing.** Medium. Partially confirmed. Effort Medium. Confidence High. MWG's `accessibility` §13 recommends axe-core or Lighthouse plus keyboard-only passes; it has no framework-specific test guide.
- Evidence: `vitest.config.ts:7` runs in the `node` environment; `package.json` has no Playwright, axe or DOM test library. Positives: 71 test files, authorization suites across routes, 8 DB tests.
- Recommendation: a small Playwright smoke suite with axe on four pages, plus keyboard tests for the overlay, the notification panel and settings tabs. Add a unit test for `requestOriginAllowed`, which has none.

## 6. Dismissed and not recommended

- **A11Y-03** (line comments mouse-only): not reproducible, see section 4.
- **JS-01** (`toSorted`): dropped by rubric; server code on Node 24.
- **`Cache-Control: private, no-store` on repository images** (`docs/image/route.ts:26`): deliberate, documented privacy choice for private repositories. No change recommended.
- **60-second notification polling** (`NotificationBell.tsx:10,46`): already paused when the tab is hidden. Fine.
- **Markdown sanitized on the server** instead of with the client Sanitizer API: matches the `sanitize-untrusted-html` guide's advice for content rendered on the server.
- **`meta name="text-scale"`** (`respect-os-text-scale`): aimed at mobile OS text scaling; PRISM is a desktop dashboard. Not applicable.

## 7. Already following the guidance

- **`security`**: frame-ancestors, object-src, nosniff, referrer policy, permissions policy are set; repository images and files are served with `sandbox` CSP and `nosniff`, so a hostile SVG cannot run script (`docs/image/route.ts`, `docs/file/route.ts`); external links use `rel="noopener noreferrer"`.
- **`sanitize-untrusted-html` principle**: Markdown is sanitized with an allow-list before KaTeX runs, with `trust: false`, and remote images are not loaded. Tests cover this.
- **`accessibility`**: `lang="en"`, `<main>`, labelled `<nav>`, one `<h1>` per page, labelled inputs, `role="status"` live regions, `prefers-reduced-motion` handling (`globals.css:109`), a roving-tabindex tab list with arrow keys (`SettingsUi.tsx:106-132`), table captions in Settings.
- **`performance`**: Mermaid is dynamically imported (`MermaidDiagram.tsx:14`), `highlight.js/lib/common` instead of the full set, highlighting happens on the server, large diffs are bounded (`FilesView.tsx` limits of 1,500 and 6,000 lines), fonts load through `next/font`, outbound fetches use `AbortSignal.timeout` (`js` guide's cancellation pattern).
- **`color`**: dark mode passes contrast for the palette I measured (5.19:1 and above).
- **Reliability**: `error.tsx` and `loading.tsx` boundaries; CI replays migrations on real PostgreSQL.

## 8. Not assessed, and limits

- **Runtime measurement:** bundle size, Core Web Vitals, forced-colors rendering and screen readers were not tested. A11Y-09 and PERF-01 in particular need a browser.
- **Deployment:** the proxy's cookie attributes, network exposure and any proxy-set headers (SEC-02, SEC-03, SEC-04).
- **Server logic in depth:** `access.ts`, `gate.ts` and 25 routes were sampled (every mutating route was inspected for the origin check), not reviewed line by line. Prisma schema and query performance were not reviewed.
- **Guides:** see section 3. 2 requested guides were not retrievable; the 145 guides I did not request (214 total, 69 retrieved) cover features the app does not have, and I did not open them.
- **No numeric score** is given. The counts above are a tally of reviewed findings, not a measure of compliance.
- Guide content can change with auto-update; this assessment is against version 1.0.3.

## 9. Corrections to the baseline

- "33 API routes": wrong. There are **25** `route.ts` files.
- "`ZoomImage` has an `aria-modal` dialog with Escape handling" listed under good practice: reversed. It is now finding A11Y-04.
- "Labelled search inputs": true, and kept.
- A11Y-03 was a guess I had marked as unverified; it is now dismissed.
- Baseline A11Y-02 did not consider dark mode; the dark palette passes.
- Baseline DEP-01 did not say that only the nested KaTeX copy is in the advisory's range.
