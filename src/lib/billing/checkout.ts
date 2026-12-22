import { and, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type Stripe from "stripe";
import { checkouts } from "../../db/schema";
import { type Db, rowsOf } from "../../db/types";
import { canonicalZone, EMAIL, LIMITS, PHONE, fieldText as text } from "../applications/validate";
import { newIntakeToken } from "../intake/token";
import { PORTAL_LINK_TEXT, portalLoginUrl } from "../site/portal";
import { type Pricing, TERMS, type Term, formatPrice, termTotal } from "../site/pricing";
import { type Billing, PICK_BILLING, billingTerms, isBilling, productName } from "./checkout-text";
import { deleteUnpaidCheckout, purgeUnpaidCheckouts } from "./unpaid-checkouts";

/** The term being bought, priced on the server from the saved pricing. Amounts are in cents. */
export type TermChoice = {
  months: Term;
  /** The whole term's price: charged once, or at the start of every term when it renews. */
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

/**
 * The term and its price for a month count, or null when that is not one of the terms on offer. Only the months are
 * read, so links from before 21 Dec 2026 (plan=monthly&months=1, plan=upfront&months=3) still open their term.
 */
export function chooseTerm(pricing: Pricing, rawMonths: unknown): TermChoice | null {
  const months = TERMS.find((t) => rawMonths === t || rawMonths === String(t));
  if (!months) return null;
  return { months, amountCents: termTotal(pricing, months) * 100, perMonthCents: pricing.perMonth[months] * 100, currency: pricing.currency };
}

/** `billing` is null only for a form joining the waitlist, where nothing is charged: it is asked when a spot is offered. */
export type CheckoutInput = { name: string; email: string; phone: string; timezone: string; billing: Billing | null } & TermChoice;

/** A checkout that goes to Stripe: how it is paid has been chosen. */
export type PaidCheckoutInput = CheckoutInput & { billing: Billing };

/**
 * What `checkouts.plan` holds. The column knows two plans, and its check allows "monthly" for 1 month only, so a 3 or 6
 * month term is "upfront" there even when it renews. Whether a checkout renews is its Stripe session's mode (sessionPaid
 * in ./session-events), never this. A waitlist entry has not chosen yet and is stored as it always was.
 */
export const storedPlan = (input: Pick<CheckoutInput, "months" | "billing">): "monthly" | "upfront" => (input.months === 1 && input.billing !== "once" ? "monthly" : "upfront");

export type CheckoutErrors = Partial<Record<"name" | "email" | "phone" | "timezone" | "agree" | "plan" | "billing", string>>;

type CheckoutResult = { ok: true; value: CheckoutInput } | { ok: false; errors: CheckoutErrors };

/**
 * Checks the checkout form (name, email, phone, time zone, how to pay) and prices the term from `pricing`. A form that
 * showed the waitlist (`waitlist` is "1") may leave out how to pay.
 */
export function validateCheckout(raw: Record<string, unknown>, pricing: Pricing): CheckoutResult {
  const errors: CheckoutErrors = {};
  const name = text(raw.name).replace(/\s+/g, " ");
  const email = text(raw.email).toLowerCase();
  const phone = text(raw.phone);
  const zoneText = text(raw.timezone);
  const timezone = canonicalZone(zoneText) ?? "";
  const choice = chooseTerm(pricing, raw.months);
  const billing = isBilling(raw.billing) ? raw.billing : null;

  if (!name) errors.name = "Enter your name.";
  else if (name.length > LIMITS.name) errors.name = `Keep your name under ${LIMITS.name} characters.`;

  if (!email) errors.email = "Enter your email.";
  else if (email.length > LIMITS.email || !EMAIL.test(email)) errors.email = "Enter a valid email address.";

  if (!phone) errors.phone = "Enter your phone number.";
  else if (!PHONE.test(phone) || phone.replace(/\D/g, "").length < 7) errors.phone = "Enter a valid phone number.";

  if (!timezone || zoneText.length > LIMITS.timezone) errors.timezone = "Choose your time zone.";

  if (raw.agree !== "on") errors.agree = "Tick the box to confirm you are 18 or over and agree to the Terms.";

  if (!billing && raw.waitlist !== "1") errors.billing = PICK_BILLING;

  if (!choice) errors.plan = "That plan is not on offer. Go back to the prices and pick one.";

  if (Object.keys(errors).length || !choice) return { ok: false, errors };
  return { ok: true, value: { name, email, phone, timezone, billing, ...choice } };
}

/**
 * How long a checkout's Stripe page can be paid (Maddox, 18 Dec 2026; Stripe's default is 24 hours and its minimum 30
 * minutes, so this leaves room for a slow call). An open checkout takes no spot (site_capacity), so everyone holding a
 * payable page when the last spot goes can still pay: a short life keeps that few. A waitlist offer holds its spot, so
 * its session keeps Stripe's 24 hours.
 */
const CHECKOUT_SESSION_MS = 35 * 60 * 1000;

/**
 * The Checkout Session for a saved checkout, payable until CHECKOUT_SESSION_MS after `now`. One that renews is a
 * subscription charged every 1, 3 or 6 months; one paid once is a single payment for the term, with a Stripe customer
 * made so later billing can find them. Promotion codes are made in the Stripe dashboard. An existing `customer` is never passed: Checkout would show that customer's saved cards to whoever is
 * paying, so each checkout makes a new customer. After paying, Stripe sends the payer to their intake link, which
 * carries the checkout's one-time `intakeToken` (src/lib/intake/token.ts).
 */
export function sessionParams(checkoutId: string, input: PaidCheckoutInput, origin: string, intakeToken: string, now: Date): Stripe.Checkout.SessionCreateParams {
  return {
    ...paramsFor(checkoutId, input, origin, `${origin}/intake?t=${intakeToken}`, `${origin}/#pricing`),
    expires_at: Math.floor((now.getTime() + CHECKOUT_SESSION_MS) / 1000),
  };
}

/**
 * Where a waitlist entry paying through its offer returns after paying: the thank-you page, as its intake is already
 * in. The webhook knows our sessions by it (madeByOurSite, ./session-events).
 */
export const OFFER_SUCCESS_PATH = "/checkout/done";

/**
 * The Checkout Session for a waitlist entry's offer (payOffer, ./offer): as sessionParams, but it returns to the
 * thank-you page (never to an intake form already sent), and a payer who goes back from Stripe returns to their pay link.
 */
export function offerSessionParams(checkoutId: string, input: PaidCheckoutInput, origin: string, offerToken: string): Stripe.Checkout.SessionCreateParams {
  return paramsFor(checkoutId, input, origin, `${origin}${OFFER_SUCCESS_PATH}`, `${origin}/checkout/offer?t=${offerToken}`);
}

/** The Stripe session mode each way to pay uses; the webhook reads the choice back from it. */
export const SESSION_MODE = { renew: "subscription", once: "payment" } as const;

/** The renewal terms and how to cancel; `where` is the link to do it, last so nothing is read as part of it. */
const renewalNote = (terms: string, where: string) => `${terms} Cancel online any time, and coaching runs to the end of the term already paid for: ${where}`;

function paramsFor(checkoutId: string, input: PaidCheckoutInput, origin: string, successUrl: string, backUrl: string): Stripe.Checkout.SessionCreateParams {
  const currency = input.currency.toLowerCase();
  const terms = billingTerms(input.billing, input.months, formatPrice(input.amountCents / 100, input.currency));
  const product_data = { name: productName(input.billing, input.months) };
  const shared = {
    customer_email: input.email,
    client_reference_id: checkoutId,
    allow_promotion_codes: true,
    // No payment method list: Checkout offers the methods turned on in the Stripe Dashboard. Delayed ones (bank
    // debits) complete the session unpaid; the checkout is then pending until Stripe reports it paid or failed.
    success_url: successUrl,
    cancel_url: backUrl,
  };
  if (input.billing === "renew") {
    const cancelUrl = portalLoginUrl() ?? `${origin}/terms`;
    // On the subscription (shown in the customer portal) and its invoices, so the client keeps a copy of what they agreed
    // to; Virginia's auto-renewal law asks for one.
    const note = renewalNote(terms, cancelUrl);
    return {
      ...shared,
      mode: SESSION_MODE.renew,
      // By Stripe's own button too, where links are Markdown.
      custom_text: { submit: { message: renewalNote(terms, `[${PORTAL_LINK_TEXT}](${cancelUrl})`) } },
      // The subscription carries its checkout too, so its own events can be traced back.
      subscription_data: { metadata: { checkoutId }, description: note, invoice_settings: { description: note } },
      line_items: [
        { quantity: 1, price_data: { currency, unit_amount: input.amountCents, recurring: { interval: "month", interval_count: input.months }, product_data } },
      ],
    };
  }
  return {
    ...shared,
    mode: SESSION_MODE.once,
    custom_text: { submit: { message: terms } },
    customer_creation: "always",
    line_items: [{ quantity: 1, price_data: { currency, unit_amount: input.amountCents, product_data } }],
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

type StartResult = { ok: true; url: string } | { ok: false };

/**
 * Saves the checkout with the hash of a fresh intake link token, asks Stripe for its session (returning to that link)
 * and stores the session id. Returns the Stripe page to send the visitor to. When Stripe fails the row is deleted at
 * once (the visitor never got a payment page). First it runs `purgeUnpaidCheckouts`, and last it closes the payment pages
 * this email opened before (closeEarlier).
 */
export async function startCheckout(
  db: Db,
  input: PaidCheckoutInput,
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
    values (${input.name}, ${input.email}, ${input.phone}, ${input.timezone}, ${storedPlan(input)}, ${input.months}, ${input.amountCents}, ${input.currency}, ${intake.hash})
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
 * each row (sessionExpired in ./session-events). Best effort: a page that cannot be closed never stops the new checkout,
 * and if both are paid after all the coach is told (checkout.paid's `alsoRenewing`).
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

/** The public site's origin for a link the coach sends: SITE_URL's when it is an https address, else null, as the link goes to a client, so never plain http. */
export function publicOrigin(): string | null {
  const origin = process.env.SITE_URL ? siteOrigin(process.env.SITE_URL, new Headers()) : null;
  return origin?.startsWith("https://") ? origin : null;
}
