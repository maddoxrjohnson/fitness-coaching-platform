"use server";

import { checkBotId } from "botid/server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { addressBlock, clientKey, createMemoryRateLimiter } from "@/lib/auth/rate-limit";
import { type CheckoutErrors, hasCents, siteOrigin, startCheckout, validateCheckout } from "@/lib/billing/checkout";
import { SPOT_OPENED } from "@/lib/billing/checkout-text";
import { expireSession, getStripe, stripeConfigured } from "@/lib/billing/stripe";
import { isCountedClient, joinWaitlist } from "@/lib/billing/waitlist";
import { isCoachOnly, isDemo } from "@/lib/demo";
import { NoPaymentPageError, NotConfiguredError, reportSiteFailure, siteErrorFields } from "@/lib/log/site-failure";
import { readSiteFull } from "@/lib/site/capacity-store";
import { getPricing } from "@/lib/site/pricing-store";

export type CheckoutState =
  | { status: "idle" }
  | { status: "error"; message: string; errors: CheckoutErrors }
  | { status: "demo" }
  /** The email already has a waitlist entry with its intake in; the form says they are on the waitlist. */
  | { status: "waitlisted" };

// Valid posts that reach the bot check (and so may go on to Stripe): 30 an hour per address, an IPv6 address counting
// as its /64. Phones on one carrier share an address, so it must leave room for many people at once. Invalid tries have their own, looser limit so fixing typos never locks anyone out. Per instance only.
// There is no overall cap: one would let a few dozen addresses refuse every visitor for an hour. BotID (below) is what
// stands against many addresses at once, including one network holding many /64s (a /48 has 65,536).
const started = createMemoryRateLimiter({ perKey: 30, windowMs: 60 * 60 * 1000 });
const invalid = createMemoryRateLimiter({ perKey: 120, windowMs: 60 * 60 * 1000 });

const FIELD_NAMES = ["name", "email", "phone", "timezone", "agree", "plan", "months"];

const UNAVAILABLE = "Payments are not available right now. Try again later.";

// The waitlist holds at most WAITLIST_MAX entries (joinWaitlist); a real queue never comes near it.
const WAITLIST_FULL: CheckoutState = { status: "error", message: "The waitlist is full right now. Try again in a few days.", errors: {} };

const TOO_MANY: CheckoutState = { status: "error", message: "Too many checkouts right now. Try again later.", errors: {} };

// A public endpoint. The price is worked out here from the saved pricing; the page never sends one. While the spots are
// full (site_capacity) it saves a waitlist entry instead of going to Stripe, whatever the page showed, so a page loaded
// before the site filled cannot take a payment. The page's hidden "waitlist" field says it showed the waitlist.
export async function startCheckoutAction(_prev: CheckoutState, formData: FormData): Promise<CheckoutState> {
  // The coach-only copy has no checkout; its proxy closes the page (and Next forwards an action to its own page, which the proxy closes too); this guard stays in case either changes.
  if (isCoachOnly()) return { status: "error", message: UNAVAILABLE, errors: {} };
  // Hidden field that people never see; a filled one is a bot, which is quietly turned away.
  if (String(formData.get("company_url_2") ?? "") !== "") return { status: "error", message: UNAVAILABLE, errors: {} };

  const h = await headers();
  const key = addressBlock(clientKey(h));
  if (started.isLocked(key) || invalid.isLocked(key)) return TOO_MANY;

  const values = Object.fromEntries(FIELD_NAMES.map((n) => [n, typeof formData.get(n) === "string" ? String(formData.get(n)) : ""]));
  let url: string | null = null;
  // The database calls are inside the try too, so an outage shows the message rather than an error page.
  try {
    const db = await getDb();
    const checked = validateCheckout(values, await getPricing(db));
    if (!checked.ok) {
      invalid.recordFailure(key);
      return { status: "error", message: "Fix the highlighted fields.", errors: checked.errors };
    }

    // The open demo is shared by every visitor, so never keep real details or call Stripe.
    if (isDemo()) return { status: "demo" };

    const origin = siteOrigin(process.env.SITE_URL, h);
    // A currency without 2 decimal places would be charged a wrong amount, so it is refused rather than sent.
    if (!stripeConfigured() || !origin || !hasCents(checked.value.currency)) {
      reportSiteFailure("checkout", new NotConfiguredError());
      return { status: "error", message: UNAVAILABLE, errors: {} };
    }

    // Checked again and counted with no await between, so a burst from one address cannot all pass the check above
    // while the database calls are pending. Counted before the bot check, so refused bots use up the limit too.
    if (started.isLocked(key)) return TOO_MANY;
    started.recordFailure(key);

    // Vercel BotID (Basic) on the posts that would open a Stripe session, so card testers cannot script them; the
    // check costs a round trip, so it comes after everything cheaper. instrumentation-client.ts adds its headers to
    // this action's POST to /checkout. Bots get the same message as everyone else. A failed check (off Vercel, say)
    // refuses too. In `next dev` it answers human.
    let bot: boolean;
    try {
      bot = (await checkBotId()).isBot;
    } catch (err) {
      console.error("checkout bot check failed", { error: err instanceof Error ? err.name : "unknown" });
      reportSiteFailure("checkout", err);
      return { status: "error", message: UNAVAILABLE, errors: {} };
    }
    if (bot) {
      console.warn("checkout refused: bot");
      return { status: "error", message: UNAVAILABLE, errors: {} };
    }
    // Read after the bot check, and a failed read throws into the catch below, which refuses: never a payment without
    // knowing the spots are not full.
    const full = await readSiteFull(db);
    if (!full && formData.get("waitlist") === "1") return { status: "error", message: SPOT_OPENED, errors: {} };
    // A client already taking a spot may still pay while full (see isCountedClient for the trade-off).
    if (full && !(await isCountedClient(db, checked.value.email))) {
      const joined = await joinWaitlist(db, checked.value);
      if (!joined.ok) return "full" in joined ? WAITLIST_FULL : { status: "waitlisted" };
      url = `/intake?t=${joined.token}`;
    } else {
      const result = await startCheckout(db, checked.value, origin, (params, options) => getStripe().checkout.sessions.create(params, options), expireSession);
      url = result.ok ? result.url : null;
      if (!result.ok) reportSiteFailure("checkout", new NoPaymentPageError());
    }
  } catch (err) {
    // Stripe refuses some addresses our own check lets through: the visitor's to fix, not a failure.
    if ((err as { code?: unknown } | null)?.code === "email_invalid") return { status: "error", message: "Fix the highlighted fields.", errors: { email: "Enter a valid email address." } };
    // The error name, and a short code (a SQLSTATE or Stripe's code) only: messages can repeat what was typed.
    console.error("checkout failed", siteErrorFields(err));
    reportSiteFailure("checkout", err);
  }
  if (!url) return { status: "error", message: UNAVAILABLE, errors: {} };
  // Outside the try: redirect works by throwing. An absolute URL takes the visitor to Stripe's page; a waitlist entry
  // goes to its intake form on this site.
  redirect(url);
}
