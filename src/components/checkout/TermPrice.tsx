import Link from "next/link";
import type { TermChoice } from "@/lib/billing/checkout";
import { formatPrice, monthsLabel } from "@/lib/site/pricing";

/**
 * The term being bought and what it costs, at the top of the checkout and offer pages; `children` are the lines under it.
 * The checkout also says what the term saves (`saving`, in whole units) and links back to the plans (`change`); an offer
 * is for the term its entry joined with, so it does neither.
 */
export default function TermPrice({ choice, saving = 0, change = false, children }: { choice: TermChoice; saving?: number; change?: boolean; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <h2 className="m-0 text-[length:var(--text-body-lg)] font-medium text-[var(--color-text-muted)]">{monthsLabel(choice.months)} of coaching</h2>
        {change ? (
          <Link className="py-1 text-[length:var(--text-body-sm)] underline underline-offset-4 text-[var(--color-link)]" href="/#pricing">
            Change plan
          </Link>
        ) : null}
      </div>
      <p className="display display-sm m-0 [font-variant-numeric:tabular-nums]">{formatPrice(choice.amountCents / 100, choice.currency)}</p>
      {choice.months > 1 ? (
        <p className="m-0 text-[length:var(--text-body)] text-[var(--color-text-muted)]">
          {formatPrice(choice.perMonthCents / 100, choice.currency)} a month.
          {saving > 0 ? ` You save ${formatPrice(saving, choice.currency)}.` : null}
        </p>
      ) : null}
      {children}
    </div>
  );
}
