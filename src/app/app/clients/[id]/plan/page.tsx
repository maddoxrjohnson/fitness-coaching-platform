import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { savePlanAction } from "@/app/app/plan-actions";
import HistoryList from "@/components/dashboard/HistoryList";
import PlanForm from "@/components/dashboard/plan/PlanForm";
import { getDb } from "@/db/client";
import { requireCoach } from "@/lib/auth";
import { localDate } from "@/lib/checkins/schedule";
import { getClientDetail, listExerciseNames, listSupplementNames } from "@/lib/dashboard/queries";
import { getSeasoningBlocks, listFoods } from "@/lib/foodbank/store";
import { getNow } from "@/lib/demo";
import { intakeBirthDate } from "@/lib/intake/panel";
import { firstPlan } from "@/lib/plan/first-plan";
import { dayNamesOf } from "@/lib/plan/labels";
import { getStandardTextDefaults } from "@/lib/plan/standard-texts-defaults";

async function Editor({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  // The /app layout renders in parallel with this page, so the page checks access itself before any data.
  await requireCoach();
  const { id } = await params;
  const db = await getDb();
  const detail = await getClientDetail(db, id);
  if (!detail) notFound();
  const foods = await listFoods(db);
  const seasoning = await getSeasoningBlocks(db);
  const exerciseNames = await listExerciseNames(db);
  const supplementNames = await listSupplementNames(db);
  const standardTextDefaults = await getStandardTextDefaults(db);
  const plan = detail.plan ?? firstPlan(detail.sheetFileId !== null, standardTextDefaults);
  // Today in the client's time zone, as the save checks a date of birth against it; read after connection() above.
  const today = localDate(getNow(), detail.timezone);
  // Starts an empty date of birth; read only when the plan has none, so a date already there is never replaced.
  const intakeDob = plan.dashboard.dob ? null : await intakeBirthDate(db, detail.id);

  return (
    <div className="dash-shell">
      <section className="dash-main" style={{ flexBasis: 720 }}>
        <div>
          <Link href={`/app?client=${detail.id}`} className="dash-muted text-[13px] underline underline-offset-4">
            Back to {detail.name}
          </Link>
          <h1 className="dash-display m-0 mt-2 text-[34px] leading-[1.05]">Plan for {detail.name}</h1>
          <p className="dash-muted m-0 mt-1.5">
            {detail.planVersion ? `Current plan is version ${detail.planVersion}.` : "No plan yet."}
          </p>
        </div>
        <PlanForm clientId={detail.id} initial={plan} stamp={detail.planStamp} foods={foods} seasoning={seasoning} exerciseNames={exerciseNames} supplementNames={supplementNames} contact={{ name: detail.name, email: detail.email, phone: detail.phone }} standardTextDefaults={standardTextDefaults} today={today} intakeDob={intakeDob} action={savePlanAction} />
      </section>
      <aside className="dash-side">
        <h2 className="dash-group">Plan history</h2>
        <HistoryList history={detail.history} limit={12} names={dayNamesOf(plan.days)} />
      </aside>
    </div>
  );
}

export default function Page(props: { params: Promise<{ id: string }> }) {
  return (
    <Suspense
      fallback={
        <div className="dash-shell">
          <p className="dash-muted">Loading plan</p>
        </div>
      }
    >
      <Editor params={props.params} />
    </Suspense>
  );
}
