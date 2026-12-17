import type { ImportedLogRow } from "@/lib/clients/client-weeks";

const whole = (v: number) => Math.round(v).toLocaleString("en-US");

function targets(r: ImportedLogRow): string {
  const days = (
    [
      ["High", r.highCals, r.highDays],
      ["Low", r.lowCals, r.lowDays],
      ["Refeed", r.refeedCals, r.refeedDays],
    ] as const
  )
    .filter(([, cals]) => cals !== null)
    .map(([name, cals, n]) => `${name} ${whole(cals!)}${n !== null ? ` x ${n}` : ""}`);
  const cardio = r.cardioSessions !== null ? `Cardio ${r.cardioSessions}${r.minPerSession !== null ? ` x ${whole(r.minPerSession)} min` : " sessions"}` : null;
  return [days.join(", "), r.steps !== null ? `${whole(r.steps)} steps` : null, cardio].filter(Boolean).join(". ");
}

/** Change-log rows imported from the client's old sheet, newest first, shown as they were written. */
export default function ImportedPlanLog({ rows }: { rows: ImportedLogRow[] }) {
  return (
    <ol className="dash-timeline m-0 list-none">
      {rows.map((r, i) => (
        <li key={r.id} className="relative">
          <span className={`dash-dot ${i === 0 ? "is-new" : ""}`} />
          <span className="font-semibold">From week {r.fromWeek}</span>
          <div>{targets(r) || <span className="dash-muted">No targets recorded</span>}</div>
          {r.whatChanged ? <div className="dash-muted mt-1">What changed: {r.whatChanged}</div> : null}
        </li>
      ))}
    </ol>
  );
}
