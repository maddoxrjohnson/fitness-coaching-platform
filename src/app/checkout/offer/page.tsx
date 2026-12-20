import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import OfferPayForm from "@/components/checkout/OfferPayForm";
import AskLine from "@/components/site/AskLine";
import FormLoading from "@/components/site/FormLoading";
import SiteFooter from "@/components/site/SiteFooter";
import { getDb } from "@/db/client";
import { choosePlan } from "@/lib/billing/checkout";
import { type OfferView, readOffer } from "@/lib/billing/offer";
import { OFFER_TEXT, type OfferTextKey } from "@/lib/billing/offer-text";
import { isDemo } from "@/lib/demo";
import { errorFields } from "@/lib/log/error-fields";
import { PRICING, formatPrice } from "@/lib/site/pricing";
import { getPricing } from "@/lib/site/pricing-store";
import { payOfferAction } from "./actions";

export const metadata: Metadata = {
  title: "Your spot",
  description: "Pay for your coaching spot with 777 Training and Nutrition.",
  // The link's token must never reach another site through the Referer header, as on /intake.
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const muted = "m-0 text-[length:var(--text-body)] text-[var(--color-text-muted)]";

function Closed({ which }: { which: OfferTextKey }) {
  return (
    <>
      <h1 className="display display-md m-0">{OFFER_TEXT[which].heading}</h1>
      <p className={muted}>{OFFER_TEXT[which].text}</p>
      {OFFER_TEXT[which].ask ? <AskLine /> : null}
    </>
  );
}

// A waitlist entry's pay link, made by the coach's "Offer a spot" (the Questions page). It shows the plan the entry
// joined for at today's saved price (worked out again by the action) and a Pay button; a link that is not live shows
// one plain message whatever the reason. The token stays in this page's URL and its form, and is never logged.
async function Offer({ searchParams }: { searchParams: PageProps<"/checkout/offer">["searchParams"] }) {
  const sp = await searchParams;
  await connection();
  const token = first(sp.t);
  let offer: OfferView = { state: "gone" };
  let pricing = PRICING;
  try {
    const db = await getDb();
    offer = await readOffer(db, token);
    if (offer.state === "live") pricing = await getPricing(db);
  } catch (err) {
    // A failed read shows the plain message, as an unknown link would; the error's name and code only.
    console.error("offer page read failed", errorFields(err));
    offer = { state: "gone" };
  }
  if (offer.state === "gone") return <Closed which="gone" />;
  if (offer.state === "paid") return <Closed which="paid" />;
  const choice = choosePlan(pricing, offer.plan, offer.months);
  if (!choice || !token) return <Closed which="not_sold" />;
  const total = formatPrice(choice.amountCents / 100, choice.currency);
  const perMonth = formatPrice(choice.perMonthCents / 100, choice.currency);
  return (
    <>
      <h1 className="display display-md m-0">A spot for you, {offer.firstName}</h1>
      <div className="flex flex-col gap-2">
        <h2 className="m-0 text-[length:var(--text-body-lg)] font-medium text-[var(--color-text-muted)]">
          {choice.plan === "monthly" ? "Month to month" : `${choice.months} months, paid upfront`}
        </h2>
        <p className="display display-sm m-0 [font-variant-numeric:tabular-nums]">
          {total}
          {choice.plan === "monthly" ? <span className="price-per"> / month</span> : null}
        </p>
        <p className={muted}>
          {choice.plan === "monthly"
            ? "Renews monthly until you cancel. You can cancel online any time."
            : `${perMonth} a month for ${choice.months} months, charged once today.`}
        </p>
        <p className={muted}>A spot has opened and it&apos;s yours. Your intake is already in, so after paying you&apos;re all set.</p>
      </div>
      <OfferPayForm action={payOfferAction} token={token} demo={isDemo()} />
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/checkout/offer">) {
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
            <Offer searchParams={searchParams} />
          </Suspense>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
