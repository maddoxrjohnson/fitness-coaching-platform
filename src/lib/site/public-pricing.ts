import { cacheLife } from "next/cache";
import { getDb } from "../../db/client";
import { isCoachOnly } from "../demo";
import { PRICING, type Pricing } from "./pricing";
import { getPricing } from "./pricing-store";

/**
 * The prices as the public home page shows them. Cached so the pricing section is part
 * of the prerendered page (no hole that streams in later and moves the page, and it shows with JavaScript off). The
 * "minutes" profile regenerates the page in the background once it is a minute old, so a visit after a quiet spell
 * still gets the copy from the previous visit (at most an hour old) and the next one the fresh copy; the browser may
 * also keep its copy for five minutes. The coach saves prices from the dashboard, a separate deployment that cannot
 * clear this cache, so a change shows here on that timer only. Being behind is safe: checkout works the
 * price out again on the server.
 *
 * An unreadable database (including at build time, where the public copy may have no database) shows the built-in prices
 * rather than breaking the page or the build. A
 * fallback is kept for seconds, not minutes, so one failed read does not stand in for the saved prices for long.
 * The dashboard copy never serves this page (its proxy sends / to /app), so its build skips the database.
 */
export async function getPublicPricing(): Promise<Pricing> {
  "use cache";
  if (isCoachOnly()) {
    cacheLife("minutes");
    return PRICING;
  }
  let failed = false;
  const pricing = await getDb()
    .then(getPricing)
    .catch(() => {
      failed = true;
      return PRICING;
    });
  // Five minutes is the shortest expiry that stays in the prerender (cacheLife docs, "Prerendering behavior").
  if (failed) cacheLife({ stale: 300, revalidate: 5, expire: 300 });
  else cacheLife("minutes");
  return pricing;
}
