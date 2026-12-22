"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { addressBlock, clientKey, createMemoryRateLimiter } from "@/lib/auth/rate-limit";
import { siteOrigin } from "@/lib/billing/checkout";
import { PICK_BILLING, RELOAD_MESSAGE, isBilling } from "@/lib/billing/checkout-text";
import { payOffer } from "@/lib/billing/offer";
import type { OfferTextKey } from "@/lib/billing/offer-text";
import { offerStripe, stripeConfigured } from "@/lib/billing/stripe";
import { isCoachOnly, isDemo } from "@/lib/demo";
import { hashIntakeToken } from "@/lib/intake/token";
import { NoPaymentPageError, NotConfiguredError, reportSiteFailure, siteErrorFields } from "@/lib/log/site-failure";
import { passesBotCheck } from "@/lib/site/bot-check";
import { honeypotOf } from "@/lib/site/honeypot";
import { getPricing } from "@/lib/site/pricing-store";

export type OfferPayState =
  | { status: "idle" }
  | { status: "error"; message: string; billing?: string }
  | { status: "demo" }
  /** No Pay button any more: the text from OFFER_TEXT replaces the form. */
  | { status: OfferTextKey };

// As the checkout action's (src/app/checkout/actions.ts): presses that reach the bot check (and so may go on to
// Stripe), 30 an hour per address, an IPv6 address counting as its /64; links that are not one of ours have their own,
// looser limit. Per instance only.
const started = createMemoryRateLimiter({ perKey: 30, windowMs: 60 * 60 * 1000 });
const invalid = createMemoryRateLimiter({ perKey: 120, windowMs: 60 * 60 * 1000 });

const UNAVAILABLE: OfferPayState = { status: "error", message: "Payments are not available right now. Try again later." };

const TOO_MANY: OfferPayState = { status: "error", message: "Too many tries right now. Try again later." };

// A public endpoint: the Pay button on a waitlist entry's pay link. It sends only the link's token (hidden field `t`) and
// whether to renew or pay once; the months and price come from the entry and the saved prices (payOffer). The token is
// never logged.
export async function payOfferAction(_prev: OfferPayState, formData: FormData): Promise<OfferPayState> {
  // The coach-only copy has no pay link; its proxy closes the page (and an action posted to it), as for /checkout.
  if (isCoachOnly()) return UNAVAILABLE;
  // Hidden field that people never see; a filled one is a bot, which is quietly turned away.
  if (honeypotOf(formData) !== "") return UNAVAILABLE;

  const h = await headers();
  const key = addressBlock(clientKey(h));
  if (started.isLocked(key) || invalid.isLocked(key)) return TOO_MANY;

  const token = formData.get("t");
  if (!hashIntakeToken(token)) {
    invalid.recordFailure(key);
    return { status: "gone" };
  }
  // A page from before the way to pay was asked never sends it: a reload shows the choice (as in the checkout action).
  if (!formData.has("billing")) return { status: "error", message: RELOAD_MESSAGE };
  const billing = formData.get("billing");
  if (!isBilling(billing)) return { status: "error", message: "Fix the highlighted field.", billing: PICK_BILLING };
  // The open demo is shared by every visitor, so never call Stripe.
  if (isDemo()) return { status: "demo" };

  const origin = siteOrigin(process.env.SITE_URL, h);
  if (!stripeConfigured() || !origin) {
    reportSiteFailure("offer", new NotConfiguredError());
    return UNAVAILABLE;
  }

  // Checked again and counted with no await between, as in the checkout action.
  if (started.isLocked(key)) return TOO_MANY;
  started.recordFailure(key);

  if (!(await passesBotCheck("offer pay", "offer"))) return UNAVAILABLE;

  let url: string | null = null;
  try {
    const db = await getDb();
    const result = await payOffer(db, token, billing, await getPricing(db), origin, offerStripe());
    if (!result.ok) {
      if (result.reason === "unavailable") {
        reportSiteFailure("offer", new NoPaymentPageError());
        return UNAVAILABLE;
      }
      if (result.reason === "gone") invalid.recordFailure(key);
      return { status: result.reason };
    }
    url = result.url;
  } catch (err) {
    // The error name, and a short code (a SQLSTATE or Stripe's code) only.
    console.error("offer pay failed", siteErrorFields(err));
    reportSiteFailure("offer", err);
  }
  if (!url) return UNAVAILABLE;
  // Outside the try: redirect works by throwing. An absolute URL: Stripe's payment page.
  redirect(url);
}
