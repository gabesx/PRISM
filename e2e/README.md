# Browser tests

Playwright tests (`@playwright/test`) plus `axe-core`, run in real Google Chrome against the **built** app and a **real PostgreSQL**. The pages read the database on every request, so there is no database-free mode: the tests need a migrated, seeded, throwaway database.

## What is covered

| File | What it checks |
|---|---|
| `pages.spec.ts` | page titles (list, settings, every pull request tab); axe-core WCAG 2.0 to 2.2 A/AA on the list, the pull request tabs and settings in light and dark; skip link and Tab order; a focus indicator on every Tab stop; the sidebar resizer; the notifications panel with the keyboard (focus in, tabbing out, Escape); the phone layout; missing pages; accessible names |
| `zoomImage.spec.ts` | the image overlay (native modal `<dialog>`): focus on open, focus containment, Escape, focus return, inert page behind, zoom keys, button names. The real component is bundled onto a bare page, because images only occur in GitHub documents, which come from the GitHub API |
| `features.spec.ts` | the notifications page, the quick switcher (Ctrl/Cmd+K, arrows, Enter, Escape, not while writing), pinned and saved views, sidebar counts, that one person never sees another's notifications or views, the seen mark, CSV export, resolving a thread, Insights, and Settings (tab in the address, unsaved changes, checklist, sync runs, retry); axe-core on each new page in light and dark |
| `docsParts.spec.ts` | GitHub Docs' history, file filter, pin and search. The real components on a bare page with the application's stylesheet, because documents come from the GitHub API |
| `theme.spec.ts` | the System / Light / Dark control: OS preference before first paint, saved choice, cycling, persistence, live OS following, `color-scheme` |
| `ime.spec.ts` | Enter during an IME composition (driven through Chrome's `Input.imeSetComposition`) does not pick an @mention; Enter afterwards does. Not an OS input method |
| `popovers.spec.ts` | the notification and GitHub-account popovers: portalled to `<body>`, fully inside the window and topmost in four layouts (desktop, collapsed sidebar, phone, short window) |
| `imageSpace.spec.ts` | a picture with a known size reserves its space before it loads (layout shift under 0.001); with no known size nothing is reserved |
| `csp.spec.ts` | the nonce script policy (`src/proxy.ts`): fresh nonce per request, static policy still enforced, hydration and the theme script with zero violations, a control that proves violations are detected |
| `seed.ts` | deterministic data: one onboarded repository, an open and two merged pull requests (one merged a week before the seed runs, for Insights), a second person with a notification and a saved view of their own, thirty notifications of every kind, a pinned view, synchronisation runs and a refresh that was given up on, `prism.enabled` and `prism.sync_enabled`. Refuses any database host that is not local |

Not covered: whole GitHub Docs pages (they need the GitHub API), real screen readers, real IME input, real Windows High Contrast.

## Run locally

```sh
docker run -d --name prism-e2e-db -e POSTGRES_PASSWORD=e2e -p 127.0.0.1:5544:5432 postgres:17   # throwaway; never a real database
export DATABASE_URL=postgresql://postgres:e2e@127.0.0.1:5544/postgres DIRECT_URL=$DATABASE_URL
npx prisma migrate deploy
npm run test:e2e:seed
npm run build
npm run test:e2e          # starts `next start` on port 3173 (E2E_PORT) with the seeded database
docker rm -f prism-e2e-db # when done
```

The tests stand in for the catalogue by sending `x-forwarded-email` and `x-forwarded-user`. The config never reuses a server it did not start (set `E2E_REUSE=1` to opt in), so it cannot end up testing someone's dev instance. The seed can be re-run at any time.

## CI

Job `e2e` in `.github/workflows/ci.yml`: a `postgres:17` service, `prisma migrate deploy`, seed, `next build`, `playwright test`. Google Chrome is preinstalled on `ubuntu-latest`, and the config uses it (`channel: "chrome"`), so there is no browser download. Cost: roughly one extra `npm ci` and build plus about 15 s of tests; the job has a 15-minute cap. On failure the Playwright report and traces are uploaded for 7 days. It runs on the same trigger as the other jobs (pull requests to `master`).
