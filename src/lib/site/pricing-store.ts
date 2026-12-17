import { sql } from "drizzle-orm";
import { auditLog, siteSettings } from "../../db/schema";
import { type Db, rowsOf } from "../../db/types";
import { PRICING, type Pricing, validatePricing } from "./pricing";

const KEY = "pricing";

function validCurrency(c: unknown): c is string {
  if (typeof c !== "string" || !/^[A-Z]{3}$/.test(c)) return false;
  try {
    new Intl.NumberFormat("en-US", { style: "currency", currency: c });
    return true;
  } catch {
    return false;
  }
}

/**
 * The saved prices, or the built-in ones when none are saved or the saved row is not valid. Read through site_pricing
 * (drizzle/0026_site_pricing.sql), as the public site's role holds no grant on site_settings.
 */
export async function getPricing(db: Db): Promise<Pricing> {
  const res = await db.execute<{ value: unknown }>(sql`select site_pricing() as value`);
  const [row] = rowsOf<{ value: unknown }>(res);
  const v = row?.value as { currency?: string; monthly?: { perMonth?: number }; upfront?: { perMonth?: number; minMonths?: number } } | undefined;
  if (!v) return PRICING;
  const checked = validatePricing(
    { monthly: v.monthly?.perMonth, upfront: v.upfront?.perMonth, minMonths: v.upfront?.minMonths },
    validCurrency(v.currency) ? v.currency : PRICING.currency,
  );
  return checked.ok ? checked.value : PRICING;
}

/** Saves the prices and records the old and new numbers. Returns false when nothing changed. */
export async function savePricing(db: Db, next: Pricing): Promise<boolean> {
  return db.transaction(async (tx) => {
    const before = await getPricing(tx);
    if (JSON.stringify(before) === JSON.stringify(next)) return false;
    await tx
      .insert(siteSettings)
      .values({ key: KEY, value: next })
      .onConflictDoUpdate({ target: siteSettings.key, set: { value: next, updatedAt: new Date() } });
    await tx.insert(auditLog).values({ action: "pricing.update", entity: "site", meta: { before, after: next } });
    return true;
  });
}
