import { defineConfig } from "@playwright/test";

// Browser tests (TEST-01). They need a REAL, migrated, seeded PostgreSQL: the pages read it on every request. See e2e/README.md.
//   throwaway database: docker run -d --name prism-e2e-db -e POSTGRES_PASSWORD=e2e -p 127.0.0.1:5544:5432 postgres:17
//   DATABASE_URL=postgresql://postgres:e2e@127.0.0.1:5544/postgres npx prisma migrate deploy && npm run test:e2e:seed
//   npm run build && npm run test:e2e
// The browser is the system Google Chrome (channel "chrome"), so no browser download is needed: GitHub's ubuntu-latest runners ship it.
const PORT = Number(process.env.E2E_PORT ?? 3173);
const BASE = `http://127.0.0.1:${PORT}`;
const DB = process.env.DATABASE_URL ?? "postgresql://postgres:e2e@127.0.0.1:5544/postgres";

export default defineConfig({
  testDir: "e2e",
  testMatch: /.*\.spec\.ts/,
  fullyParallel: false,
  workers: 1, // one server, one seeded database
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: BASE,
    channel: "chrome",
    // The catalogue authenticates people and forwards who they are; the tests stand in for it.
    extraHTTPHeaders: { "x-forwarded-email": "e2e@example.test", "x-forwarded-user": "E2E Tester" },
    trace: "retain-on-failure",
  },
  webServer: {
    command: `npx next start -p ${PORT}`,
    url: `${BASE}/prism`,
    // Never adopt a server this run did not start: it could be someone's dev instance on another database. E2E_REUSE=1 opts in.
    reuseExistingServer: process.env.E2E_REUSE === "1",
    timeout: 60_000,
    env: { DATABASE_URL: DB, DIRECT_URL: DB, SESSION_SECRET: "e2e-not-a-secret", SETTINGS_ENCRYPTION_KEY: "e2e-not-a-secret-passphrase", PRISM_DISABLE_SCHEDULER: "1", NEXT_TELEMETRY_DISABLED: "1" },
  },
});
