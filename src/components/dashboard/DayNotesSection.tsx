"use client";

import { useState } from "react";
import { waterAcrossMeals } from "@/lib/plan/day-notes";
import { DEFAULT_DAY_NAMES, DIETS, MAX_MEALS, type DietKey } from "@/lib/plan/types";

const MANAGED = "dayNotes.managed";
const SENSITIVITIES = "dayNotes.sensitivities";

/**
 * The plan editor's day-tab notes and water: the food sensitivities box and each meal's notes and water on the client
 * sheet's day tabs. The plan form keeps the state and submits it, meals past a day's count included; this only reads
 * and sets the form's values by path (`dayNotes.meals.high.0.water`).
 */
export default function DayNotesSection({
  get,
  set,
  edited,
  errors,
}: {
  get: (path: string) => string;
  set: (...pairs: [string, string][]) => void;
  /** Whether a field differs from the saved plan, to mark it as the form's own fields are. */
  edited: (path: string) => true | undefined;
  errors: Record<string, string>;
}) {
  const [day, setDay] = useState<DietKey>("high");
  const managed = get(MANAGED) === "true";
  const thirdOn = get("days.refeed.enabled") !== "false";
  const hasError = (d: DietKey) => Object.keys(errors).some((k) => k.startsWith(`dayNotes.meals.${d}.`));
  // A hidden third day still shows its tab while one of its meals needs a fix, or the save would be blocked unseen.
  const enabledDays = DIETS.filter((d) => d !== "refeed" || thirdOn || hasError(d));
  const activeDay: DietKey = enabledDays.includes(day) ? day : "high";
  const nameOf = (d: DietKey) => get(`days.${d}.name`).trim() || DEFAULT_DAY_NAMES[d];
  const mealCount = Math.min(Math.max(Number(get(`targets.${activeDay}.meals`)) || 0, 0), MAX_MEALS);
  const meal = (i: number) => `dayNotes.meals.${activeDay}.${i}`;
  // Meals past the count keep their values unseen, as the meal cards do, unless one needs a fix to save.
  const shown = Array.from({ length: MAX_MEALS }, (_, i) => i).filter(
    (i) => i < mealCount || errors[`${meal(i)}.notes`] !== undefined || errors[`${meal(i)}.water`] !== undefined,
  );
  const water = waterAcrossMeals(Array.from({ length: mealCount }, (_, i) => get(`${meal(i)}.water`)));

  const err = (path: string) =>
    errors[path] ? (
      <div id={`err-${path}`} className="dash-err">
        {errors[path]}
      </div>
    ) : null;
  const describedBy = (path: string, note?: string) => [note, errors[path] ? `err-${path}` : undefined].filter(Boolean).join(" ") || undefined;

  return (
    <div className="flex flex-col gap-4">

      <div className="flex max-w-[720px] flex-col gap-1">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={managed}
            onChange={(e) => set([MANAGED, e.target.checked ? "true" : "false"])}
            aria-invalid={errors[MANAGED] ? true : undefined}
            aria-describedby={describedBy(MANAGED, "day-notes-managed-note")}
          />
          Write these notes and water to the client&apos;s sheet
        </label>
        <p id="day-notes-managed-note" className="dash-muted m-0 text-[13px]">
          {managed
            ? "On: Update sheet writes these to the day tabs' notes and water."
            : "Off: the day tabs' notes and water are left alone. Saved here, not written."}
        </p>
        {err(MANAGED)}
      </div>

      <label className="flex max-w-[720px] flex-col gap-1">
        <span className="dash-muted text-[13px]">Food sensitivities</span>
        <textarea
          className="dash-input h-auto py-2"
          name={SENSITIVITIES}
          rows={3}
          data-changed={edited(SENSITIVITIES)}
          value={get(SENSITIVITIES)}
          onChange={(e) => set([SENSITIVITIES, e.target.value])}
          aria-invalid={errors[SENSITIVITIES] ? true : undefined}
          aria-describedby={describedBy(SENSITIVITIES)}
        />
        {err(SENSITIVITIES)}
      </label>

      <div role="tablist" aria-label="Day notes days" className="flex flex-wrap items-center gap-2">
        {enabledDays.map((d) => (
          <button key={d} type="button" role="tab" aria-selected={d === activeDay} className="dash-tab" onClick={() => setDay(d)}>
            {nameOf(d)}
            {hasError(d) ? " (needs a fix)" : ""}
          </button>
        ))}
      </div>

      {shown.length === 0 ? (
        <p className="dash-muted m-0 text-[13px]">{nameOf(activeDay)} has no meals yet. Set its meal count above.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="dash-table min-w-[560px] max-w-[720px]">
            <thead>
              <tr>
                <th scope="col">Meal</th>
                <th scope="col">Notes</th>
                <th scope="col">Water (L)</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((i) => {
                const notes = `${meal(i)}.notes`;
                const waterPath = `${meal(i)}.water`;
                return (
                  <tr key={`${activeDay}-${i}`}>
                    <th scope="row" className="dash-muted w-[64px] whitespace-nowrap">
                      {i + 1}
                      {i >= mealCount ? " (not in use)" : ""}
                    </th>
                    <td className="min-w-[320px]">
                      <textarea
                        className="dash-input h-auto py-2"
                        name={notes}
                        rows={2}
                        data-changed={edited(notes)}
                        value={get(notes)}
                        onChange={(e) => set([notes, e.target.value])}
                        aria-label={`${nameOf(activeDay)} meal ${i + 1} notes`}
                        aria-invalid={errors[notes] ? true : undefined}
                        aria-describedby={describedBy(notes)}
                      />
                      {err(notes)}
                    </td>
                    <td className="w-[120px]">
                      <input
                        className="dash-input"
                        name={waterPath}
                        inputMode="decimal"
                        data-changed={edited(waterPath)}
                        value={get(waterPath)}
                        onChange={(e) => set([waterPath, e.target.value])}
                        aria-label={`${nameOf(activeDay)} meal ${i + 1} water (L)`}
                        aria-invalid={errors[waterPath] ? true : undefined}
                        aria-describedby={describedBy(waterPath)}
                      />
                      {err(waterPath)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="dash-muted m-0 max-w-[720px] text-[13px]">Water across meals: {water} L</p>
    </div>
  );
}
