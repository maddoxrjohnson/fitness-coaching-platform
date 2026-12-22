import { useMemo, useState } from "react";
import type { BankFood } from "@/lib/foodbank/store";
import { type SeasoningBlocks, seasoningSetOf } from "@/lib/foodbank/seasoning";
import { type FoodBank, buildFoodBank } from "@/lib/nutrition/calc";
import { type Values, dayNameIn, mealCountIn, thirdDayOn } from "@/lib/plan/form";
import { dayHasError } from "@/lib/plan/sections";
import { type DayTarget, dayTarget, dayTotals } from "@/lib/plan/totals";
import { DEFAULT_DAY_NAMES, type DietKey, type DietTargets, type Plan, type PlanMode } from "@/lib/plan/types";
import { DayTabs, type PlanEditor, PlanInput } from "./fields";
import FoodTools from "./FoodTools";
import { whole } from "../format";
import IntraCard from "./IntraCard";
import MealCard, { type MealFoods } from "./MealCard";
import { useShownMeals } from "./use-shown";

const TARGET_FIELDS: [keyof DietTargets, string][] = [
  ["protein", "Protein (g)"],
  ["carbs", "Carbs (g)"],
  ["fat", "Fat (g)"],
  ["fiber", "Fiber (g)"],
  ["sodiumMg", "Sodium (mg)"],
  ["potassiumMg", "Potassium (mg)"],
  ["water", "Water (optional)"],
];

/** The plan editor's day types, one at a time: name, meals, intra-workout, totals and macro targets. */
export default function MealsSection({
  values,
  setValues,
  plan,
  mode,
  day,
  days,
  onDay,
  foods,
  seasoning: blocks,
  ...editor
}: PlanEditor & {
  values: Values;
  setValues: (values: Values) => void;
  /** The values as a plan, or null while anything in the form needs a fix. */
  plan: Plan | null;
  mode: PlanMode;
  /** The day type shown, and all that have a tab. */
  day: DietKey;
  days: DietKey[];
  onDay: (day: DietKey) => void;
  foods: BankFood[];
  seasoning: SeasoningBlocks;
}) {
  const bank = useMemo(() => buildFoodBank(foods), [foods]);
  const seasoning = useMemo(() => seasoningSetOf(blocks), [blocks]);
  const { get, set, errors } = editor;
  const nameOf = (d: DietKey) => dayNameIn(get, d);
  // A meal that is not in use (past the day's count, or any in a macros-only plan) keeps its values unseen, unless one
  // needed a fix to save.
  const mealsInUse = mode === "meals" ? mealCountIn(get, day) : 0;
  const shownMeals = useShownMeals(day, mealsInUse, (i) => Object.keys(errors).some((k) => k.startsWith(`meals.${day}.${i}.`)));
  const mealFoods: MealFoods = { foods, bank, seasoning };

  return (
    <div className="flex flex-col gap-4">
      <DayTabs label="Day types" days={days} active={day} nameOf={nameOf} hasError={(d) => dayHasError(errors, d)} onPick={onDay}>
        {!thirdDayOn(get) ? (
          <button type="button" className="dash-tab" onClick={() => set(["days.refeed.enabled", "true"])}>
            Add a third day
          </button>
        ) : null}
      </DayTabs>

      <div className="flex flex-wrap items-end gap-5">
        <label className="flex min-w-[200px] flex-col gap-1">
          <span className="dash-muted text-[13px]">Day name</span>
          <PlanInput {...editor} path={`days.${day}.name`} label={`${DEFAULT_DAY_NAMES[day]} name`} kind="text" />
        </label>
        <label className="flex w-[120px] flex-col gap-1">
          <span className="dash-muted text-[13px]">Meals</span>
          <PlanInput {...editor} path={`targets.${day}.meals`} label={`${nameOf(day)} meals`} />
        </label>
        {day === "refeed" ? (
          <button
            type="button"
            className="dash-btn dash-btn-ghost"
            onClick={() => {
              set(["days.refeed.enabled", "false"]);
              onDay("high");
            }}
          >
            Hide this day
          </button>
        ) : null}
      </div>

      <FoodTools shown={mode === "meals"} get={get} values={values} setValues={setValues} foods={foods} day={day} days={days} />
      {shownMeals.map((i) => (
        <MealCard key={i} {...editor} {...mealFoods} day={day} index={i} inUse={i < mealsInUse} meal={plan ? plan.meals[day][i] : null} />
      ))}
      <IntraCard {...editor} day={day} mode={mode} plan={plan} bank={bank} seasoning={seasoning} />
      <DayTotals name={nameOf(day)} day={day} mode={mode} plan={plan} bank={bank} seasoning={seasoning} />
      <TargetsCard {...editor} day={day} mode={mode} />
    </div>
  );
}

const TOTAL_COLUMNS: [string, keyof DayTarget][] = [
  ["Calories", "calories"],
  ["Protein", "protein"],
  ["Carbs", "carbs"],
  ["Fat", "fat"],
  ["Fiber", "fiber"],
];

/** The day's target, and in a meal plan what its meals add up to and the difference. */
function DayTotals({
  name,
  day,
  mode,
  plan,
  bank,
  seasoning,
}: { name: string; day: DietKey; mode: PlanMode; plan: Plan | null; bank: FoodBank; seasoning: MealFoods["seasoning"] }) {
  const target = plan ? dayTarget(plan, day) : null;
  const total = plan ? dayTotals(plan, day, bank, seasoning) : null;
  const signed = (n: number) => (Math.round(n) > 0 ? "+" : "") + whole(n);
  return (
    <div className="overflow-x-auto">
      <table className="dash-table max-w-[560px]">
        <thead>
          <tr>
            <th scope="col">{name}</th>
            {TOTAL_COLUMNS.map(([label]) => (
              <th key={label} scope="col" className="dash-num">{label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">Target</th>
            {TOTAL_COLUMNS.map(([label, key]) => (
              <td key={label} className="dash-num">{target ? whole(target[key]) : "-"}</td>
            ))}
          </tr>
          {mode === "meals" ? (
            <>
              <tr>
                <th scope="row">Total</th>
                {TOTAL_COLUMNS.map(([label, key]) => (
                  <td key={label} className="dash-num font-semibold !text-[var(--color-text)]">
                    {total ? whole(total[key]) : "-"}
                  </td>
                ))}
              </tr>
              <tr>
                <th scope="row">Diff</th>
                {TOTAL_COLUMNS.map(([label, key]) => (
                  <td key={label} className="dash-num">
                    {total && target ? signed(total[key] - target[key]) : "-"}
                  </td>
                ))}
              </tr>
            </>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}

/** The day's macro targets and its free meal. */
function TargetsCard({ day, mode, ...editor }: PlanEditor & { day: DietKey; mode: PlanMode }) {
  // As the intra-workout card: opened by the coach or an error, closed only by the coach.
  const [open, setOpen] = useState(false);
  const { get, errors } = editor;
  const name = dayNameIn(get, day);
  const freeMeal = `dashboard.freeMeal.${day}`;
  const freeMealNote = get("dashboard.managed") !== "true" ? "free-meal-note" : undefined;
  const hasError = Object.keys(errors).some((k) => k.startsWith(`targets.${day}.`) || k === freeMeal);
  return (
    <details open={open || mode === "macros" || hasError || undefined} onToggle={(e) => setOpen(e.currentTarget.open)} className="max-w-[720px]">
      <summary className="cursor-pointer text-[14px] font-semibold">
        Macro targets for {name}
      </summary>
      <div className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-4">
        {TARGET_FIELDS.map(([key, label]) => (
          <label key={key} className="flex flex-col gap-1">
            <span className="dash-muted text-[13px]">{label}</span>
            <PlanInput {...editor} path={`targets.${day}.${key}`} label={`${name} ${label}`} />
          </label>
        ))}
        {/* Part of the Dashboard details, kept per day type beside its targets; posted with the rest of the plan. */}
        <label className="flex flex-col gap-1">
          <span className="dash-muted text-[13px]">Free meal</span>
          <PlanInput {...editor} path={freeMeal} label={`${name} free meal`} kind="text" note={freeMealNote} />
          {freeMealNote ? (
            <span id={freeMealNote} className="dash-muted text-[13px]">Written only when Dashboard details are on.</span>
          ) : null}
        </label>
      </div>
    </details>
  );
}
