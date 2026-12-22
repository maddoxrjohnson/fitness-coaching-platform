# Fitness Coaching Platform

**Full-stack platform running a real fitness coaching business.** The public site, with checkout and intake, plus
the coach's back office: client CRM, plan editor, Google Sheets sync and check-in tracking.

[![CI](https://github.com/maddoxrjohnson/fitness-coaching-platform/actions/workflows/ci.yml/badge.svg)](https://github.com/maddoxrjohnson/fitness-coaching-platform/actions/workflows/ci.yml)
![Tests](https://img.shields.io/badge/tests-2904%20passing-brightgreen)

Next.js 16 · React 19 · TypeScript · Postgres (Drizzle) · Stripe · Google Drive and Sheets APIs · Vercel

**[Live demo](https://fitness-coaching-platform-demo.vercel.app)**: the public site and the coach dashboard
([/app](https://fitness-coaching-platform-demo.vercel.app/app)) on fictional data. Nothing is saved and no payment is
taken.

![The public site's home page with its motion: the headline rises in, then a smooth scroll through how it works (the meal plan's numbers counting up), the coach, pricing and the FAQ](docs/screenshots/public-site.webp)

| Coach dashboard | Plan editor |
|---|---|
| ![The coach dashboard: every client's check-in state, with one client's latest check-in and weight trend open](docs/screenshots/coach-dashboard.png) | ![The plan editor: meals and macros by day type, with the plan's change history](docs/screenshots/plan-editor.png) |

<sub>Screenshots from demo mode: every client shown is fictional.</sub>

## What it does

- **Public site with Stripe checkout and intake.** Terms of 1, 3 or 6 months that renew or are paid once, promo codes,
  a waitlist when the roster is full, and an intake form with an e-signed health waiver after payment.
- **Coach dashboard and CRM pipeline.** Applications, payments, onboarding steps and every client's state on one
  screen.
- **Plan editor with a versioned change log.** Targets, meal plans, cardio and training are versioned in Postgres, and
  every change is stored as a field-level diff with an optional reason.
- **Google Sheets sync.** Each client keeps the spreadsheet they know. The app is the source of truth and writes
  resolved values into the client's protected sheet; coach-only data never reaches the client's file.
- **WhatsApp check-in import and schedule tracking.** The coach exports a client's chat to a Drive folder; the app
  imports the check-in photos and questionnaire answers and judges each check-in against the client's schedule in
  their own time zone.

## Under the hood

![Under the hood: least-privilege database roles, a retry-safe Stripe webhook, routing that fails closed, coach sign-in with TOTP, tests on real Postgres, and check-ins judged in each client's time zone](docs/images/highlights.svg)

The code: [`site-role.sql`](scripts/site-role.sql) and [its test](scripts/site-role.test.ts) ·
[`events.ts`](src/lib/billing/events.ts) · [`proxy.ts`](src/proxy.ts) · [`auth/`](src/lib/auth) ·
[`test-pg.ts`](src/db/test-pg.ts) and [`golden-plans.ts`](scripts/golden-plans.ts) ·
[`export-parse.ts`](src/lib/checkins/export-parse.ts) and [`schedule.ts`](src/lib/checkins/schedule.ts)

## Architecture

One codebase, two Vercel deployments. The public one closes the coach app, sign-in and the coach cron; the coach one
serves only an allow-list of its own routes, so anything else is a 404 there.

![Architecture: visitors reach the public deployment and the coach the coach deployment, each through its own proxy.ts and its own Postgres role; outside services are Stripe, private Vercel Blob, Google Drive and Google Sheets](docs/images/architecture.svg)

## Dev and live

Each side has a dev copy and a production copy, built by Vercel from the `dev` and `main` branches. The dev copies sit
behind Vercel's login and use a separate Neon branch and Stripe's test mode. This is how the private repository this
snapshot comes from works; this copy runs its own CI on GitHub's runners.

![From commit to production: every push to dev runs CI on self-hosted runners and builds the dev copies; a release fast-forwards main after a checklist, and Vercel builds production](docs/images/release-flow.svg)

- **Dev** gets every commit. CI runs on two self-hosted runners, a Mac mini and a gaming PC: a secret scan, lint,
  types and every test.
- **Production** moves only on a release: a checklist (CI green, both dev copies checked by script, migrations applied
  to production first), then a fast-forward of `main`. A pre-push hook refuses `main` without a green run.
- A failed build never goes live, and a failed check after a release is rolled back at once. The database is never
  rolled back, so a migration must work with the code already live; a removal waits for a later release.

## Stack

- **App:** Next.js 16 (App Router, Cache Components), React 19, TypeScript (strict), Tailwind CSS 4.
- **Data:** Postgres on Neon through Drizzle ORM, with plain SQL migrations; PGlite (Postgres in WebAssembly) for
  tests and the demo.
- **Services:** Stripe Billing, Google Drive and Sheets APIs, private Vercel Blob, Vercel cron jobs.
- **Images:** sharp, to strip metadata and make the viewer's copies of check-in photos.

## Testing

**<!-- tests -->2,904<!-- /tests --> tests**, run with Vitest on every push.

- **Real Postgres, not mocks.** Database tests run on PGlite with the real migrations applied. Each instance starts
  from a snapshot taken once per run, so it skips initdb, and an ESLint rule stops a test from opening a cold one.
- **Least-privilege tests.** The public site's database role is exercised path by path, so a missing grant fails a
  test rather than a checkout. The coach role's limits (no schema changes, an append-only audit log) are tested too.
- **A golden check, run by hand.** Sample plans are recalculated by the client spreadsheet's own formulas in
  LibreOffice, and the app's numbers must match. It needs the private template workbook, so it isn't part of CI.

## Security highlights

- Each deployment connects as its own Postgres role with only the grants its routes need.
- On the coach deployment, `proxy.ts` fails closed: a route that isn't on its allow-list is a 404. The public
  deployment closes every coach route.
- Coach sign-in is a password plus TOTP, with replay protection, rate limiting before the slow password check, and
  session epochs that sign out every device.
- The Stripe webhook verifies signatures and records each event in the same transaction as its effects.
- Check-in photos live in a private store, are served only to the signed-in coach, and are stored without metadata.
- A CSP and the usual security headers; a daily purge enforces the retention policy.
- gitleaks and trufflehog scan the full history in CI.

## Run it locally

```bash
npm install
npm run dev
```

With no `DATABASE_URL`, the app runs in **demo mode**: an in-memory database with fictional clients and a frozen
clock. Open http://localhost:3000 for the site and http://localhost:3000/app for the coach dashboard. Every setting
is described, with placeholders, in `.env.example`.

Checks: `npm run lint`, `npx next typegen && npx tsc --noEmit`, `npm test`.

## About this repo

This is a sanitized snapshot of the private repository that runs the business, synced from it periodically. It holds
no client data: every client in it is fictional. The design decisions are written up in [`docs/adr`](docs/adr):

1. [The database is the source of truth; the client's spreadsheet is a view](docs/adr/0001-database-is-the-source-of-truth.md)
2. [One codebase, two deployments, failing closed](docs/adr/0002-one-codebase-two-deployments.md)
3. [Check-ins from WhatsApp chat exports, and no AI in coaching decisions](docs/adr/0003-checkins-from-whatsapp-exports.md)
4. [Tests on real Postgres migrations in PGlite](docs/adr/0004-tests-on-real-postgres.md)

## License

All rights reserved ([LICENSE](LICENSE)). The code is published for review; it isn't licensed for reuse.
