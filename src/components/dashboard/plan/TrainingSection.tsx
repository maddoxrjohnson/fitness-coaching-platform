"use client";

import { useState } from "react";
import { EXERCISE_FIELDS, type ExerciseField, MAX_EXERCISES, WEEKDAYS, WEEKDAY_NAMES, type Weekday } from "@/lib/plan/types";
import { DayTabs, ManagedSwitch, type PlanEditor, PlanInput } from "./fields";
import RowButtons from "./RowButtons";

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

/**
 * The plan editor's training programme: what the client sheet's Training Plan tab holds. The plan form keeps the
 * state and submits it; this only reads and sets the form's values by path (`training.days.mon.exercises.0.name`).
 */
export default function TrainingSection({
  exerciseNames,
  ...editor
}: PlanEditor & {
  /** Names already used in any client's plan, offered as suggestions; any other text is fine too. */
  exerciseNames: string[];
}) {
  const [day, setDay] = useState<Weekday>("mon");
  const exercises = `training.days.${day}.exercises`;
  const hasError = (d: Weekday) => Object.keys(editor.errors).some((k) => k.startsWith(`training.days.${d}.`));
  const resting = editor.get(`rotation.${day}.training`) === "rest";

  return (
    <div className="flex flex-col gap-4">
      <ManagedSwitch
        {...editor}
        path="training.managed"
        label="Write this programme to the client's sheet"
        noteId="training-managed-note"
        on="On: Update sheet writes this to the Training Plan tab."
        off="Off: the sheet's Training Plan tab is left alone. Saved here, not written."
      />

      <div className="grid max-w-[720px] grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-4">
        <label className="flex flex-col gap-1">
          <span className="dash-muted text-[13px]">Programme</span>
          <PlanInput {...editor} path="training.program" label="Training programme name" kind="text" />
        </label>
        <label className="flex flex-col gap-1">
          <span className="dash-muted text-[13px]">Phase / block</span>
          <PlanInput {...editor} path="training.phase" label="Training phase or block" kind="text" />
        </label>
        <label className="flex flex-col gap-1">
          <span className="dash-muted text-[13px]">Span</span>
          <PlanInput {...editor} path="training.span" label="Training span" kind="text" />
        </label>
      </div>

      <DayTabs label="Training days" days={WEEKDAYS} active={day} nameOf={(d) => WEEKDAY_NAMES[d]} hasError={hasError} onPick={setDay} />

      {resting ? (
        <p className="dash-muted m-0 text-[13px]">
          Rest day in the weekly rotation.
        </p>
      ) : null}

      <label className="flex max-w-[420px] flex-col gap-1">
        <span className="dash-muted text-[13px]">Session name</span>
        <PlanInput {...editor} path={`training.days.${day}.session`} label={`${WEEKDAY_NAMES[day]} session name`} kind="text" />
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
                    <PlanInput
                      {...editor}
                      path={`${exercises}.${i}.${key}`}
                      label={`${WEEKDAY_NAMES[day]} exercise ${i + 1} ${label.toLowerCase()}`}
                      kind="text"
                      list={key === "name" ? NAMES_LIST : undefined}
                    />
                  </td>
                ))}
                <td className="whitespace-nowrap">
                  <RowButtons
                    {...editor}
                    list={exercises}
                    fields={EXERCISE_FIELDS}
                    row={i}
                    count={MAX_EXERCISES}
                    name={`${WEEKDAY_NAMES[day]} exercise`}
                    idPrefix="training"
                  />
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
