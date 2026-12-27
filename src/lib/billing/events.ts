import type Stripe from "stripe";
import { auditLog, stripeEvents } from "../../db/schema";
import type { Db } from "../../db/types";
import type { EventOutcome, StripeCalls } from "./event-types";
import { paymentReported } from "./payment-reports";
import { LostCheckoutError, sessionExpired, sessionPaid, sessionPaymentFailed } from "./session-events";
import { invoiceFailed, invoicePaid, subscriptionChanged } from "./subscription-events";

/**
 * Handles one verified Stripe event in one transaction. It starts by recording the event id, so a repeated delivery
 * (or two at once) changes nothing. Event types we do not act on are recorded and ignored. A thrown error rolls
 * everything back, and the route answers with an error so Stripe retries. Dates (paid-at, paid-through, today) come from the
 * event's own time, so a retry hours later counts the same; `now` is only when this ran (the payment's recorded-at).
 * A paid session whose checkout is gone (LostCheckoutError) rolls back the same way, is recorded after that by
 * recordLostCheckout, and answers "lost", which the route acknowledges with a 200: retrying cannot bring the row back,
 * and days of failed deliveries could get the endpoint disabled by Stripe, losing real sign-ups.
 */
export async function handleStripeEvent(db: Db, event: Stripe.Event, stripe: StripeCalls, now: Date = new Date()): Promise<EventOutcome> {
  try {
    return await handleInTransaction(db, event, stripe, now);
  } catch (err) {
    if (!(err instanceof LostCheckoutError)) throw err;
    await recordLostCheckout(db, err);
    return "lost";
  }
}

function handleInTransaction(db: Db, event: Stripe.Event, stripe: StripeCalls, now: Date): Promise<EventOutcome> {
  return db.transaction(async (tx): Promise<EventOutcome> => {
    const fresh = await tx.insert(stripeEvents).values({ id: event.id }).onConflictDoNothing().returning({ id: stripeEvents.id });
    if (fresh.length === 0) return "duplicate";
    switch (event.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded":
        return sessionPaid(tx, stripe, event.data.object, new Date(event.created * 1000), now);
      case "checkout.session.async_payment_failed":
        return sessionPaymentFailed(tx, stripe, event.data.object);
      case "checkout.session.expired":
        return sessionExpired(tx, event.data.object);
      case "invoice.paid":
        return invoicePaid(tx, event.data.object, new Date(event.created * 1000), now);
      case "invoice.payment_failed":
        return invoiceFailed(tx, event.data.object, new Date(event.created * 1000), now);
      case "customer.subscription.updated":
      case "customer.subscription.deleted":
        return subscriptionChanged(tx, event.data.object, event.type === "customer.subscription.deleted", new Date(event.created * 1000), now);
      case "charge.dispute.created":
        return paymentReported(tx, "payment.disputed", event.data.object);
      case "radar.early_fraud_warning.created":
        return paymentReported(tx, "payment.fraud_warning", event.data.object);
      default:
        return "ignored";
    }
  });
}

/** The stripe_events id that marks a lost session as recorded; Stripe's own event ids start "evt_", so never this. */
const lostKey = (sessionId: string) => `checkout.lost:${sessionId}`;

/**
 * The audit row for a lost checkout (`checkout.lost`, entity the checkout reference), once per session id however often
 * it arrives (a retry, a resend from Stripe's dashboard, its other paid event type): its own transaction, outside the rolled-back one, marked done by a stripe_events row keyed on
 * the session (the site role may insert and read those, and insert audit rows).
 */
async function recordLostCheckout(db: Db, err: LostCheckoutError): Promise<void> {
  await db.transaction(async (tx) => {
    const first = await tx.insert(stripeEvents).values({ id: lostKey(err.sessionId) }).onConflictDoNothing().returning({ id: stripeEvents.id });
    if (first.length === 0) return;
    await tx.insert(auditLog).values({
      action: "checkout.lost",
      entity: "checkout",
      entityId: err.checkoutId,
      meta: { session: err.sessionId, mode: err.mode, paymentStatus: err.paymentStatus },
    });
  });
}
