import { and, eq, isNotNull, isNull, max } from "drizzle-orm";
import { checkouts, clients, payments } from "../../db/schema";
import type { Db } from "../../db/types";
import { localDate, zonedInstant } from "../checkins/schedule";
import { errorFields } from "../log/error-fields";
import type { StripeCalls } from "./event-types";

// Stripe's side of a start date the coach entered (saveStartDate, ./start-date): a plan that renews must next charge when
// the paid time counted from that date ends. The daily cron does it (src/lib/cron-purge.ts), as the coach app's Stripe key
// is read-only.

/** The hour of the day, on the client's clock, a moved renewal is charged: noon is on the same date whatever DST does. */
const RENEWAL_HOUR = 12;

/** The hour, UTC, of the daily job that moves renewals: the public project's cron in vercel.ts. */
export const MOVE_HOUR_UTC = 9;

/** The next time the daily job runs after `now`. */
export function nextMoveRun(now: Date): Date {
  const run = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), MOVE_HOUR_UTC));
  return run > now ? run : new Date(run.getTime() + 86_400_000);
}

/** How far a period may start after its own payment, for clocks that differ; a later start means it is not paid yet. */
const PAID_SLACK_MS = 3_600_000;

/** Paid checkouts with a plan that renews and a start date Stripe does not follow yet. */
const waiting = and(
  eq(checkouts.status, "paid"),
  isNotNull(checkouts.clientId),
  isNotNull(checkouts.stripeSubscriptionId),
  isNotNull(checkouts.startsOn),
  isNull(checkouts.renewalMovedAt),
);

/** The last day this client has paid for on one subscription; null with no payment on it. */
export async function subscriptionPaidThrough(db: Db, clientId: string, subscription: string): Promise<string | null> {
  const [row] = await db
    .select({ last: max(payments.paidThrough) })
    .from(payments)
    .where(and(eq(payments.clientId, clientId), eq(payments.stripeSubscriptionId, subscription)));
  return row?.last ?? null;
}

type Renewal = { checkoutId: string; clientId: string; subscription: string; startsOn: string; target: string };

/**
 * Marks a renewal as following its start date, if that date and the paid time it was worked out from still hold; true
 * when they do. When they changed while Stripe was asked, it waits for the next run instead, even if another run marked it
 * meanwhile, as Stripe may now hold the older date. Locks the checkout, then the client, as saveStartDate and the webhook do.
 */
function markMoved(db: Db, r: Renewal, now: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [checkout] = await tx.select({ startsOn: checkouts.startsOn }).from(checkouts).where(eq(checkouts.id, r.checkoutId)).for("update");
    if (!checkout) return false;
    await tx.select({ id: clients.id }).from(clients).where(eq(clients.id, r.clientId)).for("update");
    const same = checkout.startsOn === r.startsOn && (await subscriptionPaidThrough(tx, r.clientId, r.subscription)) === r.target;
    await tx.update(checkouts).set({ renewalMovedAt: same ? now : null }).where(eq(checkouts.id, r.checkoutId));
    return same;
  });
}

/**
 * Moves a renewing plan's next charge to the last day paid for, at noon on the client's clock; true when it is settled
 * (moved, or nothing to move) and marked so. Safe to run again: the same date changes nothing in Stripe. Left for a later
 * run (false):
 * - a plan whose renewal failed, or that is not active for another reason;
 * - a period with no payment recorded for it yet: Stripe starts it about an hour before it charges the renewal, whose
 *   months the date would leave out;
 * - a date that is not in the future, which Stripe refuses: it charges on the date it has, and that renewal's months then
 *   move the date on (invoicePaid, ./subscription-events).
 * A failed call throws, with nothing marked. Stripe is never called inside a database transaction.
 */
export async function moveRenewal(db: Db, stripe: StripeCalls, checkoutId: string, now: Date): Promise<boolean> {
  const [row] = await db
    .select({ clientId: checkouts.clientId, subscription: checkouts.stripeSubscriptionId, startsOn: checkouts.startsOn, timezone: clients.timezone })
    .from(checkouts)
    .innerJoin(clients, eq(clients.id, checkouts.clientId))
    .where(and(eq(checkouts.id, checkoutId), waiting));
  if (!row?.clientId || !row.subscription || !row.startsOn) return false;
  const target = await subscriptionPaidThrough(db, row.clientId, row.subscription);
  if (!target) return false;
  const renewal: Renewal = { checkoutId, clientId: row.clientId, subscription: row.subscription, startsOn: row.startsOn, target };

  const sub = await stripe.retrieveSubscription(row.subscription);
  if (!sub || sub.status === "canceled" || sub.status === "incomplete_expired") return markMoved(db, renewal, now);
  if (sub.status !== "active" && sub.status !== "trialing") return false;
  const items = sub.items?.data ?? [];
  if (items.length === 0) return false;
  const latest = (key: "current_period_start" | "current_period_end") => new Date(Math.max(...items.map((i) => i[key])) * 1000);
  // A trialing period is one already moved, which nothing was charged for.
  if (sub.status === "active") {
    const [paid] = await db
      .select({ last: max(payments.paidAt) })
      .from(payments)
      .where(and(eq(payments.clientId, row.clientId), eq(payments.stripeSubscriptionId, row.subscription)));
    if (!paid?.last || latest("current_period_start").getTime() > paid.last.getTime() + PAID_SLACK_MS) return false;
  }
  if (localDate(latest("current_period_end"), row.timezone) !== target) {
    const at = zonedInstant(target, RENEWAL_HOUR, row.timezone);
    if (at <= now) return false;
    await stripe.setTrialEnd(row.subscription, at);
  }
  return markMoved(db, renewal, now);
}

/**
 * The daily cron's run over every renewal still waiting; returns how many were settled. Each on its own, so one that fails
 * never keeps the others waiting; the first failure is thrown once all were tried, for the cron to log and record, and
 * any other is logged here.
 */
export async function moveRenewals(db: Db, stripe: StripeCalls, now: Date): Promise<number> {
  const rows = await db.select({ id: checkouts.id }).from(checkouts).where(waiting).orderBy(checkouts.paidAt);
  const failures: unknown[] = [];
  let settled = 0;
  for (const { id } of rows) {
    try {
      if (await moveRenewal(db, stripe, id, now)) settled += 1;
    } catch (err) {
      if (failures.length > 0) console.error("renewal not moved", errorFields(err));
      failures.push(err);
    }
  }
  if (failures.length > 0) throw failures[0];
  return settled;
}
