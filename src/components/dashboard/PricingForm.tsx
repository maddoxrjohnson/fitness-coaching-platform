"use client";

import { useActionState, useState } from "react";
import { type PricingFormState, savePricingAction } from "@/app/app/actions";
import { type Pricing, TERMS, formatPrice, monthsLabel, termTotal, validatePricing } from "@/lib/site/pricing";

/** The price per month of each term. The terms themselves are fixed (TERMS). */
export default function PricingForm({ current }: { current: Pricing }) {
  const [state, formAction, pending] = useActionState(savePricingAction, { status: "idle" } as PricingFormState);
  // Controlled, so a rejected save keeps what was typed (React resets uncontrolled fields after a form action).
  const [prices, setPrices] = useState({ 1: String(current.perMonth[1]), 3: String(current.perMonth[3]), 6: String(current.perMonth[6]) });
  const draft = validatePricing(prices, current.currency);

  return (
    <form action={formAction} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start gap-4">
        {TERMS.map((term) => {
          const error = state.errors?.[term];
          return (
            <label key={term} className="flex w-[170px] flex-col gap-1">
              <span className="dash-muted text-[13px]">{monthsLabel(term)}, per month ($)</span>
              <input
                className="dash-input"
                name={`perMonth${term}`}
                inputMode="numeric"
                value={prices[term]}
                onChange={(e) => setPrices((p) => ({ ...p, [term]: e.target.value }))}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? `err-pricing-${term}` : undefined}
              />
              {error ? (
                <div className="dash-err" id={`err-pricing-${term}`}>
                  {error}
                </div>
              ) : null}
            </label>
          );
        })}
      </div>
      {draft.ok ? (
        <p className="dash-muted m-0 text-[13px]">
          Clients pay {TERMS.map((term) => `${formatPrice(termTotal(draft.value, term), current.currency)} for ${monthsLabel(term)}`).join(", ")}.
        </p>
      ) : null}
      <div>
        <button type="submit" className="dash-btn dash-btn-primary" disabled={pending}>
          Save prices
        </button>
      </div>
      {state.status !== "idle" && !state.errors ? (
        <p role="status" className="dash-muted m-0 text-[13px]">
          {state.message}
        </p>
      ) : null}
      {state.errors ? (
        <p role="alert" className="dash-err m-0">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
