import { shortDate, type WeekSummary } from "@/lib/sheets/tracker";

const round = (v: number, places: number) => Math.round(v * 10 ** places) / 10 ** places;

/** A change with its sign; a change that rounds to nothing has none. */
function signed(v: number, places: number): string {
  const r = round(v, places);
  return `${r > 0 ? "+" : r < 0 ? "−" : ""}${Math.abs(r).toFixed(places)}`;
}

const whole = (v: number) => Math.round(v).toLocaleString("en-US");

const yesNo = (met: boolean | null) => (met === null ? "" : ` Met: ${met ? "Yes" : "No"}.`);

function weightLine(w: WeekSummary): string {
  if (w.avgWeight === null) return "No weigh-ins";
  const change = w.change !== null && w.changeShare !== null ? `, ${signed(w.change, 1)} lb (${signed(w.changeShare * 100, 1)}%)` : "";
  return `${w.avgWeight.toFixed(1)} lb${change}, ${w.weighIns} weigh-in${w.weighIns === 1 ? "" : "s"}`;
}

function stepsLine(w: WeekSummary): string {
  if (w.avgSteps === null) return "None entered";
  return `${whole(w.avgSteps)}${w.stepGoal === null ? "" : ` vs goal ${whole(w.stepGoal)}.`}${yesNo(w.stepsMet)}`;
}

function cardioLine(w: WeekSummary): string {
  if (w.cardioMin === null) return "None entered";
  const versus = w.cardioTarget === null || w.cardioVsTarget === null ? "" : ` vs target ${whole(w.cardioTarget)} (${signed(w.cardioVsTarget, 0)}).`;
  return `${whole(w.cardioMin)} min${versus}${yesNo(w.cardioMet)}`;
}

/** The tracker's numbers beside a check-in: the app's week it reviews, by the sheet's maths. */
export default function WeekReviewed({ week, showWeekNumber = true }: { week: WeekSummary | null; showWeekNumber?: boolean }) {
  return (
    <div>
      <h2 className="m-0 mb-1 text-[14px] font-semibold">Week reviewed</h2>
      {week ? (
        <>
          <p className="dash-muted m-0 mb-2 text-[13px]">
            {showWeekNumber ? `Week ${week.week}, ` : ""}
            {shortDate(week.firstDate)} to {shortDate(week.lastDate)}
          </p>
          <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 text-[14px]">
            <dt className="dash-muted">Average weight</dt>
            <dd className="m-0">{weightLine(week)}</dd>
            <dt className="dash-muted">Average steps</dt>
            <dd className="m-0">{stepsLine(week)}</dd>
            <dt className="dash-muted">Weekly cardio</dt>
            <dd className="m-0">{cardioLine(week)}</dd>
          </dl>
        </>
      ) : (
        <p className="dash-muted m-0">The tracker has no finished week with entries for this check-in.</p>
      )}
    </div>
  );
}
