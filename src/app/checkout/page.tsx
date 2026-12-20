import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import CheckoutForm from "@/components/checkout/CheckoutForm";
import FormLoading from "@/components/site/FormLoading";
import SiteFooter from "@/components/site/SiteFooter";
import { getDb } from "@/db/client";
import { choosePlan } from "@/lib/billing/checkout";
import { isDemo } from "@/lib/demo";
import { readSiteFull } from "@/lib/site/capacity-store";
import { PRICING, formatPrice } from "@/lib/site/pricing";
import { getPricing } from "@/lib/site/pricing-store";
import { zoneGroups } from "@/lib/site/time-zones";
import { startCheckoutAction } from "./actions";

export const metadata: Metadata = {
  title: "Checkout",
  description: "Pay for coaching with 777 Training and Nutrition.",
};

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const muted = "m-0 text-[length:var(--text-body)] text-[var(--color-text-muted)]";

// The plan comes from the link on the pricing cards; the price is the saved one, worked out again when the form is sent.
// While the spots are full the page offers the waitlist instead; if that cannot be read it shows the payment form, and
// the action checks again (and refuses when it cannot).
async function Checkout({ searchParams }: { searchParams: PageProps<"/checkout">["searchParams"] }) {
  const sp = await searchParams;
  await connection();
  const db = getDb();
  const [pricing, full] = await Promise.all([db.then(getPricing).catch(() => PRICING), db.then(readSiteFull).catch(() => false)]);
  const choice = choosePlan(pricing, first(sp.plan), first(sp.months));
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
  const total = formatPrice(choice.amountCents / 100, choice.currency);
  const perMonth = formatPrice(choice.perMonthCents / 100, choice.currency);
  return (
    <>
      <h1 className="display display-md m-0">{full ? "Join the waitlist" : "Checkout"}</h1>
      <div className="flex flex-col gap-2">
        <h2 className="m-0 text-[length:var(--text-body-lg)] font-medium text-[var(--color-text-muted)]">
          {choice.plan === "monthly" ? "Month to month" : `${choice.months} months, paid upfront`}
        </h2>
        <p className="display display-sm m-0 [font-variant-numeric:tabular-nums]">
          {total}
          {choice.plan === "monthly" ? <span className="price-per"> / month</span> : null}
        </p>
        <p className={muted}>
          {full
            ? "My spots are full right now. Fill this in, then a short intake form, and you're in the queue. Nothing is charged until I offer you a spot."
            : choice.plan === "monthly"
              ? "Renews monthly until you cancel. You can cancel online any time."
              : `${perMonth} a month for ${choice.months} months, charged once today.`}
        </p>
      </div>
      <CheckoutForm action={startCheckoutAction} plan={choice.plan} months={choice.months} demo={isDemo()} zones={zoneGroups()} waitlist={full} />
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/checkout">) {
  return (
    <>
      <main className="surface-felt sign-in">
        <header className="site-header">
          <Link href="/" aria-label="777 Training and Nutrition, home">
            <Image src="/brand/logo-wordmark-on-dark.svg" alt="" width={225} height={44} className="site-logo" loading="eager" />
          </Link>
        </header>
        <section className="surface-panel sign-in-panel">
          <Suspense fallback={<FormLoading />}>
            <Checkout searchParams={searchParams} />
          </Suspense>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
