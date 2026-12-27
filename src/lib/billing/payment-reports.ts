import { and, inArray, isNotNull } from "drizzle-orm";
import type Stripe from "stripe";
import { auditLog, checkouts, clients, coachAlertsSent, payments } from "../../db/schema";
import type { Db } from "../../db/types";
import { errorFields } from "../log/error-fields";
import type { EventOutcome } from "./event-types";
import { idOf } from "./stripe-objects";

// What a bank says about a payment already taken: a dispute, or a warning that it may be fraud. The webhook records one
// audit row and changes nothing else; the coach alerts (../alerts/collect) read the row and tell the coach, who decides.

/** The audit actions, one per event type (handleStripeEvent, ./events). */
export const REPORT_ACTIONS = ["payment.disputed", "payment.fraud_warning"] as const;
export type ReportAction = (typeof REPORT_ACTIONS)[number];

export const isReport = (action: string): action is ReportAction => (REPORT_ACTIONS as readonly string[]).includes(action);

/**
 * Records a dispute or fraud warning as one audit row holding Stripe's ids only. Whose payment it is is worked out when
 * the alert is made (reportedClients): the site's own Stripe key may not read payments, and a dispute can arrive before
 * the checkout it belongs to is recorded.
 */
export async function paymentReported(
  tx: Db,
  action: ReportAction,
  report: { id: string; charge: string | Stripe.Charge; payment_intent?: string | Stripe.PaymentIntent | null },
): Promise<EventOutcome> {
  await tx.insert(auditLog).values({ action, entity: "payment", meta: { report: report.id, charge: idOf(report.charge), paymentIntent: idOf(report.payment_intent) } });
  return "reported";
}

/** The Stripe customer a payment intent belongs to, or null when it has none (`paymentCustomer` in ./stripe; tests pass a fake). */
export type PaymentCustomer = (paymentIntent: string) => Promise<string | null>;

/** The alert key of an audit row (../alerts/collect). */
export const auditKey = (id: string) => `audit:${id}`;

/**
 * The client each report row belongs to, by the row's id, only where it is certain. A payment made once is recorded
 * under its payment intent, so that names its client. A renewal is recorded under its invoice, so Stripe is asked for the
 * payment's customer: the client who has it, else the client whose paid checkout made it (each checkout makes its own,
 * and a client keeps their first). A row that matches none is left out, and so is one already told, so Stripe is not
 * asked about it at every pass. The first call that fails ends the asking: the coach is told now with the payment's id,
 * rather than by name later.
 */
export async function reportedClients(db: Db, rows: readonly { id: string; meta: Record<string, unknown> }[], customerOf: PaymentCustomer): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const paid = rows.flatMap((r) => (typeof r.meta.paymentIntent === "string" ? [{ id: r.id, intent: r.meta.paymentIntent }] : []));
  if (paid.length === 0) return found;
  const keys = paid.map((r) => auditKey(r.id));
  const told = new Set((await db.select({ key: coachAlertsSent.key }).from(coachAlertsSent).where(inArray(coachAlertsSent.key, keys))).map((s) => s.key));
  const untold = paid.filter((r) => !told.has(auditKey(r.id)));
  if (untold.length === 0) return found;

  const intents = untold.map((r) => r.intent);
  const recorded = await db
    .select({ intent: payments.stripeObjectId, client: payments.clientId })
    .from(payments)
    .where(and(inArray(payments.stripeObjectId, intents), isNotNull(payments.clientId)));
  const byIntent = new Map(recorded.map((p) => [p.intent, p.client]));

  const customers = new Map<string, string>();
  try {
    for (const intent of new Set(intents)) {
      const customer = byIntent.has(intent) ? null : await customerOf(intent);
      if (customer) customers.set(intent, customer);
    }
  } catch (err) {
    console.warn("stripe payment not read, so a report on it may name no client", errorFields(err));
  }
  const ids = [...customers.values()];
  if (ids.length > 0) {
    const checkedOut = await db
      .select({ customer: checkouts.stripeCustomerId, client: checkouts.clientId })
      .from(checkouts)
      .where(and(inArray(checkouts.stripeCustomerId, ids), isNotNull(checkouts.clientId)));
    const kept = await db.select({ customer: clients.stripeCustomerId, client: clients.id }).from(clients).where(inArray(clients.stripeCustomerId, ids));
    // The client's own customer last, so it wins.
    const byCustomer = new Map([...checkedOut, ...kept].map((c) => [c.customer, c.client]));
    for (const [intent, customer] of customers) byIntent.set(intent, byCustomer.get(customer) ?? null);
  }
  for (const r of untold) {
    const client = byIntent.get(r.intent);
    if (client) found.set(r.id, client);
  }
  return found;
}
