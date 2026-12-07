# Runtime verification harness

Throwaway scripts used for `06-runtime-verification.md`. They are **not part of the application or its CI**; they exist so the numbers can be reproduced.

- No new dependencies: headless Google Chrome (already installed) driven over the DevTools protocol by `cdp.mjs` (Node's built-in `WebSocket`), `axe-core` from `node_modules` (a transitive dependency of the ESLint config), and `esbuild` from `node_modules`.
- The real components are bundled with esbuild and loaded into small static pages next to the CSS from `next build` (`.next/static/chunks/*.css`). The full application was **not** run in a browser, because its pages need a database and a proxy-supplied identity.
- Paths are absolute to the author's machine (`/Users/emile/Allofresh/PRISM`, a scratch folder); adjust them before re-running.

| Script | What it checks |
|---|---|
| `run.mjs <tag>` | `ZoomImage` overlay (focus, Escape, focus return, button names), focus ring under forced-colors emulation, axe colour contrast in light and dark using the real class strings from the source |
| `frame-run.mjs` | `PrismFrame` skip link (first Tab stop, visible on focus, lands on `<main>`), axe at 1280 and 375 px |
| `katex-run.mjs` | KaTeX markup from the installed renderer (0.16.47) styled by the 0.19.1 CSS the app imports versus its own CSS |
| `katex-after.mjs` | Phase 3: fraction, sub/superscript, sum, matrix, inline, long and display formulas rendered by the single katex 0.19.1 with its own stylesheet: sizes, overflow, class names |
| `csp-run.mjs <url> <label>` | Phase 3: real pages from a built server under the report-only (or enforced) script policy: violations, theme script, hydration, a negative control. `WAIT_MS` keeps the browser open for report delivery |
| `cls2.mjs` | Phase 4: layout shift with and without a default 16:9 box, for a wide and a small image (the measurement behind keeping PERF-01 deferred) |
| `cls.mjs` | Cumulative layout shift of a lazy image without dimensions versus with them, from a local server that delays the image |

Build the bundles first, for example:
`NODE_PATH=$PWD/node_modules node_modules/.bin/esbuild <entry>.tsx --bundle --format=iife --jsx=automatic --tsconfig=tsconfig.json --alias:next/navigation=<nav-stub.ts> --outfile=<out>.js`

Phase 3 added a proper browser suite to the repository itself (`e2e/`, `npm run test:e2e`, see `e2e/README.md`); these scripts remain as the Phase 2 evidence and for the two measurements the suite does not repeat (KaTeX dimensions, CSP report delivery).
