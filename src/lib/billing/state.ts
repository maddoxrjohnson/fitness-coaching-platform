import { localDate } from "../checkins/schedule";

export type BillingState =
  /**
   * A renewal of the client's current subscription failed and nothing since has dealt with it. `retrying`: the
   * subscription is past due, so Stripe is still retrying it; false once it is unpaid (Stripe's retries are over).
   */
  | { kind: "payment_problem"; retrying: boolean }
  /** A monthly plan set to end; coaching is paid up to `endsOn`. */
  | { kind: "cancelling"; endsOn: string }
  /**
   * The subscription ended, or an upfront block ran out. `on` is when, when known: the earlier of the end date and
   * the last day paid for, so it never comes after the "Paid through" date shown beside it.
   */
  | { kind: "ended"; on: string | null }
  | { kind: "paid"; through: string }
  /** No payment recorded. */
  | { kind: "none" };

export type BillingInput = {
  /** Client-local date paid up to (inclusive); null when nothing was paid. */
  paidThrough: string | null;
  /** The client's lapsed flag. billingState does not read it: the current subscription's own row says the same. */
  billingLapsed: boolean;
  /** The kind of the client's current payment (latest, or a running subscription's over a later one-off); null when there is none. */
  plan: "monthly" | "upfront" | null;
  /** The current payment's subscription, from its events; null when none was heard (counts as active). */
  subscription: { status: "active" | "cancelling" | "past_due" | "unpaid" | "ended"; endsOn: string | null } | null;
};

const earlier = (a: string | null, b: string | null) => (a && b ? (a < b ? a : b) : a ?? b);

/**
 * The client's billing state on `today` (a date in the client's zone). Worked out on read, so an upfront block ends
 * without any scheduled job: it counts as ended once `paidThrough` is before today. A monthly plan follows its
 * subscription; one set to end whose end date has passed counts as ended before Stripe's deleted event arrives.
 *
 * A payment problem belongs to the current subscription (the current payment's, see summary.ts currentPayments) and
 * shows only from that subscription's own row: past due (Stripe retries it) or unpaid (it has stopped). The lapsed
 * flag is not read: it is only ever set together with a past-due or unpaid row on the subscription that was current
 * then, and a payment that makes another subscription current clears it (unless that one is itself past due or
 * unpaid), so it never says more than the current row. A current subscription with no row yet has had no failure, an
 * upfront plan has no current subscription, and an older subscription's failure never shows.
 */
export function billingState(input: BillingInput, today: string): BillingState {
  const sub = input.plan === "monthly" ? input.subscription : null;
  if (sub?.status === "past_due") return { kind: "payment_problem", retrying: true };
  if (sub?.status === "unpaid") return { kind: "payment_problem", retrying: false };
  if (!input.plan && !input.paidThrough) return { kind: "none" };
  if (input.plan === "monthly") {
    if (sub?.status === "ended") return { kind: "ended", on: earlier(sub.endsOn, input.paidThrough) };
    if (sub?.status === "cancelling") {
      const endsOn = sub.endsOn ?? input.paidThrough;
      if (!endsOn) return { kind: "ended", on: null };
      return endsOn < today ? { kind: "ended", on: earlier(endsOn, input.paidThrough) } : { kind: "cancelling", endsOn };
    }
    return input.paidThrough ? { kind: "paid", through: input.paidThrough } : { kind: "none" };
  }
  // Upfront (or a paid-through date with no payment row).
  if (!input.paidThrough) return { kind: "none" };
  return input.paidThrough < today ? { kind: "ended", on: input.paidThrough } : { kind: "paid", through: input.paidThrough };
}

/** billingState with today taken from `now` in the client's time zone. */
export const billingStateAt = (input: BillingInput, now: Date, timeZone: string): BillingState => billingState(input, localDate(now, timeZone));

/** Counted under the coach banner's "plans ended or cancelling". */
export const endedOrCancelling = (s: BillingState): boolean => s.kind === "ended" || s.kind === "cancelling";

const fmt = (d: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }).format(new Date(`${d}T00:00:00Z`));

/** A short sentence for the coach. */
export function billingStateLabel(s: BillingState): string {
  switch (s.kind) {
    case "payment_problem":
      return s.retrying ? "Payment problem: the last renewal failed. Stripe retries it." : "Payment problem: a renewal failed.";
    case "cancelling":
      return `Cancelling: ends ${fmt(s.endsOn)}.`;
    case "ended":
      return s.on ? `Ended ${fmt(s.on)}.` : "Ended.";
    case "paid":
      return `Paid through ${fmt(s.through)}.`;
    case "none":
      return "No payments.";
  }
}
