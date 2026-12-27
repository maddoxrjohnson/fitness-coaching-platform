import { BILLINGS, BILLING_LABELS, type Billing, billingTerms } from "@/lib/billing/checkout-text";

/**
 * Renew automatically or pay once, each with its exact terms beside it. Nothing is picked to start with, and the forms
 * never carry a pick over from an earlier load: it is the client's consent to be charged again (Maddox, 21 Dec 2026).
 */
export default function BillingChoice({
  months,
  total,
  value,
  onChange,
  error,
}: {
  months: number;
  /** The whole term's price as shown ("$420"). */
  total: string;
  value: Billing | null;
  onChange: (billing: Billing) => void;
  error?: string;
}) {
  return (
    // Focusable by script only: after a failed send, focusFirstError moves here, so the question and its error are read out.
    <fieldset
      role="radiogroup"
      aria-required
      aria-invalid={error ? true : undefined}
      aria-describedby={error ? "billing-err" : undefined}
      tabIndex={-1}
      className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0"
    >
      <legend className="mb-3 p-0 text-[length:var(--text-body-sm)] font-medium">How do you want to pay?</legend>
      {BILLINGS.map((b) => (
        <label key={b} className="flex items-start gap-3">
          <input
            type="radio"
            name="billing"
            value={b}
            className="mt-1 h-5 w-5 flex-none [accent-color:var(--color-primary)]"
            checked={value === b}
            onChange={() => onChange(b)}
            required
          />
          <span className="flex min-w-0 flex-col gap-0.5 text-[length:var(--text-body-sm)]">
            <span className="font-medium">{BILLING_LABELS[b]}</span>
            <span>
              {billingTerms(b, months, total)}
              {b === "renew" ? " The first term starts on the day your coaching starts, which I'll message you. If you still have paid time left, it starts the day you pay. You can cancel online any time." : null}
            </span>
          </span>
        </label>
      ))}
      {error ? (
        <span id="billing-err" className="apply-err">
          {error}
        </span>
      ) : null}
    </fieldset>
  );
}
