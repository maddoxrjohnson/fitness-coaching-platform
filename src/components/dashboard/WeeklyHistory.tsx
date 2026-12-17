"use client";

import { Fragment, startTransition, useActionState, useState } from "react";
import { type WeekNotesFormState, saveWeekNotesAction } from "@/app/app/actions";
import type { WeeklyHistoryRow } from "@/lib/dashboard/weekly-history";
import type { PlanInForce } from "@/lib/plan/in-force";
import { DEFAULT_DAY_NAMES, DIETS, type DietKey } from "@/lib/plan/types";

const whole = (v: number) => Math.round(v).toLocaleString("en-US");
const yesNo = (v: boolean | null) => (v === null ? "" : v ? "Yes" : "No");
const shortDate = (d: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(new Date(`${d}T00:00:00Z`));

function signed(v: number): string {
  const r = Math.round(v * 10) / 10;
  return `${r > 0 ? "+" : r < 0 ? "−" : ""}${Math.abs(r).toFixed(1)}`;
}

/** The plan in force in a few short lines: calories by day type, average, steps and cardio. */
function PlanCell({ plan, names }: { plan: PlanInForce | null; names: Record<DietKey, string> }) {
  if (!plan) return <span className="dash-muted">No plan</span>;
  const days = DIETS.filter((d) => plan.days[d].cals !== null && (plan.days[d].days ?? 0) > 0).map(
    (d) => `${names[d]} ${whole(plan.days[d].cals!)} x ${plan.days[d].days}`,
  );
  const cardio =
    plan.cardioSessions !== null && plan.minPerSession !== null
      ? `${plan.cardioSessions} x ${whole(plan.minPerSession)} min`
      : plan.weeklyCardioMin !== null
        ? `${whole(plan.weeklyCardioMin)} min a week`
        : null;
  return (
    <div className="text-[13px] leading-snug">
      <div>{days.length > 0 ? days.join(", ") : "No calories set"}</div>
      <div className="dash-muted">
        {[
          plan.avgCals !== null ? `Avg ${whole(plan.avgCals)} cal` : null,
          plan.stepGoal !== null ? `${whole(plan.stepGoal)} steps` : null,
          cardio ? `Cardio ${cardio}` : null,
        ]
          .filter(Boolean)
          .join(". ")}
      </div>
      <div className="dash-muted">{plan.source.kind === "version" ? `Version ${plan.source.version}` : "Imported"}</div>
    </div>
  );
}

function WeekEditor({ clientId, row, onClose }: { clientId: string; row: WeeklyHistoryRow; onClose: () => void }) {
  const [state, formAction, pending] = useActionState(saveWeekNotesAction, { status: "idle" } as WeekNotesFormState);
  // Controlled and submitted from state, so what was typed stays after the action.
  const [phase, setPhase] = useState(row.phase ?? "");
  const [notes, setNotes] = useState(row.notes ?? "");
  const id = `week-${row.week}`;

  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData();
    data.set("clientId", clientId);
    data.set("week", String(row.week));
    data.set("phase", phase);
    data.set("notes", notes);
    startTransition(() => formAction(data));
  };

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-3 py-2" aria-label={`Week ${row.week} phase and notes`}>
      <div className="flex flex-wrap gap-4">
        <label className="flex w-[220px] max-w-full flex-col gap-1">
          <span className="dash-muted text-[13px]">Phase</span>
          <input
            className="dash-input"
            value={phase}
            maxLength={60}
            onChange={(e) => setPhase(e.target.value)}
            aria-invalid={state.errors?.phase ? true : undefined}
            aria-describedby={state.errors?.phase ? `${id}-phase-err` : undefined}
          />
          {state.errors?.phase ? (
            <span id={`${id}-phase-err`} className="dash-err">
              {state.errors.phase}
            </span>
          ) : null}
        </label>
        <label className="flex min-w-0 flex-[1_1_320px] flex-col gap-1">
          <span className="dash-muted text-[13px]">Notes</span>
          <textarea
            className="dash-input h-auto py-2"
            rows={3}
            value={notes}
            maxLength={2000}
            onChange={(e) => setNotes(e.target.value)}
            aria-invalid={state.errors?.notes ? true : undefined}
            aria-describedby={state.errors?.notes ? `${id}-notes-err` : undefined}
          />
          {state.errors?.notes ? (
            <span id={`${id}-notes-err`} className="dash-err">
              {state.errors.notes}
            </span>
          ) : null}
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className="dash-btn dash-btn-primary" disabled={pending}>
          Save week {row.week}
        </button>
        <button type="button" className="dash-btn dash-btn-ghost" onClick={onClose}>
          Close
        </button>
        {state.status === "error" ? (
          <p role="alert" className="dash-err m-0">
            {state.message}
          </p>
        ) : state.status === "saved" ? (
          <p role="status" className="dash-muted m-0 text-[13px]">
            {state.message}
          </p>
        ) : null}
      </div>
    </form>
  );
}

const COLUMNS = ["Week", "Starts", "Avg weight", "Change", "Plan in force", "Steps met", "Cardio met", "Phase", "Notes", ""];

/** Each started week: the tracker's numbers, the plan that applied, whether goals were met, and the coach's own notes. */
export default function WeeklyHistory({ clientId, rows, names }: { clientId: string; rows: WeeklyHistoryRow[]; names?: Partial<Record<DietKey, string>> }) {
  const [editing, setEditing] = useState<number | null>(null);
  if (rows.length === 0) return <p className="dash-muted m-0">No weeks yet.</p>;
  const dayNames = Object.fromEntries(DIETS.map((d) => [d, names?.[d] ?? DEFAULT_DAY_NAMES[d]])) as Record<DietKey, string>;

  return (
    // relative: the sr-only spans in the table are absolutely positioned, so the scroll box must be their containing
    // block, or they sit outside it and widen the page at phone width.
    <div className="relative overflow-x-auto">
      <table className="dash-table min-w-[900px] text-[14px]">
        <thead>
          <tr>
            {COLUMNS.map((c, i) => (
              <th key={i} scope="col">
                {c === "" ? <span className="sr-only">Edit</span> : c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <Fragment key={r.week}>
              <tr className="border-t border-[var(--color-border)] align-top">
                <th scope="row" className="whitespace-nowrap font-semibold">
                  {r.week}
                </th>
                <td className="whitespace-nowrap">{r.firstDate ? shortDate(r.firstDate) : ""}</td>
                <td className="dash-num">{r.avgWeight !== null ? `${r.avgWeight.toFixed(1)} lb` : ""}</td>
                <td className="dash-num">{r.change !== null ? signed(r.change) : ""}</td>
                <td className="min-w-[220px]">
                  <PlanCell plan={r.plan} names={dayNames} />
                </td>
                <td>{yesNo(r.stepsMet)}</td>
                <td>{yesNo(r.cardioMet)}</td>
                <td>{r.phase ?? ""}</td>
                <td className="max-w-[32ch] whitespace-pre-line">{r.notes ?? ""}</td>
                <td>
                  <button
                    type="button"
                    className="dash-btn dash-btn-ghost"
                    aria-expanded={editing === r.week}
                    onClick={() => setEditing(editing === r.week ? null : r.week)}
                  >
                    Edit<span className="sr-only"> week {r.week}</span>
                  </button>
                </td>
              </tr>
              {editing === r.week ? (
                <tr>
                  <td colSpan={COLUMNS.length}>
                    <WeekEditor clientId={clientId} row={r} onClose={() => setEditing(null)} />
                  </td>
                </tr>
              ) : null}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}
