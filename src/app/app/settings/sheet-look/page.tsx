import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import SheetLookRows from "@/components/dashboard/sheet-look/SheetLookRows";
import { getDb } from "@/db/client";
import { requireCoach } from "@/lib/auth";
import { isDemo } from "@/lib/demo";
import { sheetLookRows } from "@/lib/sheet-look/steps";

// The page's server action (src/app/app/sheet-look-actions.ts) runs with this limit: a restyle is many large Google
// calls, so the platform's 300 s default could cut one short. The action stops every Google call but the trial copy's
// a minute before it (sheetLookDeadline). The same number as SHEET_LOOK_MAX_DURATION_S (src/lib/sheet-look/limits.ts,
// tested to match): Next reads this export without running the module.
export const maxDuration = 800;

async function SheetLook() {
  await connection();
  // The /app layout renders in parallel with this page, so the page checks access itself before any data.
  await requireCoach();
  if (isDemo()) return <p className="dash-muted m-0">The demo has no Google account, so it has no sheets to restyle.</p>;
  const rows = await sheetLookRows(await getDb());
  return <SheetLookRows rows={rows} />;
}

export default function Page() {
  return (
    <div className="dash-shell">
      <section className="dash-main" style={{ flexBasis: 720 }}>
        <div>
          <Link href="/app/settings" className="dash-muted text-[13px] underline underline-offset-4">
            Back to Settings
          </Link>
          <h1 className="dash-display m-0 mt-2 text-[34px] leading-[1.05]">Plan sheet look</h1>
          <p className="dash-muted m-0 mt-1.5 max-w-[60ch]">
            Restyles a sheet&apos;s nine client tabs to the new look, one sheet at a time: same cells and words, new colours and
            fonts. Check only reads. Try on a copy restyles a private copy for you to look at. Restyle opens after a clean Check
            and changes the sheet itself.
          </p>
        </div>
        <Suspense fallback={<p className="dash-muted m-0">Loading</p>}>
          <SheetLook />
        </Suspense>
      </section>
    </div>
  );
}
