import { forgetKept, keepInTab, pick, readKept } from "@/components/form/keep-typed";
import { CHECKOUT_SESSION_MS } from "@/lib/billing/checkout-text";

// What the payment form keeps in this browser tab while the visitor is on Stripe's page, or across the reload a failed
// send asks for: who they are, never the agreement or the way to pay, which are picked on the page that is sent.

export const DETAILS = ["name", "email", "phone", "timezone"] as const;
export type Detail = (typeof DETAILS)[number];
export type Details = Record<Detail, string>;

/** The key they are kept under; the intake page forgets it, as a payer is past the form. */
export const CHECKOUT_KEPT = "checkout-form";

type Store = Parameters<typeof keepInTab>[2];

export function keepDetails(values: Details, now = Date.now(), store?: Store): void {
  keepInTab(CHECKOUT_KEPT, { ...pick(DETAILS, values), at: now }, store);
}

/**
 * What was kept, still there afterwards. Nothing once the Stripe page it was kept for can no longer be paid, so the next
 * person at a shared computer does not find it.
 */
export function readDetails(now = Date.now(), store?: Store): Partial<Details> {
  const kept = readKept(CHECKOUT_KEPT, store);
  const age = typeof kept.at === "number" ? now - kept.at : Infinity;
  return age >= 0 && age < CHECKOUT_SESSION_MS ? pick(DETAILS, kept) : {};
}

/** What was kept, once: it is removed as it is read. */
export function takeDetails(now = Date.now(), store?: Store): Partial<Details> {
  const kept = readDetails(now, store);
  forgetKept(CHECKOUT_KEPT, store);
  return kept;
}

export const forgetDetails = (store?: Store): void => forgetKept(CHECKOUT_KEPT, store);
