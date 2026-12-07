> **HISTORICAL BASELINE (2026-12-07), superseded.** Written before the plugin was installed, without guide IDs. Kept unchanged for comparison; the current documents are one level up. Known errors in this baseline are listed in `../02-project-assessment.md` (section "Corrections to the baseline").

# PRISM: Project Assessment Report (baseline)

Date: 2026-12-07. Read-only assessment. No application code was changed.

**Method and limits.** Modern Web Guidance is not installed yet. Its `legacy-scan` covers about 20% of the guide corpus (38 guides) and produced one finding. The remaining findings come from my own review of the code, **not** from a guide retrieved from the corpus. The "Guidance principle" column names the general web-platform principle, not a specific MWG guide ID. Once the plugin is installed, re-run the review so each finding can cite a guide ID.

## Executive summary

PRISM is in good shape. Lint, typecheck, 735 unit tests and the production build all pass. The code shows deliberate security work: sanitized Markdown, a strict Mermaid mode, rate limits, encrypted secrets, and a CI audit gate. I found no Critical or High issues. The main gaps are keyboard access to Settings, text contrast, an incomplete CSP, and no browser-level or accessibility testing.

## Architecture and stack

- Next.js 16.5.0 (App Router, `output: "standalone"`), React 19.3, TypeScript 5 (strict), Tailwind 4, Prisma 6 on PostgreSQL 17, Node 24, npm.
- Routing: `(prism)` pages for PR lists, PR detail and docs; `(authenticated)/settings`; `src/app/api/prism/*` (33 route files). All pages are `force-dynamic`.
- Data: server-side Prisma and GitHub App sync (`src/lib/prism/sync`, webhooks, background scheduler started in `src/instrumentation.ts`). The client uses plain `fetch` to its own API in 25 client components. There is no client data library.
- Auth: none in-app. Identity comes from the `x-forwarded-email` header set by an upstream catalogue proxy (`src/lib/auth.ts:15`).
- Styling: Tailwind utilities with a class-based theme script. No design-system library; `lucide-react` icons.
- Tests: Vitest (63 files, node environment) plus a Postgres-backed `test:db` suite. CI: lint, tsc, unit, build, migration replay and drift check, DB tests, `npm audit`.
- Size: 241 source files.

## Findings

Scale: Severity Critical to Informational. Status: Confirmed, Potential risk, or Opportunity.

| ID | Category | Sev | Status | Finding | Evidence | Impact | Recommendation | Effort | Conf. |
|---|---|---|---|---|---|---|---|---|---|
| SEC-01 | Security | Medium | Opportunity | CSP has no `script-src`, so it does not limit script execution. The omission is documented as deliberate. | `next.config.ts:3-7` | Any XSS that slips past the sanitizer is not contained by the CSP. Mitigated by `rehype-sanitize`, tests in `markdownSafety.test.ts`, and `dangerouslySetInnerHTML` used only for highlight.js output and the theme script. | Add a nonce-based `script-src`. Pages are already dynamic, so per-request nonces are feasible. Read the Next 16 CSP doc first. | Large | High |
| SEC-02 | Security | Medium | Potential risk | Identity is trusted entirely from a request header. The README says the app must only be reachable through the proxy. Nothing in the app checks this. | `src/lib/auth.ts:15-16`, `README.md` (Identity) | If the network boundary is misconfigured, anyone can impersonate any user, including with Settings access. I could not verify the deployment. | Defense in depth: a shared secret header from the proxy, or signed identity (`jose` is already a dependency). Confirm network isolation in the deploy config. | Medium | Medium |
| A11Y-01 | Accessibility | Medium | Confirmed | The only route to Settings is seven quick clicks on a plain `<span onClick>` (the logo). It has no role, tabindex or key handler. | `src/components/prism/PrismSidebar.tsx:27,35` | Keyboard and screen-reader users cannot reach Settings. This is a WCAG 2.1.1 keyboard failure. | Add a keyboard path: a real link or button, or a documented key chord. If the hiding is intentional, still expose it to assistive tech. | Small | High |
| A11Y-02 | Accessibility | Medium | Confirmed for text | Informational text uses `text-slate-400` on light backgrounds. That is about 2.6:1, below the 4.5:1 AA minimum. There are 46 `text-slate-300/400` uses in total. Some are icons or placeholders, which have a lower bar. | `NotificationBell.tsx:126` (timestamp), `docs/DocsWorkspace.tsx:147` | Low-vision readability. | Use `slate-500` or `slate-600` for text, and check both themes. Run a contrast checker on the full list. | Small | Medium |
| A11Y-03 | Accessibility | Low | Potential risk | A wrapper `<div onClick>` handles clicks on diff lines. I did not confirm whether a keyboard-reachable control also exists. | `pulls/detail/LineCommentLayer.tsx:50` | Line comments may be mouse-only. | Check keyboard behavior of FilesView line numbers. If they are not focusable, add buttons. | Small | Low |
| SEC-03 | Security | Low | Opportunity | HSTS is `max-age=63072000` with no `includeSubDomains` or `preload`. | `next.config.ts:22` | Subdomains are not covered. The proxy may already set it. | Decide with whoever owns the domain. | Small | Medium |
| DEP-01 | Dependencies | Low | Confirmed | `npm audit --omit=dev` reports 4 low-severity advisories, all in the katex chain (`katex`, `rehype-katex`, `remark-math`, `micromark-extension-math`). CI fails only at high, so this passes. | `package.json` (katex ^0.19.1) | Low, but `npm audit fix --force` is breaking, so do not run it blindly. | Track upstream, or review the advisory text and pin deliberately. | Small | High |
| PERF-01 | Performance | Low | Potential risk | Doc images are plain `<img>` with lazy loading but no intrinsic `width`/`height` in `ZoomImage`. Mermaid output passes explicit sizes. | `docs/ZoomImage.tsx:41` | Possible layout shift while images load. | Pass dimensions where known. Measure CLS before acting. | Small | Low |
| TEST-01 | Testing | Medium | Confirmed | No browser or end-to-end tests and no automated accessibility checks. All 63 test files run in Vitest's node environment. | `vitest.config.ts:7`, `package.json` devDependencies | Keyboard, focus, dialog and diff-comment regressions (A11Y findings above) cannot be caught. | Add a small Playwright smoke suite with axe on the main pages. | Medium | High |
| JS-01 | Web standards | Info | Confirmed | Copy-then-sort pattern. MWG `legacy-scan` flags it. | `src/lib/prism/health.ts:37` | Style only, and it is server code. | Replace with `toSorted()` only if you touch the file. | Small | High |

### Totals

10 findings. By severity: Critical 0, High 0, Medium 5, Low 4, Informational 1. By category: Security 3, Accessibility 3, Testing 1, Dependencies 1, Performance 1, Web standards 1.

## Already following good practice

- Markdown goes through `rehype-sanitize`, with a dedicated `markdownSafety` module and tests that cover script tags, `javascript:` links and remote images. Mermaid runs in strict mode and is shown as an image data URL. External links use `rel="noopener noreferrer"`.
- Security headers: frame-ancestors, base-uri, form-action, object-src, nosniff, referrer policy, permissions policy.
- Settings secrets are encrypted at rest and write-only. `.env` is git-ignored and not tracked. API routes use `prismGate` plus per-user rate limits.
- Accessibility basics are in place: `lang="en"`, 192 `aria-*`/`role` uses, `focus-visible` rings, an `aria-modal` dialog with Escape handling in `ZoomImage`, a `prefers-reduced-motion` stylesheet, and labelled search inputs.
- Heavy dependencies: `mermaid` is dynamically imported, and `highlight.js/lib/common` avoids the full language set.
- Reliability: `error.tsx` and `loading.tsx` boundaries; CI replays migrations on a real PostgreSQL service.

## Not assessed

- Bundle size and Core Web Vitals: `next build` output did not include per-route sizes, and I did not run Lighthouse. Needs a browser.
- Colour contrast in dark mode, and real screen-reader behavior.
- Server-side authorization logic in depth (`access.ts`, `gate.ts`) and the full 33 API routes. I read the gate pattern on one route only.
- Deployment and proxy configuration, so SEC-02 stays unverified.
- Most of the guide corpus: `legacy-scan` covers about 20%, and the plugin is not yet installed.
- Prisma schema design and query performance.
