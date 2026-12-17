import { defineConfig } from "vitest/config";

export default defineConfig({
  // Server actions import through the "@/" alias from tsconfig.json.
  resolve: { tsconfigPaths: true },
  test: {
    globalSetup: ["./vitest.global-setup.ts"],
    // Closes the in-memory databases tests make (src/db/test-pg.ts).
    setupFiles: ["./vitest.setup.ts"],
    // The default (one per core) starves files on this 20-core, 9GB machine: slow tests took 5x longer and timed out.
    maxWorkers: 6,
    // Generous on purpose: Postgres (WASM), sharp and password hashing are all slow when the machine is busy.
    hookTimeout: 60_000,
    testTimeout: 30_000,
  },
});
