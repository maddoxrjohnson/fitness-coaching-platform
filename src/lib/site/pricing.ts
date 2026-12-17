export type Pricing = {
  currency: string;
  /** Paid month to month. */
  monthly: { perMonth: number };
  /** Paid upfront for at least `minMonths` months. */
  upfront: { perMonth: number; minMonths: number };
};

/** Starting prices, used until the coach saves their own at /app/pricing. */
export const PRICING: Pricing = {
  currency: "USD",
  monthly: { perMonth: 150 },
  upfront: { perMonth: 125, minMonths: 3 },
};

export const formatPrice = (n: number, currency: string = PRICING.currency): string =>
  new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 0 }).format(n);

/** What the upfront plan costs for its minimum length, and what it saves against paying monthly. */
export function upfrontSummary(p: Pricing = PRICING) {
  const total = p.upfront.perMonth * p.upfront.minMonths;
  const saved = (p.monthly.perMonth - p.upfront.perMonth) * p.upfront.minMonths;
  return { total, saved };
}

export type PricingErrors = Partial<Record<"monthly" | "upfront" | "minMonths", string>>;
export type PricingResult = { ok: true; value: Pricing } | { ok: false; errors: PricingErrors };

const MAX_PRICE = 10_000;

const wholeNumber = (raw: unknown): number | null => {
  const t = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim().replace(/^\$/, "") : "";
  return /^\d{1,6}$/.test(t) ? Number(t) : null;
};

/** Whole dollars only. Paying upfront must not cost more per month than paying monthly. The currency stays as it is. */
export function validatePricing(raw: Record<string, unknown>, currency: string = PRICING.currency): PricingResult {
  const errors: PricingErrors = {};
  const monthly = wholeNumber(raw.monthly);
  const upfront = wholeNumber(raw.upfront);
  const minMonths = wholeNumber(raw.minMonths);
  if (monthly === null || monthly < 1 || monthly > MAX_PRICE) errors.monthly = `Enter a whole price from 1 to ${MAX_PRICE}.`;
  if (upfront === null || upfront < 1 || upfront > MAX_PRICE) errors.upfront = `Enter a whole price from 1 to ${MAX_PRICE}.`;
  if (minMonths === null || minMonths < 2 || minMonths > 24) errors.minMonths = "Enter a whole number of months from 2 to 24.";
  if (!errors.monthly && !errors.upfront && upfront! > monthly!) errors.upfront = "Paying upfront should not cost more per month than month to month.";
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { currency, monthly: { perMonth: monthly! }, upfront: { perMonth: upfront!, minMonths: minMonths! } } };
}
