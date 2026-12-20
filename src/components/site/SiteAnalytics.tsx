"use client";

import { Analytics, type BeforeSendEvent } from "@vercel/analytics/next";

/**
 * Drops everything after the path from an event's URL. Checkout and intake addresses carry Stripe ids and tokens in their
 * query string (`/checkout/done?session_id=…`), and none of that may reach the analytics service. The origin stays.
 */
export function stripQueryAndHash(event: BeforeSendEvent): BeforeSendEvent {
  try {
    const url = new URL(event.url);
    return { ...event, url: url.origin + url.pathname };
  } catch {
    // Not a parseable address: cut at the first "?" or "#" so nothing after it can leave the page.
    return { ...event, url: event.url.split(/[?#]/)[0] };
  }
}

/** Cookieless page-view counts for the public site, rendered by the root layout only there (see layout.tsx). */
export default function SiteAnalytics() {
  return <Analytics beforeSend={stripQueryAndHash} />;
}
