# 4. Tests run on real Postgres migrations in PGlite, not mocks

## Context

Most of the app's important behaviour lives in the database: row locks in the Stripe webhook, unique indexes that make
imports idempotent, grants for the least-privilege roles, and constraints that keep plans consistent. Mocked database
calls would test none of that.

## Decision

- **Database tests run on PGlite** (Postgres compiled to WebAssembly) with the real `drizzle/*.sql` migrations
  applied, the same files production runs.
- **Startup stays fast.** A cold PGlite runs initdb, which is slow, so `vitest.global-setup.ts` saves a snapshot once
  per run and `src/db/test-pg.ts` starts every instance from it. An ESLint rule forbids opening a cold PGlite in a test.
- **Instances are cleaned up** after each test or file by `vitest.setup.ts`, since each one holds a whole database in
  memory.
- **The demo uses the same engine:** with no database URL, the app runs on PGlite with fictional clients.

## Consequences

- Tests catch the bugs that matter here: a missing grant, a wrong lock, a migration that breaks existing rows.
- There's no separate database service to run in CI or locally.
- PGlite is still slower than a mock, so the suite's worker count and timeouts are tuned for it.
