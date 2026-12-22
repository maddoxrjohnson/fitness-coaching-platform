import { useState } from "react";
import type { SeasoningSet } from "@/lib/foodbank/seasoning";
import type { FoodBank } from "@/lib/nutrition/calc";
import { dayNameIn } from "@/lib/plan/form";
import { hasIntraRow, intraTotals } from "@/lib/plan/totals";
import { type DietKey, MAX_INTRA_AFTER, type Plan, type PlanMode } from "@/lib/plan/types";
import { type PlanEditor, PlanInput, PlanSelect } from "./fields";
import { whole } from "../format";
import TspSelect from "./TspSelect";

/** The intra-workout row: on or off and its carbs for the day shown, its place and salt boxes for every day type. */
export default function IntraCard({
  day,
  mode,
  plan,
  bank,
  seasoning,
  ...editor
}: PlanEditor & { day: DietKey; mode: PlanMode; plan: Plan | null; bank: FoodBank; seasoning: SeasoningSet }) {
  // Whether the coach (or an error) has opened the card. React only ever adds `open`, so the card is never closed under
  // the cursor when an error inside it clears; closing is left to the coach.
  const [open, setOpen] = useState(false);
  const { get, errors } = editor;
  const name = dayNameIn(get, day);
  const [onPath, carbsPath] = [`targets.${day}.intraOn`, `targets.${day}.intraCarbs`];
  const hasError = Object.keys(errors).some((k) => k.startsWith("intra.") || k === onPath || k === carbsPath);
  const totals = plan ? intraTotals(plan, day, bank, seasoning) : null;
  return (
    <details open={open || hasError || undefined} onToggle={(e) => setOpen(e.currentTarget.open)} className="max-w-[720px]">
      <summary className="cursor-pointer text-[14px] font-semibold">Intra-workout for {name}</summary>
      <div className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-4">
        <label className="flex flex-col gap-1">
          <span className="dash-muted text-[13px]">Intra-workout row</span>
          <PlanSelect {...editor} path={onPath} label={`${name} intra-workout row`}>
            <option value="false">Off</option>
            <option value="true">On</option>
          </PlanSelect>
        </label>
        <label className="flex flex-col gap-1">
          <span className="dash-muted text-[13px]">Carbs (g)</span>
          <PlanInput {...editor} path={carbsPath} label={`${name} intra-workout carbs (g)`} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="dash-muted text-[13px]">After meal (all day types)</span>
          <PlanSelect {...editor} path="intra.afterMeal" label="Intra-workout after meal">
            {Array.from({ length: MAX_INTRA_AFTER }, (_, n) => (
              <option key={n + 1} value={String(n + 1)}>
                Meal {n + 1}
              </option>
            ))}
          </PlanSelect>
        </label>
        {(
          [
            ["salt", "Added salt"],
            ["noSalt", "Added no salt"],
          ] as const
        ).map(([box, label]) => (
          <label key={box} className="flex flex-col gap-1">
            <span className="dash-muted text-[13px]">{label} (tsp, all day types)</span>
            <TspSelect {...editor} path={`intra.${box}`} label={`Intra-workout ${label.toLowerCase()} (tsp)`} options={seasoning.tspOptions} />
          </label>
        ))}
      </div>
      {mode === "meals" && plan && totals ? (
        <p className="dash-muted mt-3 text-[13px]">
          {hasIntraRow(plan, day)
            ? `Sipped after meal ${get("intra.afterMeal")}: ${whole(totals.calories)} cal, ${whole(totals.carbs)} C, ${whole(totals.sodiumMg)} mg sodium, ${whole(totals.potassiumMg)} mg potassium (counted in the day total).`
            : "No intra-workout row: it is off, or the day has fewer meals than the after-meal setting."}
        </p>
      ) : null}
    </details>
  );
}
