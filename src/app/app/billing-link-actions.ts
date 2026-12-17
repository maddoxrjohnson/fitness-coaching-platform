"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import Stripe from "stripe";
import { getDb } from "@/db/client";
import { clients } from "@/db/schema";
import type { Db } from "@/db/types";
import { requireCoach } from "@/lib/auth";
import { applyLink, findStripeMatches, LinkError, monthlyGuessCents, previewLink, readStripeHistory, type StripeHistory } from "@/lib/billing/link";
import { subscriptionStatusOf } from "@/lib/billing/events";
import { coachStripe, coachStripeConfigured } from "@/lib/billing/stripe";
import { isUuid } from "@/lib/checkins/checkin-view";
import { localDate } from "@/lib/checkins/schedule";
import { getNow, isDemo } from "@/lib/demo";
import { safeAction } from "@/lib/log/safe-action";
import { getPricing } from "@/lib/site/pricing-store";

// Server actions are public endpoints: each one re-checks access and re-validates everything posted. Only ids and
// months are taken from the page; every Save reads Stripe again, so a plan the browser sends is never trusted. Each is
// wrapped (src/lib/log/safe-action.ts) so an unhandled failure logs only its error name and code. Nothing here writes
// to Stripe: the key is read-only.

const CUSTOMER_ID = /^cus_[A-Za-z0-9]{1,250}$/;
const SESSION_ID = /^cs_[A-Za-z0-9_]{1,250}$/;
const PAYMENT_ID = /^(pi|in)_[A-Za-z0-9_]{1,250}$/;
// Far above one client's history; a longer list is not from our page.
const MAX_SESSIONS = 50;
const MAX_MONTHS_ENTRIES = 200;

type Failed = { status: "error"; message: string };

export type FoundCustomerView = {
  id: string;
  name: string | null;
  email: string | null;
  /** Client-local date the customer was made. */
  createdOn: string;
  paidInvoices: number;
  oneOffs: number;
  subscriptions: number;
  /** The name of the other client it is linked to, or null. */
  linkedTo: string | null;
};

export type GuestPaymentView = {
  sessionId: string;
  email: string | null;
  paidOn: string;
  amountCents: number;
  currency: string;
  recorded: boolean;
  recordedElsewhere: boolean;
};

export type FindState =
  | { status: "done"; customers: FoundCustomerView[]; guestPayments: GuestPaymentView[]; fixedCustomerId: string | null; searchedId: string | null }
  | Failed;

export type PreviewRow = { id: string; paidOn: string; kind: "monthly" | "upfront"; amountCents: number; currency: string; paidThrough: string; months: number | null };

export type PreviewState =
  | {
      status: "done";
      add: PreviewRow[];
      alreadyRecorded: number;
      subscriptions: { id: string; status: "active" | "cancelling" | "past_due" | "unpaid" | "ended"; endsOn: string | null }[];
      /** The months each one-off to add covers: as given, else the guess from the client's monthly price. */
      months: Record<string, number>;
      paidThrough: string | null;
      currentPaidThrough: string | null;
    }
  | Failed;

export type SaveState = { status: "done"; message: string } | Failed;

const UNREADABLE: Failed = { status: "error", message: "The form could not be read. Reload the page and try again." };
const NO_CLIENT: Failed = { status: "error", message: "That client no longer exists." };

/** What the coach is told for a failure in Stripe or the link; null for anything else (safeAction handles it). */
function failure(err: unknown): Failed | null {
  if (err instanceof LinkError) return { status: "error", message: err.message };
  if (err instanceof Stripe.errors.StripePermissionError) {
    return { status: "error", message: "The Stripe key can't read what linking needs. Check its permissions (STRIPE_COACH_KEY)." };
  }
  if (err instanceof Stripe.errors.StripeAuthenticationError) return { status: "error", message: "Stripe refused the key. Check STRIPE_COACH_KEY." };
  if (err instanceof Stripe.errors.StripeError && err.code === "resource_missing") return { status: "error", message: "That Stripe customer or payment no longer exists in Stripe." };
  if (err instanceof Stripe.errors.StripeError) return { status: "error", message: "Stripe didn't answer. Try again." };
  return null;
}

/** The refusals every step shares, in order: the coach guard, the demo, the client id, then a missing Stripe key. */
async function refusal(clientId: unknown): Promise<Failed | null> {
  await requireCoach();
  // The demo has no Stripe account behind it, and its database is shared.
  if (isDemo()) return { status: "error", message: "Stripe can't be linked in the demo." };
  if (typeof clientId !== "string" || !isUuid(clientId)) return NO_CLIENT;
  if (!coachStripeConfigured()) return { status: "error", message: "Stripe isn't set up on this app yet (STRIPE_COACH_KEY)." };
  return null;
}

/** A customer id or null; undefined when it is neither. */
const customerOf = (v: unknown): string | null | undefined => (v === null || v === undefined || v === "" ? null : typeof v === "string" && CUSTOMER_ID.test(v.trim()) ? v.trim() : undefined);

function sessionsOf(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length > MAX_SESSIONS || !v.every((s) => typeof s === "string" && SESSION_ID.test(s))) return null;
  return [...new Set(v as string[])];
}

function monthsOf(v: unknown): Record<string, number> | null {
  if (v === undefined || v === null) return {};
  if (typeof v !== "object" || Array.isArray(v)) return null;
  const entries = Object.entries(v);
  if (entries.length > MAX_MONTHS_ENTRIES) return null;
  const out: Record<string, number> = {};
  for (const [k, m] of entries) {
    if (!PAYMENT_ID.test(k) || typeof m !== "number" || !Number.isInteger(m) || m < 1 || m > 48) return null;
    out[k] = m;
  }
  return out;
}

async function clientRow(db: Db, clientId: string) {
  const [c] = await db
    .select({ id: clients.id, email: clients.email, displayName: clients.displayName, stripeCustomerId: clients.stripeCustomerId, timezone: clients.timezone })
    .from(clients)
    .where(eq(clients.id, clientId));
  return c ?? null;
}

/**
 * The Stripe history the posted choice names: the customer (which must be the one the client is already linked to, when
 * there is one: Refresh cannot switch customers) and the guest sessions.
 */
async function historyFor(client: { stripeCustomerId: string | null }, customerId: string | null, guestSessionIds: string[]): Promise<StripeHistory> {
  if (client.stripeCustomerId && customerId !== client.stripeCustomerId) {
    throw new LinkError("This client is already linked to a Stripe customer; Refresh uses that customer.");
  }
  return readStripeHistory(coachStripe(), { customerId, guestSessionIds });
}

/**
 * Step 1: what in Stripe may be this client's. `customerId` is the customer the coach picked or pasted, searched as a
 * pasted id so guest payments under its email show too; a client already linked always uses its own customer.
 */
export const findStripeAction = safeAction("findStripeAction", async (input: { clientId: unknown; customerId?: unknown }): Promise<FindState> => {
  const refused = await refusal(input?.clientId);
  if (refused) return refused;
  const picked = customerOf(input.customerId);
  if (picked === undefined) return { status: "error", message: "That isn't a Stripe customer id. It starts with cus_." };
  const db = await getDb();
  const client = await clientRow(db, input.clientId as string);
  if (!client) return NO_CLIENT;
  const searched = client.stripeCustomerId ?? picked;
  try {
    const found = await findStripeMatches(db, coachStripe(), client, searched ?? undefined);
    return {
      status: "done",
      fixedCustomerId: client.stripeCustomerId,
      searchedId: searched,
      customers: found.customers.map((c) => ({
        id: c.id,
        name: c.name,
        email: c.email,
        createdOn: localDate(c.created, client.timezone),
        paidInvoices: c.paidInvoices,
        oneOffs: c.oneOffs,
        subscriptions: c.subscriptions,
        linkedTo: c.linkedTo?.name ?? null,
      })),
      guestPayments: found.guestPayments.map((g) => ({
        sessionId: g.sessionId,
        email: g.email,
        paidOn: localDate(g.paidAt, client.timezone),
        amountCents: g.amountCents,
        currency: g.currency,
        recorded: g.recorded,
        recordedElsewhere: g.recordedElsewhere,
      })),
    };
  } catch (err) {
    const f = failure(err);
    if (f) return f;
    throw err;
  }
});

type LinkInput = { clientId: unknown; customerId: unknown; guestSessionIds: unknown; months?: unknown };

/** The posted choice, checked; null when any part of it is not what the page sends. */
function choiceOf(input: LinkInput) {
  const customerId = customerOf(input.customerId);
  const guestSessionIds = sessionsOf(input.guestSessionIds);
  const months = monthsOf(input.months);
  if (customerId === undefined || !guestSessionIds || !months) return null;
  if (!customerId && guestSessionIds.length === 0) return null;
  return { customerId, guestSessionIds, months };
}

/**
 * Step 2: what a Save with this choice and these months would record, read fresh from Stripe. One-offs without months
 * get a guess from the client's monthly price, and the paid-through shown is the one a Save with those months writes.
 */
export const previewStripeLinkAction = safeAction("previewStripeLinkAction", async (input: LinkInput): Promise<PreviewState> => {
  const refused = await refusal(input?.clientId);
  if (refused) return refused;
  const choice = choiceOf(input);
  if (!choice) return UNREADABLE;
  const db = await getDb();
  const client = await clientRow(db, input.clientId as string);
  if (!client) return NO_CLIENT;
  try {
    const readAt = getNow();
    const history = await historyFor(client, choice.customerId, choice.guestSessionIds);
    const preview = await previewLink(db, client.id, history, choice.months, monthlyGuessCents(history, await getPricing(db)));
    if (!preview) return NO_CLIENT;
    if (preview.recordedElsewhere) throw new LinkError("A payment from Stripe is already recorded for another client, or kept for a deleted person.");
    const { plan } = preview;
    return {
      status: "done",
      add: plan.add.map((p) => ({
        id: p.stripeObjectId,
        paidOn: localDate(p.paidAt, preview.timezone),
        kind: p.kind,
        amountCents: p.amountCents,
        currency: p.currency,
        paidThrough: p.paidThrough,
        months: p.months,
      })),
      alreadyRecorded: plan.alreadyRecorded.length,
      // As the Save will apply them: read now, with the paid-through the Save writes.
      subscriptions: plan.subscriptions.map((s) => ({ id: s.id, ...subscriptionStatusOf(s, false, preview.timezone, readAt, plan.paidThrough) })),
      months: preview.months,
      paidThrough: plan.paidThrough,
      currentPaidThrough: preview.currentPaidThrough,
    };
  } catch (err) {
    const f = failure(err);
    if (f) return f;
    throw err;
  }
});

const fmtDate = (d: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }).format(new Date(`${d}T00:00:00Z`));

/**
 * Step 3: records the link. Stripe is read again here and the plan worked out again under the client's lock
 * (applyLink), so only the posted ids and months count.
 */
export const saveStripeLinkAction = safeAction("saveStripeLinkAction", async (input: LinkInput): Promise<SaveState> => {
  const refused = await refusal(input?.clientId);
  if (refused) return refused;
  const choice = choiceOf(input);
  if (!choice) return UNREADABLE;
  const db = await getDb();
  const client = await clientRow(db, input.clientId as string);
  if (!client) return NO_CLIENT;
  let result;
  try {
    const readAt = getNow();
    const history = await historyFor(client, choice.customerId, choice.guestSessionIds);
    result = await applyLink(db, { clientId: client.id, customerId: choice.customerId, history, months: choice.months, now: getNow(), readAt });
  } catch (err) {
    const f = failure(err);
    if (f) return f;
    throw err;
  }
  revalidatePath("/app");
  const recorded = result.added === 0 ? "Nothing new to record" : `Recorded ${result.added} payment${result.added === 1 ? "" : "s"}`;
  const through = result.paidThrough ? ` Paid through ${fmtDate(result.paidThrough)}.` : "";
  return { status: "done", message: `${recorded}.${through}` };
});
