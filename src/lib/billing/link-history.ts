import type Stripe from "stripe";
import { idOf, invoiceMonths, invoiceSubscription, isMovedRenewalInvoice } from "./stripe-objects";

// Linking a client to their Stripe history starts here: what it may ask Stripe, and what a customer or a guest has paid.
// Then ./link-search finds who the client is in Stripe, ./link-plan works out what to record, and ./link records it.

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

/** A paid subscription invoice, as the webhook would record it. */
export type HistoryInvoice = {
  id: string;
  amountCents: number;
  currency: string;
  subscriptionId: string;
  /** The end of each line's service period, in Unix seconds; the latest is the invoice's paid-through. */
  lineEnds: number[];
  /** The months it covers, from its lines (invoiceMonths, ./stripe-objects); null without lines. */
  months: number | null;
  paidAt: Date;
  /** Whether it is the $0 one Stripe makes when a renewal is moved; a link leaves out those we caused (./link). */
  movedRenewal: boolean;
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
export function keptAmount(pi: Stripe.PaymentIntent): number | null {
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
export const paidAtOf = (pi: Stripe.PaymentIntent) => new Date((typeof pi.latest_charge === "object" && pi.latest_charge ? pi.latest_charge.created : pi.created) * 1000);

/** A guest's paid session: complete, paid and made without a customer, so it belongs to no customer's history. */
export const isGuestPaid = (s: Stripe.Checkout.Session) => s.status === "complete" && s.payment_status === "paid" && !s.customer && Boolean(s.payment_intent);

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
        invoices.push({ id: inv.id, amountCents, currency, subscriptionId, lineEnds, months: invoiceMonths(inv), paidAt, movedRenewal: isMovedRenewalInvoice(inv) });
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
