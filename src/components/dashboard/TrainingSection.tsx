"use client";

import { type ReactNode, useState } from "react";
import { EXERCISE_FIELDS, type ExerciseField, MAX_EXERCISES, WEEKDAYS, type Weekday } from "@/lib/plan/types";

const DAY_TITLE: Record<Weekday, string> = {
  mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday",
};

/** The Training Plan tab's six columns, in its order, with the width each gets in the editor. */
const COLUMNS: [ExerciseField, string, string][] = [
  ["name", "Exercise", "min-w-[200px]"],
  ["warmupSets", "Warmup sets", "w-[96px]"],
  ["workingSets", "Working sets", "w-[96px]"],
  ["repRange", "Rep range", "w-[96px]"],
  ["rir", "RIR", "w-[80px]"],
  ["notes", "Notes", "min-w-[200px]"],
];

const NAMES_LIST = "training-exercise-names";
const moveButtonId = (i: number, up: boolean) => `training-move-${up ? "up" : "down"}-${i}`;

type FieldExtra = { inputMode?: "decimal" | "text"; list?: string };

/**
 * The plan editor's training programme: what the client sheet's Training Plan tab holds. The plan form keeps the
 * state and submits it; this only reads and sets the form's values by path (`training.days.mon.exercises.0.name`).
 */
export default function TrainingSection({
  get,
  set,
  field,
  errors,
  exerciseNames,
}: {
  get: (path: string) => string;
  set: (...pairs: [string, string][]) => void;
  field: (path: string, label?: string, extra?: FieldExtra) => ReactNode;
  errors: Record<string, string>;
  /** Names already used in any client's plan, offered as suggestions; any other text is fine too. */
  exerciseNames: string[];
}) {
  const [day, setDay] = useState<Weekday>("mon");
  const managed = get("training.managed") === "true";
  const row = (i: number) => `training.days.${day}.exercises.${i}`;
  const rowValues = (i: number) => EXERCISE_FIELDS.map((f) => get(`${row(i)}.${f}`));
  const isEmpty = (i: number) => rowValues(i).every((v) => v.trim() === "");
  const swap = (i: number, j: number) => {
    const [a, b] = [rowValues(i), rowValues(j)];
    set(...EXERCISE_FIELDS.flatMap((f, k): [string, string][] => [[`${row(i)}.${f}`, b[k]], [`${row(j)}.${f}`, a[k]]]));
    // Keep the focus on the exercise that moved, so pressing again moves it another row instead of back. At either
    // end the same button is disabled, so the focus goes to the row's other one.
    const up = j < i;
    const same = (up && j > 0) || (!up && j < MAX_EXERCISES - 1);
    const id = moveButtonId(j, same ? up : !up);
    requestAnimationFrame(() => document.getElementById(id)?.focus());
  };
  const hasError = (d: Weekday) => Object.keys(errors).some((k) => k.startsWith(`training.days.${d}.`));
  const resting = get(`rotation.${day}.training`) === "rest";

  return (
    <div className="flex flex-col gap-4">

      <div className="flex max-w-[720px] flex-col gap-1">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={managed}
            onChange={(e) => set(["training.managed", e.target.checked ? "true" : "false"])}
            aria-describedby="training-managed-note"
          />
          Write this programme to the client&apos;s sheet
        </label>
        <p id="training-managed-note" className="dash-muted m-0 text-[13px]">
          {managed
            ? "On: Update sheet writes this to the Training Plan tab."
            : "Off: the sheet's Training Plan tab is left alone. Saved here, not written."}
        </p>
      </div>

      <div className="grid max-w-[720px] grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-4">
        <label className="flex flex-col gap-1">
          <span className="dash-muted text-[13px]">Programme</span>
          {field("training.program", "Training programme name", { inputMode: "text" })}
        </label>
        <label className="flex flex-col gap-1">
          <span className="dash-muted text-[13px]">Phase / block</span>
          {field("training.phase", "Training phase or block", { inputMode: "text" })}
        </label>
        <label className="flex flex-col gap-1">
          <span className="dash-muted text-[13px]">Span</span>
          {field("training.span", "Training span", { inputMode: "text" })}
        </label>
      </div>

      <div role="tablist" aria-label="Training days" className="flex flex-wrap items-center gap-2">
        {WEEKDAYS.map((d) => (
          <button key={d} type="button" role="tab" aria-selected={d === day} className="dash-tab" onClick={() => setDay(d)}>
            {DAY_TITLE[d]}
            {hasError(d) ? " (needs a fix)" : ""}
          </button>
        ))}
      </div>

      {resting ? (
        <p className="dash-muted m-0 text-[13px]">
          Rest day in the weekly rotation.
        </p>
      ) : null}

      <label className="flex max-w-[420px] flex-col gap-1">
        <span className="dash-muted text-[13px]">Session name</span>
        {field(`training.days.${day}.session`, `${DAY_TITLE[day]} session name`, { inputMode: "text" })}
      </label>

      <div className="overflow-x-auto">
        <table className="dash-table min-w-[900px]">
          <thead>
            <tr>
              <th scope="col">#</th>
              {COLUMNS.map(([key, label]) => (
                <th key={key} scope="col">
                  {label}
                </th>
              ))}
              <th scope="col">Row</th>
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: MAX_EXERCISES }, (_, i) => (
              <tr key={i}>
                <th scope="row" className="dash-muted w-[28px]">
                  {i + 1}
                </th>
                {COLUMNS.map(([key, label, width]) => (
                  <td key={key} className={width}>
                    {field(`${row(i)}.${key}`, `${DAY_TITLE[day]} exercise ${i + 1} ${label.toLowerCase()}`, {
                      inputMode: "text",
                      list: key === "name" ? NAMES_LIST : undefined,
                    })}
                  </td>
                ))}
                <td className="whitespace-nowrap">
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      className="dash-btn dash-btn-ghost !h-[36px] !px-3"
                      id={moveButtonId(i, true)}
                      disabled={i === 0}
                      onClick={() => swap(i, i - 1)}
                      aria-label={`Move ${DAY_TITLE[day]} exercise ${i + 1} up`}
                    >
                      Up
                    </button>
                    <button
                      type="button"
                      className="dash-btn dash-btn-ghost !h-[36px] !px-3"
                      id={moveButtonId(i, false)}
                      disabled={i === MAX_EXERCISES - 1}
                      onClick={() => swap(i, i + 1)}
                      aria-label={`Move ${DAY_TITLE[day]} exercise ${i + 1} down`}
                    >
                      Down
                    </button>
                    <button
                      type="button"
                      className="dash-btn dash-btn-ghost !h-[36px] !px-3"
                      disabled={isEmpty(i)}
                      onClick={() => set(...EXERCISE_FIELDS.map((f): [string, string] => [`${row(i)}.${f}`, ""]))}
                      aria-label={`Clear ${DAY_TITLE[day]} exercise ${i + 1}`}
                    >
                      Clear
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <datalist id={NAMES_LIST}>
        {exerciseNames.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
    </div>
  );
}
