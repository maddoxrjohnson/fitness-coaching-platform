import { plural } from "../plural";

/** The coaching terms on sale, in months. Fixed: the coach sets a price per month for each. */
export const TERMS = [1, 3, 6] as const;
export type Term = (typeof TERMS)[number];

export type Pricing = {
  currency: string;
  /** What a month costs on each term, in whole units of the currency; a term is charged in one amount (termTotal). */
  perMonth: Record<Term, number>;
};

/** The prices until the coach saves his own at /app/pricing (decided 21 Dec 2026). */
export const PRICING: Pricing = { currency: "USD", perMonth: { 1: 150, 3: 140, 6: 125 } };

export const formatPrice = (n: number, currency: string = PRICING.currency): string =>
  new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 0 }).format(n);

/** What one term costs in full. */
export const termTotal = (p: Pricing, term: Term): number => p.perMonth[term] * term;

/** What one term saves against paying the 1 month price for as long; 0 when it saves nothing. */
export const termSaving = (p: Pricing, term: Term): number => Math.max(0, p.perMonth[1] * term - termTotal(p, term));

/** "1 month", "3 months". */
export const monthsLabel = (n: number): string => plural(n, "month");

type PricingErrors = Partial<Record<Term, string>>;
type PricingResult = { ok: true; value: Pricing } | { ok: false; errors: PricingErrors };

const MAX_PRICE = 10_000;

const wholeNumber = (raw: unknown): number | null => {
  const t = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim().replace(/^\$/, "") : "";
  return /^\d{1,6}$/.test(t) ? Number(t) : null;
};

/**
 * Checks a price per month for each term: whole numbers only, and a longer term never costs more per month than a
 * shorter one. The currency stays as it is.
 */
export function validatePricing(raw: Partial<Record<Term, unknown>>, currency: string = PRICING.currency): PricingResult {
  const errors: PricingErrors = {};
  const perMonth = { ...PRICING.perMonth };
  let shorter: Term | null = null;
  for (const term of TERMS) {
    const price = wholeNumber(raw[term]);
    if (price === null || price < 1 || price > MAX_PRICE) {
      errors[term] = `Enter a whole price from 1 to ${MAX_PRICE}.`;
      continue;
    }
    if (shorter && price > perMonth[shorter]) errors[term] = `${monthsLabel(term)} should not cost more per month than ${monthsLabel(shorter)}.`;
    perMonth[term] = price;
    shorter = term;
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, value: { currency, perMonth } };
}
