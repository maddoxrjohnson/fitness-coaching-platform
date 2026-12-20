import { and, asc, count, desc, eq, getTableColumns, inArray, isNotNull, ne, not, sql } from "drizzle-orm";
import type Stripe from "stripe";
import { applications, auditLog, checkouts, clients, payments, stripeEvents, subscriptions } from "../../db/schema";
import { type Db, rowsOf } from "../../db/types";
import { lockEmail, makeClientFromApplication } from "../applications/convert";
import { localDate } from "../checkins/schedule";
import { intakeNeededFor } from "../intake/submit";
import { renewingPlans } from "./renewing";
import { deleteUnpaidCheckout, OFFER_SUCCESS_PATH, OPEN_CHECKOUT_TTL_MS, PENDING_CHECKOUT_TTL_MS, siteOrigin } from "./checkout";

export type EventOutcome =
  /** This event id was handled before; nothing changed. */
  | "duplicate"
  /** Not an event we act on, or one that does not apply (unknown checkout, session mismatch, already paid). */
  | "ignored"
  | "paid"
  /** A checkout completed with a payment still settling (a bank debit, for one); it waits for Stripe's result. */
  | "pending"
  /** An open checkout whose session expired; its row is deleted (a waitlist entry's is kept, its session cleared). */
  | "expired"
  /**
   * An open or pending checkout whose delayed payment failed; its row is deleted (a waitlist entry goes back on the
   * waitlist instead).
   */
  | "payment_failed"
  /** A renewal invoice paid: a payment recorded and paid-through moved on (or, for a deleted person, recorded unlinked). */
  | "renewed"
  /** A renewal failed: the subscription is marked past due and, as the client's current one, their billing lapsed. */
  | "failed"
  /** A subscription's state (active, cancelling, past due, unpaid or ended) or end date changed. */
  | "subscription"
  /**
   * A paid (or free) session our site made whose checkout row is gone: nothing changed, the event is not recorded, and
   * one audit row per session lists it for the coach (LostCheckoutError).
   */
  | "lost";

/** The Stripe calls events make; the real ones go to Stripe (`billingStripe` in ./stripe), tests pass fakes. */
export type StripeCalls = {
  /** The subscription with its items, or null when Stripe has no such subscription. */
  retrieveSubscription(id: string): Promise<Stripe.Subscription | null>;
  cancelSubscription(id: string): Promise<void>;
};

const pad = (n: number) => String(n).padStart(2, "0");

/** A calendar date plus whole months; a day the month lacks becomes its last day (31 Jan + 1 month = 28 Feb). */
export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return `${first.getUTCFullYear()}-${pad(first.getUTCMonth() + 1)}-${pad(Math.min(d, last))}`;
}

const idOf = (v: string | { id: string } | null | undefined): string | null => (typeof v === "string" ? v : v?.id ?? null);

/**
 * The client-local date a first payment covers up to. Upfront: today plus the block's months. Monthly: the
 * subscription's current period end when the session carries the subscription expanded (webhook payloads usually
 * carry only its id), otherwise today plus one month. `invoice.paid` moves it on each renewal.
 */
export function firstPaidThrough(session: Stripe.Checkout.Session, plan: "monthly" | "upfront", months: number, timeZone: string, now: Date): string {
  const today = localDate(now, timeZone);
  if (plan === "upfront") return addMonths(today, months);
  const sub = session.subscription;
  const end = typeof sub === "object" && sub ? sub.items?.data?.[0]?.current_period_end : undefined;
  return typeof end === "number" ? localDate(new Date(end * 1000), timeZone) : addMonths(today, 1);
}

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
      default:
        return "ignored";
    }
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether the session carries a checkout reference in our format (it may still be another integration's). */
const hasOurReference = (session: Stripe.Checkout.Session): session is Stripe.Checkout.Session & { client_reference_id: string } =>
  typeof session.client_reference_id === "string" && UUID.test(session.client_reference_id);

/**
 * Whether our site made this session: a reference in our format and one of our return links, `<origin>/intake?t=`
 * (startCheckout in ./checkout) or exactly `<origin>/checkout/done` (a waitlist entry's offer, payOffer in ./offer),
 * with the origin from SITE_URL, as startCheckout takes it, so a session from another Checkout integration on the
 * account, or from the other environment's endpoint, is not ours. Without SITE_URL (local), any origin whose link is
 * /intake with a token, or /checkout/done.
 */
function madeByOurSite(session: Stripe.Checkout.Session): session is Stripe.Checkout.Session & { client_reference_id: string } {
  const link = session.success_url;
  if (!hasOurReference(session) || typeof link !== "string") return false;
  if (process.env.SITE_URL) {
    const origin = siteOrigin(process.env.SITE_URL, new Headers());
    return origin !== null && (link.startsWith(`${origin}/intake?t=`) || link === `${origin}${OFFER_SUCCESS_PATH}`);
  }
  try {
    const url = new URL(link);
    return (url.pathname === "/intake" && url.searchParams.has("t")) || (url.pathname === OFFER_SUCCESS_PATH && url.search === "");
  } catch {
    return false;
  }
}

/**
 * Thrown for a paid session our site made whose checkout row is gone (the unpaid-checkout purge runs at 48 hours, while
 * Stripe retries an event for about 3 days) or holds another session: money was taken with nothing here to record it
 * against. The transaction rolls back, event id included; handleStripeEvent then writes one audit row for the coach
 * alerts and answers "lost". Ids, the mode and the payment status only.
 */
export class LostCheckoutError extends Error {
  name = "LostCheckoutError";
  constructor(
    readonly checkoutId: string,
    readonly sessionId: string,
    readonly mode: string | null,
    readonly paymentStatus: string | null,
  ) {
    super("A paid Stripe session has no checkout");
  }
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

// Every checkout column but the waitlist offer's, which the hosted site's role cannot read (scripts/site-role.sql).
const allColumns = getTableColumns(checkouts);
const lockedColumns = Object.fromEntries(Object.entries(allColumns).filter(([k]) => k !== "offerTokenHash" && k !== "offeredAt")) as Omit<
  typeof allColumns,
  "offerTokenHash" | "offeredAt"
>;

/**
 * The checkout row this session belongs to, locked; null when the reference or session id does not match ours. A
 * waitlist entry is found once its offer's Pay button has stored a session on it (payOffer, ./offer), and only for that
 * session.
 */
async function lockCheckout(tx: Db, session: Stripe.Checkout.Session) {
  if (!hasOurReference(session)) return null;
  const ref = session.client_reference_id;
  const [row] = await tx.select(lockedColumns).from(checkouts).where(eq(checkouts.id, ref)).for("update");
  // The session id must be the one we stored, so a session made elsewhere cannot claim our checkout.
  if (!row || row.stripeSessionId !== session.id) return null;
  return row;
}

/**
 * An expired session can never be paid, and nothing references an open checkout, so its details are deleted. Only an
 * open one: a pending checkout's session has completed, so it cannot expire. A waitlist entry's offer session that
 * expired leaves the entry on the waitlist with its offer, its session cleared, so the pay link can make a new one.
 */
async function sessionExpired(tx: Db, session: Stripe.Checkout.Session): Promise<EventOutcome> {
  const row = await lockCheckout(tx, session);
  if (row?.waitlistedAt && row.status === "waitlist") {
    await offerSessionEnded(tx, row.id, session.id);
    return "expired";
  }
  if (!row || row.status !== "open") return "ignored";
  await deleteUnpaidCheckout(tx, row.id, ["open"]);
  return "expired";
}

/**
 * Cancels a subscription in Stripe. A cancel that fails because the subscription is already canceled (a retry after an
 * earlier cancel whose transaction rolled back) or gone counts as done; that is checked with a retrieve, so Stripe's
 * own record decides rather than an error message. Any other failure is thrown.
 */
async function cancelSubscription(stripe: StripeCalls, id: string): Promise<void> {
  try {
    await stripe.cancelSubscription(id);
  } catch (err) {
    const sub = await stripe.retrieveSubscription(id);
    if (sub && sub.status !== "canceled" && sub.status !== "incomplete_expired") throw err;
  }
}

/**
 * Puts a waitlist entry whose offer session expired or failed back on the waitlist, its session cleared and its offer
 * kept, through site_offer_session_ended (drizzle/0033_offer_spot.sql). The row is locked and its session matched, so
 * the move cannot miss; if it does, the throw leaves the event for Stripe to retry.
 */
async function offerSessionEnded(tx: Db, checkoutId: string, sessionId: string): Promise<void> {
  const res = await tx.execute(sql`select site_offer_session_ended(${checkoutId}::uuid, ${sessionId}) as ok`);
  if (rowsOf<{ ok: boolean }>(res)[0]?.ok !== true) throw new Error("waitlist entry did not go back on the waitlist");
}

/**
 * A delayed payment failed, so it was never made: like an expired session, the checkout's details are deleted. Open
 * as well as pending, in case the failure arrives before the session's completed event. A paid checkout is kept. A
 * monthly session's subscription is cancelled in Stripe first: Stripe voids the failed invoice but can leave the
 * subscription active, and with the checkout gone its later invoices would be charged with nothing recorded here. A
 * failed cancel throws, so the event is not recorded and Stripe retries it. A waitlist entry paying through its offer
 * (still on the waitlist, or pending) is never deleted, so its intake is kept: it goes back on the waitlist with its
 * offer, its session cleared.
 */
async function sessionPaymentFailed(tx: Db, stripe: StripeCalls, session: Stripe.Checkout.Session): Promise<EventOutcome> {
  const row = await lockCheckout(tx, session);
  if (!row || row.status === "paid") return "ignored";
  const subscription = idOf(session.subscription);
  if (session.mode === "subscription" && subscription) await cancelSubscription(stripe, subscription);
  if (row.waitlistedAt) await offerSessionEnded(tx, row.id, session.id);
  else await deleteUnpaidCheckout(tx, row.id, ["open", "pending"]);
  await tx.insert(auditLog).values({ action: "checkout.payment_failed", entity: "checkout", entityId: row.id, meta: { subscription } });
  return "payment_failed";
}

/**
 * A paid checkout: finds or makes the client (by the email typed on our form), records the payment and marks the
 * checkout paid. In order: a client that is not archived with that email gets the payment, moving from approved to
 * paid (applied, the column default, counts as approved; lapsed too, as a client coming back has paid again, on any
 * checkout; a later stage is left alone); else an open application with that email becomes a
 * client at paid; else a new client is made at paid from the form. The per-email lock is the one convertApplication
 * takes, so a coach converting the same person at that moment cannot make a second client. A waitlist entry paying
 * through its offer is handled the same way, from the waitlist (or pending), its moves made through the offer functions
 * (drizzle/0033_offer_spot.sql), as the site's role cannot move a waitlist row itself; its intake, sent when it joined,
 * is linked to the client below.
 */
async function sessionPaid(tx: Db, stripe: StripeCalls, session: Stripe.Checkout.Session, paidAt: Date, now: Date): Promise<EventOutcome> {
  const checkout = await lockCheckout(tx, session);
  // "no_payment_required" is a checkout a 100% promotion code made free: still a sign-up to record. "unpaid" is a
  // completed session whose payment is still settling: the checkout waits, pending, for async_payment_succeeded (handled
  // here as paid) or async_payment_failed. Only an open one moves, so a late completed event changes nothing.
  // Whether the payer is asked for the intake is decided once, here, under this lock and before this payment changes
  // any client, and kept from pending to paid (src/lib/intake/submit.ts reads it).
  // A waitlist entry's intake decision was made when it joined (asked for the form, which it sent), so only its status
  // moves.
  if (session.payment_status === "unpaid") {
    if (checkout?.waitlistedAt && checkout.status === "waitlist") {
      const res = await tx.execute(sql`select site_offer_pending(${checkout.id}::uuid, ${session.id}) as ok`);
      if (rowsOf<{ ok: boolean }>(res)[0]?.ok !== true) throw new Error("waitlist entry did not move to pending");
      return "pending";
    }
    if (checkout?.status !== "open") return "ignored";
    await tx.update(checkouts).set({ status: "pending", intakeNeeded: await intakeNeededFor(tx, checkout) }).where(eq(checkouts.id, checkout.id));
    return "pending";
  }
  // Paid (or free) with no checkout of ours to record it against: the row was purged or deleted before this arrived,
  // or holds another session. A session our site did not make is ignored.
  if (!checkout && madeByOurSite(session)) {
    throw new LostCheckoutError(session.client_reference_id, session.id, session.mode ?? null, session.payment_status ?? null);
  }
  // A waitlist entry gets here only through the session its offer stored, a payment it made (on the waitlist or pending).
  if (!checkout || checkout.status === "paid") return "ignored";
  const intakeNeeded = await intakeNeededFor(tx, checkout);

  // A delayed monthly payment settles days after the session completed. Subscription events in between were ignored
  // (see awaitCheckout), so the subscription's state now is read from Stripe and applied below; its period end, which
  // runs from the session's completion and not from settlement, dates the first payment. A failed read throws, and
  // Stripe retries the event.
  const subscription = idOf(session.subscription);
  const settled = checkout.status === "pending" && checkout.plan === "monthly" && subscription ? await stripe.retrieveSubscription(subscription) : null;

  await lockEmail(tx, checkout.email);
  const sameEmail = sql`lower(${clients.email}) = lower(${checkout.email})`;
  const [existing] = await tx
    .select({ id: clients.id, status: clients.status, timezone: clients.timezone, paidThrough: clients.paidThrough })
    .from(clients)
    .where(and(sameEmail, ne(clients.status, "archived")))
    .orderBy(asc(clients.createdAt))
    .limit(1)
    .for("update");

  let clientId: string;
  let timezone: string;
  let previousPaidThrough: string | null = null;
  if (existing) {
    clientId = existing.id;
    timezone = existing.timezone;
    previousPaidThrough = existing.paidThrough;
    if (existing.status === "approved" || existing.status === "applied" || existing.status === "lapsed") {
      await tx.update(clients).set({ status: "paid", updatedAt: now }).where(eq(clients.id, clientId));
      await tx.insert(auditLog).values({ action: "client.stage", entity: "client", entityId: clientId, meta: { from: existing.status, to: "paid" } });
    }
  } else {
    // SKIP LOCKED: an application the coach is converting this moment is left to the coach (it will then find this
    // client and offer to link), rather than the two waiting on each other's locks. The tests run on PGlite, which has
    // one connection, so this branch was checked by hand against Postgres with two sessions.
    // Only the columns a new client takes: the hosted site's role cannot read the coach's note (scripts/site-role.sql).
    const [app] = await tx
      .select({ id: applications.id, name: applications.name, email: applications.email, phone: applications.phone, timezone: applications.timezone })
      .from(applications)
      .where(and(sql`lower(${applications.email}) = lower(${checkout.email})`, inArray(applications.status, ["new", "reviewed"])))
      .orderBy(asc(applications.createdAt))
      .limit(1)
      .for("update", { skipLocked: true });
    if (app) {
      clientId = await makeClientFromApplication(tx, app, "paid");
      timezone = app.timezone;
    } else {
      // Plain SQL naming only these columns: the hosted site's role may insert no others (scripts/site-role.sql), and
      // drizzle's insert names every column.
      const res = await tx.execute(sql`
        insert into clients (display_name, email, phone, timezone, status)
        values (${checkout.name}, ${checkout.email}, ${checkout.phone}, ${checkout.timezone}, 'paid')
        returning id`);
      const [c] = rowsOf<{ id: string }>(res);
      clientId = c.id;
      timezone = checkout.timezone;
      await tx.insert(auditLog).values({ action: "client.add", entity: "client", entityId: clientId, meta: { checkoutId: checkout.id } });
    }
  }

  // Read before this payment is recorded: another plan Stripe is still charging for. The coach is told (the audit row
  // below, read by src/lib/alerts/collect.ts) and decides which to cancel or refund; the payment is recorded as usual.
  // An archived client with the same email is not this client (a new one was made above), but the person still pays for
  // its plan, so it counts too, marked apart: this client's Billing panel does not list it.
  const renews = async (id: string) => (await renewingPlans(tx, id)).some((p) => p.subscription !== subscription);
  let alsoRenewing: true | "archived" | null = existing && (await renews(clientId)) ? true : null;
  if (!alsoRenewing) {
    const archived = await tx.select({ id: clients.id }).from(clients).where(and(sameEmail, eq(clients.status, "archived")));
    for (const a of archived) if (await renews(a.id)) alsoRenewing = "archived";
  }

  // A new upfront block bought while time is still paid for starts where that time ends.
  const today = localDate(paidAt, timezone);
  // Without a period end, a delayed monthly payment counts its month from when the session was made (within 24 hours
  // of its completion, when billing started), not from settlement.
  const monthFrom = checkout.status === "pending" && checkout.plan === "monthly" && typeof session.created === "number" ? new Date(session.created * 1000) : paidAt;
  const computed =
    checkout.plan === "upfront" && previousPaidThrough && previousPaidThrough > today
      ? addMonths(previousPaidThrough, checkout.months)
      : firstPaidThrough(settled ? { ...session, subscription: settled } : session, checkout.plan, checkout.months, timezone, monthFrom);
  // Never moves backwards: paying again early must not shorten time already paid for.
  const paidThrough = previousPaidThrough && previousPaidThrough > computed ? previousPaidThrough : computed;
  // Invoice events are mapped to the client by the subscription id recorded here, on the checkout and the payment.
  const customer = idOf(session.customer);
  // The client's first Stripe customer is kept: a later checkout makes a new customer, which never replaces it. A
  // fresh paid checkout is the client's plan from now on, so an earlier subscription's failed renewal no longer counts.
  await tx
    .update(clients)
    .set({ paidThrough, billingLapsed: false, ...(customer ? { stripeCustomerId: sql`coalesce(${clients.stripeCustomerId}, ${customer})` } : {}), updatedAt: now })
    .where(eq(clients.id, clientId));

  // Stripe's own amount and currency, after any promotion code. The invoice (monthly) or payment intent (upfront) id
  // is the one later events name, so the same charge is never recorded twice.
  const amountCents = session.amount_total ?? checkout.amountCents;
  const currency = (session.currency ?? checkout.currency).toUpperCase();
  const objectId = (checkout.plan === "monthly" ? idOf(session.invoice) : idOf(session.payment_intent)) ?? session.id;
  // recordedAt is this transaction's start, not its commit: two overlapping webhooks could commit out of order and
  // the coach's seen mark skip the earlier one. The window is milliseconds; a serial column would close it.
  await tx
    .insert(payments)
    .values({ clientId, stripeObjectId: objectId, kind: checkout.plan, amountCents, currency, stripeSubscriptionId: subscription, paidAt, recordedAt: now, paidThrough, months: checkout.plan === "upfront" ? checkout.months : null, source: "checkout" })
    .onConflictDoNothing();
  if (checkout.waitlistedAt) {
    const res = await tx.execute(sql`
      select site_offer_paid(${checkout.id}::uuid, ${session.id}, ${clientId}::uuid, ${paidAt.toISOString()}::timestamptz, ${customer}, ${subscription}, ${intakeNeeded}) as ok`);
    if (rowsOf<{ ok: boolean }>(res)[0]?.ok !== true) throw new Error("waitlist entry did not move to paid");
  } else {
    await tx
      .update(checkouts)
      .set({ status: "paid", clientId, paidAt, stripeCustomerId: customer, stripeSubscriptionId: subscription, intakeNeeded })
      .where(eq(checkouts.id, checkout.id));
  }
  await tx.insert(auditLog).values({
    action: "checkout.paid",
    entity: "checkout",
    entityId: checkout.id,
    meta: { clientId, plan: checkout.plan, months: checkout.months, amountCents, currency, paidThrough, ...(alsoRenewing ? { alsoRenewing } : {}) },
  });
  // A bank payer can send the intake while the payment settles (src/lib/intake/submit.ts locks this checkout row too,
  // so it ran before this). Its client is linked now, and the check-in day it asked for seeds a first schedule, through
  // site_link_intake (drizzle/0024_site_link_intake.sql), which does nothing when there is no intake.
  await tx.execute(sql`select site_link_intake(${checkout.id}::uuid, ${paidAt.toISOString()}::timestamptz)`);
  if (settled) {
    // As of now, when it was read: a subscription event made before this, delivered later, is then older and ignored.
    const [client] = await tx
      .select({ id: clients.id, timezone: clients.timezone, paidThrough: clients.paidThrough, billingLapsed: clients.billingLapsed })
      .from(clients)
      .where(eq(clients.id, clientId));
    await applySubscriptionState(tx, client, settled, false, now, now);
  }
  return "paid";
}

/** The subscription an invoice belongs to: its parent's, else the first subscription line's. */
export function invoiceSubscription(invoice: Stripe.Invoice): string | null {
  const parent = idOf(invoice.parent?.subscription_details?.subscription);
  if (parent) return parent;
  for (const line of invoice.lines?.data ?? []) {
    const sub = line.parent?.subscription_item_details?.subscription;
    if (sub) return sub;
  }
  return null;
}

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
  const [row] = await tx
    .select({ id: clients.id, timezone: clients.timezone, paidThrough: clients.paidThrough, billingLapsed: clients.billingLapsed })
    .from(clients)
    .where(match)
    .for("update");
  return row ?? null;
}

/**
 * Whether the subscription belonged to a person since deleted ("Delete this person", src/lib/people/delete.ts): it has
 * payments, kept for tax records, and none of them is linked to a client any more. Its late events are acknowledged and
 * change nothing, except a paid renewal, which is recorded unlinked (unlinkedRenewal). They are told apart from an
 * event that came before its checkout was recorded by those payments: a subscription only has payments once its
 * checkout was paid, and the delete refuses while a monthly plan is live or a checkout may still be paid, and deletes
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
 * than PENDING_CHECKOUT_TTL_MS, or one deleted because its payment failed, counts as gone. Anything else that matches
 * no client is ignored.
 */
async function awaitCheckout(tx: Db, metadata: Stripe.Metadata | null | undefined, eventAt: Date, waitWhilePending: boolean): Promise<void> {
  const id = metadata?.checkoutId;
  if (!id || !UUID.test(id)) return;
  const [row] = await tx
    .select({ status: checkouts.status, createdAt: checkouts.createdAt, sessionStartedAt: checkouts.sessionStartedAt })
    .from(checkouts)
    .where(eq(checkouts.id, id));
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

/**
 * The client's current subscription, the one the lapsed flag belongs to: that of their latest payment (by paid-at),
 * skipping one-offs linked from Stripe, as currentPayments in ./summary does; null when that payment is upfront or
 * there is none. Unlike currentPayments it doesn't ask whether the subscription still runs: the flag paths must still
 * see it to clear the flag when it is paid, cancelled or ends, and an ended one can't become past due again (see
 * applySubscription), so a failure on it never sets the flag.
 */
export async function currentSubscription(tx: Db, clientId: string): Promise<string | null> {
  const [p] = await tx
    .select({ subscription: payments.stripeSubscriptionId })
    .from(payments)
    .where(and(eq(payments.clientId, clientId), not(and(eq(payments.kind, "upfront"), eq(payments.source, "linked"))!)))
    .orderBy(desc(payments.paidAt), desc(payments.recordedAt))
    .limit(1);
  return p?.subscription ?? null;
}

type SubscriptionStatus = (typeof subscriptions.$inferSelect)["status"];

/** A renewal failed and is not paid: past_due while Stripe retries it, unpaid once it has stopped. */
export const isProblem = (s: SubscriptionStatus | null) => s === "past_due" || s === "unpaid";

/**
 * Applies one event's view of a subscription to its row, made if missing (an active row too, so an older event that
 * arrives later is known to be older). An event older than the row's last one changes nothing, as Stripe can deliver
 * out of order; one at the same time or newer moves the row's time on even when nothing else changes. Ended is final.
 * Writes the audit row only when the status changes, and only when `audit` is set: the coach alerts read those rows as
 * news, so a state read from Stripe while linking a client is not written as one. Returns the status before (null when
 * there was no row), or undefined when the event was too old or the subscription had ended.
 */
async function applySubscription(
  tx: Db,
  clientId: string,
  id: string,
  status: SubscriptionStatus,
  endsOn: string | null,
  eventAt: Date,
  now: Date,
  audit = true,
): Promise<{ from: SubscriptionStatus | null; changed: boolean } | undefined> {
  const [prev] = await tx.select().from(subscriptions).where(eq(subscriptions.stripeSubscriptionId, id)).for("update");
  if (prev && (prev.status === "ended" || prev.eventAt > eventAt)) return undefined;
  await tx
    .insert(subscriptions)
    .values({ stripeSubscriptionId: id, clientId, status, endsOn, eventAt, updatedAt: now })
    .onConflictDoUpdate({ target: subscriptions.stripeSubscriptionId, set: { status, endsOn, eventAt, updatedAt: now } });
  // No row counts as active, so a first active row is no change.
  const from = prev?.status ?? null;
  if (audit && (from ?? "active") !== status) {
    await tx.insert(auditLog).values({ action: "subscription.status", entity: "client", entityId: clientId, meta: { from: from ?? "active", to: status, endsOn } });
  }
  return { from, changed: (from ?? "active") !== status || (prev?.endsOn ?? null) !== endsOn };
}

/**
 * The client-local date a paid subscription invoice covers up to: the latest end of its lines' service periods (the
 * invoice's own period fields are not the service period), as firstPaidThrough dates a subscription's period end.
 * Without lines, a month on from the time already paid for (or today).
 */
export function invoicePaidThrough(invoice: Stripe.Invoice, timeZone: string, previous: string | null, paidAt: Date): string {
  const ends = (invoice.lines?.data ?? []).map((l) => l.period?.end).filter((e): e is number => typeof e === "number");
  if (ends.length > 0) return localDate(new Date(Math.max(...ends) * 1000), timeZone);
  const today = localDate(paidAt, timeZone);
  return addMonths(previous && previous > today ? previous : today, 1);
}

/**
 * A paid subscription invoice (each monthly renewal): records the payment under the invoice id, moves paid-through on
 * (never back), and clears a failed renewal: a past-due or unpaid subscription is active again and, when it is the
 * client's current subscription, the lapsed flag is cleared (unless a newer failure on it is already recorded). The first invoice is recorded by the checkout,
 * so it is skipped here, by its subscription's paid checkout or else by the unique invoice id, as is any invoice
 * already recorded. Stages are never changed.
 */
async function invoicePaid(tx: Db, invoice: Stripe.Invoice, paidAt: Date, now: Date): Promise<EventOutcome> {
  const subscription = invoiceSubscription(invoice);
  if (!subscription) return "ignored";
  const client = await lockClientFor(tx, subscription, idOf(invoice.customer));
  if (!client) {
    if (await ofDeletedPerson(tx, subscription)) return unlinkedRenewal(tx, invoice, subscription, paidAt, now);
    await awaitCheckout(tx, invoice.parent?.subscription_details?.metadata, paidAt, true);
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
  const computed = invoicePaidThrough(invoice, client.timezone, client.paidThrough, paidAt);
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
    meta: { amountCents, currency, paidThrough, lapsedCleared },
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
      paidThrough: invoicePaidThrough(invoice, "UTC", null, paidAt),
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
async function invoiceFailed(tx: Db, invoice: Stripe.Invoice, eventAt: Date, now: Date): Promise<EventOutcome> {
  const subscription = invoiceSubscription(invoice);
  if (!subscription) return "ignored";
  const client = await lockClientFor(tx, subscription, idOf(invoice.customer));
  if (!client) {
    if (await ofDeletedPerson(tx, subscription)) return "ignored";
    await awaitCheckout(tx, invoice.parent?.subscription_details?.metadata, eventAt, true);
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
async function subscriptionChanged(tx: Db, sub: Stripe.Subscription, deleted: boolean, eventAt: Date, now: Date): Promise<EventOutcome> {
  const client = await lockClientFor(tx, sub.id, idOf(sub.customer));
  if (!client) {
    if (await ofDeletedPerson(tx, sub.id)) return "ignored";
    await awaitCheckout(tx, sub.metadata, eventAt, false);
    return "ignored";
  }
  return applySubscriptionState(tx, client, sub, deleted, eventAt, now);
}

/**
 * Our status for a Stripe subscription, and the client-local date it ends or ended on: ended (deleted, canceled or
 * with an end time; dated by its end, else its cancel time, else `eventAt`), past_due or unpaid as they are, cancelling
 * (dated by its cancel time, else its items' latest period end, else the client's paid-through), else active.
 */
export function subscriptionStatusOf(
  sub: Stripe.Subscription,
  deleted: boolean,
  timeZone: string,
  eventAt: Date,
  paidThrough: string | null,
): { status: SubscriptionStatus; endsOn: string | null } {
  const local = (t: number) => localDate(new Date(t * 1000), timeZone);
  if (deleted || sub.status === "canceled" || sub.ended_at) return { status: "ended", endsOn: local(sub.ended_at ?? sub.canceled_at ?? eventAt.getTime() / 1000) };
  if (sub.status === "past_due" || sub.status === "unpaid") return { status: sub.status === "unpaid" ? "unpaid" : "past_due", endsOn: null };
  if (sub.cancel_at || sub.cancel_at_period_end) {
    const periodEnds = (sub.items?.data ?? []).map((i) => i.current_period_end).filter((e): e is number => typeof e === "number");
    const at = sub.cancel_at ?? (periodEnds.length > 0 ? Math.max(...periodEnds) : null);
    return { status: "cancelling", endsOn: at ? local(at) : paidThrough };
  }
  return { status: "active", endsOn: null };
}

/** A client row as the subscription handlers read it, locked by the caller. */
export type LockedClient = NonNullable<Awaited<ReturnType<typeof lockClientFor>>>;

/**
 * Maps a subscription's state to ours and applies it for its client, as subscriptionChanged describes. Also used when a
 * client is linked to their Stripe history (./link), with `eventAt` the time Stripe was read and `audit` off, as that
 * state is not news (see applySubscription).
 */
export async function applySubscriptionState(
  tx: Db,
  client: LockedClient,
  sub: Stripe.Subscription,
  deleted: boolean,
  eventAt: Date,
  now: Date,
  opts: { audit?: boolean } = {},
): Promise<EventOutcome> {
  const { status, endsOn } = subscriptionStatusOf(sub, deleted, client.timezone, eventAt, client.paidThrough);
  const applied = await applySubscription(tx, client.id, sub.id, status, endsOn, eventAt, now, opts.audit ?? true);
  if (!applied) return "ignored";
  const entered = isProblem(status) && !isProblem(applied.from) && !client.billingLapsed;
  const left = !isProblem(status) && isProblem(applied.from) && client.billingLapsed;
  if ((entered || left) && (await currentSubscription(tx, client.id)) === sub.id) {
    await tx.update(clients).set({ billingLapsed: entered, updatedAt: now }).where(eq(clients.id, client.id));
  }
  return applied.changed ? "subscription" : "ignored";
}
