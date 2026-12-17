/** A calendar date ("2026-12-14") as "Dec 14, 2026"; the date is not moved by any time zone. */
export const fmtDate = (d: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }).format(new Date(`${d}T00:00:00Z`));

/** An amount in the currency's smallest unit, as "$150.00". */
export const money = (cents: number, currency: string) => new Intl.NumberFormat("en-US", { style: "currency", currency }).format(cents / 100);

/** An amount as `money` gives it, without the cents when they are zero ("$150", "$149.50"). */
const shortMoney = (cents: number, currency: string) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency, ...(cents % 100 === 0 ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {}) }).format(cents / 100);

/** What the client pays, as the Billing panel's Price row says it: "$150 / month", "$250 for 2 months" or "$250, one-off". */
export function priceLabel(price: { amountCents: number; currency: string; per: "month" } | { amountCents: number; currency: string; months: number | null }): string {
  const amount = shortMoney(price.amountCents, price.currency);
  if ("per" in price) return `${amount} / month`;
  if (price.months === null) return `${amount}, one-off`;
  return `${amount} for ${price.months} month${price.months === 1 ? "" : "s"}`;
}
