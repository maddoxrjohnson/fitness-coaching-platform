/**
 * Demo mode: with no DATABASE_URL the app runs on an in-memory database seeded with generated fake
 * clients, and the clock is frozen so every client sits in a known check-in state. Never on either hosted copy.
 */
export const isDemo = (): boolean => !process.env.DATABASE_URL && !isSiteOnly() && !isCoachOnly();

/**
 * The hosted demo: a production build serving the demo, which is never a real deployment (the hosted demo sets
 * ALLOW_DEMO_IN_PRODUCTION=1 to open /app too, but its public pages serve demo data either way). Every page then says it
 * is a demo and points at the live site, and next.config.ts keeps it out of search results with the same test, written
 * out there.
 */
export const isHostedDemo = (): boolean => process.env.NODE_ENV === "production" && isDemo();

/**
 * The public-only copy (SITE_ONLY=1, set only on the public Vercel project, never locally): the site, checkout, intake
 * form and Stripe webhook run, and the coach app and sign-in are a 404. It is never the demo: without DATABASE_URL the
 * database refuses to open, so a checkout or intake cannot be quietly dropped as a demo one.
 */
export const isSiteOnly = (): boolean => process.env.SITE_ONLY === "1";

/**
 * The coach-only copy (COACH_ONLY=1, set only on the hosted coach project, never locally): the coach app and sign-in
 * run, `/` goes to the app, and the public site, checkout, intake form, Stripe webhook and purge cron are a 404. It is
 * never the demo, for the same reason as the public-only copy. Never set together with SITE_ONLY: the database then
 * refuses to open and the proxy answers 404 everywhere.
 */
export const isCoachOnly = (): boolean => process.env.COACH_ONLY === "1";

/** Monday 26 October 2026, 2:10 PM in New York. */
export const DEMO_NOW = new Date("2026-10-26T18:10:00Z");

export const getNow = (): Date => (isDemo() ? DEMO_NOW : new Date());

/** The coach's own time zone, used for dates shown on the dashboard. */
export const COACH_TIMEZONE = process.env.COACH_TIMEZONE ?? "America/New_York";
