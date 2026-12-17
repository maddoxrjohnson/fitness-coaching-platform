import type { PlanChangeRow } from "@/lib/dashboard/queries";
import { type DayNames, changeLabel, fieldLabel } from "@/lib/plan/labels";

type Group = { version: number; week: number | null; reason: string | null; rows: PlanChangeRow[] };

/** Plan changes grouped by saved version, newest first, each field shown old to new. */
export default function HistoryList({ history, limit = 8, names }: { history: PlanChangeRow[]; limit?: number; names?: DayNames }) {
  const groups: Group[] = [];
  for (const row of history) {
    const g = groups[groups.length - 1];
    if (g && g.version === row.version) g.rows.push(row);
    else groups.push({ version: row.version, week: row.week, reason: row.reason, rows: [row] });
  }
  if (groups.length === 0) return <p className="dash-muted m-0">No plan changes yet.</p>;

  return (
    <ol className="dash-timeline m-0 list-none">
      {groups.slice(0, limit).map((g, i) => (
        <li key={g.version} className="relative">
          <span className={`dash-dot ${i === 0 ? "is-new" : ""}`} />
          <span className="font-semibold">{g.week ? `Week ${g.week}` : `Version ${g.version}`}</span>
          <ul className="m-0 mt-1 list-none p-0">
            {g.rows.map((r) => (
              <li key={r.fieldPath}>
                {fieldLabel(r.fieldPath, names)}{" "}
                <span className="dash-muted">
                  {changeLabel(r.fieldPath, r.oldValue, r.newValue, names)}
                </span>
              </li>
            ))}
          </ul>
          {g.reason ? <div className="dash-muted mt-1">Reason: {g.reason}</div> : null}
        </li>
      ))}
    </ol>
  );
}
