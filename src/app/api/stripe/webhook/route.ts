import { getDb } from "@/db/client";
import { isCoachOnly, isDemo } from "@/lib/demo";
import { handleStripeEvent } from "@/lib/billing/events";
import { billingStripe, verifyWebhook } from "@/lib/billing/stripe";
import { errorFields } from "@/lib/log/error-fields";

/**
 * Stripe's webhook. The signature is checked over the raw body before anything is read from it: a bad or missing one
 * is a 400. A handling failure is a 500, so Stripe retries. A repeat, an event we do not act on, or a paid session whose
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
    return new Response("Webhook not configured", { status: 503, headers: { "cache-control": "no-store" } });
  }
  const body = await request.text();
  const event = await verifyWebhook(body, request.headers.get("stripe-signature"));
  if (!event) return new Response("Bad signature", { status: 400 });
  try {
    await handleStripeEvent(await getDb(), event, billingStripe());
  } catch (err) {
    // The event id, type, error name and a string code (SQLSTATE) only: the payload, and a failed query's message, hold
    // the payer's details.
    console.error("stripe webhook failed", { id: event.id, type: event.type, ...errorFields(err) });
    return new Response("Handler failed", { status: 500 });
  }
  return new Response("ok", { status: 200 });
}
