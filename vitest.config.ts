import { defineConfig } from "vitest/config";
import tsconfigPaths from "vite-tsconfig-paths";

export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx", "scripts/**/*.test.ts"],
    // needs a real database: `npm run test:db`
    exclude: ["**/node_modules/**", "src/**/*.db.test.ts"],
    // Prisma's client loads .env on import. Set (even empty) vars are never overridden, so blanking them keeps tests off the real services.
    env: {
      // Same for the database: an unmocked Prisma call must fail locally the
      // way it does in CI, not quietly query the real DB through .env.
      DATABASE_URL: "",
      DIRECT_URL: "",
    },
  },
});
