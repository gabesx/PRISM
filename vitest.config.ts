import { defineConfig } from "vitest/config";
import tsconfigPaths from "vite-tsconfig-paths";

export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx", "scripts/**/*.test.ts"],
    // needs a real database: `npm run test:db`
    exclude: ["**/node_modules/**", "src/**/*.db.test.ts"],
    // Prisma's client loads .env on import, which would hand tests the real
    // Upstash credentials. Set (even empty) vars are never overridden, so
    // blanking them keeps cache/rate-limit tests on the in-memory fallback.
    env: {
      UPSTASH_REDIS_REST_URL: "",
      UPSTASH_REDIS_REST_TOKEN: "",
      KV_REST_API_URL: "",
      KV_REST_API_TOKEN: "",
      // Same for the database: an unmocked Prisma call must fail locally the
      // way it does in CI, not quietly query the real DB through .env.
      DATABASE_URL: "",
      DIRECT_URL: "",
    },
  },
});
