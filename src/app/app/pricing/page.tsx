import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import { getDb } from "@/db/client";
import MaxClientsForm from "@/components/dashboard/MaxClientsForm";
import PricingForm from "@/components/dashboard/PricingForm";
import { requireCoach } from "@/lib/auth";
import { getMaxClients } from "@/lib/site/capacity-store";
import { getPricing } from "@/lib/site/pricing-store";

async function Pricing() {
  await connection();
  await requireCoach();
  const db = await getDb();
  const current = await getPricing(db);
  const maxClients = await getMaxClients(db);
  return (
    <>
      <div className="dash-panel flex flex-col gap-4 p-5">
        <p className="dash-muted m-0 max-w-[60ch]">
          Checkout charges these prices as soon as you save, except on a payment page someone already has open. The website can take up to
          an hour to show a change. Anyone already on a monthly plan keeps the price they signed up at.
        </p>
        <PricingForm current={current} />
      </div>
      <div id="max-clients" className="dash-panel flex flex-col gap-4 p-5">
        <h2 className="m-0 text-[18px] font-semibold">Max clients</h2>
        <p className="dash-muted m-0 max-w-[60ch]">
          When clients at Paid, Plan in progress and Active, payments still settling and live offers reach this number, or anyone is
          waiting, the website says your spots are full and new sign-ups join the waitlist instead of paying. The numbers are never shown
          on the website. Leave it empty for no limit.
        </p>
        <MaxClientsForm current={maxClients} />
      </div>
    </>
  );
}

export default function Page() {
  return (
    <div className="dash-shell">
      <section className="dash-main">
        <Link href="/app" className="dash-muted">
          Back to clients
        </Link>
        <h1 className="dash-display m-0 text-[34px] leading-[1.05]">Pricing</h1>
        <Suspense fallback={<p className="dash-muted m-0">Loading</p>}>
          <Pricing />
        </Suspense>
      </section>
    </div>
  );
}
