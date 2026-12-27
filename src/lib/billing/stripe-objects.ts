import type Stripe from "stripe";
import { addMonths, localDate } from "../checkins/schedule";

// What billing reads out of Stripe's own objects: no database and no calls to Stripe.

/** The id of something Stripe sends as an id or, expanded, whole. */
export const idOf = (v: string | { id: string } | null | undefined): string | null => (typeof v === "string" ? v : v?.id ?? null);

/**
 * Whether a checkout renews: its session made a subscription (SESSION_MODE in ./checkout). `checkouts.plan` cannot say,
 * as it holds "upfront" for a 3 or 6 month term that renews (storedPlan in ./checkout).
 */
export const renewsBySession = (session: Stripe.Checkout.Session): boolean => session.mode === "subscription";

/**
 * The client-local date a first payment covers up to: today plus the term's months. For one that renews, the
 * subscription's current period end when the session carries the subscription expanded (webhook payloads usually carry
 * only its id). `invoice.paid` moves it on each renewal.
 */
export function firstPaidThrough(session: Stripe.Checkout.Session, months: number, timeZone: string, now: Date): string {
  const sub = renewsBySession(session) ? session.subscription : null;
  const end = typeof sub === "object" && sub ? sub.items?.data?.[0]?.current_period_end : undefined;
  return typeof end === "number" ? localDate(new Date(end * 1000), timeZone) : addMonths(localDate(now, timeZone), months);
}

/** The subscription an invoice belongs to: its parent's, else the first subscription line's. */
export function invoiceSubscription(invoice: Stripe.Invoice): string | null {
  const parent = idOf(invoice.parent?.subscription_details?.subscription);
  if (parent) return parent;
  for (const line of invoice.lines?.data ?? []) {
    const sub = line.parent?.subscription_item_details?.subscription;
    if (sub) return sub;
  }
  return null;
}

/**
 * Whether this is the $0 invoice Stripe sends as paid when a plan's next charge is moved: by moveRenewal (./move-renewal), or
 * by the coach extending a plan in Stripe himself. Only the caller can tell which, by the checkout's start date. A $0
 * renewal (a 100% promotion code) has another reason, `subscription_cycle`.
 */
export const isMovedRenewalInvoice = (invoice: Pick<Stripe.Invoice, "billing_reason" | "amount_paid">): boolean =>
  invoice.billing_reason === "subscription_update" && invoice.amount_paid === 0;

/**
 * The client-local date a paid subscription invoice covers up to: the latest end of its lines' service periods (the
 * invoice's own period fields are not the service period), as firstPaidThrough dates a subscription's period end.
 * Without lines, `months` (the plan's term) on from the time already paid for (or today).
 */
export function invoicePaidThrough(invoice: Pick<Stripe.Invoice, "lines">, timeZone: string, previous: string | null, paidAt: Date, months = 1): string {
  const ends = (invoice.lines?.data ?? []).map((l) => l.period?.end).filter((e): e is number => typeof e === "number");
  if (ends.length > 0) return localDate(new Date(Math.max(...ends) * 1000), timeZone);
  const today = localDate(paidAt, timeZone);
  return addMonths(previous && previous > today ? previous : today, months);
}

/** The most months one payment may cover, as the payments table checks. */
export const MAX_MONTHS = 48;

const AVERAGE_MONTH_S = (365.25 / 12) * 86_400;

/**
 * The months a subscription invoice covers: the length of the line that ends last (the longest of those), to the nearest
 * month and at least one (a trial or a proration is shorter). Null without lines.
 */
export function invoiceMonths(invoice: Pick<Stripe.Invoice, "lines">): number | null {
  const periods = (invoice.lines?.data ?? []).map((l) => l.period).filter((p) => typeof p?.start === "number" && typeof p?.end === "number");
  if (periods.length === 0) return null;
  const last = periods.reduce((a, b) => (b.end > a.end || (b.end === a.end && b.start < a.start) ? b : a));
  return Math.min(MAX_MONTHS, Math.max(1, Math.round((last.end - last.start) / AVERAGE_MONTH_S)));
}
