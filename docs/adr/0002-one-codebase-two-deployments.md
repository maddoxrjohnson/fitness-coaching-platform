# 2. One codebase, two deployments, failing closed

## Context

The business needs a public site (pricing, checkout, intake) that anyone can reach, and a back office that holds
client data and should be reachable only by the coach. Running both from one deployment means one bug in routing or
auth can expose the back office, and one leaked credential can read everything.

## Decision

The same repository deploys twice, to two Vercel projects:

- **Public** (`SITE_ONLY=1`): the site, checkout, the Stripe webhook, intake and a daily retention purge.
- **Coach** (`COACH_ONLY=1`): the dashboard, sign-in, photos and a 15-minute cron that imports check-ins.

Three layers keep them apart, and each fails closed:

1. **Routing.** `src/proxy.ts` closes each deployment's routes to the other. The coach deployment serves only an
   allow-list (the app, sign-in and its cron), so a public route added later is a 404 there too. The public
   deployment closes the coach app, sign-in and the coach cron, including escaped spellings of those paths. Both
   flags set at once is a configuration error: every route is a 404.
2. **Database roles.** Each deployment connects as its own Postgres role. The public role (`scripts/site-role.sql`)
   can only do what the public routes need: it can't read check-ins, plans or photos. The coach role can't change the
   schema. Tests run every public path as the public role, so a missing grant fails a test, not a checkout.
3. **Configuration.** The demo (an in-memory database with fictional clients) is never a fallback on either hosted
   copy: without a database URL, the first query throws.

## Consequences

- A leaked public environment reaches only what the public routes need.
- The deployments share code and tests, so they can't drift apart.
- The flags are read in several places. That's deliberate (each layer checks for itself), but adding a coach route
  means updating the allow-list and its tests.
