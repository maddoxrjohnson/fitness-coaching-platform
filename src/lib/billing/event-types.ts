import type Stripe from "stripe";

export type EventOutcome =
  /** This event id was handled before; nothing changed. */
  | "duplicate"
  /** Not an event we act on, or one that does not apply (unknown checkout, session mismatch, already paid). */
  | "ignored"
  | "paid"
  /** A checkout completed with a payment still settling (a bank debit, for one); it waits for Stripe's result. */
  | "pending"
  /** An open checkout whose session expired; its row is deleted (a waitlist entry's is kept, its session cleared). */
  | "expired"
  /**
   * An open or pending checkout whose delayed payment failed; its row is deleted (a waitlist entry goes back on the
   * waitlist instead).
   */
  | "payment_failed"
  /** A renewal invoice paid: a payment recorded and paid-through moved on (or, for a deleted person, recorded unlinked). */
  | "renewed"
  /** A renewal failed: the subscription is marked past due and, as the client's current one, their billing lapsed. */
  | "failed"
  /** A subscription's state (active, cancelling, past due, unpaid or ended) or end date changed. */
  | "subscription"
  /**
   * A paid (or free) session our site made whose checkout row is gone: nothing changed, the event is not recorded, and
   * one audit row per session lists it for the coach (LostCheckoutError).
   */
  | "lost"
  /** A dispute or a fraud warning on a payment: one audit row for the coach alerts, and nothing else changed (./payment-reports). */
  | "reported";

/** The Stripe calls events make; the real ones go to Stripe (`billingStripe` in ./stripe), tests pass fakes. */
export type StripeCalls = {
  /** The subscription with its items, or null when Stripe has no such subscription. */
  retrieveSubscription(id: string): Promise<Stripe.Subscription | null>;
  cancelSubscription(id: string): Promise<void>;
  /**
   * Moves a running subscription's next charge, and the day its later periods count from, to `at`, charging nothing now.
   * Stripe calls the time until then a trial.
   */
  setTrialEnd(id: string, at: Date): Promise<void>;
};
