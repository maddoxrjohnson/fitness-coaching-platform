import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import AddClientForm from "@/components/dashboard/AddClientForm";
import { requireCoach } from "@/lib/auth";
import { COACH_TIMEZONE, isDemo } from "@/lib/demo";

async function AddClient() {
  await connection();
  // The /app layout renders in parallel with this page, so the page checks access itself.
  await requireCoach();
  const zones = Intl.supportedValuesOf("timeZone");
  return (
    <div className="dash-shell">
      <section className="dash-main" style={{ flexBasis: 720 }}>
        <div>
          <Link href="/app" className="dash-muted text-[13px] underline underline-offset-4">
            Back to clients
          </Link>
          <h1 className="dash-display m-0 mt-2 text-[34px] leading-[1.05]">Add a client</h1>
        </div>
        <AddClientForm zones={zones} defaultZone={zones.includes(COACH_TIMEZONE) ? COACH_TIMEZONE : zones[0]} demo={isDemo()} />
      </section>
    </div>
  );
}

export default function Page() {
  return (
    <Suspense
      fallback={
        <div className="dash-shell">
          <p className="dash-muted">Loading</p>
        </div>
      }
    >
      <AddClient />
    </Suspense>
  );
}
