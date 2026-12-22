/**
 * The Stripe customer portal's login link, from STRIPE_PORTAL_LOGIN_URL, where a client manages or cancels their plan.
 * Only an https:// URL is used; anything else, or empty, is null. The public pages that show it are prerendered, so
 * the value set when `next build` runs is the one they show; change it and rebuild. The checkout reads it as it runs, for
 * the renewal terms it gives Stripe (src/lib/billing/checkout.ts).
 */
export function portalLoginUrl(): string | null {
  const value = process.env.STRIPE_PORTAL_LOGIN_URL?.trim();
  if (!value) return null;
  try {
    return new URL(value).protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

export const PORTAL_LINK_TEXT = "Manage or cancel your plan";
