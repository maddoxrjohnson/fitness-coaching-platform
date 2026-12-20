import { and, desc, eq, gt, inArray, isNotNull, not, or } from "drizzle-orm";
import { clients, payments, subscriptions } from "../../db/schema";
import type { Db } from "../../db/types";
import { localDate } from "../checkins/schedule";
import { ONBOARDING } from "../clients/stage-labels";
import { type BillingInput, type BillingState, billingStateAt, endedOrCancelling } from "./state";
import { renewingPlans } from "./renewing";
import { stripeCustomerUrl, stripeSubscriptionUrl } from "./stripe";

type ClientBilling = { paidThrough: string | null; billingLapsed: boolean; timezone: string };

type CurrentPayment = { kind: "monthly" | "upfront"; subscription: string | null };

/**
 * Each client's current payment (kind and subscription): their latest payment by paid-at, except when that is a
 * one-off linked from Stripe while a subscription is still running (Maddox, 13 Dec 2026: a live subscription sets the
 * plan, price and state, so a later cancel or failed renewal still shows). Then linked one-offs are skipped and the
 * usual rule applies to the rest: the latest other payment wins if it belongs to a running subscription. Running: its
 * row is active, past due or unpaid, or cancelling on a client-local date not yet passed (with no end date, the
 * paid-through date, as billingState reads it). A subscription with no row never overrides, and neither does one an
 * upfront checkout on the site replaced (that checkout is then the latest other payment; see sessionPaid in ./events).
 * The lapsed flag follows the webhook's own "current subscription" (events.ts currentSubscription), which skips linked
 * one-offs the same way but keeps a subscription that no longer runs, so the flag can still be cleared when it ends;
 * billingState doesn't read the flag, so the two meanings never show different states.
 */
export async function currentPayments(db: Db, rows: (ClientBilling & { id: string })[], now: Date) {
  const out = new Map<string, CurrentPayment>();
  if (rows.length === 0) return out;
  const ids = rows.map((r) => r.id);
  const latest = await db
    .selectDistinctOn([payments.clientId], { clientId: payments.clientId, kind: payments.kind, subscription: payments.stripeSubscriptionId, source: payments.source })
    .from(payments)
    .where(inArray(payments.clientId, ids))
    .orderBy(payments.clientId, desc(payments.paidAt), desc(payments.recordedAt));
  for (const r of latest) if (r.clientId) out.set(r.clientId, { kind: r.kind, subscription: r.subscription });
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
    .where(and(inArray(payments.clientId, linkedLast), not(and(eq(payments.kind, "upfront"), eq(payments.source, "linked"))!)))
    .orderBy(payments.clientId, desc(payments.paidAt), desc(payments.recordedAt));
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const r of others) {
    const c = r.clientId ? byId.get(r.clientId) : undefined;
    if (!c || !r.subscription || !r.status || r.status === "ended") continue;
    if (r.status === "cancelling") {
      const endsOn = r.endsOn ?? c.paidThrough;
      if (!endsOn || endsOn < localDate(now, c.timezone)) continue;
    }
    out.set(c.id, { kind: r.kind, subscription: r.subscription });
  }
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
export type BillingAlerts = { problems: BillingAlertClient[]; endedOrCancelling: BillingAlertClient[] };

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

export type BillingPanel = {
  plan: "monthly" | "upfront" | null;
  paidThrough: string | null;
  state: BillingState;
  /** The latest five, newest first. `paidOn` is the client-local date. */
  payments: { id: string; paidOn: string; kind: "monthly" | "upfront"; amountCents: number; currency: string }[];
  /** The customer in the Stripe dashboard; null when the client has no Stripe customer. */
  stripeUrl: string | null;
  /**
   * What the client pays, from their latest payment that took money (a free trial's $0 invoice says nothing about the
   * price), on their current subscription while one runs (see currentPayments), else of the plan's kind (a monthly plan
   * is never priced by a one-off, nor an upfront one by a monthly payment): per month for a monthly one, or the amount
   * and the months it covers for an upfront one (months null when not recorded). Null with no such payment.
   */
  price: { amountCents: number; currency: string; per: "month" } | { amountCents: number; currency: string; months: number | null } | null;
  /**
   * Which Stripe button the panel offers: "link" while the client has no Stripe customer and no payment linked from
   * Stripe, "refresh" once either exists (a Refresh keeps the customer already linked).
   */
  stripeAction: "link" | "refresh";
  /**
   * Set when Stripe still renews a monthly plan other than the one shown: every plan that still renews, oldest payment
   * first. More than one, or one behind an upfront plan, means the client pays twice. Just one, while the monthly plan
   * shown has ended or is set to cancel, is the plan they have left (the shown one follows the latest payment, so this
   * lasts until that plan next renews). Empty otherwise.
   */
  renewing: { id: string; paidOn: string; url: string | null; shown: boolean; failing: boolean }[];
};

/**
 * What the client page's Billing panel shows, for every client (with no billing data its state is none, so the coach
 * can link the client to Stripe from it); null only when there is no such client. The Stripe link is built here on the
 * server; the key never leaves it.
 */
export async function getBillingPanel(db: Db, clientId: string, now: Date): Promise<BillingPanel | null> {
  const [c] = await db
    .select({ id: clients.id, paidThrough: clients.paidThrough, billingLapsed: clients.billingLapsed, timezone: clients.timezone, customer: clients.stripeCustomerId })
    .from(clients)
    .where(eq(clients.id, clientId));
  if (!c) return null;
  const recent = await db
    .select({ id: payments.id, paidAt: payments.paidAt, kind: payments.kind, amountCents: payments.amountCents, currency: payments.currency })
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
  // A monthly plan is priced by its own subscription's latest paid invoice, so a later linked one-off doesn't price it.
  // A $0 trial invoice says nothing about the price: with no paid one on the subscription, the client's latest paid
  // payment of the plan's kind counts (any subscription's for a monthly plan, never a one-off), else there is no price.
  let [last] = plan === "monthly" && subscription ? await lastPaid(subscription) : [];
  if (!last) [last] = await lastPaid(null);
  const renewing = (await renewingPlans(db, clientId)).map((p) => ({
    id: p.subscription,
    paidOn: localDate(p.lastPaidAt, c.timezone),
    url: stripeSubscriptionUrl(p.subscription),
    shown: p.subscription === subscription,
    failing: p.failing,
  }));
  return {
    plan,
    paidThrough: c.paidThrough,
    state,
    payments: recent.map((p) => ({ id: p.id, paidOn: localDate(p.paidAt, c.timezone), kind: p.kind, amountCents: p.amountCents, currency: p.currency })),
    stripeUrl: c.customer ? stripeCustomerUrl(c.customer) : null,
    price: !last
      ? null
      : last.kind === "monthly"
        ? { amountCents: last.amountCents, currency: last.currency, per: "month" }
        : { amountCents: last.amountCents, currency: last.currency, months: last.months },
    stripeAction: c.customer || linked ? "refresh" : "link",
    renewing: renewing.some((p) => !p.shown) ? renewing : [],
  };
}
