import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import BackNote from "@/components/checkout/BackNote";
import CheckoutForm from "@/components/checkout/CheckoutForm";
import TermPrice from "@/components/checkout/TermPrice";
import TickList from "@/components/checkout/TickList";
import FormLoading from "@/components/site/FormLoading";
import PanelPage from "@/components/site/PanelPage";
import { getDb } from "@/db/client";
import { chooseTerm } from "@/lib/billing/checkout";
import { isDemo } from "@/lib/demo";
import { firstParam } from "@/lib/site/first-param";
import { PRICING, formatPrice, termSaving } from "@/lib/site/pricing";
import { getPricing } from "@/lib/site/pricing-store";
import { zoneGroups } from "@/lib/site/time-zones";
import { startCheckoutAction } from "./actions";

export const metadata: Metadata = {
  title: "Checkout",
  description: "Pay for coaching with 777 Training and Nutrition.",
};

/** What the plan includes, in short: the full list is by the prices. */
const INCLUDED = ["Custom training program and meal plan", "Weekly check-ins, with changes made by hand", "Direct line on WhatsApp"];

const muted = "m-0 text-[length:var(--text-body)] text-[var(--color-text-muted)]";

// The term comes from the link on the pricing cards (only its months are read, so links from before 21 Dec 2026 work too); the price is the saved one, worked out again when the form is sent.
// The page does not look at whether the spots are full: the action checks
// when the form is sent, and only the person who sent it is told they are on the waitlist and were not charged.
async function Checkout({ searchParams }: { searchParams: PageProps<"/checkout">["searchParams"] }) {
  const sp = await searchParams;
  await connection();
  const pricing = await getDb()
    .then(getPricing)
    .catch(() => PRICING);
  const choice = chooseTerm(pricing, firstParam(sp.months));
  if (!choice) {
    return (
      <>
        <h1 className="display display-md m-0">Pick a plan</h1>
        <p className={muted}>That plan is not one I offer, or the prices have changed since the link was made.</p>
        <p className="m-0">
          <Link className="underline underline-offset-4 text-[var(--color-link)]" href="/#pricing">
            See the prices
          </Link>
        </p>
      </>
    );
  }
  return (
    <>
      <h1 className="display display-md m-0">Checkout</h1>
      {firstParam(sp.back) === "1" ? <BackNote /> : null}
      <TermPrice choice={choice} saving={termSaving(pricing, choice.months)} change>
        <div className="mt-2">
          <TickList items={INCLUDED} />
        </div>
      </TermPrice>
      <CheckoutForm action={startCheckoutAction} months={choice.months} total={formatPrice(choice.amountCents / 100, choice.currency)} demo={isDemo()} zones={zoneGroups()} />
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/checkout">) {
  return (
    <PanelPage>
      <Suspense fallback={<FormLoading />}>
        <Checkout searchParams={searchParams} />
      </Suspense>
    </PanelPage>
  );
}
