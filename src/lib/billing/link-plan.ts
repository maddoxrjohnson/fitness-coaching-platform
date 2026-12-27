import type Stripe from "stripe";
import { addMonths, localDate } from "../checkins/schedule";
import type { Pricing } from "../site/pricing";
import type { HistoryInvoice, HistoryOneOff, StripeHistory } from "./link-history";
import type { CountedFrom } from "./start-date";
import { MAX_MONTHS, invoicePaidThrough } from "./stripe-objects";

/** The months a one-off of this amount likely covers at this monthly price: at least 1, at most 48. */
export function guessMonths(amountCents: number, monthlyCents: number | null): number {
  if (!monthlyCents || monthlyCents <= 0) return 1;
  return Math.min(MAX_MONTHS, Math.max(1, Math.round(amountCents / monthlyCents)));
}

/**
 * The client's monthly price, for guessing a one-off's months: the latest paid invoice of their newest subscription,
 * per month it covers, else the site's lowest price per month (6 months), which gives the right months for each term's total.
 */
export function monthlyGuessCents(history: StripeHistory, pricing: Pricing): number {
  const newest = history.subscriptions.at(-1);
  const latest = newest ? history.invoices.filter((i) => i.subscriptionId === newest.id).sort((a, b) => b.paidAt.getTime() - a.paidAt.getTime())[0] : undefined;
  return latest && latest.amountCents > 0 ? latest.amountCents / (latest.months ?? 1) : pricing.perMonth[6] * 100;
}

type PlannedPayment = {
  stripeObjectId: string;
  kind: "monthly" | "upfront";
  amountCents: number;
  currency: string;
  subscriptionId: string | null;
  paidAt: Date;
  /** Client-local date this payment covers up to. */
  paidThrough: string;
  /** The months it covers; null for a subscription invoice without lines. */
  months: number | null;
};

export type LinkPlan = {
  add: PlannedPayment[];
  /** Ids of the history's payments already recorded for this client; they are skipped. */
  alreadyRecorded: string[];
  subscriptions: Stripe.Subscription[];
  /** The client's paid-through after the link: never earlier than their current one. */
  paidThrough: string | null;
  /** One-offs to add that have no months yet, each with a guess for the coach's box. */
  needsMonths: { id: string; amountCents: number; currency: string; paidAt: Date; guess: number }[];
};

/** A payment already recorded for the client: when it was paid and the date it covered up to. */
type RecordedPayment = { paidAt: Date; paidThrough: string };

/**
 * What a link records, worked out without touching anything. Payments are walked oldest first, each dated from the
 * time paid for by the payments made before it (those already recorded for the client and those added before it here),
 * so an older payment added on a later Refresh is not stacked on time paid for after it. A subscription invoice covers
 * up to its lines' latest period end, as the webhook dates a renewal; one on a subscription in `counting` (a start date
 * Stripe does not follow yet) covers its months counted from that date, as the webhook does then too. A one-off starts at the later of the day it was
 * paid and the time already paid for then, and covers its months from there, as a term paid once and bought early does.
 * The client's current paid-through is a floor on the result: it never moves back. A one-off without months is listed
 * in needsMonths and left out of the rest.
 */
export function planLink(
  history: StripeHistory,
  recordedObjectIds: ReadonlySet<string>,
  client: { timezone: string; paidThrough: string | null },
  recorded: readonly RecordedPayment[],
  monthsById: Readonly<Record<string, number>>,
  monthlyCents: number | null,
  counting: ReadonlyMap<string, CountedFrom> = new Map(),
): LinkPlan {
  type Item = { kind: "invoice"; inv: HistoryInvoice } | { kind: "oneoff"; one: HistoryOneOff };
  const items: Item[] = [...history.invoices.map((inv) => ({ kind: "invoice" as const, inv })), ...history.oneOffs.map((one) => ({ kind: "oneoff" as const, one }))];
  const paidAtOfItem = (i: Item) => (i.kind === "invoice" ? i.inv.paidAt : i.one.paidAt).getTime();
  items.sort((a, b) => paidAtOfItem(a) - paidAtOfItem(b));

  const later = (a: string | null, b: string | null) => (a && (!b || a > b) ? a : b);
  const timeline: RecordedPayment[] = [...recorded];
  /** The latest date paid for by payments made at or before this time. */
  const paidThroughAt = (at: Date) => timeline.filter((p) => p.paidAt.getTime() <= at.getTime()).reduce<string | null>((max, p) => later(max, p.paidThrough), null);
  const monthsOn = new Map([...counting].map(([id, c]) => [id, c.months]));
  const plan: LinkPlan = { add: [], alreadyRecorded: [], subscriptions: history.subscriptions, paidThrough: client.paidThrough, needsMonths: [] };
  for (const item of items) {
    const id = item.kind === "invoice" ? item.inv.id : item.one.id;
    if (recordedObjectIds.has(id)) {
      plan.alreadyRecorded.push(id);
      continue;
    }
    if (item.kind === "invoice") {
      const { inv } = item;
      const before = paidThroughAt(inv.paidAt);
      // invoicePaidThrough reads only the lines' period ends.
      const lines = { data: inv.lineEnds.map((end) => ({ period: { end } })) } as unknown as Stripe.Invoice["lines"];
      const start = counting.get(inv.subscriptionId);
      if (start) monthsOn.set(inv.subscriptionId, monthsOn.get(inv.subscriptionId)! + (inv.months ?? start.term));
      const covers = start ? addMonths(start.startsOn, monthsOn.get(inv.subscriptionId)!) : invoicePaidThrough({ lines }, client.timezone, before, inv.paidAt, inv.months ?? 1);
      const paidThrough = later(before, covers)!;
      timeline.push({ paidAt: inv.paidAt, paidThrough });
      plan.add.push({ stripeObjectId: inv.id, kind: "monthly", amountCents: inv.amountCents, currency: inv.currency, subscriptionId: inv.subscriptionId, paidAt: inv.paidAt, paidThrough, months: inv.months });
      continue;
    }
    const { one } = item;
    const months = monthsById[one.id];
    if (months === undefined) {
      plan.needsMonths.push({ id: one.id, amountCents: one.amountCents, currency: one.currency, paidAt: one.paidAt, guess: guessMonths(one.amountCents, monthlyCents) });
      continue;
    }
    const paidThrough = addMonths(later(paidThroughAt(one.paidAt), localDate(one.paidAt, client.timezone))!, months);
    timeline.push({ paidAt: one.paidAt, paidThrough });
    plan.add.push({ stripeObjectId: one.id, kind: "upfront", amountCents: one.amountCents, currency: one.currency, subscriptionId: null, paidAt: one.paidAt, paidThrough, months });
  }
  plan.paidThrough = timeline.reduce<string | null>((max, p) => later(max, p.paidThrough), client.paidThrough);
  return plan;
}
