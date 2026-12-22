import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { payments, subscriptions } from "../../db/schema";
import type { Db } from "../../db/types";
import { isProblem } from "./subscription-state";

type RenewingPlan = {
  subscription: string;
  lastPaidAt: Date;
  /** Its last renewal failed and is not paid (past due, or unpaid once Stripe stopped retrying). */
  failing: boolean;
};

/**
 * The client's subscriptions Stripe will go on charging: each one that has paid for them and has not ended or been set
 * to cancel, oldest payment first. One with no row in `subscriptions` counts (a new sign-up has none until Stripe first
 * reports a change), and so does one past due or unpaid, as paying its invoice brings it back. More than one, or one
 * besides a plan paid once, means the client is paying twice: each checkout makes its own Stripe customer and
 * subscription, so nothing in Stripe stops a second sign-up.
 */
export async function renewingPlans(db: Db, clientId: string): Promise<RenewingPlan[]> {
  const last = sql<string | Date>`max(${payments.paidAt})`;
  const rows = await db
    .select({ subscription: payments.stripeSubscriptionId, last, status: subscriptions.status })
    .from(payments)
    .leftJoin(subscriptions, eq(subscriptions.stripeSubscriptionId, payments.stripeSubscriptionId))
    .where(
      and(
        eq(payments.clientId, clientId),
        eq(payments.kind, "monthly"),
        or(isNull(subscriptions.status), inArray(subscriptions.status, ["active", "past_due", "unpaid"])),
      ),
    )
    .groupBy(payments.stripeSubscriptionId, subscriptions.status)
    .orderBy(asc(last), asc(payments.stripeSubscriptionId));
  return rows.flatMap((r) => (r.subscription ? [{ subscription: r.subscription, lastPaidAt: new Date(r.last), failing: isProblem(r.status) }] : []));
}
