import type { TermChoice } from "@/lib/billing/checkout";
import { formatPrice, monthsLabel } from "@/lib/site/pricing";

/** The term being bought and what it costs, at the top of the checkout and offer pages; `children` are the lines under it. */
export default function TermPrice({ choice, children }: { choice: TermChoice; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <h2 className="m-0 text-[length:var(--text-body-lg)] font-medium text-[var(--color-text-muted)]">{monthsLabel(choice.months)} of coaching</h2>
      <p className="display display-sm m-0 [font-variant-numeric:tabular-nums]">{formatPrice(choice.amountCents / 100, choice.currency)}</p>
      {choice.months > 1 ? <p className="m-0 text-[length:var(--text-body)] text-[var(--color-text-muted)]">{formatPrice(choice.perMonthCents / 100, choice.currency)} a month.</p> : null}
      {children}
    </div>
  );
}
