import { and, desc, eq, not } from "drizzle-orm";
import type Stripe from "stripe";
import { auditLog, clients, payments, subscriptions } from "../../db/schema";
import type { Db } from "../../db/types";
import { localDate } from "../checkins/schedule";
import type { EventOutcome } from "./event-types";

type SubscriptionStatus = (typeof subscriptions.$inferSelect)["status"];

/** A renewal failed and is not paid: past_due while Stripe retries it, unpaid once it has stopped. */
export const isProblem = (s: SubscriptionStatus | null) => s === "past_due" || s === "unpaid";

/** A one-off linked from Stripe: it never makes a subscription that still runs stop being the client's current one. */
export const linkedOneOff = and(eq(payments.kind, "upfront"), eq(payments.source, "linked"))!;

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
    .where(and(eq(payments.clientId, clientId), not(linkedOneOff)))
    .orderBy(desc(payments.paidAt), desc(payments.recordedAt))
    .limit(1);
  return p?.subscription ?? null;
}

/**
 * Applies one event's view of a subscription to its row, made if missing (an active row too, so an older event that
 * arrives later is known to be older). An event older than the row's last one changes nothing, as Stripe can deliver
 * out of order; one at the same time or newer moves the row's time on even when nothing else changes. Ended is final.
 * Writes the audit row only when the status changes, and only when `audit` is set: the coach alerts read those rows as
 * news, so a state read from Stripe while linking a client is not written as one. Returns the status before (null when
 * there was no row), or undefined when the event was too old or the subscription had ended.
 */
export async function applySubscription(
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

/** What the subscription handlers read of a client row, which the caller holds locked. */
export const lockedClient = { id: clients.id, timezone: clients.timezone, paidThrough: clients.paidThrough, billingLapsed: clients.billingLapsed };

type LockedClient = Pick<typeof clients.$inferSelect, keyof typeof lockedClient>;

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
