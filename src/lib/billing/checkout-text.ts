import { monthsLabel } from "../site/pricing";

// The checkout's fixed words and its one time limit, shared by the forms in the browser and the actions on the server.

/**
 * Shown when the call fails in the browser, and the actions' answer to a form from before the way to pay was asked (21
 * Dec 2026); differs from the server's unavailable message on purpose.
 */
export const RELOAD_MESSAGE = "Payment could not start. Reload the page and try again.";

/**
 * How a client pays for a term: `renew`, a Stripe subscription charged again at the end of each term until cancelled;
 * `once`, one payment for one term. The client picks; nothing is ever picked for them (Maddox, 21 Dec 2026).
 */
export type Billing = "renew" | "once";

export const BILLINGS: readonly Billing[] = ["renew", "once"];

export const isBilling = (v: unknown): v is Billing => v === "renew" || v === "once";

export const BILLING_LABELS: Record<Billing, string> = { renew: "Renew automatically", once: "Pay once" };

/** The error on the choice itself. */
export const PICK_BILLING = "Choose Renew automatically or Pay once.";

const every = (months: number) => (months === 1 ? "every month" : `every ${months} months`);

/**
 * What each choice means, printed beside it, by Stripe's Pay button and on the subscription, so the words agreed to are
 * the same everywhere. `total` is the whole term's price as shown ("$420").
 */
export const billingTerms = (billing: Billing, months: number, total: string): string =>
  billing === "renew" ? `Renews ${every(months)} at ${total} until you cancel.` : `One payment of ${total} for ${monthsLabel(months)}. It does not renew.`;

/** What Stripe's page, receipts and invoices call it. */
export const productName = (billing: Billing, months: number): string =>
  billing === "renew" ? `Coaching, renews ${every(months)}` : `Coaching, ${monthsLabel(months)}, paid once`;

/**
 * How long a checkout's Stripe page can be paid (Maddox, 18 Dec 2026; Stripe's default is 24 hours and its minimum 30
 * minutes, so this leaves room for a slow call). An open checkout takes no spot (site_capacity), so everyone holding a
 * payable page when the last spot goes can still pay: a short life keeps that few. A waitlist offer holds its spot, so
 * its session keeps Stripe's 24 hours. The payment form keeps what was typed for as long (kept-details.ts).
 */
export const CHECKOUT_SESSION_MS = 35 * 60 * 1000;
