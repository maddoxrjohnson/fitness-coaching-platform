import { and, count, desc, eq, isNotNull } from "drizzle-orm";
import type Stripe from "stripe";
import { auditLog, checkouts, clients, payments, subscriptions } from "../../db/schema";
import type { Db } from "../../db/types";
import { isUuid } from "../../db/uuid";
import { hasEnded } from "../clients/stage-labels";
import { addMonths } from "../checkins/schedule";
import type { EventOutcome } from "./event-types";
import { countedFrom } from "./start-date";
import { idOf, invoiceMonths, invoicePaidThrough, invoiceSubscription, isMovedRenewalInvoice } from "./stripe-objects";
import { applySubscription, applySubscriptionState, currentSubscription, isProblem, lockedClient } from "./subscription-state";
import { OPEN_CHECKOUT_TTL_MS, PENDING_CHECKOUT_TTL_MS } from "./unpaid-checkouts";

// The webhook's invoice and customer.subscription events, each handled inside the event's own transaction
// (handleStripeEvent, ./events).

/**
 * The client a subscription's events belong to, locked: by the subscription id recorded on a payment or a paid
 * checkout, else by the client's Stripe customer. Null when none matches (the event is then ignored).
 */
async function lockClientFor(tx: Db, subscription: string | null, customer: string | null) {
  let clientId: string | null = null;
  if (subscription) {
    const [p] = await tx
      .select({ clientId: payments.clientId })
      .from(payments)
      .where(and(eq(payments.stripeSubscriptionId, subscription), isNotNull(payments.clientId)))
      .limit(1);
    clientId = p?.clientId ?? null;
    if (!clientId) {
      const [c] = await tx
        .select({ clientId: checkouts.clientId })
        .from(checkouts)
        .where(and(eq(checkouts.stripeSubscriptionId, subscription), isNotNull(checkouts.clientId)))
        .limit(1);
      clientId = c?.clientId ?? null;
    }
  }
  const match = clientId ? eq(clients.id, clientId) : customer ? eq(clients.stripeCustomerId, customer) : null;
  if (!match) return null;
  const [row] = await tx.select({ ...lockedClient, stage: clients.status }).from(clients).where(match).for("update");
  return row ?? null;
}

/**
 * Whether the subscription belonged to a person since deleted ("Delete this person", src/lib/people/delete.ts): it has
 * payments, kept for tax records, and none of them is linked to a client any more. Its late events are acknowledged and
 * change nothing, except a paid renewal, which is recorded unlinked (unlinkedRenewal). They are told apart from an
 * event that came before its checkout was recorded by those payments: a subscription only has payments once its
 * checkout was paid, and the delete refuses while a renewing plan is live or a checkout may still be paid, and deletes
 * the person's checkouts, so nothing would ever let such an event through.
 */
async function ofDeletedPerson(tx: Db, subscription: string | null): Promise<boolean> {
  if (!subscription) return false;
  const [row] = await tx
    .select({ all: count(), linked: count(payments.clientId) })
    .from(payments)
    .where(eq(payments.stripeSubscriptionId, subscription));
  return (row?.all ?? 0) > 0 && row.linked === 0;
}

/** Thrown for an event that must wait for its checkout to be recorded; the route answers 409 (500 once it has waited long) and Stripe retries. */
export class CheckoutNotRecordedError extends Error {
  name = "CheckoutNotRecordedError";
  constructor() {
    super("Stripe event arrived before its checkout was recorded");
  }
}

/**
 * Throws when an event that matched no client names (in its subscription metadata) a checkout of ours that is still
 * open: the event arrived before that checkout's paid event was handled. The throw rolls the transaction back, event id
 * included, and the route refuses it, so Stripe delivers it again once the checkout is recorded. An open checkout made
 * more than OPEN_CHECKOUT_TTL_MS before the event counts as gone (its session has expired and the row is due for
 * deletion). A waitlist entry with an offer session stored on it is open in the same way, and it and a pending one that
 * started on the waitlist are timed from when that session was made, not from when the entry joined. A pending checkout (a delayed payment settling) makes an invoice event (`waitWhilePending`) throw too: the
 * first invoice is paid or fails at settlement, next to the checkout's own result, so Stripe's retries soon find it
 * decided. Subscription events are not held while pending, as settling can outlast Stripe's retries (about 3 days);
 * they are ignored, and the paid checkout reads the subscription's state from Stripe instead. A pending checkout older
 * than PENDING_CHECKOUT_TTL_MS, or one deleted because its payment failed, counts as gone. A checkout found paid for
 * this event's subscription, with its client, was recorded after the caller looked for that client: Stripe sends it
 * again, and the client is found by then. Anything else that matches no client is ignored.
 */
async function awaitCheckout(tx: Db, subscription: string, metadata: Stripe.Metadata | null | undefined, eventAt: Date, waitWhilePending: boolean): Promise<void> {
  const id = metadata?.checkoutId;
  if (!id || !isUuid(id)) return;
  const [row] = await tx
    .select({
      status: checkouts.status,
      createdAt: checkouts.createdAt,
      sessionStartedAt: checkouts.sessionStartedAt,
      clientId: checkouts.clientId,
      subscription: checkouts.stripeSubscriptionId,
    })
    .from(checkouts)
    .where(eq(checkouts.id, id));
  if (row?.status === "paid" && row.clientId && row.subscription === subscription) throw new CheckoutNotRecordedError();
  const paying = row?.status === "open" || (row?.status === "waitlist" && row.sessionStartedAt !== null);
  const ttl = paying ? OPEN_CHECKOUT_TTL_MS : row?.status === "pending" && waitWhilePending ? PENDING_CHECKOUT_TTL_MS : null;
  const from = row ? (row.sessionStartedAt ?? row.createdAt) : null;
  if (from && ttl !== null && from.getTime() > eventAt.getTime() - ttl) throw new CheckoutNotRecordedError();
  if (row?.status === "pending" && !waitWhilePending) {
    // Settlement may be marking this checkout paid right now, with the subscription state it read just before this
    // event was made. Wait for its row lock: if it became paid, retry, so this event reaches the new client.
    const [locked] = await tx.select({ status: checkouts.status }).from(checkouts).where(eq(checkouts.id, id)).for("update");
    if (locked?.status === "paid") throw new CheckoutNotRecordedError();
  }
}

/** The months each of a subscription's payments covers, from its latest recorded one; 1 for a plan from before that was recorded. */
async function subscriptionMonths(tx: Db, subscription: string): Promise<number> {
  const [row] = await tx
    .select({ months: payments.months })
    .from(payments)
    .where(and(eq(payments.stripeSubscriptionId, subscription), isNotNull(payments.months)))
    .orderBy(desc(payments.paidAt), desc(payments.recordedAt))
    .limit(1);
  return row?.months ?? 1;
}

/**
 * A paid subscription invoice (each renewal, every 1, 3 or 6 months): records the payment under the invoice id, moves paid-through on
 * (never back), and clears a failed renewal: a past-due or unpaid subscription is active again and, when it is the
 * client's current subscription, the lapsed flag is cleared (unless a newer failure on it is already recorded). The first invoice is recorded by the checkout,
 * so it is skipped here, by its subscription's paid checkout or else by the unique invoice id, as is any invoice
 * already recorded, and the $0 one Stripe sends when a renewal is moved to follow a start date (one the coach made himself, by
 * extending another client's plan in Stripe, is recorded and moves paid-through on). A renewal charged before Stripe follows
 * the start date covers its months counted from that date, not to Stripe's period end. Stages are never changed; one
 * that took money while the client is at Lapsed or Archived is audited with that stage, so the coach is told (../alerts/collect).
 */
export async function invoicePaid(tx: Db, invoice: Stripe.Invoice, paidAt: Date, now: Date): Promise<EventOutcome> {
  const subscription = invoiceSubscription(invoice);
  if (!subscription) return "ignored";
  const client = await lockClientFor(tx, subscription, idOf(invoice.customer));
  if (!client) {
    if (await ofDeletedPerson(tx, subscription)) return unlinkedRenewal(tx, invoice, subscription, paidAt, now);
    await awaitCheckout(tx, subscription, invoice.parent?.subscription_details?.metadata, paidAt, true);
    return "ignored";
  }
  if (invoice.billing_reason === "subscription_create") {
    const [first] = await tx
      .select({ id: checkouts.id })
      .from(checkouts)
      .where(and(eq(checkouts.stripeSubscriptionId, subscription), eq(checkouts.status, "paid")))
      .limit(1);
    if (first) return "ignored";
  }
  const start = await countedFrom(tx, client.id, subscription);
  if (start && isMovedRenewalInvoice(invoice)) return "ignored";
  const months = invoiceMonths(invoice) ?? (await subscriptionMonths(tx, subscription));
  const computed = start?.waiting ? addMonths(start.startsOn, start.months + months) : invoicePaidThrough(invoice, client.timezone, client.paidThrough, paidAt, months);
  const paidThrough = client.paidThrough && client.paidThrough > computed ? client.paidThrough : computed;
  const amountCents = invoice.amount_paid;
  const currency = invoice.currency.toUpperCase();
  const inserted = await tx
    .insert(payments)
    .values({
      clientId: client.id,
      stripeObjectId: invoice.id,
      kind: "monthly",
      amountCents,
      currency,
      stripeSubscriptionId: subscription,
      paidAt,
      recordedAt: now,
      paidThrough,
      months,
      source: "renewal",
    })
    .onConflictDoNothing()
    .returning({ id: payments.id });
  if (inserted.length === 0) return "ignored";
  const [row] = await tx.select({ status: subscriptions.status }).from(subscriptions).where(eq(subscriptions.stripeSubscriptionId, subscription));
  let stillPastDue = false;
  if (isProblem(row?.status ?? null)) stillPastDue = (await applySubscription(tx, client.id, subscription, "active", null, paidAt, now)) === undefined;
  // The flag belongs to the current subscription, so only a payment on it (now that this one is recorded) clears it.
  const lapsedCleared = client.billingLapsed && !stillPastDue && (await currentSubscription(tx, client.id)) === subscription;
  await tx
    .update(clients)
    .set({ paidThrough, ...(lapsedCleared ? { billingLapsed: false } : {}), updatedAt: now })
    .where(eq(clients.id, client.id));
  await tx.insert(auditLog).values({
    action: "invoice.paid",
    entity: "client",
    entityId: client.id,
    meta: { amountCents, currency, paidThrough, lapsedCleared, ...(amountCents > 0 && hasEnded(client.stage) ? { stage: client.stage } : {}) },
  });
  return "renewed";
}

/**
 * A renewal paid on a deleted person's subscription (their plan ended or was cancelled before the delete, but Stripe
 * still took money, say a final invoice). The money was received, so it is recorded like their kept payments: no
 * client, nothing about the person. With no client there is no time zone, so its paid-through date is worked out in
 * UTC; nothing reads it for an unlinked payment. The first invoice was the checkout's payment, already kept.
 */
async function unlinkedRenewal(tx: Db, invoice: Stripe.Invoice, subscription: string, paidAt: Date, now: Date): Promise<EventOutcome> {
  if (invoice.billing_reason === "subscription_create") return "ignored";
  const amountCents = invoice.amount_paid;
  const currency = invoice.currency.toUpperCase();
  const months = invoiceMonths(invoice) ?? (await subscriptionMonths(tx, subscription));
  const inserted = await tx
    .insert(payments)
    .values({
      clientId: null,
      stripeObjectId: invoice.id,
      kind: "monthly",
      amountCents,
      currency,
      stripeSubscriptionId: subscription,
      paidAt,
      recordedAt: now,
      paidThrough: invoicePaidThrough(invoice, "UTC", null, paidAt, months),
      months,
      source: "renewal",
    })
    .onConflictDoNothing()
    .returning({ id: payments.id });
  if (inserted.length === 0) return "ignored";
  await tx.insert(auditLog).values({ action: "invoice.paid", entity: "payment", entityId: inserted[0].id, meta: { amountCents, currency, unlinked: true } });
  return "renewed";
}

/**
 * A failed subscription invoice: marks its subscription past due (an unpaid one stays unpaid) and, only when it is the
 * client's current subscription, the client's billing lapsed (Stripe keeps retrying; a later paid invoice clears both).
 * An older subscription's failure is recorded on its own row and nothing else. A failure for an invoice already
 * recorded as paid, or older than the subscription's last event, arrived late and changes nothing; so does a retry
 * failing again.
 */
export async function invoiceFailed(tx: Db, invoice: Stripe.Invoice, eventAt: Date, now: Date): Promise<EventOutcome> {
  const subscription = invoiceSubscription(invoice);
  if (!subscription) return "ignored";
  const client = await lockClientFor(tx, subscription, idOf(invoice.customer));
  if (!client) {
    if (await ofDeletedPerson(tx, subscription)) return "ignored";
    await awaitCheckout(tx, subscription, invoice.parent?.subscription_details?.metadata, eventAt, true);
    return "ignored";
  }
  const [paid] = await tx.select({ id: payments.id }).from(payments).where(eq(payments.stripeObjectId, invoice.id)).limit(1);
  if (paid) return "ignored";
  const [row] = await tx.select({ status: subscriptions.status }).from(subscriptions).where(eq(subscriptions.stripeSubscriptionId, subscription));
  const applied = await applySubscription(tx, client.id, subscription, row?.status === "unpaid" ? "unpaid" : "past_due", null, eventAt, now);
  if (!applied || isProblem(applied.from)) return "ignored";
  if ((await currentSubscription(tx, client.id)) !== subscription) return "subscription";
  await tx.update(clients).set({ billingLapsed: true, updatedAt: now }).where(eq(clients.id, client.id));
  await tx.insert(auditLog).values({ action: "billing.lapsed", entity: "client", entityId: client.id, meta: { invoice: invoice.id } });
  return "failed";
}

/**
 * A subscription changed or ended. Set to cancel (at the period end, or at a chosen time) records cancelling with
 * its end date; undoing that records active again; Stripe's past_due (a renewal failed, Stripe retries it) and unpaid
 * (retries are over and it is still not paid) are recorded as they are; deleted (or canceled) records ended. Every
 * event that maps to a client is applied to the row by applySubscription (older events change nothing; ended is
 * final). Only the client's current subscription moves the lapsed flag: it is set when that subscription enters past
 * due or unpaid, and cleared when it leaves them, by being paid, cancelled or ended.
 */
export async function subscriptionChanged(tx: Db, sub: Stripe.Subscription, deleted: boolean, eventAt: Date, now: Date): Promise<EventOutcome> {
  const client = await lockClientFor(tx, sub.id, idOf(sub.customer));
  if (!client) {
    if (await ofDeletedPerson(tx, sub.id)) return "ignored";
    await awaitCheckout(tx, sub.id, sub.metadata, eventAt, false);
    return "ignored";
  }
  return applySubscriptionState(tx, client, sub, deleted, eventAt, now);
}
