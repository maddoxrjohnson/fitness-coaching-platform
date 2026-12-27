import Stripe from "stripe";
import type { StripeCalls } from "./event-types";
import type { CoachStripe } from "./link-history";
import type { OfferStripe } from "./offer";
import { idOf } from "./stripe-objects";

/**
 * A Stripe client on Stripe's fetch-based HTTP client (which works in any runtime with fetch), pinned to the API version
 * this SDK was built for, so a dashboard upgrade cannot change payloads.
 */
const newClient = (key: string) => new Stripe(key, { httpClient: Stripe.createFetchHttpClient(), apiVersion: Stripe.API_VERSION });

let client: Stripe | undefined;

/** True when the secret key is set, so checkouts can be made. Never reads or shows the key's value beyond that. */
export const stripeConfigured = (): boolean => Boolean(process.env.STRIPE_SECRET_KEY);

/** The Stripe client, made on first use from STRIPE_SECRET_KEY. */
export function getStripe(): Stripe {
  if (client) return client;
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("STRIPE_SECRET_KEY is not set");
  client = newClient(key);
  return client;
}

let coachClient: Stripe | undefined;

/** True when the coach app's Stripe key is set, so a client can be linked to Stripe. Never reads the value beyond that. */
export const coachStripeConfigured = (): boolean => Boolean(process.env.STRIPE_COACH_KEY);

/** The coach app's Stripe client, made on first use from STRIPE_COACH_KEY (a restricted key), as getStripe makes its own. */
function getCoachStripe(): Stripe {
  if (coachClient) return coachClient;
  const key = process.env.STRIPE_COACH_KEY;
  if (!key) throw new Error("STRIPE_COACH_KEY is not set");
  coachClient = newClient(key);
  return coachClient;
}

// A cap on how far each list is read, so a runaway account cannot hold a request open; far above one client's history.
const LIST_LIMIT = 1000;

/** Null for an object Stripe does not have; any other error is thrown. */
async function orNull<T>(read: Promise<T>): Promise<T | null> {
  try {
    return await read;
  } catch (err) {
    if (err instanceof Stripe.errors.StripeError && err.code === "resource_missing") return null;
    throw err;
  }
}

/**
 * The read-only calls linking a client to Stripe makes (./link-history), on the client from STRIPE_COACH_KEY. Search by name
 * quotes the name, so it matches it exactly and cannot add terms to the query.
 */
export function coachStripe(): CoachStripe {
  const stripe = () => getCoachStripe();
  return {
    customersByEmail: (email) => stripe().customers.list({ email, limit: 100 }).autoPagingToArray({ limit: LIST_LIMIT }),
    customersByName: (name) =>
      stripe()
        .customers.search({ query: `name:"${name.replace(/["\\]/g, "\\$&")}"`, limit: 100 })
        .autoPagingToArray({ limit: LIST_LIMIT }),
    async retrieveCustomer(id) {
      const c = await orNull(stripe().customers.retrieve(id));
      return c && !c.deleted ? c : null;
    },
    // A customer Stripe never had is not deleted: only the deleted stub Stripe keeps counts.
    customerDeleted: async (id) => (await orNull(stripe().customers.retrieve(id)))?.deleted === true,
    completeSessionsByEmail: (email) => stripe().checkout.sessions.list({ customer_details: { email }, status: "complete", limit: 100 }).autoPagingToArray({ limit: LIST_LIMIT }),
    retrieveSession: (id) => orNull(stripe().checkout.sessions.retrieve(id)),
    paidInvoices: (customer) =>
      stripe().invoices.list({ customer, status: "paid", expand: ["data.payments"], limit: 100 }).autoPagingToArray({ limit: LIST_LIMIT }),
    paymentIntents: (customer) =>
      stripe().paymentIntents.list({ customer, expand: ["data.latest_charge"], limit: 100 }).autoPagingToArray({ limit: LIST_LIMIT }),
    retrievePaymentIntent: (id) => orNull(stripe().paymentIntents.retrieve(id, { expand: ["latest_charge"] })),
    subscriptions: (customer) => stripe().subscriptions.list({ customer, status: "all", limit: 100 }).autoPagingToArray({ limit: LIST_LIMIT }),
  };
}

/**
 * The customer a payment intent belongs to, for naming a disputed payment's client (PaymentCustomer, ./payment-reports), on
 * the client from STRIPE_COACH_KEY. Null when it has none or Stripe has no such payment. One short try, as the alerts
 * email waits for it.
 */
export async function paymentCustomer(paymentIntent: string): Promise<string | null> {
  return idOf((await orNull(getCoachStripe().paymentIntents.retrieve(paymentIntent, {}, { timeout: 4000, maxNetworkRetries: 0 })))?.customer);
}

/**
 * The Stripe calls the webhook's handlers and the daily renewal job (./move-renewal) make, on the client from getStripe
 * (made at the first call). Retrieving a subscription Stripe does not have gives null.
 */
export function billingStripe(): StripeCalls {
  return {
    async retrieveSubscription(id) {
      return orNull(getStripe().subscriptions.retrieve(id));
    },
    async cancelSubscription(id) {
      await getStripe().subscriptions.cancel(id);
    },
    async setTrialEnd(id, at) {
      await getStripe().subscriptions.update(id, { trial_end: Math.floor(at.getTime() / 1000), proration_behavior: "none" });
    },
  };
}

/**
 * Closes an open Checkout Session (ExpireSession, ./checkout). Stripe refuses one that is paid, expired or unknown: fine.
 * One short try, as a visitor is waiting for their own payment page while it runs.
 */
export async function expireSession(id: string): Promise<void> {
  try {
    await getStripe().checkout.sessions.expire(id, {}, { timeout: 4000, maxNetworkRetries: 0 });
  } catch (err) {
    if (err instanceof Stripe.errors.StripeInvalidRequestError) return;
    throw err;
  }
}

/**
 * The Stripe calls a waitlist entry's Pay button makes (payOffer, ./offer), on the client from getStripe. Retrieving a
 * session Stripe does not have gives null.
 */
export function offerStripe(): OfferStripe {
  return {
    create: (params, options) => getStripe().checkout.sessions.create(params, options),
    async retrieve(id) {
      const s = await orNull(getStripe().checkout.sessions.retrieve(id));
      return s && { status: s.status, url: s.url, mode: s.mode, amountCents: s.amount_subtotal, currency: s.currency };
    },
    expire: expireSession,
  };
}

/**
 * Checks a webhook's signature against STRIPE_WEBHOOK_SECRET and returns the event, or null when the signature,
 * secret or body is missing or wrong. Async with SubtleCrypto, so it runs on Workers too. Needs no API key.
 */
export async function verifyWebhook(rawBody: string, signature: string | null, secret = process.env.STRIPE_WEBHOOK_SECRET): Promise<Stripe.Event | null> {
  if (!signature || !secret) return null;
  try {
    return await Stripe.webhooks.constructEventAsync(rawBody, signature, secret, undefined, Stripe.createSubtleCryptoProvider());
  } catch {
    return null;
  }
}

const CUSTOMER_ID = /^cus_[A-Za-z0-9]+$/;
const SUBSCRIPTION_ID = /^sub_[A-Za-z0-9]+$/;

const dashboardKey = () => process.env.STRIPE_COACH_KEY || process.env.STRIPE_SECRET_KEY;
const dashboard = (key: string | undefined) => `https://dashboard.stripe.com${key && /^(sk|rk)_test_/.test(key) ? "/test" : ""}`;

/**
 * The customer's page in the Stripe dashboard: under /test when the key in use is a test key, else live. The key is the
 * coach app's (STRIPE_COACH_KEY) when set, else the site's secret key. Only the key's prefix is read, on the server; the
 * key is never sent anywhere. Null for an id that is not a customer id.
 */
export function stripeCustomerUrl(customerId: string, key = dashboardKey()): string | null {
  if (!CUSTOMER_ID.test(customerId)) return null;
  return `${dashboard(key)}/customers/${customerId}`;
}

/** The subscription's page in the Stripe dashboard, worked out as the customer's is. Null for an id that is not one. */
export function stripeSubscriptionUrl(subscriptionId: string, key = dashboardKey()): string | null {
  return SUBSCRIPTION_ID.test(subscriptionId) ? `${dashboard(key)}/subscriptions/${subscriptionId}` : null;
}
