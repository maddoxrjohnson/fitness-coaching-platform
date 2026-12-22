"use client";

import { useState } from "react";
import { waterAcrossMeals } from "@/lib/plan/day-notes";
import { dayNameIn, mealCountIn } from "@/lib/plan/form";
import type { DietKey } from "@/lib/plan/types";
import { DayTabs, FieldError, ManagedSwitch, type PlanEditor, PlanInput, describedBy } from "./fields";
import { useShownDays, useShownMeals } from "./use-shown";

const SENSITIVITIES = "dayNotes.sensitivities";

/**
 * The plan editor's day-tab notes and water: the food sensitivities box and each meal's notes and water on the client
 * sheet's day tabs. The plan form keeps the state and submits it, meals past a day's count included; this only reads
 * and sets the form's values by path (`dayNotes.meals.high.0.water`).
 */
export default function DayNotesSection(editor: PlanEditor) {
  const { get, set, edited, errors } = editor;
  const [day, setDay] = useState<DietKey>("high");
  const hasError = (d: DietKey) => Object.keys(errors).some((k) => k.startsWith(`dayNotes.meals.${d}.`));
  const enabledDays = useShownDays(get, day, hasError);
  const activeDay: DietKey = enabledDays.includes(day) ? day : "high";
  const nameOf = (d: DietKey) => dayNameIn(get, d);
  const mealCount = mealCountIn(get, activeDay);
  const meal = (i: number) => `dayNotes.meals.${activeDay}.${i}`;
  // Meals past the count keep their values unseen, as the meal cards do, unless one needed a fix to save.
  const shown = useShownMeals(
    activeDay,
    mealCount,
    (i) => errors[`${meal(i)}.notes`] !== undefined || errors[`${meal(i)}.water`] !== undefined,
  );
  const water = waterAcrossMeals(Array.from({ length: mealCount }, (_, i) => get(`${meal(i)}.water`)));

  return (
    <div className="flex flex-col gap-4">
      <ManagedSwitch
        {...editor}
        path="dayNotes.managed"
        label="Write these notes and water to the client's sheet"
        noteId="day-notes-managed-note"
        on="On: Update sheet writes these to the day tabs' notes and water."
        off="Off: the day tabs' notes and water are left alone. Saved here, not written."
      />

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
          aria-describedby={describedBy(errors, SENSITIVITIES)}
        />
        <FieldError errors={errors} path={SENSITIVITIES} />
      </label>

      <DayTabs label="Day notes days" days={enabledDays} active={activeDay} nameOf={nameOf} hasError={hasError} onPick={setDay} />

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
                        aria-describedby={describedBy(errors, notes)}
                      />
                      <FieldError errors={errors} path={notes} />
                    </td>
                    <td className="w-[120px]">
                      <PlanInput {...editor} path={`${meal(i)}.water`} label={`${nameOf(activeDay)} meal ${i + 1} water (L)`} />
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
