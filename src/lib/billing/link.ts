import { and, eq, inArray, ne } from "drizzle-orm";
import type Stripe from "stripe";
import { auditLog, clients, payments, subscriptions as subscriptionRows } from "../../db/schema";
import type { Db } from "../../db/types";
import { localDate } from "../checkins/schedule";
import type { Pricing } from "../site/pricing";
import { addMonths, applySubscriptionState, currentSubscription, invoicePaidThrough, invoiceSubscription, isProblem } from "./events";

/**
 * The read-only Stripe calls linking a client makes, on the coach app's own key (`coachStripe` in ./stripe); tests pass
 * fakes. Lists are read to the end. A customer or session Stripe does not have (or a deleted customer) gives null.
 */
export type CoachStripe = {
  /** Customers whose email is exactly this one. */
  customersByEmail(email: string): Promise<Stripe.Customer[]>;
  /** Customers whose name is exactly this one. */
  customersByName(name: string): Promise<Stripe.Customer[]>;
  retrieveCustomer(id: string): Promise<Stripe.Customer | null>;
  /**
   * True only when Stripe returns this customer as deleted. A customer Stripe never had (a test id under a live key, say)
   * gives false: only a real deletion lets a linked client move to another customer.
   */
  customerDeleted(id: string): Promise<boolean>;
  /** Complete checkout sessions whose payer typed this email. */
  completeSessionsByEmail(email: string): Promise<Stripe.Checkout.Session[]>;
  retrieveSession(id: string): Promise<Stripe.Checkout.Session | null>;
  /** The customer's paid invoices, each with its payments (`payments`) included. */
  paidInvoices(customerId: string): Promise<Stripe.Invoice[]>;
  /** The customer's payment intents, each with its latest charge expanded. */
  paymentIntents(customerId: string): Promise<Stripe.PaymentIntent[]>;
  /** One payment intent with its latest charge expanded. */
  retrievePaymentIntent(id: string): Promise<Stripe.PaymentIntent | null>;
  /** All the customer's subscriptions, ended ones included. */
  subscriptions(customerId: string): Promise<Stripe.Subscription[]>;
};

/** A link the coach cannot make as asked; the message is shown to the coach as it is. */
export class LinkError extends Error {
  name = "LinkError";
}

const CUSTOMER_ID = /^cus_[A-Za-z0-9]+$/;
const MAX_MONTHS = 48;

const idOf = (v: string | { id: string } | null | undefined): string | null => (typeof v === "string" ? v : v?.id ?? null);

/** A paid subscription invoice, as the webhook would record it. */
export type HistoryInvoice = {
  id: string;
  amountCents: number;
  currency: string;
  subscriptionId: string;
  /** The end of each line's service period, in Unix seconds; the latest is the invoice's paid-through. */
  lineEnds: number[];
  paidAt: Date;
};

/**
 * A payment outside any subscription: a payment intent (a Payment Link's one-off, a guest's checkout) or a paid
 * invoice with no subscription. Recorded as upfront, for the months the coach enters.
 */
export type HistoryOneOff = { id: string; amountCents: number; currency: string; paidAt: Date };

export type StripeHistory = {
  customerId: string | null;
  invoices: HistoryInvoice[];
  oneOffs: HistoryOneOff[];
  /** The customer's subscriptions with at least one paid invoice, oldest first; never an incomplete one. */
  subscriptions: Stripe.Subscription[];
};

/**
 * What a payment intent kept: null when it did not succeed or was fully refunded, else the amount received less any
 * part refunded. Reads the latest charge, which must be expanded for a refund to be seen.
 */
function keptAmount(pi: Stripe.PaymentIntent): number | null {
  if (pi.status !== "succeeded") return null;
  const kept = pi.amount_received - refundedPart(pi);
  return kept > 0 ? kept : null;
}

/** How much of a payment intent was refunded, from its latest charge (which must be expanded); all of it when refunded. */
function refundedPart(pi: Stripe.PaymentIntent): number {
  const charge = typeof pi.latest_charge === "object" ? pi.latest_charge : null;
  if (!charge) return 0;
  return charge.refunded ? pi.amount_received : charge.amount_refunded;
}

/** When a payment intent's money moved: its latest charge's time when expanded, else the intent's own. */
const paidAtOf = (pi: Stripe.PaymentIntent) => new Date((typeof pi.latest_charge === "object" && pi.latest_charge ? pi.latest_charge.created : pi.created) * 1000);

/** A guest's paid session: complete, paid and made without a customer, so it belongs to no customer's history. */
const isGuestPaid = (s: Stripe.Checkout.Session) => s.status === "complete" && s.payment_status === "paid" && !s.customer && Boolean(s.payment_intent);

/**
 * Everything to record for a link, read fresh from Stripe: the customer's paid invoices, its successful payment intents
 * that belong to no paid invoice (in this API version a payment intent no longer names its invoice, so the invoices'
 * own payments decide), the chosen guest sessions' payments, and its subscriptions. A fully refunded payment (invoice
 * or one-off) is left out; a partly refunded one counts at the amount kept. A guest session that is no longer a paid
 * guest session is refused rather than skipped, so the coach is never told a payment was linked when it was not.
 *
 * Webhook events for a customer not linked yet are acknowledged and ignored, so a payment Stripe takes between this
 * read and the link's commit (a few seconds) is not recorded by either; the next Refresh from Stripe picks it up.
 */
export async function readStripeHistory(stripe: CoachStripe, opts: { customerId: string | null; guestSessionIds: string[] }): Promise<StripeHistory> {
  const invoices: HistoryInvoice[] = [];
  const oneOffs: HistoryOneOff[] = [];
  const seen = new Set<string>();
  let subscriptions: Stripe.Subscription[] = [];
  if (opts.customerId) {
    const [paid, intents, subs] = await Promise.all([
      stripe.paidInvoices(opts.customerId),
      stripe.paymentIntents(opts.customerId),
      stripe.subscriptions(opts.customerId),
    ]);
    const intentsById = new Map(intents.map((pi) => [pi.id, pi]));
    const invoiced = new Set<string>();
    for (const inv of paid) {
      if (inv.status !== "paid") continue;
      // Without its payments the invoice's payment intent could not be told from a one-off and would be recorded twice.
      if (inv.amount_paid > 0 && !inv.payments) throw new LinkError("Stripe sent an invoice without its payments. Try again.");
      let refunded = 0;
      for (const p of inv.payments?.data ?? []) {
        const piId = idOf(p.payment.payment_intent);
        if (!piId) continue;
        invoiced.add(piId);
        const pi = intentsById.get(piId);
        if (p.status === "paid" && pi) refunded += refundedPart(pi);
      }
      seen.add(inv.id);
      const amountCents = inv.amount_paid - refunded;
      if (inv.amount_paid > 0 && amountCents <= 0) continue;
      const paidAt = new Date((inv.status_transitions?.paid_at ?? inv.created) * 1000);
      const currency = inv.currency.toUpperCase();
      const subscriptionId = invoiceSubscription(inv);
      if (subscriptionId) {
        const lineEnds = (inv.lines?.data ?? []).map((l) => l.period?.end).filter((e): e is number => typeof e === "number");
        invoices.push({ id: inv.id, amountCents, currency, subscriptionId, lineEnds, paidAt });
      } else if (amountCents > 0) {
        oneOffs.push({ id: inv.id, amountCents, currency, paidAt });
      }
    }
    for (const pi of intents) {
      if (invoiced.has(pi.id) || seen.has(pi.id)) continue;
      const kept = keptAmount(pi);
      if (kept === null) continue;
      oneOffs.push({ id: pi.id, amountCents: kept, currency: pi.currency.toUpperCase(), paidAt: paidAtOf(pi) });
      seen.add(pi.id);
    }
    const withPaidInvoice = new Set(invoices.map((i) => i.subscriptionId));
    subscriptions = subs
      .filter((s) => withPaidInvoice.has(s.id) && s.status !== "incomplete" && s.status !== "incomplete_expired")
      .sort((a, b) => a.created - b.created);
  }
  for (const sessionId of opts.guestSessionIds) {
    const session = await stripe.retrieveSession(sessionId);
    if (!session || !isGuestPaid(session)) throw new LinkError("One of the chosen guest payments is no longer a paid guest payment in Stripe. Search again.");
    const piId = idOf(session.payment_intent)!;
    if (seen.has(piId)) continue;
    const pi = await stripe.retrievePaymentIntent(piId);
    if (!pi) throw new LinkError("One of the chosen guest payments is missing in Stripe. Search again.");
    const kept = keptAmount(pi);
    if (kept === null) continue;
    oneOffs.push({ id: pi.id, amountCents: kept, currency: pi.currency.toUpperCase(), paidAt: paidAtOf(pi) });
    seen.add(pi.id);
  }
  return { customerId: opts.customerId, invoices, oneOffs, subscriptions };
}

export type FoundCustomer = {
  id: string;
  name: string | null;
  email: string | null;
  created: Date;
  paidInvoices: number;
  oneOffs: number;
  subscriptions: number;
  /** The other client this customer is linked to, or null. */
  linkedTo: { clientId: string; name: string } | null;
};

export type GuestPayment = {
  sessionId: string;
  paymentIntentId: string;
  email: string | null;
  paidAt: Date;
  /** The amount kept: net of any partial refund. */
  amountCents: number;
  currency: string;
  /** Already recorded for this client (linked before, or by the webhook). */
  recorded: boolean;
  /** Already recorded for another client, or kept unlinked for a deleted person; a link with it is refused. */
  recordedElsewhere: boolean;
};

export type StripeMatches = { customers: FoundCustomer[]; guestPayments: GuestPayment[] };

/** An email as stored and in lower case: Stripe matches emails case-sensitively, and payers type either. */
const emailForms = (email: string) => [...new Set([email, email.toLowerCase()])];

/**
 * What in Stripe may be this client's: customers with the client's email or exactly their name, the customer already
 * linked (skipped when Stripe no longer has it), and a pasted customer id (the coach's fallback when the search misses; the page also passes the customer the
 * coach picked here, so guest payments made under that customer's email are found too). Guest payments are paid
 * sessions with no customer, not fully refunded, whose payer typed the client's email or one of those customers'
 * emails. Each customer carries counts of what a link would record and the other client it is already linked to, if
 * any.
 */
export async function findStripeMatches(
  db: Db,
  stripe: CoachStripe,
  client: { id: string; email: string | null; displayName: string; stripeCustomerId: string | null },
  pastedId?: string,
): Promise<StripeMatches> {
  const pasted = pastedId?.trim() || null;
  if (pasted && !CUSTOMER_ID.test(pasted)) throw new LinkError("That isn't a Stripe customer id. It starts with cus_.");
  const found = new Map<string, Stripe.Customer>();
  const add = (list: Stripe.Customer[]) => list.forEach((c) => found.set(c.id, c));
  const email = client.email?.trim() || null;
  const name = client.displayName.trim();
  const [byEmail, byName] = await Promise.all([
    email ? Promise.all(emailForms(email).map((e) => stripe.customersByEmail(e))).then((l) => l.flat()) : [],
    name ? stripe.customersByName(name) : [],
  ]);
  add(byEmail);
  add(byName);
  const emails = new Set<string>(email ? emailForms(email) : []);
  for (const id of [client.stripeCustomerId, pasted]) {
    if (!id) continue;
    const c = found.get(id) ?? (await stripe.retrieveCustomer(id));
    if (!c) {
      if (id === pasted) throw new LinkError("No Stripe customer has that id.");
      continue;
    }
    found.set(c.id, c);
    if (c.email) emailForms(c.email).forEach((e) => emails.add(e));
  }

  const ids = [...found.keys()];
  const linked =
    ids.length === 0
      ? []
      : await db
          .select({ id: clients.id, name: clients.displayName, customer: clients.stripeCustomerId })
          .from(clients)
          .where(and(inArray(clients.stripeCustomerId, ids), ne(clients.id, client.id)));
  const customers: FoundCustomer[] = [];
  for (const c of found.values()) {
    const h = await readStripeHistory(stripe, { customerId: c.id, guestSessionIds: [] });
    const other = linked.find((l) => l.customer === c.id);
    customers.push({
      id: c.id,
      name: c.name ?? null,
      email: c.email ?? null,
      created: new Date(c.created * 1000),
      paidInvoices: h.invoices.length,
      oneOffs: h.oneOffs.length,
      subscriptions: h.subscriptions.length,
      linkedTo: other ? { clientId: other.id, name: other.name } : null,
    });
  }
  customers.sort((a, b) => a.created.getTime() - b.created.getTime());

  const sessions = new Map<string, Stripe.Checkout.Session>();
  for (const e of emails) for (const s of await stripe.completeSessionsByEmail(e)) if (isGuestPaid(s)) sessions.set(s.id, s);
  const piIds = [...sessions.values()].map((s) => idOf(s.payment_intent)!);
  const owners = new Map(
    piIds.length === 0
      ? []
      : (await db.select({ id: payments.stripeObjectId, clientId: payments.clientId }).from(payments).where(inArray(payments.stripeObjectId, piIds))).map((r) => [r.id, r.clientId]),
  );
  const guestPayments: GuestPayment[] = [];
  for (const s of sessions.values()) {
    const piId = idOf(s.payment_intent)!;
    const pi = await stripe.retrievePaymentIntent(piId);
    const kept = pi ? keptAmount(pi) : null;
    if (!pi || kept === null) continue;
    const owner = owners.get(piId);
    guestPayments.push({
      sessionId: s.id,
      paymentIntentId: piId,
      email: s.customer_details?.email ?? null,
      paidAt: paidAtOf(pi),
      amountCents: kept,
      currency: pi.currency.toUpperCase(),
      recorded: owner === client.id,
      recordedElsewhere: owner !== undefined && owner !== client.id,
    });
  }
  guestPayments.sort((a, b) => a.paidAt.getTime() - b.paidAt.getTime());
  return { customers, guestPayments };
}

/** The months a one-off of this amount likely covers at this monthly price: at least 1, at most 48. */
export function guessMonths(amountCents: number, monthlyCents: number | null): number {
  if (!monthlyCents || monthlyCents <= 0) return 1;
  return Math.min(MAX_MONTHS, Math.max(1, Math.round(amountCents / monthlyCents)));
}

/**
 * The client's monthly price, for guessing a one-off's months: the latest paid invoice of their newest subscription,
 * else the site's upfront price per month.
 */
export function monthlyGuessCents(history: StripeHistory, pricing: Pricing): number {
  const newest = history.subscriptions.at(-1);
  const latest = newest ? history.invoices.filter((i) => i.subscriptionId === newest.id).sort((a, b) => b.paidAt.getTime() - a.paidAt.getTime())[0] : undefined;
  return latest && latest.amountCents > 0 ? latest.amountCents : pricing.upfront.perMonth * 100;
}

export type PlannedPayment = {
  stripeObjectId: string;
  kind: "monthly" | "upfront";
  amountCents: number;
  currency: string;
  subscriptionId: string | null;
  paidAt: Date;
  /** Client-local date this payment covers up to. */
  paidThrough: string;
  /** The months a one-off covers; null for a subscription invoice. */
  months: number | null;
};

export type LinkPlan = {
  add: PlannedPayment[];
  /** Ids of the history's payments already recorded for this client; they are skipped. */
  alreadyRecorded: string[];
  subscriptions: Stripe.Subscription[];
  /** The client's paid-through after the link: never earlier than their current one. */
  paidThrough: string | null;
  /** One-offs to add that have no months yet, each with a guess for the coach's box. */
  needsMonths: { id: string; amountCents: number; currency: string; paidAt: Date; guess: number }[];
};

/** A payment already recorded for the client: when it was paid and the date it covered up to. */
export type RecordedPayment = { paidAt: Date; paidThrough: string };

/**
 * What a link records, worked out without touching anything. Payments are walked oldest first, each dated from the
 * time paid for by the payments made before it (those already recorded for the client and those added before it here),
 * so an older payment added on a later Refresh is not stacked on time paid for after it. A subscription invoice covers
 * up to its lines' latest period end, as the webhook dates a renewal. A one-off starts at the later of the day it was
 * paid and the time already paid for then, and covers its months from there, as an upfront block bought early does.
 * The client's current paid-through is a floor on the result: it never moves back. A one-off without months is listed
 * in needsMonths and left out of the rest.
 */
export function planLink(
  history: StripeHistory,
  recordedObjectIds: ReadonlySet<string>,
  client: { timezone: string; paidThrough: string | null },
  recorded: readonly RecordedPayment[],
  monthsById: Readonly<Record<string, number>>,
  monthlyCents: number | null,
): LinkPlan {
  type Item = { kind: "invoice"; inv: HistoryInvoice } | { kind: "oneoff"; one: HistoryOneOff };
  const items: Item[] = [...history.invoices.map((inv) => ({ kind: "invoice" as const, inv })), ...history.oneOffs.map((one) => ({ kind: "oneoff" as const, one }))];
  const paidAtOfItem = (i: Item) => (i.kind === "invoice" ? i.inv.paidAt : i.one.paidAt).getTime();
  items.sort((a, b) => paidAtOfItem(a) - paidAtOfItem(b));

  const later = (a: string | null, b: string | null) => (a && (!b || a > b) ? a : b);
  const timeline: RecordedPayment[] = [...recorded];
  /** The latest date paid for by payments made at or before this time. */
  const paidThroughAt = (at: Date) => timeline.filter((p) => p.paidAt.getTime() <= at.getTime()).reduce<string | null>((max, p) => later(max, p.paidThrough), null);
  const plan: LinkPlan = { add: [], alreadyRecorded: [], subscriptions: history.subscriptions, paidThrough: client.paidThrough, needsMonths: [] };
  for (const item of items) {
    const id = item.kind === "invoice" ? item.inv.id : item.one.id;
    if (recordedObjectIds.has(id)) {
      plan.alreadyRecorded.push(id);
      continue;
    }
    if (item.kind === "invoice") {
      const { inv } = item;
      const before = paidThroughAt(inv.paidAt);
      // invoicePaidThrough reads only the lines' period ends.
      const lines = { data: inv.lineEnds.map((end) => ({ period: { end } })) };
      const paidThrough = later(before, invoicePaidThrough({ lines } as unknown as Stripe.Invoice, client.timezone, before, inv.paidAt))!;
      timeline.push({ paidAt: inv.paidAt, paidThrough });
      plan.add.push({ stripeObjectId: inv.id, kind: "monthly", amountCents: inv.amountCents, currency: inv.currency, subscriptionId: inv.subscriptionId, paidAt: inv.paidAt, paidThrough, months: null });
      continue;
    }
    const { one } = item;
    const months = monthsById[one.id];
    if (months === undefined) {
      plan.needsMonths.push({ id: one.id, amountCents: one.amountCents, currency: one.currency, paidAt: one.paidAt, guess: guessMonths(one.amountCents, monthlyCents) });
      continue;
    }
    const paidThrough = addMonths(later(paidThroughAt(one.paidAt), localDate(one.paidAt, client.timezone))!, months);
    timeline.push({ paidAt: one.paidAt, paidThrough });
    plan.add.push({ stripeObjectId: one.id, kind: "upfront", amountCents: one.amountCents, currency: one.currency, subscriptionId: null, paidAt: one.paidAt, paidThrough, months });
  }
  plan.paidThrough = timeline.reduce<string | null>((max, p) => later(max, p.paidThrough), client.paidThrough);
  return plan;
}

/** Every payment id a history holds. */
const historyIds = (h: StripeHistory) => [...h.invoices.map((i) => i.id), ...h.oneOffs.map((o) => o.id)];

/**
 * The plan a Save would make now, for the coach's preview: from the client's current paid-through and payments, as
 * applyLink works it out under its lock. One-offs without months get the guess, and the months used are returned, so
 * the preview shows the paid-through a Save with those months writes. `recordedElsewhere` is true when a payment is
 * already recorded for another client or a deleted person, which a Save refuses; a customer linked to another client is
 * refused here as the Save refuses it.
 */
export async function previewLink(
  db: Db,
  clientId: string,
  history: StripeHistory,
  months: Readonly<Record<string, number>>,
  monthlyCents: number,
): Promise<{ plan: LinkPlan; months: Record<string, number>; currentPaidThrough: string | null; timezone: string; recordedElsewhere: boolean } | null> {
  const [client] = await db.select({ timezone: clients.timezone, paidThrough: clients.paidThrough }).from(clients).where(eq(clients.id, clientId));
  if (!client) return null;
  if (history.customerId) {
    const [other] = await db
      .select({ name: clients.displayName })
      .from(clients)
      .where(and(eq(clients.stripeCustomerId, history.customerId), ne(clients.id, clientId)));
    if (other) throw new LinkError(`That Stripe customer is already linked to ${other.name}.`);
  }
  const ids = historyIds(history);
  const owners = ids.length === 0 ? [] : await db.select({ id: payments.stripeObjectId, clientId: payments.clientId }).from(payments).where(inArray(payments.stripeObjectId, ids));
  const existing = await db.select({ paidAt: payments.paidAt, paidThrough: payments.paidThrough }).from(payments).where(eq(payments.clientId, clientId));
  const recorded = new Set(owners.map((o) => o.id));
  const asked = planLink(history, recorded, client, existing, months, monthlyCents);
  const used: Record<string, number> = { ...months };
  for (const n of asked.needsMonths) used[n.id] = n.guess;
  const plan = asked.needsMonths.length > 0 ? planLink(history, recorded, client, existing, used, monthlyCents) : asked;
  for (const id of Object.keys(used)) if (!plan.add.some((p) => p.stripeObjectId === id)) delete used[id];
  return { plan, months: used, currentPaidThrough: client.paidThrough, timezone: client.timezone, recordedElsewhere: owners.some((o) => o.clientId !== clientId) };
}

/** True for a unique violation of the Stripe customer index (drizzle may wrap the driver error). */
export function isCustomerConflict(e: unknown): boolean {
  type Err = { code?: string; constraint_name?: string; constraint?: string; message?: string; cause?: unknown };
  for (let err = e as Err | undefined, i = 0; err && i < 3; err = err.cause as Err | undefined, i++) {
    if (err.code === "23505" && `${err.constraint_name ?? err.constraint ?? err.message ?? ""}`.includes("clients_stripe_customer_id_uq")) return true;
  }
  return false;
}

export type LinkResult = {
  added: number;
  alreadyRecorded: number;
  subscriptions: number;
  paidThrough: string | null;
  customerLinked: boolean;
  /** The client's stored customer, deleted in Stripe, was replaced by the one linked here. */
  customerReplaced: boolean;
  /** A stale failed-renewal flag was cleared: the client's current subscription is not past due or unpaid. */
  lapsedCleared: boolean;
};

/**
 * Records a link in one transaction, from a history the caller has just read from Stripe (never a plan the browser
 * sent). The client row is locked as the webhook locks it, and the plan is worked out again under that lock from the
 * client's current paid-through and payments. Refused when the customer is linked to another client (also when another
 * link of it commits first), this client already has a different customer (unless that stored customer is
 * `replaceCustomerId`, which the caller has just found deleted in Stripe: then the new one replaces it), a payment is already recorded for another
 * client or a deleted person, or a one-off has no months (or months outside 1 to 48). Payments go in under the ids the
 * webhook uses (invoice id, payment intent id), with nothing done on a conflict, so a link and a webhook racing record
 * each payment once. The customer is set only when the client has none or its deleted one is replaced (a link with no
 * customer keeps a deleted one as it is), and paid-through only moves on. Each
 * subscription's current state is then applied as the webhook applies an event, at `readAt` (when Stripe was read),
 * after the payments exist, so whether it is the client's current subscription is judged with them; an event made
 * after that read and handled first is newer and wins. No subscription audit rows are written for it: the coach alerts
 * would report them as news. Last, a failed-renewal flag is cleared when the current subscription is not failing.
 */
export async function applyLink(
  db: Db,
  opts: {
    clientId: string;
    customerId: string | null;
    history: StripeHistory;
    months: Readonly<Record<string, number>>;
    now: Date;
    readAt: Date;
    replaceCustomerId?: string | null;
  },
): Promise<LinkResult> {
  const { clientId, customerId, history, months, now, readAt, replaceCustomerId = null } = opts;
  if (history.customerId !== customerId) throw new Error("history was read for another customer");
  for (const m of Object.values(months)) {
    if (!Number.isInteger(m) || m < 1 || m > MAX_MONTHS) throw new LinkError(`Months covered must be a whole number from 1 to ${MAX_MONTHS}.`);
  }
  try {
    return await db.transaction((tx) => linkInTransaction(tx, clientId, customerId, history, months, now, readAt, replaceCustomerId));
  } catch (err) {
    if (isCustomerConflict(err)) throw new LinkError("That Stripe customer is already linked to another client.");
    throw err;
  }
}

async function linkInTransaction(
  tx: Db,
  clientId: string,
  customerId: string | null,
  history: StripeHistory,
  months: Readonly<Record<string, number>>,
  now: Date,
  readAt: Date,
  replaceCustomerId: string | null,
): Promise<LinkResult> {
  const [client] = await tx
    .select({ id: clients.id, timezone: clients.timezone, paidThrough: clients.paidThrough, billingLapsed: clients.billingLapsed, customer: clients.stripeCustomerId })
    .from(clients)
    .where(eq(clients.id, clientId))
    .for("update");
  if (!client) throw new LinkError("That client no longer exists.");
  // Checked under the lock: the stored customer may have changed since the caller found it deleted (another tab linked
  // a new one). Refused then whatever was chosen, "No customer" included, as a Refresh of a live customer refuses it.
  if (replaceCustomerId && client.customer !== replaceCustomerId) {
    throw new LinkError("This client's Stripe link changed meanwhile. Close this and open Refresh again.");
  }
  const replaceable = Boolean(replaceCustomerId);
  if (customerId) {
    if (client.customer && client.customer !== customerId && !replaceable) throw new LinkError("This client is already linked to a different Stripe customer.");
    const [other] = await tx
      .select({ name: clients.displayName })
      .from(clients)
      .where(and(eq(clients.stripeCustomerId, customerId), ne(clients.id, clientId)));
    if (other) throw new LinkError(`That Stripe customer is already linked to ${other.name}.`);
  }

  const ids = historyIds(history);
  const owners = ids.length === 0 ? [] : await tx.select({ id: payments.stripeObjectId, clientId: payments.clientId }).from(payments).where(inArray(payments.stripeObjectId, ids));
  if (owners.some((o) => o.clientId !== clientId)) throw new LinkError("A payment from Stripe is already recorded for another client, or kept for a deleted person.");
  const existing = await tx.select({ paidAt: payments.paidAt, paidThrough: payments.paidThrough }).from(payments).where(eq(payments.clientId, clientId));
  const plan = planLink(history, new Set(owners.map((o) => o.id)), client, existing, months, null);
  if (plan.needsMonths.length > 0) throw new LinkError("Enter the months covered for every one-off payment.");

  let added = 0;
  for (const p of plan.add) {
    const inserted = await tx
      .insert(payments)
      .values({
        clientId,
        stripeObjectId: p.stripeObjectId,
        kind: p.kind,
        amountCents: p.amountCents,
        currency: p.currency,
        stripeSubscriptionId: p.subscriptionId,
        paidAt: p.paidAt,
        recordedAt: now,
        paidThrough: p.paidThrough,
        months: p.months,
        source: "linked",
      })
      .onConflictDoNothing()
      .returning({ id: payments.id });
    added += inserted.length;
  }

  const paidThrough = plan.paidThrough && (!client.paidThrough || plan.paidThrough > client.paidThrough) ? plan.paidThrough : null;
  const customerReplaced = Boolean(customerId && replaceable && client.customer !== customerId);
  const setCustomer = Boolean(customerId && (!client.customer || customerReplaced));
  if (paidThrough || setCustomer) {
    await tx
      .update(clients)
      .set({ ...(paidThrough ? { paidThrough } : {}), ...(setCustomer ? { stripeCustomerId: customerId } : {}), updatedAt: now })
      .where(eq(clients.id, clientId));
  }

  const lockedRow = async () =>
    (
      await tx
        .select({ id: clients.id, timezone: clients.timezone, paidThrough: clients.paidThrough, billingLapsed: clients.billingLapsed })
        .from(clients)
        .where(eq(clients.id, clientId))
    )[0];
  for (const sub of history.subscriptions) await applySubscriptionState(tx, await lockedRow(), sub, false, readAt, now, { audit: false });

  // A failed renewal flag belongs to the current subscription, as invoicePaid clears it: with the linked payments
  // recorded, a current subscription that is not failing (or a current one-off) means it is stale. A linked one-off
  // is never current (see currentSubscription), so one newer than a failing subscription keeps the flag.
  let lapsedCleared = false;
  if ((await lockedRow()).billingLapsed) {
    const current = await currentSubscription(tx, clientId);
    const [row] = current ? await tx.select({ status: subscriptionRows.status }).from(subscriptionRows).where(eq(subscriptionRows.stripeSubscriptionId, current)) : [];
    if (!isProblem(row?.status ?? null)) {
      await tx.update(clients).set({ billingLapsed: false, updatedAt: now }).where(eq(clients.id, clientId));
      lapsedCleared = true;
    }
  }

  const result: LinkResult = {
    added,
    alreadyRecorded: ids.length - added,
    subscriptions: history.subscriptions.length,
    paidThrough: paidThrough ?? client.paidThrough,
    customerLinked: setCustomer,
    customerReplaced,
    lapsedCleared,
  };
  await tx.insert(auditLog).values({
    action: "billing.linked",
    entity: "client",
    entityId: clientId,
    meta: { added: result.added, alreadyRecorded: result.alreadyRecorded, subscriptions: result.subscriptions, customerLinked: result.customerLinked, customerReplaced, lapsedCleared },
  });
  return result;
}
