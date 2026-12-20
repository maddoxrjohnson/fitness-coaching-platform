import { and, count, desc, eq, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import type Stripe from "stripe";
import { auditLog, checkouts } from "../../db/schema";
import { type Db, rowsOf } from "../../db/types";
import { canonicalZone, EMAIL, LIMITS, PHONE, fieldText as text } from "../applications/validate";
import { newIntakeToken } from "../intake/token";
import type { Pricing } from "../site/pricing";

export type Plan = "monthly" | "upfront";

/** What is being bought, priced on the server from the saved pricing. Amounts are in cents. */
export type PlanChoice = {
  plan: Plan;
  months: number;
  /** Per month for monthly (charged each month); the whole block for upfront (charged once). */
  amountCents: number;
  perMonthCents: number;
  currency: string;
};

/**
 * True when the currency has 2 decimal places, as the cents maths here assumes (whole prices times 100). Any other
 * currency (yen has none) would be charged a wrong amount, so checkout refuses it.
 */
export function hasCents(currency: string): boolean {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions().maximumFractionDigits === 2;
  } catch {
    return false;
  }
}

/** The upfront lengths on offer: the coach's minimum and twice it. */
export const upfrontLengths = (p: Pricing): [number, number] => [p.upfront.minMonths, p.upfront.minMonths * 2];

/** The plan and price for a plan name and month count, or null when that is not one of the plans on offer. */
export function choosePlan(pricing: Pricing, rawPlan: unknown, rawMonths: unknown): PlanChoice | null {
  const months = typeof rawMonths === "string" && /^\d{1,2}$/.test(rawMonths) ? Number(rawMonths) : typeof rawMonths === "number" ? rawMonths : NaN;
  if (rawPlan === "monthly" && months === 1) {
    const cents = pricing.monthly.perMonth * 100;
    return { plan: "monthly", months: 1, amountCents: cents, perMonthCents: cents, currency: pricing.currency };
  }
  if (rawPlan === "upfront" && (upfrontLengths(pricing) as number[]).includes(months)) {
    const cents = pricing.upfront.perMonth * 100;
    return { plan: "upfront", months, amountCents: cents * months, perMonthCents: cents, currency: pricing.currency };
  }
  return null;
}

export type CheckoutInput = { name: string; email: string; phone: string; timezone: string } & PlanChoice;

export type CheckoutErrors = Partial<Record<"name" | "email" | "phone" | "timezone" | "agree" | "plan", string>>;

export type CheckoutResult = { ok: true; value: CheckoutInput } | { ok: false; errors: CheckoutErrors };

/** Checks the checkout form (name, email, phone, time zone) and prices the plan from `pricing`. */
export function validateCheckout(raw: Record<string, unknown>, pricing: Pricing): CheckoutResult {
  const errors: CheckoutErrors = {};
  const name = text(raw.name).replace(/\s+/g, " ");
  const email = text(raw.email).toLowerCase();
  const phone = text(raw.phone);
  const zoneText = text(raw.timezone);
  const timezone = canonicalZone(zoneText) ?? "";
  const choice = choosePlan(pricing, raw.plan, raw.months);

  if (!name) errors.name = "Enter your name.";
  else if (name.length > LIMITS.name) errors.name = `Keep your name under ${LIMITS.name} characters.`;

  if (!email) errors.email = "Enter your email.";
  else if (email.length > LIMITS.email || !EMAIL.test(email)) errors.email = "Enter a valid email address.";

  if (!phone) errors.phone = "Enter your phone number.";
  else if (!PHONE.test(phone) || phone.replace(/\D/g, "").length < 7) errors.phone = "Enter a valid phone number.";

  if (!timezone || zoneText.length > LIMITS.timezone) errors.timezone = "Choose your time zone.";

  if (raw.agree !== "on") errors.agree = "Tick the box to confirm you are 18 or over and agree to the Terms.";

  if (!choice) errors.plan = "That plan is not on offer. Go back to the prices and pick one.";

  if (Object.keys(errors).length || !choice) return { ok: false, errors };
  return { ok: true, value: { name, email, phone, timezone, ...choice } };
}

const planName = (c: PlanChoice) => (c.plan === "monthly" ? "Coaching, month to month" : `Coaching, ${c.months} months paid upfront`);

/**
 * How long a checkout's Stripe page can be paid (Maddox, 18 Dec 2026; Stripe's default is 24 hours and its minimum 30
 * minutes, so this leaves room for a slow call). An open checkout takes no spot (site_capacity), so everyone holding a
 * payable page when the last spot goes can still pay: a short life keeps that few. A waitlist offer holds its spot, so
 * its session keeps Stripe's 24 hours.
 */
export const CHECKOUT_SESSION_MS = 35 * 60 * 1000;

/**
 * The Checkout Session for a saved checkout, payable until CHECKOUT_SESSION_MS after `now`. Monthly is a subscription with a monthly price; upfront is one payment
 * for the block, with a Stripe customer made so later billing can find them. Promotion codes are made in the Stripe
 * dashboard. An existing `customer` is never passed: Checkout would show that customer's saved cards to whoever is
 * paying, so each checkout makes a new customer. After paying, Stripe sends the payer to their intake link, which
 * carries the checkout's one-time `intakeToken` (src/lib/intake/token.ts).
 */
export function sessionParams(checkoutId: string, input: CheckoutInput, origin: string, intakeToken: string, now: Date): Stripe.Checkout.SessionCreateParams {
  return {
    ...paramsFor(checkoutId, input, `${origin}/intake?t=${intakeToken}`, `${origin}/#pricing`),
    expires_at: Math.floor((now.getTime() + CHECKOUT_SESSION_MS) / 1000),
  };
}

/**
 * Where a waitlist entry paying through its offer returns after paying: the thank-you page, as its intake is already
 * in. The webhook knows our sessions by it (madeByOurSite, ./events).
 */
export const OFFER_SUCCESS_PATH = "/checkout/done";

/**
 * The Checkout Session for a waitlist entry's offer (payOffer, ./offer): as sessionParams, but it returns to the
 * thank-you page (never to an intake form already sent), and a payer who goes back from Stripe returns to their pay link.
 */
export function offerSessionParams(checkoutId: string, input: CheckoutInput, origin: string, offerToken: string): Stripe.Checkout.SessionCreateParams {
  return paramsFor(checkoutId, input, `${origin}${OFFER_SUCCESS_PATH}`, `${origin}/checkout/offer?t=${offerToken}`);
}

function paramsFor(checkoutId: string, input: CheckoutInput, successUrl: string, cancelUrl: string): Stripe.Checkout.SessionCreateParams {
  const currency = input.currency.toLowerCase();
  const shared = {
    customer_email: input.email,
    client_reference_id: checkoutId,
    allow_promotion_codes: true,
    // No payment method list: Checkout offers the methods turned on in the Stripe Dashboard. Delayed ones (bank
    // debits) complete the session unpaid; the checkout is then pending until Stripe reports it paid or failed.
    success_url: successUrl,
    cancel_url: cancelUrl,
  };
  if (input.plan === "monthly") {
    return {
      ...shared,
      mode: "subscription",
      // The subscription carries its checkout too, so its own events can be traced back.
      subscription_data: { metadata: { checkoutId } },
      line_items: [
        { quantity: 1, price_data: { currency, unit_amount: input.amountCents, recurring: { interval: "month" }, product_data: { name: planName(input) } } },
      ],
    };
  }
  return {
    ...shared,
    mode: "payment",
    customer_creation: "always",
    line_items: [{ quantity: 1, price_data: { currency, unit_amount: input.amountCents, product_data: { name: planName(input) } } }],
  };
}

/** Makes a Checkout Session; the real one calls Stripe, tests pass a fake. */
export type CreateSession = (
  params: Stripe.Checkout.SessionCreateParams,
  options: { idempotencyKey: string },
) => Promise<{ id: string; url: string | null }>;

/**
 * Closes a Checkout Session so it can no longer be paid; the real one is expireSession in ./stripe. One that is already
 * paid, expired or unknown to Stripe is left as it is, without an error.
 */
export type ExpireSession = (id: string) => Promise<void>;

export type StartResult = { ok: true; url: string } | { ok: false };

/** Open checkouts older than this are deleted; a Checkout Session expires after 24 hours at most. */
export const OPEN_CHECKOUT_TTL_MS = 48 * 60 * 60 * 1000;

/**
 * Pending checkouts (completed, payment still settling) older than this are deleted. Stripe always reports a delayed
 * payment as succeeded or failed, well within this; the purge only catches a report that was lost.
 */
export const PENDING_CHECKOUT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** The purge's cut-offs as of `now`: open checkouts made before `open`, pending ones made before `pending`. */
const unpaidCutoffs = (now: Date) => ({ open: new Date(now.getTime() - OPEN_CHECKOUT_TTL_MS), pending: new Date(now.getTime() - PENDING_CHECKOUT_TTL_MS) });

/**
 * What the purge handles as of `now`: open checkouts older than 48 hours and pending ones older than 30 days (deleted,
 * as site_purge_checkouts does), and waitlist entries paying through an offer whose result never came (released, as
 * site_release_stale_offers does): one with an offer session made over 48 hours ago, or pending 30 days after its
 * session was made. Every cut-off is clamped to the database's clock as well, as in both functions.
 */
const unpaidCheckouts = (now: Date) => {
  const cut = unpaidCutoffs(now);
  const openBefore = sql`least(${cut.open.toISOString()}::timestamptz, now() - interval '48 hours')`;
  const pendingBefore = sql`least(${cut.pending.toISOString()}::timestamptz, now() - interval '30 days')`;
  const sessionAt = sql`coalesce(${checkouts.sessionStartedAt}, '-infinity'::timestamptz)`;
  return or(
    and(isNull(checkouts.waitlistedAt), or(and(eq(checkouts.status, "open"), lt(checkouts.createdAt, openBefore)), and(eq(checkouts.status, "pending"), lt(checkouts.createdAt, pendingBefore)))),
    and(
      isNotNull(checkouts.waitlistedAt),
      eq(checkouts.status, "waitlist"),
      isNotNull(checkouts.stripeSessionId),
      sql`${sessionAt} < ${openBefore}`,
    ),
    and(
      isNotNull(checkouts.waitlistedAt),
      eq(checkouts.status, "pending"),
      sql`coalesce(${checkouts.sessionStartedAt}, ${checkouts.createdAt}) < ${pendingBefore}`,
    ),
  );
};

/** How many checkouts `purgeUnpaidCheckouts` would delete or release now (for a dry run). */
export async function countUnpaidCheckouts(db: Db, now: Date): Promise<number> {
  const [r] = await db.select({ n: count() }).from(checkouts).where(unpaidCheckouts(now));
  return r.n;
}

/**
 * Deletes open checkouts older than 48 hours, those whose expiry event was lost, and pending ones older than 30 days,
 * those whose payment result was lost, so details typed for a payment never made are not kept. A waitlist entry paying
 * through an offer is never deleted here: one whose result was lost the same way (an offer session over 48 hours old
 * still stored, or pending 30 days after its session was made) goes back on the waitlist with its offer, its session
 * cleared, so it is no longer held as paying and its intake is kept (the waitlist purge, ./waitlist, bounds it from
 * then on), with one `waitlist.release` audit row holding the two counts. Returns how many it deleted or released.
 * Runs at each checkout start, from the daily cron (`/api/cron/purge`) and from `scripts/purge.ts`.
 */
export async function purgeUnpaidCheckouts(db: Db, now: Date): Promise<number> {
  // Through site_purge_checkouts (drizzle/0036_purge_clamp.sql) and
  // site_release_stale_offers (0033): the hosted site's role holds no DELETE on checkouts, so it can never delete a
  // paid one (and its intake) itself, nor move a waitlist entry.
  const cut = unpaidCutoffs(now);
  const open = cut.open.toISOString();
  const pending = cut.pending.toISOString();
  return db.transaction(async (tx) => {
    const released = rowsOf<{ v: { sessions: number; pending: number } }>(
      await tx.execute(sql`select site_release_stale_offers(${open}::timestamptz, ${pending}::timestamptz) as v`),
    )[0].v;
    if (released.sessions > 0 || released.pending > 0) {
      await tx.insert(auditLog).values({ action: "waitlist.release", entity: "checkout", entityId: null, meta: { sessions: released.sessions, pending: released.pending } });
    }
    const res = await tx.execute(sql`select site_purge_checkouts(${open}::timestamptz, ${pending}::timestamptz) as n`);
    return rowsOf<{ n: number }>(res)[0].n + released.sessions + released.pending;
  });
}

/**
 * Deletes one checkout when its status is one of `statuses` (open or pending; a paid checkout, and a row that started
 * on the waitlist, are never deleted here),
 * through site_delete_checkout (drizzle/0029_site_checkout_guard.sql), as the hosted site's role holds no DELETE on
 * checkouts. Returns whether it deleted it.
 */
export async function deleteUnpaidCheckout(db: Db, id: string, statuses: readonly ("open" | "pending")[]): Promise<boolean> {
  const list = sql.join(
    statuses.map((s) => sql`${s}`),
    sql`, `,
  );
  const res = await db.execute(sql`select site_delete_checkout(${id}::uuid, array[${list}]::text[]) as ok`);
  return rowsOf<{ ok: boolean }>(res)[0].ok;
}

/**
 * Saves the checkout with the hash of a fresh intake link token, asks Stripe for its session (returning to that link)
 * and stores the session id. Returns the Stripe page to send the visitor to. When Stripe fails the row is deleted at
 * once (the visitor never got a payment page). First it runs `purgeUnpaidCheckouts`, and last it closes the payment pages
 * this email opened before (closeEarlier).
 */
export async function startCheckout(
  db: Db,
  input: CheckoutInput,
  origin: string,
  createSession: CreateSession,
  expireSession: ExpireSession,
  now: Date = new Date(),
): Promise<StartResult> {
  await purgeUnpaidCheckouts(db, now);
  const intake = newIntakeToken();
  // Plain SQL naming only these columns: the hosted site's role may insert no others (scripts/site-role.sql), and
  // drizzle's insert names every column. Status, client, paid time and Stripe ids take their defaults.
  const res = await db.execute(sql`
    insert into checkouts (name, email, phone, timezone, plan, months, amount_cents, currency, intake_token_hash)
    values (${input.name}, ${input.email}, ${input.phone}, ${input.timezone}, ${input.plan}, ${input.months}, ${input.amountCents}, ${input.currency}, ${intake.hash})
    returning id`);
  const [row] = rowsOf<{ id: string }>(res);
  // The checkout id as the idempotency key: a retried request for this checkout gets the same session back.
  const drop = () => deleteUnpaidCheckout(db, row.id, ["open"]);
  let session: Awaited<ReturnType<CreateSession>>;
  try {
    session = await createSession(sessionParams(row.id, input, origin, intake.token, now), { idempotencyKey: `checkout-${row.id}` });
  } catch (err) {
    await drop();
    throw err;
  }
  if (!session.url) {
    await drop();
    return { ok: false };
  }
  await db.update(checkouts).set({ stripeSessionId: session.id }).where(eq(checkouts.id, row.id));
  await closeEarlier(db, row.id, input.email, expireSession);
  return { ok: true, url: session.url };
}

/** The most earlier payment pages one checkout start closes, the newest first. */
const CLOSE_EARLIER_CAP = 5;

/**
 * Closes the payment pages the same email opened before checkout `id` and has not paid, so someone who starts again (a
 * second tab, or back and another plan) cannot pay both and end up with two plans. Only older ones, so of two started at
 * once the newer page always stays open. A waitlist entry's offer page is left alone. Stripe's expired event then deletes
 * each row (sessionExpired in ./events). Best effort: a page that cannot be closed never stops the new checkout, and if
 * both are paid after all the coach is told (checkout.paid's `alsoRenewing`).
 */
async function closeEarlier(db: Db, id: string, email: string, expireSession: ExpireSession): Promise<void> {
  try {
    const earlier = await db
      .select({ session: checkouts.stripeSessionId })
      .from(checkouts)
      .where(
        and(
          sql`lower(${checkouts.email}) = lower(${email})`,
          eq(checkouts.status, "open"),
          isNull(checkouts.waitlistedAt),
          isNotNull(checkouts.stripeSessionId),
          sql`${checkouts.createdAt} < (select c.created_at from checkouts c where c.id = ${id}::uuid)`,
        ),
      )
      .orderBy(desc(checkouts.createdAt))
      .limit(CLOSE_EARLIER_CAP);
    const results = await Promise.allSettled(earlier.map((e) => expireSession(e.session!)));
    const failed = results.filter((r) => r.status === "rejected").length;
    if (failed > 0) console.warn("earlier checkout not closed", { failed });
  } catch (err) {
    console.warn("earlier checkouts not read", { error: err instanceof Error ? err.name : "unknown" });
  }
}

/**
 * The site's origin for Stripe's return links: SITE_URL when set, otherwise the request's own host. Behind a proxy
 * the forwarded protocol is used; localhost defaults to http, anything else to https.
 */
export function siteOrigin(siteUrl: string | undefined, h: Headers): string | null {
  if (siteUrl) {
    try {
      return new URL(siteUrl).origin;
    } catch {
      return null;
    }
  }
  const host = h.get("x-forwarded-host") ?? h.get("host");
  if (!host || !/^[a-z0-9.-]+(:\d+)?$/i.test(host)) return null;
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host);
  const proto = h.get("x-forwarded-proto")?.split(",")[0].trim() ?? (local ? "http" : "https");
  return `${proto === "http" ? "http" : "https"}://${host}`;
}
