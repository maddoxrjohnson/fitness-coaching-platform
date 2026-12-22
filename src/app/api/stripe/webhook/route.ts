import { getDb } from "@/db/client";
import { isCoachOnly, isDemo } from "@/lib/demo";
import { handleStripeEvent } from "@/lib/billing/events";
import { billingStripe, verifyWebhook } from "@/lib/billing/stripe";
import { CheckoutNotRecordedError } from "@/lib/billing/subscription-events";
import { errorFields } from "@/lib/log/error-fields";
import { NotConfiguredError, reportSiteFailure } from "@/lib/log/site-failure";

/**
 * How long an event may wait for its checkout before the wait is logged as a failure. Stripe sends a sign-up's events
 * together, in any order, and keeps resending a refused one for days, so one still refused after this long means the
 * checkout's own event is not getting through.
 */
const EXPECTED_WAIT_MS = 3_600_000;

/**
 * Stripe's webhook. The signature is checked over the raw body before anything is read from it: a bad or missing one
 * is a 400. A handling failure is a 500, so Stripe retries. An event that came before its checkout was recorded (usual
 * for a monthly sign-up) is a 409, which Stripe also retries, and is not logged as a failure unless it has waited longer
 * than EXPECTED_WAIT_MS; then it is a 500 like any other. A repeat, an event we do not act on, or a paid session whose
 * checkout is gone (recorded for the coach alerts in src/lib/billing/events.ts; a retry cannot bring it back) is a 200. No
 * STRIPE_WEBHOOK_SECRET, or the demo, is a 503. The coach-only copy has no webhook: a 404, as its proxy answers.
 */
export async function POST(request: Request): Promise<Response> {
  if (isCoachOnly()) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  // The demo has no real payments, so it never reads or records an event, whatever secret it was given.
  if (isDemo()) return new Response("Webhook not available in the demo", { status: 503, headers: { "cache-control": "no-store" } });
  // Without a signing secret every event would be refused as a bad signature, which looks like a healthy 400 from
  // outside; a 503 says the deployment is missing its secret (scripts/check-site.sh prints a hint for it).
  if (!process.env.STRIPE_WEBHOOK_SECRET) {
    reportSiteFailure("webhook", new NotConfiguredError());
    return new Response("Webhook not configured", { status: 503, headers: { "cache-control": "no-store" } });
  }
  const body = await request.text();
  const event = await verifyWebhook(body, request.headers.get("stripe-signature"));
  if (!event) {
    // A wrong signing secret here refuses every real event the same way. Logged, not reported to the coach: anyone can post
    // a bad signature. Stripe itself emails the account about an endpoint that keeps failing.
    if (request.headers.has("stripe-signature")) console.warn("stripe webhook refused: bad signature");
    return new Response("Bad signature", { status: 400 });
  }
  try {
    await handleStripeEvent(await getDb(), event, billingStripe());
  } catch (err) {
    if (err instanceof CheckoutNotRecordedError && Date.now() - event.created * 1000 < EXPECTED_WAIT_MS) {
      console.info("stripe webhook waiting for its checkout, Stripe will retry", { id: event.id, type: event.type });
      return new Response("Checkout not recorded yet", { status: 409 });
    }
    // The event id, type, error name and a string code (SQLSTATE) only: the payload, and a failed query's message, hold
    // the payer's details.
    console.error("stripe webhook failed", { id: event.id, type: event.type, ...errorFields(err) });
    reportSiteFailure("webhook", err);
    return new Response("Handler failed", { status: 500 });
  }
  return new Response("ok", { status: 200 });
}
