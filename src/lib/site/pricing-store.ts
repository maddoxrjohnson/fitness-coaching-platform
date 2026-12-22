import { sql } from "drizzle-orm";
import { auditLog, siteSettings } from "../../db/schema";
import { type Db, rowsOf } from "../../db/types";
import { PRICING, type Pricing, type Term, validatePricing } from "./pricing";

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
 * The saved prices, or the built-in ones when none are saved or the saved row is not valid. A row saved before 21 Dec
 * 2026 holds the two plans of that time (`monthly` and `upfront`, no `perMonth`): it reads as the built-in prices, the
 * ones decided for the three terms, until the coach saves the new editor. Read through site_pricing
 * (drizzle/0026_site_pricing.sql), as the public site's role holds no grant on site_settings.
 */
export async function getPricing(db: Db): Promise<Pricing> {
  const res = await db.execute<{ value: unknown }>(sql`select site_pricing() as value`);
  const [row] = rowsOf<{ value: unknown }>(res);
  const v = row?.value as { currency?: unknown; perMonth?: Partial<Record<Term, unknown>> | null } | null | undefined;
  if (!v?.perMonth) return PRICING;
  const checked = validatePricing(v.perMonth, validCurrency(v.currency) ? v.currency : PRICING.currency);
  return checked.ok ? checked.value : PRICING;
}

/**
 * Saves the prices and records the old and new numbers. Returns false when nothing changed. The new keys are merged over
 * the stored row, so the plans of a row from before 21 Dec 2026 stay in it unread: a page of the site opened before that
 * release can still be served by its old code for a while, and must go on charging the prices it shows.
 */
export async function savePricing(db: Db, next: Pricing): Promise<boolean> {
  return db.transaction(async (tx) => {
    const before = await getPricing(tx);
    if (JSON.stringify(before) === JSON.stringify(next)) return false;
    await tx
      .insert(siteSettings)
      .values({ key: KEY, value: next })
      .onConflictDoUpdate({
        target: siteSettings.key,
        set: {
          value: sql`case when jsonb_typeof(${siteSettings.value}) = 'object' then ${siteSettings.value} else '{}'::jsonb end || excluded.value`,
          updatedAt: new Date(),
        },
      });
    await tx.insert(auditLog).values({ action: "pricing.update", entity: "site", meta: { before, after: next } });
    return true;
  });
}
