import type { BankFood } from "@/lib/foodbank/store";
import type { SeasoningSet } from "@/lib/foodbank/seasoning";
import { type FoodBank, computeRow } from "@/lib/nutrition/calc";
import { dayNameIn } from "@/lib/plan/form";
import { mealTotals } from "@/lib/plan/totals";
import { type DietKey, type Meal, SLOTS, SLOT_CATEGORY, SLOT_LABEL, type Slot } from "@/lib/plan/types";
import { FieldError, type PlanEditor, PlanSelect, describedBy } from "./fields";
import { whole } from "../format";
import TspSelect from "./TspSelect";

export type MealFoods = {
  foods: BankFood[];
  /** The same foods by name, and the seasoning blocks, for the totals. */
  bank: FoodBank;
  seasoning: SeasoningSet;
};

/** One meal of a day type: a food and amount per slot with what they come to, and the two salt boxes. */
export default function MealCard({
  day,
  index,
  inUse,
  meal,
  foods,
  bank,
  seasoning,
  ...editor
}: PlanEditor &
  MealFoods & {
    day: DietKey;
    index: number;
    /** False for a meal shown only because it needs a fix: past the day's meal count, or in a macros-only plan. */
    inUse: boolean;
    /** The meal as the plan holds it, or null while anything in the form needs a fix; the totals are left out then. */
    meal: Meal | null;
  }) {
  const path = `meals.${day}.${index}`;
  const name = `${dayNameIn(editor.get, day)} meal ${index + 1}`;
  const totals = meal ? mealTotals(meal, bank, seasoning) : null;
  const saltBoxes = [
    ["salt", "Added salt (tsp)", totals?.sodiumMg, "sodium"],
    ["noSalt", "Added no salt (tsp)", totals?.potassiumMg, "potassium"],
  ] as const;
  return (
    <div className="dash-meal">
      <div className="flex flex-wrap items-baseline gap-3">
        <h3 className="m-0 text-[15px] font-semibold">
          Meal {index + 1}
          {inUse ? "" : " (not in use)"}
        </h3>
        {totals ? (
          <span className="dash-muted text-[13px]">
            {whole(totals.calories)} cal, {whole(totals.protein)} P, {whole(totals.carbs)} C, {whole(totals.fat)} F
          </span>
        ) : null}
      </div>
      <div className="overflow-x-auto">
        <table className="dash-table min-w-[560px]">
          <thead>
            <tr>
              <th scope="col">Slot</th>
              <th scope="col">Food</th>
              <th scope="col">Amount</th>
              <th scope="col" className="dash-num">Cal</th>
              <th scope="col" className="dash-num">P</th>
              <th scope="col" className="dash-num">C</th>
              <th scope="col" className="dash-num">F</th>
            </tr>
          </thead>
          <tbody>
            {SLOTS.map((slot) => (
              <SlotRow key={slot} {...editor} path={`${path}.${slot}`} name={`${name} ${SLOT_LABEL[slot]}`} slot={slot} item={meal ? meal[slot] : null} foods={foods} bank={bank} />
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        {saltBoxes.map(([box, label, mg, mineral]) => (
          <label key={box} className="flex items-center gap-2">
            <span className="dash-muted text-[13px]">{label}</span>
            <TspSelect
              {...editor}
              path={`${path}.${box}`}
              label={`${name} ${label.toLowerCase()}`}
              className="dash-input w-auto"
              options={seasoning.tspOptions}
              beside={
                mg !== undefined ? (
                  <span className="dash-muted text-[13px]">
                    {whole(mg)} mg {mineral} in meal
                  </span>
                ) : null
              }
            />
          </label>
        ))}
      </div>
    </div>
  );
}

function SlotRow({
  path,
  name,
  slot,
  item,
  foods,
  bank,
  ...editor
}: PlanEditor & Omit<MealFoods, "seasoning"> & { path: string; name: string; slot: Slot; item: Meal[Slot] | null }) {
  const { get, set, edited, errors } = editor;
  const [foodPath, amountPath] = [`${path}.food`, `${path}.amount`];
  const food = get(foodPath);
  const used = food !== "";
  const options = foods.filter((f) => !f.category || f.category === SLOT_CATEGORY[slot]);
  const same = (f: BankFood) => f.name.toLowerCase() === food.toLowerCase();
  // A food this slot's list lacks is gone from the food bank, or in another category there now.
  const listed = !used || options.some(same);
  const elsewhere = foods.find(same);
  const row = item && used ? computeRow(bank, item.food, item.amount) : null;
  /** The food's unit name when it is counted in units, or null when it is weighed. */
  const unitOf = (f: string) => {
    const known = bank.get(f.toLowerCase());
    return known && (known.gramsPerUnit ?? 0) > 0 ? (known.unitName ?? "unit") : null;
  };
  const pickFood = (next: string) => {
    const amount = get(amountPath);
    // A sensible starting amount when a food is first chosen.
    const start = next === "" ? "0" : Number(amount) > 0 ? amount : unitOf(next) !== null ? "1" : "100";
    set([foodPath, next], [amountPath, start]);
  };
  return (
    <tr style={{ opacity: used ? 1 : 0.7 }}>
      <th scope="row" className="dash-muted w-[84px] whitespace-nowrap">
        {SLOT_LABEL[slot]}
      </th>
      <td className="min-w-[190px]">
        <PlanSelect {...editor} path={foodPath} label={`${name} food`} onPick={pickFood}>
          <option value="">None</option>
          {listed ? null : (
            <option value={food}>
              {food} ({elsewhere ? `under ${elsewhere.category} in food bank` : "not in food bank"})
            </option>
          )}
          {options.map((f) => (
            // The plan's own spelling, or a food whose capitals changed in the food bank would show as None.
            <option key={f.name} value={same(f) ? food : f.name}>
              {f.name}
            </option>
          ))}
        </PlanSelect>
      </td>
      <td className="w-[130px]">
        <div className="flex items-center gap-1.5">
          <input
            className="dash-input"
            name={amountPath}
            data-changed={edited(amountPath)}
            inputMode="decimal"
            value={used ? get(amountPath) : ""}
            disabled={!used}
            onChange={(e) => set([amountPath, e.target.value])}
            aria-label={`${name} amount`}
            aria-invalid={errors[amountPath] ? true : undefined}
            aria-describedby={describedBy(errors, amountPath)}
          />
          <span className="dash-muted text-[13px]">{used ? (unitOf(food) ?? "g") : ""}</span>
        </div>
        <FieldError errors={errors} path={amountPath} />
      </td>
      <td className="dash-num">{row ? whole(row.calories) : ""}</td>
      <td className="dash-num">{row ? whole(row.protein) : ""}</td>
      <td className="dash-num">{row ? whole(row.carbs) : ""}</td>
      <td className="dash-num">{row ? whole(row.fat) : ""}</td>
    </tr>
  );
}
