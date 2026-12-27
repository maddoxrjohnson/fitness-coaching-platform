import { type SQL, and, asc, eq, getTableColumns, inArray, ne, sql } from "drizzle-orm";
import type Stripe from "stripe";
import { applications, auditLog, checkouts, clients, payments } from "../../db/schema";
import { type Db, rowsOf } from "../../db/types";
import { isUuid } from "../../db/uuid";
import { lockEmail, makeClientFromApplication } from "../applications/convert";
import { addMonths, localDate } from "../checkins/schedule";
import { intakeNeededFor } from "../intake/submit";
import { OFFER_SUCCESS_PATH, siteOrigin } from "./checkout";
import type { EventOutcome, StripeCalls } from "./event-types";
import { renewingPlans } from "./renewing";
import { firstPaidThrough, idOf, renewsBySession } from "./stripe-objects";
import { applySubscriptionState, lockedClient } from "./subscription-state";
import { deleteUnpaidCheckout } from "./unpaid-checkouts";

// The webhook's checkout.session events, each handled inside the event's own transaction (handleStripeEvent, ./events).

/** Whether the session carries a checkout reference in our format (it may still be another integration's). */
const hasOurReference = (session: Stripe.Checkout.Session): session is Stripe.Checkout.Session & { client_reference_id: string } =>
  typeof session.client_reference_id === "string" && isUuid(session.client_reference_id);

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

type LockedCheckout = NonNullable<Awaited<ReturnType<typeof lockCheckout>>>;

/**
 * An expired session can never be paid, and nothing references an open checkout, so its details are deleted. Only an
 * open one: a pending checkout's session has completed, so it cannot expire. A waitlist entry's offer session that
 * expired leaves the entry on the waitlist with its offer, its session cleared, so the pay link can make a new one.
 */
export async function sessionExpired(tx: Db, session: Stripe.Checkout.Session): Promise<EventOutcome> {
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
 * Moves a waitlist entry paying through its offer with one of the offer functions (drizzle/0033_offer_spot.sql), which
 * answer whether they did. The row is locked and its session matched, so the move cannot miss; if it does, the throw
 * leaves the event for Stripe to retry.
 */
async function moveEntry(tx: Db, move: SQL, missed: string): Promise<void> {
  const res = await tx.execute(move);
  if (rowsOf<{ ok: boolean }>(res)[0]?.ok !== true) throw new Error(missed);
}

/** Puts a waitlist entry whose offer session expired or failed back on the waitlist, its session cleared and its offer kept. */
const offerSessionEnded = (tx: Db, checkoutId: string, sessionId: string): Promise<void> =>
  moveEntry(tx, sql`select site_offer_session_ended(${checkoutId}::uuid, ${sessionId}) as ok`, "waitlist entry did not go back on the waitlist");

/**
 * A delayed payment failed, so it was never made: like an expired session, the checkout's details are deleted. Open
 * as well as pending, in case the failure arrives before the session's completed event. A paid checkout is kept. A
 * renewing session's subscription is cancelled in Stripe first: Stripe voids the failed invoice but can leave the
 * subscription active, and with the checkout gone its later invoices would be charged with nothing recorded here. A
 * failed cancel throws, so the event is not recorded and Stripe retries it. A waitlist entry paying through its offer
 * (still on the waitlist, or pending) is never deleted, so its intake is kept: it goes back on the waitlist with its
 * offer, its session cleared.
 */
export async function sessionPaymentFailed(tx: Db, stripe: StripeCalls, session: Stripe.Checkout.Session): Promise<EventOutcome> {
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
 * A completed session whose payment is still settling (a bank debit, for one): its checkout waits, pending, for
 * async_payment_succeeded or async_payment_failed. Only an open one moves, so a late completed event changes nothing.
 * Whether the payer is asked for the intake is decided once, here or in sessionPaid, under the checkout's lock and
 * before a payment changes any client, and kept from pending to paid (src/lib/intake/submit.ts reads it). A waitlist
 * entry's intake decision was made when it joined (asked for the form, which it sent), so only its status moves.
 * Either move is audited (`checkout.pending`), so the coach is told a spot is held for days (../alerts/collect).
 */
async function sessionSettling(tx: Db, session: Stripe.Checkout.Session, checkout: LockedCheckout | null): Promise<EventOutcome> {
  if (checkout?.waitlistedAt && checkout.status === "waitlist") {
    await moveEntry(tx, sql`select site_offer_pending(${checkout.id}::uuid, ${session.id}) as ok`, "waitlist entry did not move to pending");
    await auditPending(tx, checkout.id);
    return "pending";
  }
  if (checkout?.status !== "open") return "ignored";
  await tx.update(checkouts).set({ status: "pending", intakeNeeded: await intakeNeededFor(tx, checkout) }).where(eq(checkouts.id, checkout.id));
  await auditPending(tx, checkout.id);
  return "pending";
}

const auditPending = (tx: Db, checkoutId: string) => tx.insert(auditLog).values({ action: "checkout.pending", entity: "checkout", entityId: checkoutId, meta: {} });

const sameEmail = (email: string) => sql`lower(${clients.email}) = lower(${email})`;

/** Who a paid checkout belongs to, their row locked; `known` when they were a client before it. */
type Payer = { clientId: string; timezone: string; paidThrough: string | null; known: boolean };

/**
 * The client a paid checkout belongs to, by the email typed on our form, moved to paid or made at it. In order: a client
 * that is not archived with that email, moving from approved to paid (applied, the column default, counts as approved;
 * lapsed too, as a client coming back has paid again, on any checkout; a later stage is left alone); else an open
 * application with that email becomes a client at paid; else a new client is made at paid from the form. The per-email
 * lock is the one convertApplication takes, so a coach converting the same person at that moment cannot make a second
 * client.
 */
async function payingClient(tx: Db, checkout: LockedCheckout, now: Date): Promise<Payer> {
  await lockEmail(tx, checkout.email);
  const [existing] = await tx
    .select({ id: clients.id, status: clients.status, timezone: clients.timezone, paidThrough: clients.paidThrough })
    .from(clients)
    .where(and(sameEmail(checkout.email), ne(clients.status, "archived")))
    .orderBy(asc(clients.createdAt))
    .limit(1)
    .for("update");
  if (existing) {
    if (existing.status === "approved" || existing.status === "applied" || existing.status === "lapsed") {
      await tx.update(clients).set({ status: "paid", updatedAt: now }).where(eq(clients.id, existing.id));
      await tx.insert(auditLog).values({ action: "client.stage", entity: "client", entityId: existing.id, meta: { from: existing.status, to: "paid" } });
    }
    return { clientId: existing.id, timezone: existing.timezone, paidThrough: existing.paidThrough, known: true };
  }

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
  if (app) return { clientId: await makeClientFromApplication(tx, app, "paid"), timezone: app.timezone, paidThrough: null, known: false };

  // Plain SQL naming only these columns: the hosted site's role may insert no others (scripts/site-role.sql), and
  // drizzle's insert names every column.
  const res = await tx.execute(sql`
    insert into clients (display_name, email, phone, timezone, status)
    values (${checkout.name}, ${checkout.email}, ${checkout.phone}, ${checkout.timezone}, 'paid')
    returning id`);
  const [c] = rowsOf<{ id: string }>(res);
  await tx.insert(auditLog).values({ action: "client.add", entity: "client", entityId: c.id, meta: { checkoutId: checkout.id } });
  return { clientId: c.id, timezone: checkout.timezone, paidThrough: null, known: false };
}

/**
 * Whether Stripe is still charging the payer for a plan other than `subscription`, read before their new payment is
 * recorded. The coach is told (checkout.paid's `alsoRenewing`, read by src/lib/alerts/collect.ts) and decides which to
 * cancel or refund; the payment is recorded as usual. An archived client with the same email is not this client (a new
 * one was made), but the person still pays for its plan, so it counts too, marked apart: this client's Billing panel does
 * not list it.
 */
async function otherPlanRenewing(tx: Db, payer: Payer, email: string, subscription: string | null): Promise<true | "archived" | null> {
  const renews = async (id: string) => (await renewingPlans(tx, id)).some((p) => p.subscription !== subscription);
  if (payer.known && (await renews(payer.clientId))) return true;
  let found: "archived" | null = null;
  const archived = await tx.select({ id: clients.id }).from(clients).where(and(sameEmail(email), eq(clients.status, "archived")));
  for (const a of archived) if (await renews(a.id)) found = "archived";
  return found;
}

/**
 * A completed or settled session: finds or makes the client (payingClient), records the payment and marks the checkout
 * paid; one whose payment is still settling only waits (sessionSettling). A waitlist entry paying through its offer is
 * handled the same way, from the waitlist (or pending), its moves made through the offer functions
 * (drizzle/0033_offer_spot.sql), as the site's role cannot move a waitlist row itself; its intake, sent when it joined,
 * is linked to the client below.
 */
export async function sessionPaid(tx: Db, stripe: StripeCalls, session: Stripe.Checkout.Session, paidAt: Date, now: Date): Promise<EventOutcome> {
  const checkout = await lockCheckout(tx, session);
  // "no_payment_required" is a checkout a 100% promotion code made free: still a sign-up to record.
  if (session.payment_status === "unpaid") return sessionSettling(tx, session, checkout);
  // Paid (or free) with no checkout of ours to record it against: the row was purged or deleted before this arrived,
  // or holds another session. A session our site did not make is ignored.
  if (!checkout && madeByOurSite(session)) {
    throw new LostCheckoutError(session.client_reference_id, session.id, session.mode ?? null, session.payment_status ?? null);
  }
  // A waitlist entry gets here only through the session its offer stored, a payment it made (on the waitlist or pending).
  if (!checkout || checkout.status === "paid") return "ignored";
  const intakeNeeded = await intakeNeededFor(tx, checkout);

  const renewing = renewsBySession(session);
  // A renewing plan's delayed payment settles days after the session completed. Subscription events in between were ignored
  // (awaitCheckout, ./subscription-events), so its state now is read from Stripe and applied below; its period end, which
  // runs from the session's completion and not from settlement, dates the first payment. A failed read throws, and
  // Stripe retries the event.
  const subscription = idOf(session.subscription);
  const settled = checkout.status === "pending" && renewing && subscription ? await stripe.retrieveSubscription(subscription) : null;

  const payer = await payingClient(tx, checkout, now);
  const { clientId, timezone, paidThrough: previousPaidThrough } = payer;
  const alsoRenewing = await otherPlanRenewing(tx, payer, checkout.email, subscription);

  // A new term paid once, bought while time is still paid for, starts where that time ends. A plan that renews starts the
  // day it is paid, as Stripe bills it from then, so the days left are paid for twice: the terms, the checkout and the
  // coach's alert (termsEnding, ./summary) say when to pay.
  const today = localDate(paidAt, timezone);
  // Without a period end, a renewing plan's delayed payment counts its term from when the session was made (within 24
  // hours of its completion, when billing started), not from settlement.
  const termFrom = checkout.status === "pending" && renewing && typeof session.created === "number" ? new Date(session.created * 1000) : paidAt;
  const computed =
    !renewing && previousPaidThrough && previousPaidThrough > today
      ? addMonths(previousPaidThrough, checkout.months)
      : firstPaidThrough(settled ? { ...session, subscription: settled } : session, checkout.months, timezone, termFrom);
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

  // Stripe's own amount and currency, after any promotion code. The invoice (renewing) or payment intent (paid once) id
  // is the one later events name, so the same charge is never recorded twice.
  const amountCents = session.amount_total ?? checkout.amountCents;
  const currency = (session.currency ?? checkout.currency).toUpperCase();
  const objectId = (renewing ? idOf(session.invoice) : idOf(session.payment_intent)) ?? session.id;
  // recordedAt is this transaction's start, not its commit: two overlapping webhooks could commit out of order and
  // the coach's seen mark skip the earlier one. The window is milliseconds; a serial column would close it.
  await tx
    .insert(payments)
    .values({ clientId, stripeObjectId: objectId, kind: renewing ? "monthly" : "upfront", amountCents, currency, stripeSubscriptionId: subscription, paidAt, recordedAt: now, paidThrough, months: checkout.months, source: "checkout" })
    .onConflictDoNothing();
  if (checkout.waitlistedAt) {
    const move = sql`
      select site_offer_paid(${checkout.id}::uuid, ${session.id}, ${clientId}::uuid, ${paidAt.toISOString()}::timestamptz, ${customer}, ${subscription}, ${intakeNeeded}) as ok`;
    await moveEntry(tx, move, "waitlist entry did not move to paid");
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
    meta: { clientId, plan: renewing ? "monthly" : "upfront", months: checkout.months, amountCents, currency, paidThrough, ...(alsoRenewing ? { alsoRenewing } : {}) },
  });
  // A bank payer can send the intake while the payment settles (src/lib/intake/submit.ts locks this checkout row too,
  // so it ran before this). Its client is linked now, and the check-in day it asked for seeds a first schedule, through
  // site_link_intake (drizzle/0024_site_link_intake.sql), which does nothing when there is no intake.
  await tx.execute(sql`select site_link_intake(${checkout.id}::uuid, ${paidAt.toISOString()}::timestamptz)`);
  if (settled) {
    // As of now, when it was read: a subscription event made before this, delivered later, is then older and ignored.
    const [client] = await tx.select(lockedClient).from(clients).where(eq(clients.id, clientId));
    await applySubscriptionState(tx, client, settled, false, now, now);
  }
  return "paid";
}
