"use client";

import { useActionState, useState } from "react";
import { type PricingFormState, savePricingAction } from "@/app/app/actions";
import { type Pricing, formatPrice, upfrontSummary, validatePricing } from "@/lib/site/pricing";

export default function PricingForm({ current }: { current: Pricing }) {
  const [state, formAction, pending] = useActionState(savePricingAction, { status: "idle" } as PricingFormState);
  // Controlled, so a rejected save keeps what was typed (React resets uncontrolled fields after a form action).
  const [monthly, setMonthly] = useState(String(current.monthly.perMonth));
  const [upfront, setUpfront] = useState(String(current.upfront.perMonth));
  const [minMonths, setMinMonths] = useState(String(current.upfront.minMonths));
  const draft = validatePricing({ monthly, upfront, minMonths }, current.currency);
  const err = (k: string) =>
    state.errors?.[k] ? (
      <div className="dash-err" id={`err-pricing-${k}`}>
        {state.errors[k]}
      </div>
    ) : null;
  const field = (k: string) => ({
    "aria-invalid": state.errors?.[k] ? true : undefined,
    "aria-describedby": state.errors?.[k] ? `err-pricing-${k}` : undefined,
  });

  return (
    <form action={formAction} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start gap-4">
        <label className="flex w-[170px] flex-col gap-1">
          <span className="dash-muted text-[13px]">Month to month, per month ($)</span>
          <input className="dash-input" name="monthly" inputMode="numeric" value={monthly} onChange={(e) => setMonthly(e.target.value)} {...field("monthly")} />
          {err("monthly")}
        </label>
        <label className="flex w-[170px] flex-col gap-1">
          <span className="dash-muted text-[13px]">Paid upfront, per month ($)</span>
          <input className="dash-input" name="upfront" inputMode="numeric" value={upfront} onChange={(e) => setUpfront(e.target.value)} {...field("upfront")} />
          {err("upfront")}
        </label>
        <label className="flex w-[170px] flex-col gap-1">
          <span className="dash-muted text-[13px]">Upfront minimum, months</span>
          <input className="dash-input" name="minMonths" inputMode="numeric" value={minMonths} onChange={(e) => setMinMonths(e.target.value)} {...field("minMonths")} />
          {err("minMonths")}
        </label>
      </div>
      {draft.ok ? (
        <p className="dash-muted m-0 text-[13px]">
          The website will say: from {formatPrice(upfrontSummary(draft.value).total, current.currency)} for {draft.value.upfront.minMonths} months
          {upfrontSummary(draft.value).saved > 0 ? `, saving ${formatPrice(upfrontSummary(draft.value).saved, current.currency)}` : ""}.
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
