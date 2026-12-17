import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import BringInSteps from "@/components/dashboard/bring-in/BringInSteps";
import { getDb } from "@/db/client";
import { requireCoach } from "@/lib/auth";
import { bringInState } from "@/lib/bring-in/state";
import { getWhatsappName } from "@/lib/checkins/whatsapp-name";
import { getClientDetail } from "@/lib/dashboard/queries";
import { getNow } from "@/lib/demo";

// The page's server actions (src/app/app/bring-in-actions.ts) run with this limit: Apply and the trial copy are a few
// large Google calls, so the platform's 300 s default could cut one short. The actions stop every Google call but the
// trial copy's a minute before it (bringInDeadline). The same number as BRING_IN_MAX_DURATION_S
// (src/lib/bring-in/limits.ts, tested to match): Next reads this export without running the module.
export const maxDuration = 800;

async function BringIn({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  // The /app layout renders in parallel with this page, so the page checks access itself before any data.
  await requireCoach();
  const { id } = await params;
  const db = await getDb();
  const detail = await getClientDetail(db, id, getNow());
  if (!detail) notFound();
  const state = await bringInState(db, id);
  if (!state) notFound();
  const whatsappName = await getWhatsappName(db, id);

  return (
    <div className="dash-shell">
      <section className="dash-main" style={{ flexBasis: 720 }}>
        <div>
          <Link href={`/app?client=${detail.id}`} className="dash-muted text-[13px] underline underline-offset-4">
            Back to {detail.name}
          </Link>
          <h1 className="dash-display m-0 mt-2 text-[34px] leading-[1.05]">Bring in sheet for {detail.name}</h1>
          <p className="dash-muted m-0 mt-1.5 max-w-[60ch]">
            For a sheet made by hand before the app. A step opens when the one before it is done. Check only reads; Save and
            Apply open after a clean Check, and check again before they write.
          </p>
        </div>

        <BringInSteps clientId={detail.id} name={detail.name} sheetFileId={detail.sheetFileId} whatsappName={whatsappName} state={state} />
      </section>
    </div>
  );
}

export default function Page(props: { params: Promise<{ id: string }> }) {
  return (
    <Suspense
      fallback={
        <div className="dash-shell">
          <p className="dash-muted">Loading Bring in sheet</p>
        </div>
      }
    >
      <BringIn params={props.params} />
    </Suspense>
  );
}
