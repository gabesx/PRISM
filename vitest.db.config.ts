import { defineConfig } from "vitest/config";
import tsconfigPaths from "vite-tsconfig-paths";

// Tests that need a real PostgreSQL (DATABASE_URL, a migrated local or CI-service database): `npm run test:db`.
export default defineConfig({
  plugins: [tsconfigPaths()],
  // The concurrency tests start many simultaneous transactions; a shared CI runner needs more than vitest's 5 s default for those.
  test: { environment: "node", include: ["src/**/*.db.test.ts"], fileParallelism: false, testTimeout: 30_000 },
});
