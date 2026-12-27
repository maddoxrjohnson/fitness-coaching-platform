import { and, desc, eq, gt, gte, inArray, isNotNull, isNull, not, or } from "drizzle-orm";
import { clients, payments, subscriptions } from "../../db/schema";
import type { Db } from "../../db/types";
import { addDays, localDate } from "../checkins/schedule";
import { ONBOARDING, hasEnded } from "../clients/stage-labels";
import { type BillingInput, type BillingState, billingStateAt, endedOrCancelling } from "./state";
import { renewingPlans } from "./renewing";
import { type StartDate, startDateOf } from "./start-date";
import { stripeCustomerUrl, stripeSubscriptionUrl } from "./stripe";
import { linkedOneOff } from "./subscription-state";

type ClientBilling = { paidThrough: string | null; billingLapsed: boolean; timezone: string };

type SubscriptionRow = typeof subscriptions.$inferSelect;

type CurrentPayment = { kind: "monthly" | "upfront"; subscription: string | null };

/**
 * Each client's current payment (kind and subscription): their latest payment by paid-at, except when that is a
 * one-off linked from Stripe while a subscription is still running (Maddox, 13 Dec 2026: a live subscription sets the
 * plan, price and state, so a later cancel or failed renewal still shows). Then linked one-offs are skipped and the
 * usual rule applies to the rest: the latest other payment wins if it belongs to a running subscription. Running: its
 * row is active, past due or unpaid, or cancelling on a client-local date not yet passed (with no end date, the
 * paid-through date, as billingState reads it). A subscription with no row never overrides, and neither does one an
 * upfront checkout on the site replaced (that checkout is then the latest other payment; see sessionPaid in
 * ./session-events). The other way round, a subscription that no longer runs gives way to what the client still has:
 * another subscription that runs (one with no row counts, as in ./renewing), or a payment made once that their last day
 * paid for comes from. A monthly plan that renewed once more after they bought 6 months, say, and was then cancelled:
 * their coaching is not over. Of several the latest payment wins, a linked one-off last, as above.
 * The lapsed flag follows the webhook's own "current subscription" (currentSubscription in ./subscription-state), which
 * skips linked one-offs the same way but keeps a subscription that no longer runs, so the flag can still be cleared when
 * it ends; billingState doesn't read the flag, so the two meanings never show different states.
 */
export async function currentPayments(db: Db, rows: (ClientBilling & { id: string })[], now: Date) {
  const out = new Map<string, CurrentPayment>();
  if (rows.length === 0) return out;
  const ids = rows.map((r) => r.id);
  const latest = await db
    .selectDistinctOn([payments.clientId], {
      clientId: payments.clientId,
      kind: payments.kind,
      subscription: payments.stripeSubscriptionId,
      source: payments.source,
      status: subscriptions.status,
      endsOn: subscriptions.endsOn,
    })
    .from(payments)
    .leftJoin(subscriptions, eq(subscriptions.stripeSubscriptionId, payments.stripeSubscriptionId))
    .where(inArray(payments.clientId, ids))
    .orderBy(payments.clientId, desc(payments.paidAt), desc(payments.recordedAt));
  for (const r of latest) if (r.clientId) out.set(r.clientId, { kind: r.kind, subscription: r.subscription });
  const byId = new Map(rows.map((r) => [r.id, r]));
  /** Whether a payment's subscription has ended, or was set to end on a day now past. */
  const over = (r: { clientId: string | null; status: SubscriptionRow["status"] | null; endsOn: string | null }) => {
    if (r.status !== "cancelling") return r.status === "ended";
    const c = byId.get(r.clientId!)!;
    const endsOn = r.endsOn ?? c.paidThrough;
    return !endsOn || endsOn < localDate(now, c.timezone);
  };
  const overLast = latest.filter((r) => r.kind === "monthly" && over(r)).map((r) => r.clientId!);
  if (overLast.length > 0) {
    const rest = await db
      .select({ clientId: payments.clientId, kind: payments.kind, subscription: payments.stripeSubscriptionId, status: subscriptions.status, endsOn: subscriptions.endsOn })
      .from(payments)
      .innerJoin(clients, eq(clients.id, payments.clientId))
      .leftJoin(subscriptions, eq(subscriptions.stripeSubscriptionId, payments.stripeSubscriptionId))
      .where(and(inArray(clients.id, overLast), or(isNotNull(payments.stripeSubscriptionId), and(eq(payments.kind, "upfront"), eq(payments.paidThrough, clients.paidThrough)))))
      // The one that wins comes last.
      .orderBy(desc(linkedOneOff), payments.paidAt, payments.recordedAt);
    for (const r of rest) if (!over(r)) out.set(r.clientId!, { kind: r.kind, subscription: r.subscription });
  }
  const linkedLast = latest.filter((r) => r.kind === "upfront" && r.source === "linked" && r.clientId).map((r) => r.clientId!);
  if (linkedLast.length === 0) return out;
  const others = await db
    .selectDistinctOn([payments.clientId], {
      clientId: payments.clientId,
      kind: payments.kind,
      subscription: payments.stripeSubscriptionId,
      status: subscriptions.status,
      endsOn: subscriptions.endsOn,
    })
    .from(payments)
    .leftJoin(subscriptions, eq(subscriptions.stripeSubscriptionId, payments.stripeSubscriptionId))
    .where(and(inArray(payments.clientId, linkedLast), not(linkedOneOff)))
    .orderBy(payments.clientId, desc(payments.paidAt), desc(payments.recordedAt));
  for (const r of others) if (r.clientId && r.subscription && r.status && !over(r)) out.set(r.clientId, { kind: r.kind, subscription: r.subscription });
  return out;
}

async function subscriptionStates(db: Db, ids: string[]) {
  if (ids.length === 0) return new Map<string, BillingInput["subscription"]>();
  const rows = await db
    .select({ id: subscriptions.stripeSubscriptionId, status: subscriptions.status, endsOn: subscriptions.endsOn })
    .from(subscriptions)
    .where(inArray(subscriptions.stripeSubscriptionId, ids));
  return new Map(rows.map((r) => [r.id, { status: r.status, endsOn: r.endsOn }]));
}

/** The billing state of each given client on `now`, keyed by client id. */
async function statesOf(db: Db, rows: (ClientBilling & { id: string })[], now: Date): Promise<Map<string, { state: BillingState; plan: BillingInput["plan"]; subscription: string | null }>> {
  const latest = await currentPayments(db, rows, now);
  const subIds = [...latest.values()].map((p) => p.subscription).filter((s): s is string => Boolean(s));
  const subs = await subscriptionStates(db, subIds);
  return new Map(
    rows.map((c) => {
      const pay = latest.get(c.id);
      const input: BillingInput = {
        paidThrough: c.paidThrough,
        billingLapsed: c.billingLapsed,
        plan: pay?.kind ?? null,
        subscription: pay?.subscription ? subs.get(pay.subscription) ?? null : null,
      };
      return [c.id, { state: billingStateAt(input, now, c.timezone), plan: input.plan, subscription: pay?.subscription ?? null }];
    }),
  );
}

/**
 * Whether the client has a plan that still runs: the one the Billing panel shows is paid, cancelling on a date not yet
 * passed, or has a payment problem (Stripe has not ended it), or Stripe still renews another one behind it.
 */
export async function planStillRuns(db: Db, clientId: string, now: Date): Promise<boolean> {
  const [c] = await db
    .select({ id: clients.id, paidThrough: clients.paidThrough, billingLapsed: clients.billingLapsed, timezone: clients.timezone })
    .from(clients)
    .where(eq(clients.id, clientId));
  if (!c) return false;
  const { state } = (await statesOf(db, [c], now)).get(c.id)!;
  if (state.kind !== "none" && state.kind !== "ended") return true;
  return (await renewingPlans(db, clientId)).length > 0;
}

export type BillingAlertClient = { id: string; name: string };
type BillingAlerts = { problems: BillingAlertClient[]; endedOrCancelling: BillingAlertClient[] };

/** Stages the banner counts: onboarding, active and lapsed. Applied and archived clients are left out. */
const COUNTED = [...ONBOARDING, "active", "lapsed"] as const;
/**
 * Stages whose ended plan the banner names. Moving a client to lapsed is the coach marking the plan's end as dealt
 * with, so it silences "ended"; a lapsed client's payment problem or cancelling plan still counts.
 */
const ENDED_COUNTED: readonly string[] = [...ONBOARDING, "active"];

/**
 * The clients the coach banner names: those with a payment problem, and those whose plan has ended or is cancelling.
 * Only clients at an onboarding, active or lapsed stage (ended: onboarding or active only), and only those with
 * billing data. Ordered by name.
 */
export async function billingAlerts(db: Db, now: Date): Promise<BillingAlerts> {
  const rows = await db
    .select({
      id: clients.id,
      name: clients.displayName,
      status: clients.status,
      paidThrough: clients.paidThrough,
      billingLapsed: clients.billingLapsed,
      timezone: clients.timezone,
    })
    .from(clients)
    .where(and(inArray(clients.status, [...COUNTED]), or(isNotNull(clients.paidThrough), eq(clients.billingLapsed, true))))
    .orderBy(clients.displayName);
  const states = await statesOf(db, rows, now);
  const problems: BillingAlertClient[] = [];
  const ending: BillingAlertClient[] = [];
  for (const c of rows) {
    const s = states.get(c.id)?.state;
    if (s?.kind === "payment_problem") problems.push({ id: c.id, name: c.name });
    else if (s && endedOrCancelling(s) && (s.kind === "cancelling" || ENDED_COUNTED.includes(c.status))) ending.push({ id: c.id, name: c.name });
  }
  return { problems, endedOrCancelling: ending };
}

/** How long before a term paid once runs out the coach is told, in days. */
const TERM_ENDING_DAYS = 7;

/** Whether a payment that is not the subscription's own covers the client up to `paidThrough`. */
async function paidOutside(db: Db, clientId: string, subscription: string, paidThrough: string): Promise<boolean> {
  const own = eq(payments.stripeSubscriptionId, subscription);
  const [row] = await db
    .select({ id: payments.id })
    .from(payments)
    .where(and(eq(payments.clientId, clientId), eq(payments.paidThrough, paidThrough), or(isNull(payments.stripeSubscriptionId), not(own))))
    .limit(1);
  return row !== undefined;
}

/**
 * Clients whose paid time runs out within TERM_ENDING_DAYS (today counted, in their time zone) with nothing to renew it,
 * soonest first, for the coach alert: he writes to them himself. That is a term paid once, or time paid for outside a
 * plan that stops before it. A plan that stops inside its own term, with nothing else paid for, is not named: the coach
 * was told when it was cancelled. Onboarding and active clients only (ENDED_COUNTED), and never one with a plan Stripe
 * still renews behind the one shown.
 */
export async function termsEnding(db: Db, now: Date): Promise<{ id: string; name: string; paidThrough: string }[]> {
  const rows = await db
    .select({ id: clients.id, name: clients.displayName, paidThrough: clients.paidThrough, billingLapsed: clients.billingLapsed, timezone: clients.timezone })
    .from(clients)
    // Two days back leaves out most past ones whatever the zone; the exact day is checked below.
    .where(and(inArray(clients.status, [...ONBOARDING, "active"]), gte(clients.paidThrough, addDays(now.toISOString().slice(0, 10), -2))))
    .orderBy(clients.paidThrough, clients.displayName);
  const due = rows.filter((c) => {
    const today = localDate(now, c.timezone);
    return c.paidThrough !== null && c.paidThrough >= today && c.paidThrough <= addDays(today, TERM_ENDING_DAYS);
  });
  const current = await currentPayments(db, due, now);
  const subs = await subscriptionStates(db, [...current.values()].flatMap((p) => p.subscription ?? []));
  const out: { id: string; name: string; paidThrough: string }[] = [];
  for (const c of due) {
    const pay = current.get(c.id);
    const sub = pay?.subscription ? subs.get(pay.subscription) : null;
    const stopsBefore = (sub?.status === "ended" || sub?.status === "cancelling") && sub.endsOn !== null && sub.endsOn < c.paidThrough!;
    if (pay?.kind !== "upfront" && !(stopsBefore && (await paidOutside(db, c.id, pay!.subscription!, c.paidThrough!)))) continue;
    if ((await renewingPlans(db, c.id)).length > 0) continue;
    out.push({ id: c.id, name: c.name, paidThrough: c.paidThrough! });
  }
  return out;
}

export type BillingPanel = {
  plan: "monthly" | "upfront" | null;
  paidThrough: string | null;
  state: BillingState;
  /** The latest five, newest first. `paidOn` is the client-local date. */
  payments: { id: string; paidOn: string; kind: "monthly" | "upfront"; months: number | null; amountCents: number; currency: string }[];
  /** The customer in the Stripe dashboard; null when the client has no Stripe customer. */
  stripeUrl: string | null;
  /**
   * What the client pays, from their latest payment that took money (a free trial's $0 invoice says nothing about the
   * price), on their current subscription while one runs (see currentPayments), else of the plan's kind (a plan that
   * renews is never priced by a one-off, nor one paid once by a renewal): the amount every so many months for one that
   * renews (1 when not recorded, as only monthly plans are that old), or the amount and the months it covers for one paid
   * once (months null when not recorded). Null with no such payment.
   */
  price: { amountCents: number; currency: string; everyMonths: number } | { amountCents: number; currency: string; months: number | null } | null;
  /**
   * Which Stripe button the panel offers: "link" while the client has no Stripe customer and no payment linked from
   * Stripe, "refresh" once either exists (a Refresh keeps the customer already linked).
   */
  stripeAction: "link" | "refresh";
  /**
   * Set when Stripe still renews a plan other than the one shown: every plan that still renews, oldest payment
   * first. More than one, or one behind a plan paid once, means the client pays twice. Just one, while the renewing plan
   * shown is set to cancel, is the plan they have left (shown itself once the other has ended). For a client at Lapsed or
   * Archived, every plan that still renews, the one shown too (see `endedStage`). Empty otherwise.
   */
  renewing: { id: string; paidOn: string; url: string | null; shown: boolean; failing: boolean }[];
  /** The stage, when it says coaching has ended: a plan in `renewing` then charges someone the coach no longer coaches. */
  endedStage: "lapsed" | "archived" | null;
  /** The start date the coach may enter for their sign-up (./start-date); null for a client who gets no such field. */
  start: StartDate | null;
};

/**
 * What the client page's Billing panel shows, for every client (with no billing data its state is none, so the coach
 * can link the client to Stripe from it); null only when there is no such client. The Stripe link is built here on the
 * server; the key never leaves it.
 */
export async function getBillingPanel(db: Db, clientId: string, now: Date): Promise<BillingPanel | null> {
  const [c] = await db
    .select({ id: clients.id, paidThrough: clients.paidThrough, billingLapsed: clients.billingLapsed, timezone: clients.timezone, customer: clients.stripeCustomerId, stage: clients.status })
    .from(clients)
    .where(eq(clients.id, clientId));
  if (!c) return null;
  const recent = await db
    .select({ id: payments.id, paidAt: payments.paidAt, kind: payments.kind, months: payments.months, amountCents: payments.amountCents, currency: payments.currency })
    .from(payments)
    .where(eq(payments.clientId, clientId))
    .orderBy(desc(payments.paidAt), desc(payments.recordedAt))
    .limit(5);
  const [linked] = await db
    .select({ id: payments.id })
    .from(payments)
    .where(and(eq(payments.clientId, clientId), eq(payments.source, "linked")))
    .limit(1);
  const { state, plan, subscription } = (await statesOf(db, [c], now)).get(c.id)!;
  const lastPaid = (onSubscription: string | null) =>
    db
      .select({ kind: payments.kind, amountCents: payments.amountCents, currency: payments.currency, months: payments.months })
      .from(payments)
      .where(
        and(
          eq(payments.clientId, clientId),
          gt(payments.amountCents, 0),
          onSubscription ? eq(payments.stripeSubscriptionId, onSubscription) : undefined,
          plan ? eq(payments.kind, plan) : undefined,
        ),
      )
      .orderBy(desc(payments.paidAt), desc(payments.recordedAt))
      .limit(1);
  // A renewing plan is priced by its own subscription's latest paid invoice, so a later linked one-off doesn't price it.
  // A $0 trial invoice says nothing about the price: with no paid one on the subscription, the client's latest paid
  // payment of the plan's kind counts (any subscription's for a renewing plan, never a one-off), else there is no price.
  let [last] = plan === "monthly" && subscription ? await lastPaid(subscription) : [];
  if (!last) [last] = await lastPaid(null);
  const renewing = (await renewingPlans(db, clientId)).map((p) => ({
    id: p.subscription,
    paidOn: localDate(p.lastPaidAt, c.timezone),
    url: stripeSubscriptionUrl(p.subscription),
    shown: p.subscription === subscription,
    failing: p.failing,
  }));
  const endedStage = hasEnded(c.stage) ? c.stage : null;
  return {
    plan,
    paidThrough: c.paidThrough,
    state,
    payments: recent.map((p) => ({ id: p.id, paidOn: localDate(p.paidAt, c.timezone), kind: p.kind, months: p.months, amountCents: p.amountCents, currency: p.currency })),
    stripeUrl: c.customer ? stripeCustomerUrl(c.customer) : null,
    price: !last
      ? null
      : last.kind === "monthly"
        ? { amountCents: last.amountCents, currency: last.currency, everyMonths: last.months ?? 1 }
        : { amountCents: last.amountCents, currency: last.currency, months: last.months },
    stripeAction: c.customer || linked ? "refresh" : "link",
    renewing: endedStage || renewing.some((p) => !p.shown) ? renewing : [],
    endedStage,
    start: await startDateOf(db, c, now),
  };
}
