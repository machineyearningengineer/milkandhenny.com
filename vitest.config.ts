import { configDefaults, defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
    },
  },
  test: {
    globals: true,
    environment: "node",
    globalSetup: ["./vitest.globalSetup.ts"],
    // Every worker has its own copy of the database (see __tests__/helpers/postgres.ts).
    fileParallelism: true,
    hookTimeout: 60_000,
    // `--changed` follows imports. Changing one of these runs everything.
    forceRerunTriggers: [
      ...configDefaults.forceRerunTriggers,
      "**/pnpm-lock.yaml",
      "**/vitest.globalSetup.ts",
      "**/__tests__/helpers/**",
      "**/lib/platform/migrations.server.ts",
    ],
    include: ["__tests__/unit/**/*.test.ts", "__tests__/integration/**/*.test.ts"],
    coverage: {
      include: ["lib/**/*.ts", "features/**/*.ts"],
      exclude: [
        "lib/platform/redis.server.ts",
        "lib/platform/r2.server.ts",
        "lib/platform/logger.server.ts",
      ],
      thresholds: {
        statements: 44,
        branches: 41,
        functions: 44,
        lines: 45,
      },
    },
  },
});
