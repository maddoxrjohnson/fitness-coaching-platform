import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    rules: {
      "@typescript-eslint/no-restricted-imports": ["error", { paths: [{ name: "@electric-sql/pglite", allowTypeImports: true, message: "Use testPg() from src/db/test-pg: a cold PGlite runs initdb, which is what timed test files out." }] }],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // The brand side's boards and tools (brand/**) are written and checked in brand sessions, not by the app's lint.
    "brand/**",
  ]),
]);

export default eslintConfig;
