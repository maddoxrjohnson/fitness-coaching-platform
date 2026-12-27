import { and, eq, inArray, ne } from "drizzle-orm";
import { auditLog, clients, payments, subscriptions as subscriptionRows } from "../../db/schema";
import type { Db } from "../../db/types";
import { isUniqueViolation } from "../../db/unique-violation";
import { LinkError, type StripeHistory } from "./link-history";
import { type LinkPlan, planLink } from "./link-plan";
import { type CountedFrom, countedFrom } from "./start-date";
import { MAX_MONTHS } from "./stripe-objects";
import { applySubscriptionState, currentSubscription, isProblem, lockedClient } from "./subscription-state";

/** Refuses a customer that is already linked to another client. */
async function refuseLinkedElsewhere(db: Db, customerId: string, clientId: string): Promise<void> {
  const [other] = await db
    .select({ name: clients.displayName })
    .from(clients)
    .where(and(eq(clients.stripeCustomerId, customerId), ne(clients.id, clientId)));
  if (other) throw new LinkError(`That Stripe customer is already linked to ${other.name}.`);
}

/**
 * The history as it counts for a client with a start date the coach entered (./start-date): without the $0 invoice Stripe
 * made when their renewal was moved (moveRenewal, ./move-renewal), as nothing was bought with it, and with the
 * subscriptions whose payments still count from that date, not by Stripe's periods. Anyone else's is as Stripe has it.
 */
async function withStartDates(db: Db, clientId: string, history: StripeHistory): Promise<{ history: StripeHistory; counting: Map<string, CountedFrom> }> {
  const dated = new Map<string, CountedFrom>();
  for (const id of new Set(history.invoices.map((i) => i.subscriptionId))) {
    const start = await countedFrom(db, clientId, id);
    if (start) dated.set(id, start);
  }
  return {
    history: { ...history, invoices: history.invoices.filter((i) => !(i.movedRenewal && dated.has(i.subscriptionId))) },
    counting: new Map([...dated].filter(([, start]) => start.waiting)),
  };
}

/**
 * What is already recorded, as planLink needs it: the ids of the history's payments (`ids`) recorded for anyone, whether
 * one of them is another client's or a deleted person's, and this client's own payments.
 */
async function alreadyIn(db: Db, clientId: string, history: StripeHistory) {
  const ids = [...history.invoices.map((i) => i.id), ...history.oneOffs.map((o) => o.id)];
  const owners = ids.length === 0 ? [] : await db.select({ id: payments.stripeObjectId, clientId: payments.clientId }).from(payments).where(inArray(payments.stripeObjectId, ids));
  const own = await db.select({ paidAt: payments.paidAt, paidThrough: payments.paidThrough }).from(payments).where(eq(payments.clientId, clientId));
  return { ids, recorded: new Set(owners.map((o) => o.id)), elsewhere: owners.some((o) => o.clientId !== clientId), own };
}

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
  read: StripeHistory,
  months: Readonly<Record<string, number>>,
  monthlyCents: number,
): Promise<{ plan: LinkPlan; months: Record<string, number>; currentPaidThrough: string | null; timezone: string; recordedElsewhere: boolean } | null> {
  const [client] = await db.select({ timezone: clients.timezone, paidThrough: clients.paidThrough }).from(clients).where(eq(clients.id, clientId));
  if (!client) return null;
  const { history, counting } = await withStartDates(db, clientId, read);
  if (history.customerId) await refuseLinkedElsewhere(db, history.customerId, clientId);
  const { recorded, elsewhere, own } = await alreadyIn(db, clientId, history);
  const asked = planLink(history, recorded, client, own, months, monthlyCents, counting);
  const used: Record<string, number> = { ...months };
  for (const n of asked.needsMonths) used[n.id] = n.guess;
  const plan = asked.needsMonths.length > 0 ? planLink(history, recorded, client, own, used, monthlyCents, counting) : asked;
  for (const id of Object.keys(used)) if (!plan.add.some((p) => p.stripeObjectId === id)) delete used[id];
  return { plan, months: used, currentPaidThrough: client.paidThrough, timezone: client.timezone, recordedElsewhere: elsewhere };
}

/** Two saves at once: the second broke the Stripe customer index. */
export const isCustomerConflict = (e: unknown) => isUniqueViolation(e, "clients_stripe_customer_id_uq");

type LinkToSave = {
  clientId: string;
  customerId: string | null;
  history: StripeHistory;
  months: Readonly<Record<string, number>>;
  now: Date;
  readAt: Date;
  replaceCustomerId?: string | null;
};

type LinkResult = {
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
export async function applyLink(db: Db, link: LinkToSave): Promise<LinkResult> {
  if (link.history.customerId !== link.customerId) throw new Error("history was read for another customer");
  for (const m of Object.values(link.months)) {
    if (!Number.isInteger(m) || m < 1 || m > MAX_MONTHS) throw new LinkError(`Months covered must be a whole number from 1 to ${MAX_MONTHS}.`);
  }
  try {
    return await db.transaction((tx) => linkInTransaction(tx, link));
  } catch (err) {
    if (isCustomerConflict(err)) throw new LinkError("That Stripe customer is already linked to another client.");
    throw err;
  }
}

async function linkInTransaction(tx: Db, { clientId, customerId, history: read, months, now, readAt, replaceCustomerId }: LinkToSave): Promise<LinkResult> {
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
    await refuseLinkedElsewhere(tx, customerId, clientId);
  }

  const { history, counting } = await withStartDates(tx, clientId, read);
  const { ids, recorded, elsewhere, own } = await alreadyIn(tx, clientId, history);
  if (elsewhere) throw new LinkError("A payment from Stripe is already recorded for another client, or kept for a deleted person.");
  const plan = planLink(history, recorded, client, own, months, null, counting);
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

  const lockedRow = async () => (await tx.select(lockedClient).from(clients).where(eq(clients.id, clientId)))[0];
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
