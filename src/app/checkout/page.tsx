import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import CheckoutForm from "@/components/checkout/CheckoutForm";
import TermPrice from "@/components/checkout/TermPrice";
import FormLoading from "@/components/site/FormLoading";
import PanelPage from "@/components/site/PanelPage";
import { getDb } from "@/db/client";
import { chooseTerm } from "@/lib/billing/checkout";
import { isDemo } from "@/lib/demo";
import { readSiteFull } from "@/lib/site/capacity-store";
import { firstParam } from "@/lib/site/first-param";
import { PRICING, formatPrice } from "@/lib/site/pricing";
import { getPricing } from "@/lib/site/pricing-store";
import { zoneGroups } from "@/lib/site/time-zones";
import { startCheckoutAction } from "./actions";

export const metadata: Metadata = {
  title: "Checkout",
  description: "Pay for coaching with 777 Training and Nutrition.",
};

const muted = "m-0 text-[length:var(--text-body)] text-[var(--color-text-muted)]";

// The term comes from the link on the pricing cards (only its months are read, so links from before 21 Dec 2026 work too); the price is the saved one, worked out again when the form is sent.
// While the spots are full the page offers the waitlist instead; if that cannot be read it shows the payment form, and
// the action checks again (and refuses when it cannot).
async function Checkout({ searchParams }: { searchParams: PageProps<"/checkout">["searchParams"] }) {
  const sp = await searchParams;
  await connection();
  const db = getDb();
  const [pricing, full] = await Promise.all([db.then(getPricing).catch(() => PRICING), db.then(readSiteFull).catch(() => false)]);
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
      <h1 className="display display-md m-0">{full ? "Join the waitlist" : "Checkout"}</h1>
      <TermPrice choice={choice}>
        {full ? (
          <p className={muted}>
            My spots are full right now. Fill this in, then a short intake form, and you&apos;re in the queue. Nothing is charged until I offer you a spot, and you choose then whether it
            renews.
          </p>
        ) : null}
      </TermPrice>
      <CheckoutForm action={startCheckoutAction} months={choice.months} total={formatPrice(choice.amountCents / 100, choice.currency)} demo={isDemo()} zones={zoneGroups()} waitlist={full} />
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
