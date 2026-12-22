import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import OfferPayForm from "@/components/checkout/OfferPayForm";
import TermPrice from "@/components/checkout/TermPrice";
import AskLine from "@/components/site/AskLine";
import FormLoading from "@/components/site/FormLoading";
import PanelPage from "@/components/site/PanelPage";
import { getDb } from "@/db/client";
import { chooseTerm } from "@/lib/billing/checkout";
import { type OfferView, readOffer } from "@/lib/billing/offer";
import { OFFER_TEXT, type OfferTextKey } from "@/lib/billing/offer-text";
import { isDemo } from "@/lib/demo";
import { errorFields } from "@/lib/log/error-fields";
import { firstParam } from "@/lib/site/first-param";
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

// A waitlist entry's pay link, made by the coach's "Offer a spot" (the Questions page). It shows the term the entry
// joined for at today's saved price (worked out again by the action) and a Pay button; a link that is not live shows
// one plain message whatever the reason. The token stays in this page's URL and its form, and is never logged.
async function Offer({ searchParams }: { searchParams: PageProps<"/checkout/offer">["searchParams"] }) {
  const sp = await searchParams;
  await connection();
  const token = firstParam(sp.t);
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
  const choice = chooseTerm(pricing, offer.months);
  if (!choice || !token) return <Closed which="not_sold" />;
  return (
    <>
      <h1 className="display display-md m-0">A spot for you, {offer.firstName}</h1>
      <TermPrice choice={choice}>
        <p className={muted}>A spot has opened and it&apos;s yours. Your intake is already in, so after paying you&apos;re all set.</p>
      </TermPrice>
      <OfferPayForm action={payOfferAction} token={token} months={choice.months} total={formatPrice(choice.amountCents / 100, choice.currency)} demo={isDemo()} />
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/checkout/offer">) {
  return (
    <PanelPage>
      <Suspense fallback={<FormLoading />}>
        <Offer searchParams={searchParams} />
      </Suspense>
    </PanelPage>
  );
}
