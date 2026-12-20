import type { BillingPanel as Panel } from "@/lib/billing/summary";
import { billingStateLabel } from "@/lib/billing/state";
import { isDemo } from "@/lib/demo";
import { fmtDate, money, priceLabel } from "./billing/format";
import StripeLinkFlow from "./billing/StripeLinkFlow";

const PLAN_LABELS = { monthly: "Monthly", upfront: "Paid upfront" } as const;

/**
 * The client's plan, price, paid-through date, billing state, latest payments, a link to the customer in Stripe, and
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
        <dd className="m-0">{billing.plan ? PLAN_LABELS[billing.plan] : "None recorded"}</dd>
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
      {billing.renewing.length > 0 ? (
        <div className="text-[14px]">
          {onlyPlanLeft ? (
            <p className="m-0 mb-1">
              The plan above has ended or is set to cancel. They still have this monthly plan
              {billing.renewing[0].failing ? ", but its last renewal payment failed. Check it in Stripe." : ", which Stripe keeps renewing. Nothing to do if they are keeping it."}
            </p>
          ) : (
            <>
              <p className="m-0 mb-1 font-medium text-[var(--color-error)]">
                {billing.renewing.length === 1
                  ? "Stripe still renews a monthly plan besides the upfront one."
                  : `Stripe renews ${billing.renewing.length} monthly plans for this client.`}
              </p>
              <p className="dash-muted m-0 mb-1 text-[13px]">Cancel what they don&apos;t want in Stripe, and refund it there if you need to.</p>
            </>
          )}
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {billing.renewing.map((p) => {
              const text = `Monthly plan last paid ${fmtDate(p.paidOn)}${p.shown ? " (shown above)" : ""}${p.failing ? ", last renewal failed" : ""}`;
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
                <span className="dash-muted">{PLAN_LABELS[p.kind]}</span>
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
