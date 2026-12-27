import { fmtDate, money, planLabel, priceLabel } from "@/lib/billing/format";
import { billingStateLabel } from "@/lib/billing/state";
import type { BillingPanel as Panel } from "@/lib/billing/summary";
import { STAGE_LABELS } from "@/lib/clients/stage-labels";
import { isDemo } from "@/lib/demo";
import StartDateForm from "./billing/StartDateForm";
import StripeLinkFlow from "./billing/StripeLinkFlow";

/**
 * The client's plan, price, paid-through date, billing state, start date (for a sign-up whose paid time can count from
 * one), latest payments, a link to the customer in Stripe, and
 * Link to Stripe (or Refresh from Stripe) to record their Stripe history (not in the demo, which has no Stripe behind it).
 * The flow is keyed by the client, so moving to another client's page never carries a half-done link over.
 */
export default function BillingPanel({ clientId, billing }: { clientId: string; billing: Panel }) {
  const problem = billing.state.kind === "payment_problem";
  // The duplicate shown above was cancelled and this is the plan they keep: never advise cancelling it.
  const onlyPlanLeft = billing.renewing.length === 1 && billing.plan !== "upfront";
  return (
    <section id="billing" className="dash-panel flex flex-col gap-3 p-5">
      <h2 className="m-0 text-[14px] font-semibold">Billing</h2>
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[14px]">
        <dt className="dash-muted">Plan</dt>
        <dd className="m-0">{billing.plan ? planLabel(billing.plan, billing.price && "everyMonths" in billing.price ? billing.price.everyMonths : null) : "None recorded"}</dd>
        {billing.price ? (
          <>
            <dt className="dash-muted">Price</dt>
            <dd className="m-0">{priceLabel(billing.price)}</dd>
          </>
        ) : null}
        <dt className="dash-muted">Paid through</dt>
        <dd className="m-0">{billing.paidThrough ? fmtDate(billing.paidThrough) : "Nothing paid"}</dd>
        <dt className="dash-muted">Status</dt>
        <dd className={problem ? "m-0 text-[length:var(--text-caption)] font-medium text-[var(--color-error)]" : "m-0"}>{billingStateLabel(billing.state)}</dd>
      </dl>
      {billing.start ? <StartDateForm key={`start-date-${clientId}`} clientId={clientId} start={billing.start} failing={problem} /> : null}
      {billing.renewing.length > 0 ? (
        <div className="text-[14px]">
          {billing.endedStage ? (
            <>
              <p className="m-0 mb-1 font-medium text-[var(--color-error)]">
                They are at {STAGE_LABELS[billing.endedStage]}, but Stripe still renews {billing.renewing.length === 1 ? "their plan" : `${billing.renewing.length} plans for them`}.
              </p>
              <p className="dash-muted m-0 mb-1 text-[13px]">Cancel {billing.renewing.length === 1 ? "it" : "them"} in Stripe, or they are charged again. If they are still a client, change their stage instead.</p>
            </>
          ) : onlyPlanLeft ? (
            <p className="m-0 mb-1">
              The plan above has ended or is set to cancel. They still have this plan
              {billing.renewing[0].failing ? ", but its last renewal payment failed. Check it in Stripe." : ", which Stripe keeps renewing. Nothing to do if they are keeping it."}
            </p>
          ) : (
            <>
              <p className="m-0 mb-1 font-medium text-[var(--color-error)]">
                {billing.renewing.length === 1
                  ? "Stripe still renews a plan besides the one paid once."
                  : `Stripe renews ${billing.renewing.length} plans for this client.`}
              </p>
              <p className="dash-muted m-0 mb-1 text-[13px]">Cancel what they don&apos;t want in Stripe, and refund it there if you need to.</p>
            </>
          )}
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {billing.renewing.map((p) => {
              const text = `Plan last paid ${fmtDate(p.paidOn)}${p.shown ? " (shown above)" : ""}${p.failing ? ", last renewal failed" : ""}`;
              return (
                <li key={p.id}>
                  {p.url ? (
                    <a href={p.url} className="underline underline-offset-4" target="_blank" rel="noopener noreferrer">
                      {text}
                      <span className="sr-only"> (opens in a new tab)</span>
                    </a>
                  ) : (
                    text
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      {billing.payments.length > 0 ? (
        <div>
          <h3 className="dash-muted m-0 mb-1 text-[13px] font-normal">Latest payments</h3>
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[14px]">
            {billing.payments.map((p) => (
              <li key={p.id} className="flex flex-wrap gap-x-4">
                <span>{fmtDate(p.paidOn)}</span>
                <span className="dash-muted">{planLabel(p.kind, p.months)}</span>
                <span>{money(p.amountCents, p.currency)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {billing.stripeUrl ? (
        <p className="m-0 text-[13px]">
          <a href={billing.stripeUrl} className="underline underline-offset-4" target="_blank" rel="noopener noreferrer">
            Open the customer in Stripe<span className="sr-only"> (opens in a new tab)</span>
          </a>
        </p>
      ) : null}
      {isDemo() ? null : <StripeLinkFlow key={`stripe-link-${clientId}`} clientId={clientId} mode={billing.stripeAction} />}
    </section>
  );
}
