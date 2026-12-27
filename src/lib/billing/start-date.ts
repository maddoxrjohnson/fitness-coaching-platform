import { and, asc, desc, eq, gte, inArray, isNotNull, max } from "drizzle-orm";
import { auditLog, checkins, checkouts, clients, payments, subscriptions } from "../../db/schema";
import type { Db } from "../../db/types";
import { isUuid } from "../../db/uuid";
import { addDays, addMonths, isRealDate, localDate } from "../checkins/schedule";
import { ONBOARDING } from "../clients/stage-labels";
import { nextMoveRun } from "./move-renewal";

// A client's start date: the coach chooses it, types it on their page and tells the client directly, and
// their paid time counts from it. Nothing here, or anywhere, works one out, suggests one, or shows or sends one to a
// client. ./move-renewal then makes Stripe's next charge follow it.

/** The furthest a start date may be from the payment, in days: further is a mistyped year. */
const MAX_DAYS_AFTER_PAID = 180;

/** How long before the paid time ends the coach is told that a start date is missing, in days. */
const MISSING_DAYS = 7;

/** A client's latest sign-up on the site, when its paid time may count from a start date. */
type SignUp = {
  checkoutId: string;
  subscription: string | null;
  /** The client-local day they paid. */
  paidOn: string;
  startsOn: string | null;
  renewalMovedAt: Date | null;
  /** The plan is set to end, so Stripe has no next charge. */
  cancelling: boolean;
  /**
   * It has a $0 payment besides the sign-up's own: a renewal a promotion code made free, or a plan the coach extended in Stripe
   * himself. The two look the same here, and an extension's time is not a term bought, so neither can be counted.
   */
  freeSince: boolean;
  /** The last day paid for on it. */
  paidThrough: string;
  /** Its payments, in the order they were paid, each with the months it covers. */
  payments: { id: string; months: number }[];
};

/** The client's latest sign-up paid through the site. */
async function latestCheckout(db: Db, clientId: string) {
  const [row] = await db
    .select({
      id: checkouts.id,
      subscription: checkouts.stripeSubscriptionId,
      months: checkouts.months,
      paidAt: checkouts.paidAt,
      startsOn: checkouts.startsOn,
      renewalMovedAt: checkouts.renewalMovedAt,
    })
    .from(checkouts)
    .where(and(eq(checkouts.clientId, clientId), eq(checkouts.status, "paid")))
    .orderBy(desc(checkouts.paidAt), desc(checkouts.createdAt))
    .limit(1);
  return row ?? null;
}

/**
 * The client's sign-up a start date may be saved for, or null: their latest one paid through the site, when it started
 * fresh. Not when an earlier payment still covered the day they paid (their coaching was running, so sessionPaid's rule
 * stays, ./session-events), when a later payment is from somewhere else, or when its subscription has ended. A client
 * added by hand or linked from Stripe has no paid checkout, so never gets one.
 */
async function signUpOf(db: Db, client: { id: string; timezone: string }, now: Date): Promise<SignUp | null> {
  const checkout = await latestCheckout(db, client.id);
  if (!checkout?.paidAt) return null;
  const signedUpAt = checkout.paidAt.getTime();
  const paidOn = localDate(checkout.paidAt, client.timezone);
  const all = await db
    .select({
      id: payments.id,
      kind: payments.kind,
      source: payments.source,
      subscription: payments.stripeSubscriptionId,
      paidAt: payments.paidAt,
      paidThrough: payments.paidThrough,
      months: payments.months,
      amountCents: payments.amountCents,
    })
    .from(payments)
    .where(eq(payments.clientId, client.id))
    .orderBy(asc(payments.paidAt), asc(payments.recordedAt), asc(payments.id));
  // A term paid once is the payment the checkout recorded, at the checkout's own time.
  const isOwn = (p: (typeof all)[number]) =>
    checkout.subscription ? p.subscription === checkout.subscription : p.kind === "upfront" && p.source === "checkout" && p.paidAt.getTime() === signedUpAt;
  const own = all.filter(isOwn);
  if (own.length === 0 || (!checkout.subscription && own.length > 1)) return null;
  if (all.some((p) => !isOwn(p) && (p.paidAt.getTime() >= signedUpAt || p.paidThrough >= paidOn))) return null;

  let cancelling = false;
  if (checkout.subscription) {
    const [sub] = await db
      .select({ status: subscriptions.status, endsOn: subscriptions.endsOn })
      .from(subscriptions)
      .where(eq(subscriptions.stripeSubscriptionId, checkout.subscription));
    cancelling = sub?.status === "cancelling";
    // One set to end on a day now past has ended, whether or not Stripe has said so yet (as billingState reads it).
    if (sub?.status === "ended" || (cancelling && sub?.endsOn && sub.endsOn < localDate(now, client.timezone))) return null;
  }
  return {
    checkoutId: checkout.id,
    subscription: checkout.subscription,
    paidOn,
    startsOn: checkout.startsOn,
    renewalMovedAt: checkout.renewalMovedAt,
    cancelling,
    freeSince: own.some((p) => p.source !== "checkout" && p.amountCents === 0),
    paidThrough: own.map((p) => p.paidThrough).sort().at(-1)!,
    payments: own.map((p) => ({ id: p.id, months: p.months ?? checkout.months })),
  };
}

/**
 * For a subscription whose sign-up has a start date the coach saved: that date, the months paid for on it so far, the
 * months of one term, and whether its next charge follows the date in Stripe yet (moveRenewal, ./move-renewal). Until it
 * does, Stripe's periods still count from the payment, so a renewal is dated from this instead, by the webhook and by a
 * Refresh from Stripe alike. Null for any other subscription. Read with the client locked, as saveStartDate writes these.
 */
export type CountedFrom = { startsOn: string; months: number; term: number; waiting: boolean };

export async function countedFrom(db: Db, clientId: string, subscription: string): Promise<CountedFrom | null> {
  const [checkout] = await db
    .select({ startsOn: checkouts.startsOn, months: checkouts.months, movedAt: checkouts.renewalMovedAt })
    .from(checkouts)
    .where(and(eq(checkouts.stripeSubscriptionId, subscription), eq(checkouts.clientId, clientId), eq(checkouts.status, "paid"), isNotNull(checkouts.startsOn)))
    .limit(1);
  if (!checkout?.startsOn) return null;
  const paid = await db
    .select({ months: payments.months })
    .from(payments)
    .where(and(eq(payments.clientId, clientId), eq(payments.stripeSubscriptionId, subscription)));
  const months = paid.reduce((sum, p) => sum + (p.months ?? checkout.months), 0);
  return { startsOn: checkout.startsOn, months, term: checkout.months, waiting: checkout.movedAt === null };
}

export type StartDate = {
  /** The client-local day they paid, from which paid time counts until a date is saved. */
  paidOn: string;
  /** The date the coach saved; null until he does. */
  startsOn: string | null;
  /** Whether Stripe's next charge follows the saved date yet; null with no date or no next charge. */
  renewal: "moved" | "waiting" | null;
};

/** What the Billing panel's start date field needs, or null when the client gets no field (signUpOf). */
export async function startDateOf(db: Db, client: { id: string; timezone: string }, now: Date): Promise<StartDate | null> {
  const s = await signUpOf(db, client, now);
  if (!s) return null;
  const renews = s.startsOn !== null && s.subscription !== null && !s.cancelling;
  return { paidOn: s.paidOn, startsOn: s.startsOn, renewal: !renews ? null : s.renewalMovedAt ? "moved" : "waiting" };
}

/** Set when Stripe may act on the date it still has before the daily job can move it: it renews or ends the plan that day. */
type Missed = { on: string; cancelling: boolean };

type SaveResult = { ok: true; changed: true; paidThrough: string; missed: Missed | null } | { ok: true; changed: false } | { ok: false; message?: string; errors?: Record<string, string> };

const GONE: SaveResult = { ok: false, message: "That client no longer exists." };
const NOT_FOR_THEM: SaveResult = { ok: false, message: "This client's paid time cannot count from a start date. Reload the page to see their billing now." };
/** With a date already saved, a change made in Stripe is not read back (invoicePaid, ./subscription-events), so it is not advised. */
const freeSince = (dated: boolean): SaveResult => ({
  ok: false,
  message: `They have a $0 payment after their first one: a free renewal, or an extension you made in Stripe. That time cannot be counted from a ${dated ? "new " : ""}start date.${dated ? "" : " Change their next payment date in Stripe instead."}`,
});
const wrong = (startsOn: string): SaveResult => ({ ok: false, errors: { startsOn } });

/**
 * The day Stripe renews or ends the plan, when that may come before the daily job's next run can move it (by the day, as
 * the hour is Stripe's); else null. That is
 * the last day paid for before this save, except while an earlier date still waits: Stripe then has an older one, which
 * is no later than the one counted from the payment. A day already past is a failed renewal, which the form speaks of.
 */
function missedBy(s: SignUp, timezone: string, now: Date): Missed | null {
  if (!s.subscription) return null;
  const fromPayment = addMonths(s.paidOn, s.payments.reduce((sum, p) => sum + p.months, 0));
  const waiting = s.startsOn !== null && s.renewalMovedAt === null;
  const on = waiting && fromPayment < s.paidThrough ? fromPayment : s.paidThrough;
  return on >= localDate(now, timezone) && on <= localDate(nextMoveRun(now), timezone) ? { on, cancelling: s.cancelling } : null;
}

/**
 * Saves the start date the coach typed for a client's sign-up and counts its paid time again from it: each payment
 * covers up to that date plus the months paid up to and including it (always from the date itself, so a month end is not
 * shortened twice), and the client up to the latest of their payments. Both move together, as currentPayments (./summary)
 * compares them. The renewal then waits for the daily cron to move it in Stripe (./move-renewal), as this app's Stripe
 * key is read-only. The date also becomes the client's start date, week 1 of the sheet and the pipeline, unless they have
 * check-ins stored, whose weeks are already numbered. The same date again changes nothing.
 *
 * One transaction, which locks the checkout and then the client, as the webhook does, so a renewal recorded at the same
 * moment is either counted here or dated from what this wrote.
 */
export async function saveStartDate(db: Db, clientId: string, raw: unknown, now: Date): Promise<SaveResult> {
  if (!isUuid(clientId)) return GONE;
  const date = typeof raw === "string" ? raw.trim() : "";
  if (!isRealDate(date)) return wrong("Enter a real date");
  return db.transaction(async (tx): Promise<SaveResult> => {
    const first = await latestCheckout(tx, clientId);
    if (first) await tx.select({ id: checkouts.id }).from(checkouts).where(eq(checkouts.id, first.id)).for("update");
    const [client] = await tx
      .select({ id: clients.id, timezone: clients.timezone, startDate: clients.startDate })
      .from(clients)
      .where(eq(clients.id, clientId))
      .for("update");
    if (!client) return GONE;
    const signUp = await signUpOf(tx, client, now);
    // Another sign-up paid between the two locks is not the one locked above.
    if (!signUp || signUp.checkoutId !== first?.id) return NOT_FOR_THEM;
    if (signUp.startsOn === date) return { ok: true, changed: false };
    if (signUp.freeSince) return freeSince(signUp.startsOn !== null);

    if (date < signUp.paidOn) return wrong("This is before the day they paid");
    if (date > addDays(signUp.paidOn, MAX_DAYS_AFTER_PAID)) return wrong(`This is more than ${MAX_DAYS_AFTER_PAID} days after they paid. Check the year`);
    let months = 0;
    const covered = signUp.payments.map((p) => ({ id: p.id, paidThrough: addMonths(date, (months += p.months)) }));
    if (covered.at(-1)!.paidThrough <= localDate(now, client.timezone)) return wrong("With this date their paid time would already be over");

    await tx.update(checkouts).set({ startsOn: date, renewalMovedAt: null }).where(eq(checkouts.id, signUp.checkoutId));
    for (const p of covered) await tx.update(payments).set({ paidThrough: p.paidThrough }).where(eq(payments.id, p.id));
    const [latest] = await tx.select({ paidThrough: max(payments.paidThrough) }).from(payments).where(eq(payments.clientId, clientId));
    const paidThrough = latest.paidThrough!;
    const [checkin] = await tx.select({ id: checkins.id }).from(checkins).where(eq(checkins.clientId, clientId)).limit(1);
    await tx
      .update(clients)
      .set({ paidThrough, ...(checkin ? {} : { startDate: date }), updatedAt: now })
      .where(eq(clients.id, clientId));
    await tx.insert(auditLog).values({
      action: "billing.start_date",
      entity: "client",
      entityId: clientId,
      meta: { from: signUp.startsOn, to: date, paidThrough },
    });
    return { ok: true, changed: true, paidThrough, missed: missedBy(signUp, client.timezone, now) };
  });
}

/**
 * Clients whose sign-up could have a start date but has none, and whose paid time ends within MISSING_DAYS (today
 * counted, in their time zone), soonest first, for the coach alert: the terms say the first term counts from the day
 * coaching starts, so a date he forgot to enter must not go unnoticed. Onboarding and active clients only, and none whose
 * date would be refused for a $0 payment (freeSince).
 */
export async function startDatesMissing(db: Db, now: Date): Promise<{ id: string; name: string; paidThrough: string }[]> {
  const rows = await db
    .select({ id: clients.id, name: clients.displayName, paidThrough: clients.paidThrough, timezone: clients.timezone })
    .from(clients)
    // Two days back leaves out most past ones whatever the zone; the exact day is checked below.
    .where(and(inArray(clients.status, [...ONBOARDING, "active"]), gte(clients.paidThrough, addDays(now.toISOString().slice(0, 10), -2))))
    .orderBy(clients.paidThrough, clients.displayName);
  const out: { id: string; name: string; paidThrough: string }[] = [];
  for (const c of rows) {
    const today = localDate(now, c.timezone);
    if (c.paidThrough === null || c.paidThrough < today || c.paidThrough > addDays(today, MISSING_DAYS)) continue;
    const signUp = await signUpOf(db, c, now);
    if (signUp && signUp.startsOn === null && !signUp.freeSince) out.push({ id: c.id, name: c.name, paidThrough: c.paidThrough });
  }
  return out;
}
