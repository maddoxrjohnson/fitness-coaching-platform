import { useState } from "react";
import type { BankFood } from "@/lib/foodbank/store";
import { type Values, dayNameIn } from "@/lib/plan/form";
import { copyDay, countFood, swapFood } from "@/lib/plan/helpers";
import { type DietKey, SLOT_CATEGORY } from "@/lib/plan/types";
import { plural } from "@/lib/plural";

/** Swap a food everywhere it is used, or copy one day type's meals onto the day shown. */
export default function FoodTools({
  shown,
  get,
  values,
  setValues,
  foods,
  day,
  days,
}: {
  /** False in a macros-only plan; what was chosen here is kept for when the plan is a meal plan again. */
  shown: boolean;
  get: (path: string) => string;
  values: Values;
  setValues: (values: Values) => void;
  foods: BankFood[];
  /** The day type shown, and all that have a tab. */
  day: DietKey;
  days: DietKey[];
}) {
  const [swapFrom, setSwapFrom] = useState("");
  const [swapTo, setSwapTo] = useState("");
  const [swapAll, setSwapAll] = useState(true);
  const [copyFrom, setCopyFrom] = useState<DietKey | "">("");
  // What the last swap or copy did, until the next choice.
  const [done, setDone] = useState("");
  if (!shown) return null;

  const scope = swapAll ? "all" : day;
  const foodOptions = (
    <>
      <option value="">Choose a food</option>
      {foods.map((f) => (
        <option key={f.name} value={f.name}>
          {f.name}
        </option>
      ))}
    </>
  );

  const swap = () => {
    const category = foods.find((f) => f.name === swapTo)?.category;
    const r = swapFood(values, swapFrom, swapTo, scope, (slot) => !category || category === SLOT_CATEGORY[slot]);
    setValues(r.values);
    setDone(
      `Replaced ${plural(r.swapped, "slot")}` +
        (r.skipped ? `, skipped ${r.skipped} where ${swapTo} does not fit the slot type` : "") +
        ".",
    );
  };
  const copy = () => {
    if (copyFrom === "") return;
    setValues(copyDay(values, copyFrom, day));
    setDone(`Copied the meals from ${dayNameIn(get, copyFrom)} onto ${dayNameIn(get, day)}. Macro targets were not changed.`);
  };

  return (
    <details className="max-w-[720px]">
      <summary className="cursor-pointer text-[14px] font-semibold">Swap a food or copy a day</summary>
      <div className="mt-3 flex flex-col gap-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1">
            <span className="dash-muted text-[13px]">Replace</span>
            <select
              className="dash-input min-w-[180px]"
              value={swapFrom}
              onChange={(e) => {
                setSwapFrom(e.target.value);
                setDone("");
              }}
              aria-label="Food to replace"
            >
              {foodOptions}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="dash-muted text-[13px]">With</span>
            <select
              className="dash-input min-w-[180px]"
              value={swapTo}
              onChange={(e) => {
                setSwapTo(e.target.value);
                setDone("");
              }}
              aria-label="Replacement food"
            >
              {foodOptions}
            </select>
          </label>
          <label className="flex items-center gap-2 pb-2 text-[13px]">
            <input type="checkbox" checked={swapAll} onChange={(e) => setSwapAll(e.target.checked)} />
            All day types
          </label>
          <button type="button" className="dash-btn dash-btn-ghost" disabled={swapFrom === "" || swapTo === "" || swapFrom === swapTo} onClick={swap}>
            Replace
            {swapFrom ? ` (${countFood(values, swapFrom, scope)} in use)` : ""}
          </button>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1">
            <span className="dash-muted text-[13px]">Copy meals from</span>
            <select
              className="dash-input min-w-[180px]"
              value={copyFrom}
              onChange={(e) => {
                setCopyFrom(e.target.value as DietKey | "");
                setDone("");
              }}
              aria-label="Day to copy from"
            >
              <option value="">Choose a day</option>
              {days
                .filter((d) => d !== day)
                .map((d) => (
                  <option key={d} value={d}>
                    {dayNameIn(get, d)}
                  </option>
                ))}
            </select>
          </label>
          <button type="button" className="dash-btn dash-btn-ghost" disabled={copyFrom === "" || copyFrom === day} onClick={copy}>
            Copy onto {dayNameIn(get, day)}
          </button>
        </div>
        {done ? (
          <div role="status" className="dash-muted text-[13px]">
            {done}
          </div>
        ) : null}
      </div>
    </details>
  );
}
