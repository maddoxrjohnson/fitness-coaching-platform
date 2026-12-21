"use client";

import { startTransition, useActionState, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { BankFood } from "@/lib/dashboard/queries";
import { type SeasoningBlocks, seasoningSetOf } from "@/lib/foodbank/seasoning";
import { buildFoodBank, computeRow } from "@/lib/nutrition/calc";
import { diffPlans } from "@/lib/plan/diff";
import { flattenValues, getAt, sameValue, toStrings } from "@/lib/plan/form";
import { copyDay, countFood, swapFood } from "@/lib/plan/helpers";
import type { PlanFormState } from "@/lib/plan/form-state";
import { type DayNames, changeLabel, fieldLabel } from "@/lib/plan/labels";
import { type SectionId, dayHasError, editedSections, errorSections, listTitles, revealTarget, sectionTitle } from "@/lib/plan/sections";
import { dayTarget, dayTotals, intraTotals, mealTotals } from "@/lib/plan/totals";
import {
  DEFAULT_DAY_NAMES,
  MAX_INTRA_AFTER,
  DIETS,
  SLOTS,
  SLOT_CATEGORY,
  SLOT_LABEL,
  WEEKDAYS,
  type DietKey,
  type DietTargets,
  type Plan,
  type StandardTextsContent,
} from "@/lib/plan/types";
import { dashboardWarnings } from "@/lib/plan/dashboard";
import { dayNotesWarnings } from "@/lib/plan/day-notes";
import { standardTextsWarnings } from "@/lib/plan/standard-texts";
import { supplementsWarnings } from "@/lib/plan/supplements";
import { loggedRowWarnings } from "@/lib/plan/training";
import { validatePlan } from "@/lib/plan/validate";
import DashboardSection from "./DashboardSection";
import DayNotesSection from "./DayNotesSection";
import PlanSection from "./PlanSection";
import StandardTextsSection from "./StandardTextsSection";
import SupplementsSection from "./SupplementsSection";
import TrainingSection from "./TrainingSection";

type Values = Record<string, unknown>;

const DAY_TITLE: Record<string, string> = {
  mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday",
};
const TARGET_FIELDS: [keyof DietTargets, string][] = [
  ["protein", "Protein (g)"],
  ["carbs", "Carbs (g)"],
  ["fat", "Fat (g)"],
  ["fiber", "Fiber (g)"],
  ["sodiumMg", "Sodium (mg)"],
  ["potassiumMg", "Potassium (mg)"],
  ["water", "Water (optional)"],
];
const CARDIO_FIELDS: [string, string][] = [
  ["weeklyMinutes", "Minutes per week"],
  ["sessionsPerWeek", "Sessions per week"],
  ["minutesPerSession", "Minutes per session"],
  ["stepGoal", "Daily step goal"],
];

function setAt(values: Values, ...pairs: [string, string][]): Values {
  const next = structuredClone(values);
  for (const [path, value] of pairs) {
    const parts = path.split(".");
    let n = next;
    for (let i = 0; i < parts.length - 1; i++) n = n[parts[i]] as Values;
    n[parts[parts.length - 1]] = value;
  }
  return next;
}

const r0 = (n: number) => Math.round(n).toLocaleString("en-US");
const signed = (n: number) => (Math.round(n) > 0 ? "+" : "") + r0(n);

export default function PlanForm({
  clientId,
  initial,
  foods,
  seasoning,
  exerciseNames,
  supplementNames,
  contact,
  standardTextDefaults,
  today,
  intakeDob = null,
  action,
}: {
  clientId: string;
  initial: Plan;
  foods: BankFood[];
  seasoning: SeasoningBlocks;
  /** Exercise names already used in any client's plan, suggested in the training section. */
  exerciseNames: string[];
  /** Supplement names already used in any client's plan, suggested in the supplements section. */
  supplementNames: string[];
  /** The client record's name, email and phone, shown read-only in the Dashboard details section. */
  contact: { name: string; email: string | null; phone: string | null };
  /** The coach's default standard texts, which the standard texts section fills boxes from. */
  standardTextDefaults: StandardTextsContent;
  /** Today's ISO date in the client's time zone, as the save checks it, so a date of birth after it is refused here too. */
  today: string;
  /** The date of birth from the client's intake (ISO), or null: it starts an empty date of birth, as an unsaved edit. */
  intakeDob?: string | null;
  action: (prev: PlanFormState, formData: FormData) => Promise<PlanFormState>;
}) {
  // Whether the date of birth starts from the intake: only when the plan has none, never over a date already there, and
  // not after today (the save would refuse it). Shown as an edit, so it reaches the plan (and the sheet, when the app
  // writes its Dashboard details) only when the coach saves.
  const [dobFromIntake] = useState(() => intakeDob !== null && !initial.dashboard.dob && intakeDob <= today);
  const [values, setValues] = useState<Values>(() => {
    const start = toStrings(initial) as Values;
    return dobFromIntake && intakeDob ? setAt(start, ["dashboard.dob", intakeDob]) : start;
  });
  const [reason, setReason] = useState("");
  const [day, setDay] = useState<DietKey>("high");
  const [swapFrom, setSwapFrom] = useState("");
  const [swapTo, setSwapTo] = useState("");
  const [swapAll, setSwapAll] = useState(true);
  const [copyFrom, setCopyFrom] = useState<DietKey | "">("");
  const [toolNote, setToolNote] = useState("");
  const [state, formAction, pending] = useActionState(action, { status: "idle" } as PlanFormState);
  // The values last submitted: the save's own field errors are shown while the form still holds exactly these.
  const [submitted, setSubmitted] = useState<Values | null>(null);
  // Whether the coach (or an error) has opened the Intra and Macro targets cards. React only ever adds `open`, so a card
  // is never closed under the cursor when an error inside it clears; closing is left to the coach.
  const [intraOpen, setIntraOpen] = useState(false);
  const [targetsOpen, setTargetsOpen] = useState(false);
  // The sections the coach (or a save that found an error) has opened. All closed on every visit, and only the coach
  // closes one: an error appearing while he types elsewhere marks its section but does not open it.
  const [open, setOpen] = useState<ReadonlySet<SectionId>>(() => new Set());
  // Whether a save found errors: the status line then names the sections to fix, while any remain.
  const [fixAsked, setFixAsked] = useState(false);
  // Bumped when a save finds errors; the effect below then moves focus to the first one, once the sections are open.
  const [focusRequest, setFocusRequest] = useState(0);
  // The save result already shown, so a refused save opens its sections once, not on every render after.
  const [revealedState, setRevealedState] = useState(state);
  const formRef = useRef<HTMLFormElement>(null);

  const bank = useMemo(() => buildFoodBank(foods), [foods]);
  const seasoningSet = useMemo(() => seasoningSetOf(seasoning), [seasoning]);
  const knownTsp = useMemo(() => new Map(seasoning.tspOptions.map((o) => [o.label.toLowerCase(), o.label])), [seasoning]);
  const knownFoods = useMemo(() => new Set(foods.map((f) => f.name.toLowerCase())), [foods]);
  const checked = useMemo(() => validatePlan(values, { knownFoods, knownTsp, today }), [values, knownFoods, knownTsp, today]);
  // The editor checks as the save does; the save's errors are a backstop (say the date moved on), until the next edit.
  const serverErrors = state.status === "error" && submitted === values ? (state.errors ?? {}) : {};
  const errors: Record<string, string> = { ...serverErrors, ...(checked.ok ? {} : checked.errors) };
  const plan = checked.ok ? checked.plan : null;
  const changes = plan ? diffPlans(initial, plan) : [];
  // What the change list cannot say by itself: the app starts writing the programme, or a row's exercise is replaced.
  const trainingWarnings = !plan?.training.managed
    ? []
    : !initial.training.managed
      ? ["The programme on the sheet's Training Plan tab is replaced by this one at the next Update sheet. Sets the client already logged stay in their Logbook rows."]
      : loggedRowWarnings(initial, plan);
  // The same for the supplement list, which has only the switch to warn about.
  const supplementWarnings = plan ? supplementsWarnings(initial, plan) : [];
  // And for the day tabs' notes and water.
  const dayNoteWarnings = plan ? dayNotesWarnings(initial, plan) : [];
  // And for the Dashboard details.
  const dashWarnings = plan ? dashboardWarnings(initial, plan) : [];
  // And for the standard texts.
  const textWarnings = plan ? standardTextsWarnings(initial, plan) : [];

  const set = (...pairs: [string, string][]) => setValues((v) => setAt(v, ...pairs));
  const mode = getAt(values, "mode") === "macros" ? "macros" : "meals";
  const thirdOn = getAt(values, "days.refeed.enabled") !== "false";
  const hasError = (d: DietKey) => dayHasError(errors, d);
  // A hidden third day still shows its tab while it needs a fix (its free meal is kept and checked), or the save would be blocked unseen.
  const enabledDays = DIETS.filter((d) => d !== "refeed" || thirdOn || hasError(d));
  const activeDay: DietKey = enabledDays.includes(day) ? day : "high";
  const nameOf = (d: DietKey) => getAt(values, `days.${d}.name`).trim() || DEFAULT_DAY_NAMES[d];
  const names: DayNames = Object.fromEntries(DIETS.map((d) => [d, nameOf(d)])) as DayNames;
  const mealCount = Math.min(Math.max(Number(getAt(values, `targets.${activeDay}.meals`)) || 0, 0), 8);

  // Submit from state, not from the DOM: React resets form fields after a form action, which would
  // snap the dropdowns back to their first option and make the next save overwrite the plan.
  const fixIds = errorSections(errors);
  const hasErrors = Object.keys(errors).length > 0;
  // Opens every section that needs a fix, shows a day that has one, and asks for focus on the first marked field.
  const revealErrors = () => {
    const target = revealTarget(errors, activeDay, enabledDays);
    setOpen((prev) => new Set([...prev, ...target.open]));
    if (target.day !== activeDay) setDay(target.day);
    setFixAsked(true);
    setFocusRequest((n) => n + 1);
  };
  // The status line names the sections to fix only until they are all fixed; a later error waits for the next save.
  if (fixAsked && fixIds.length === 0) setFixAsked(false);
  // A save the server refused with field errors for the values still in the form does the same, once per result.
  if (state !== revealedState) {
    setRevealedState(state);
    if (state.status === "error" && submitted === values && Object.keys(state.errors ?? {}).length > 0) revealErrors();
  }
  // Next keeps a page it navigates away from (React Activity) and re-runs its effects on the way back, so focus moves
  // once per save that found errors, never again on a return.
  const focused = useRef(0);
  useEffect(() => {
    if (focusRequest === focused.current) return;
    focused.current = focusRequest;
    const form = formRef.current;
    (form?.querySelector<HTMLElement>('[aria-invalid="true"]') ?? form?.querySelector<HTMLElement>("[data-needs-fix]"))?.focus();
  }, [focusRequest]);

  // A return to a kept page is a new visit, so every section closes (and the fix line clears) when the page is hidden.
  useLayoutEffect(
    () => () => {
      setOpen(new Set());
      setFixAsked(false);
    },
    [],
  );

  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pending) return;
    if (hasErrors) return revealErrors();
    if (changes.length === 0) return;
    setFixAsked(false);
    const data = new FormData();
    data.set("clientId", clientId);
    data.set("reason", reason);
    for (const [path, v] of flattenValues(values)) data.set(path, v);
    setSubmitted(values);
    setReason("");
    startTransition(() => formAction(data));
  };

  const saved = useMemo(() => toStrings(initial) as Values, [initial]);
  const edited = (path: string) => (sameValue(getAt(saved, path), getAt(values, path)) ? undefined : true);
  const editedIds = useMemo(() => editedSections(saved, values), [saved, values]);
  const sectionProps = (id: SectionId) => ({
    id,
    title: sectionTitle(id, mode),
    open: open.has(id),
    onToggle: () =>
      setOpen((prev) => {
        const next = new Set(prev);
        if (!next.delete(id)) next.add(id);
        return next;
      }),
    edited: editedIds.has(id),
    needsFix: fixIds.includes(id),
  });

  const err = (path: string) =>
    errors[path] ? (
      <div id={`err-${path}`} className="dash-err">
        {errors[path]}
      </div>
    ) : null;

  const field = (path: string, label?: string, extra?: { inputMode?: "decimal" | "text"; list?: string; note?: string }) => (
    <>
      <input
        className="dash-input"
        name={path}
        data-changed={edited(path)}
        inputMode={extra?.inputMode ?? "decimal"}
        list={extra?.list}
        value={getAt(values, path)}
        onChange={(e) => set([path, e.target.value])}
        aria-invalid={errors[path] ? true : undefined}
        aria-label={label}
        aria-describedby={[extra?.note, errors[path] ? `err-${path}` : undefined].filter(Boolean).join(" ") || undefined}
      />
      {err(path)}
    </>
  );

  const unitOf = (food: string): string => {
    const f = bank.get(food.toLowerCase());
    return f && (f.gramsPerUnit ?? 0) > 0 ? (f.unitName ?? "unit") : "g";
  };

  const slotRow = (d: DietKey, i: number, slot: (typeof SLOTS)[number]) => {
    const base = `meals.${d}.${i}.${slot}`;
    const food = getAt(values, `${base}.food`);
    const options = foods.filter((f) => !f.category || f.category === SLOT_CATEGORY[slot]);
    const row = plan ? computeRow(bank, plan.meals[d][i][slot].food, plan.meals[d][i][slot].amount) : null;
    const used = food !== "";
    return (
      <tr key={slot} style={{ opacity: used ? 1 : 0.7 }}>
        <th scope="row" className="dash-muted w-[84px] whitespace-nowrap">
          {SLOT_LABEL[slot]}
        </th>
        <td className="min-w-[190px]">
          <select
            className="dash-input"
            name={`${base}.food`}
            data-changed={edited(`${base}.food`)}
            value={food}
            onChange={(e) => {
              const next = e.target.value;
              const cur = getAt(values, `${base}.amount`);
              const f = bank.get(next.toLowerCase());
              // a sensible starting amount when a food is first chosen
              const start = next === "" ? "0" : cur !== "" && Number(cur) > 0 ? cur : f && (f.gramsPerUnit ?? 0) > 0 ? "1" : "100";
              set([`${base}.food`, next], [`${base}.amount`, start]);
            }}
            aria-label={`${nameOf(d)} meal ${i + 1} ${SLOT_LABEL[slot]} food`}
            aria-invalid={errors[`${base}.food`] ? true : undefined}
          >
            <option value="">None</option>
            {options.map((f) => (
              <option key={f.name} value={f.name}>
                {f.name}
              </option>
            ))}
          </select>
          {err(`${base}.food`)}
        </td>
        <td className="w-[130px]">
          <div className="flex items-center gap-1.5">
            <input
              className="dash-input"
              name={`${base}.amount`}
              data-changed={edited(`${base}.amount`)}
              inputMode="decimal"
              value={used ? getAt(values, `${base}.amount`) : ""}
              disabled={!used}
              onChange={(e) => set([`${base}.amount`, e.target.value])}
              aria-label={`${nameOf(d)} meal ${i + 1} ${SLOT_LABEL[slot]} amount`}
              aria-invalid={errors[`${base}.amount`] ? true : undefined}
            />
            <span className="dash-muted text-[13px]">{used ? unitOf(food) : ""}</span>
          </div>
          {err(`${base}.amount`)}
        </td>
        <td className="dash-num">{row && used ? r0(row.calories) : ""}</td>
        <td className="dash-num">{row && used ? r0(row.protein) : ""}</td>
        <td className="dash-num">{row && used ? r0(row.carbs) : ""}</td>
        <td className="dash-num">{row && used ? r0(row.fat) : ""}</td>
      </tr>
    );
  };

  const totals = plan ? dayTotals(plan, activeDay, bank, seasoningSet) : null;
  const intraHasError = Object.keys(errors).some(
    (k) => k.startsWith("intra.") || k === `targets.${activeDay}.intraOn` || k === `targets.${activeDay}.intraCarbs`,
  );
  const freeMealHint = getAt(values, "dashboard.managed") !== "true";
  const targetsHaveError = Object.keys(errors).some((k) => k.startsWith(`targets.${activeDay}.`) || k === `dashboard.freeMeal.${activeDay}`);
  const intra = plan ? intraTotals(plan, activeDay, bank, seasoningSet) : null;
  const intraOnNow = plan ? plan.targets[activeDay].intraOn && plan.intra.afterMeal <= plan.targets[activeDay].meals : false;
  const target = plan ? dayTarget(plan, activeDay) : null;
  const cols: [string, (typeof totals extends infer T ? keyof NonNullable<T> : never) & string, keyof NonNullable<typeof target>][] = [
    ["Calories", "calories", "calories"],
    ["Protein", "protein", "protein"],
    ["Carbs", "carbs", "carbs"],
    ["Fat", "fat", "fat"],
    ["Fiber", "fiber", "fiber"],
  ];

  return (
    <form ref={formRef} onSubmit={onSubmit} className="flex flex-col gap-7">
      <section className="flex flex-wrap items-end gap-6">
        <label className="flex flex-col gap-1">
          <span className="dash-muted text-[13px]">Plan type</span>
          <select
            className="dash-input min-w-[220px]"
            data-changed={edited("mode")}
            value={mode}
            onChange={(e) => set(["mode", e.target.value])}
            aria-label="Plan type"
          >
            <option value="meals">Meal plan</option>
            <option value="macros">Macros only</option>
          </select>
        </label>
      </section>

      <PlanSection {...sectionProps("meals")}>
        <div className="flex flex-col gap-4">
            <div role="tablist" aria-label="Day types" className="flex flex-wrap items-center gap-2">
              {enabledDays.map((d) => (
                <button
                  key={d}
                  type="button"
                  role="tab"
                  aria-selected={d === activeDay}
                  className="dash-tab"
                  onClick={() => setDay(d)}
                >
                  {nameOf(d)}
                  {hasError(d) ? " (needs a fix)" : ""}
                </button>
              ))}
              {!thirdOn ? (
                <button type="button" className="dash-tab" onClick={() => set(["days.refeed.enabled", "true"])}>
                  Add a third day
                </button>
              ) : null}
            </div>

            <div className="flex flex-wrap items-end gap-5">
              <label className="flex min-w-[200px] flex-col gap-1">
                <span className="dash-muted text-[13px]">Day name</span>
                {field(`days.${activeDay}.name`, `${DEFAULT_DAY_NAMES[activeDay]} name`, { inputMode: "text" })}
              </label>
              <label className="flex w-[120px] flex-col gap-1">
                <span className="dash-muted text-[13px]">Meals</span>
                {field(`targets.${activeDay}.meals`, `${nameOf(activeDay)} meals`)}
              </label>
              {activeDay === "refeed" ? (
                <button
                  type="button"
                  className="dash-btn dash-btn-ghost"
                  onClick={() => {
                    set(["days.refeed.enabled", "false"]);
                    setDay("high");
                  }}
                >
                  Hide this day
                </button>
              ) : null}
            </div>

            {mode === "meals" ? (
              <>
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
                            setToolNote("");
                          }}
                          aria-label="Food to replace"
                        >
                          <option value="">Choose a food</option>
                          {foods.map((f) => (
                            <option key={f.name} value={f.name}>
                              {f.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="dash-muted text-[13px]">With</span>
                        <select
                          className="dash-input min-w-[180px]"
                          value={swapTo}
                          onChange={(e) => {
                            setSwapTo(e.target.value);
                            setToolNote("");
                          }}
                          aria-label="Replacement food"
                        >
                          <option value="">Choose a food</option>
                          {foods.map((f) => (
                            <option key={f.name} value={f.name}>
                              {f.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="flex items-center gap-2 pb-2 text-[13px]">
                        <input type="checkbox" checked={swapAll} onChange={(e) => setSwapAll(e.target.checked)} />
                        All day types
                      </label>
                      <button
                        type="button"
                        className="dash-btn dash-btn-ghost"
                        disabled={swapFrom === "" || swapTo === "" || swapFrom === swapTo}
                        onClick={() => {
                          const category = (food: string) => foods.find((f) => f.name === food)?.category;
                          const r = swapFood(values, swapFrom, swapTo, swapAll ? "all" : activeDay, (slot) => {
                            const c = category(swapTo);
                            return !c || c === SLOT_CATEGORY[slot];
                          });
                          setValues(r.values);
                          setToolNote(
                            `Replaced ${r.swapped} ${r.swapped === 1 ? "slot" : "slots"}` +
                              (r.skipped ? `, skipped ${r.skipped} where ${swapTo} does not fit the slot type` : "") +
                              ".",
                          );
                        }}
                      >
                        Replace
                        {swapFrom ? ` (${countFood(values, swapFrom, swapAll ? "all" : activeDay)} in use)` : ""}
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
                            setToolNote("");
                          }}
                          aria-label="Day to copy from"
                        >
                          <option value="">Choose a day</option>
                          {enabledDays
                            .filter((d) => d !== activeDay)
                            .map((d) => (
                              <option key={d} value={d}>
                                {nameOf(d)}
                              </option>
                            ))}
                        </select>
                      </label>
                      <button
                        type="button"
                        className="dash-btn dash-btn-ghost"
                        disabled={copyFrom === "" || copyFrom === activeDay}
                        onClick={() => {
                          if (copyFrom === "") return;
                          setValues(copyDay(values, copyFrom, activeDay));
                          setToolNote(
                            `Copied the meals from ${nameOf(copyFrom)} onto ${nameOf(activeDay)}. Macro targets were not changed.`,
                          );
                        }}
                      >
                        Copy onto {nameOf(activeDay)}
                      </button>
                    </div>
                    {toolNote ? (
                      <div role="status" className="dash-muted text-[13px]">
                        {toolNote}
                      </div>
                    ) : null}
                  </div>
                </details>
                {Array.from({ length: mealCount }, (_, i) => {
                  const mt = plan ? mealTotals(plan.meals[activeDay][i], bank, seasoningSet) : null;
                  return (
                    <div key={i} className="dash-meal">
                      <div className="flex flex-wrap items-baseline gap-3">
                        <h3 className="m-0 text-[15px] font-semibold">Meal {i + 1}</h3>
                        {mt ? (
                          <span className="dash-muted text-[13px]">
                            {r0(mt.calories)} cal, {r0(mt.protein)} P, {r0(mt.carbs)} C, {r0(mt.fat)} F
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
                          <tbody>{SLOTS.map((slot) => slotRow(activeDay, i, slot))}</tbody>
                        </table>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                        {(
                          [
                            ["salt", "Added salt (tsp)", mt ? mt.sodiumMg : null, "sodium"],
                            ["noSalt", "Added no salt (tsp)", mt ? mt.potassiumMg : null, "potassium"],
                          ] as const
                        ).map(([box, label, mg, mineral]) => {
                          const path = `meals.${activeDay}.${i}.${box}`;
                          return (
                            <label key={box} className="flex items-center gap-2">
                              <span className="dash-muted text-[13px]">{label}</span>
                              <select
                                className="dash-input w-auto"
                                name={path}
                                data-changed={edited(path)}
                                value={getAt(values, path)}
                                onChange={(e) => set([path, e.target.value])}
                                aria-label={`${nameOf(activeDay)} meal ${i + 1} ${label.toLowerCase()}`}
                                aria-invalid={errors[path] ? true : undefined}
                                aria-describedby={errors[path] ? `err-${path}` : undefined}
                              >
                                <option value="">None</option>
                                {getAt(values, path) !== "" && !knownTsp.has(getAt(values, path).toLowerCase()) ? (
                                  <option value={getAt(values, path)}>{getAt(values, path)} (not in food bank)</option>
                                ) : null}
                                {seasoning.tspOptions.map((o) => (
                                  <option key={o.label} value={o.label}>
                                    {o.label}
                                  </option>
                                ))}
                              </select>
                              {mg !== null ? (
                                <span className="dash-muted text-[13px]">
                                  {r0(mg)} mg {mineral} in meal
                                </span>
                              ) : null}
                              {err(path)}
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </>
            ) : null}

            <details open={intraOpen || intraHasError || undefined} onToggle={(e) => setIntraOpen(e.currentTarget.open)} className="max-w-[720px]">
              <summary className="cursor-pointer text-[14px] font-semibold">Intra-workout for {nameOf(activeDay)}</summary>
              <div className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-4">
                <label className="flex flex-col gap-1">
                  <span className="dash-muted text-[13px]">Intra-workout row</span>
                  <select
                    className="dash-input"
                    name={`targets.${activeDay}.intraOn`}
                    data-changed={edited(`targets.${activeDay}.intraOn`)}
                    value={getAt(values, `targets.${activeDay}.intraOn`)}
                    onChange={(e) => set([`targets.${activeDay}.intraOn`, e.target.value])}
                    aria-label={`${nameOf(activeDay)} intra-workout row`}
                    aria-invalid={errors[`targets.${activeDay}.intraOn`] ? true : undefined}
                  >
                    <option value="false">Off</option>
                    <option value="true">On</option>
                  </select>
                  {err(`targets.${activeDay}.intraOn`)}
                </label>
                <label className="flex flex-col gap-1">
                  <span className="dash-muted text-[13px]">Carbs (g)</span>
                  {field(`targets.${activeDay}.intraCarbs`, `${nameOf(activeDay)} intra-workout carbs (g)`)}
                </label>
                <label className="flex flex-col gap-1">
                  <span className="dash-muted text-[13px]">After meal (all day types)</span>
                  <select
                    className="dash-input"
                    name="intra.afterMeal"
                    data-changed={edited("intra.afterMeal")}
                    value={getAt(values, "intra.afterMeal")}
                    onChange={(e) => set(["intra.afterMeal", e.target.value])}
                    aria-label="Intra-workout after meal"
                    aria-invalid={errors["intra.afterMeal"] ? true : undefined}
                  >
                    {Array.from({ length: MAX_INTRA_AFTER }, (_, n) => (
                      <option key={n + 1} value={String(n + 1)}>
                        Meal {n + 1}
                      </option>
                    ))}
                  </select>
                  {err("intra.afterMeal")}
                </label>
                {(
                  [
                    ["salt", "Added salt", "sodium"],
                    ["noSalt", "Added no salt", "potassium"],
                  ] as const
                ).map(([box, label]) => {
                  const path = `intra.${box}`;
                  return (
                    <label key={box} className="flex flex-col gap-1">
                      <span className="dash-muted text-[13px]">{label} (tsp, all day types)</span>
                      <select
                        className="dash-input"
                        name={path}
                        data-changed={edited(path)}
                        value={getAt(values, path)}
                        onChange={(e) => set([path, e.target.value])}
                        aria-label={`Intra-workout ${label.toLowerCase()} (tsp)`}
                        aria-invalid={errors[path] ? true : undefined}
                        aria-describedby={errors[path] ? `err-${path}` : undefined}
                      >
                        <option value="">None</option>
                        {getAt(values, path) !== "" && !knownTsp.has(getAt(values, path).toLowerCase()) ? (
                          <option value={getAt(values, path)}>{getAt(values, path)} (not in food bank)</option>
                        ) : null}
                        {seasoning.tspOptions.map((o) => (
                          <option key={o.label} value={o.label}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                      {err(path)}
                    </label>
                  );
                })}
              </div>
              {mode === "meals" && intra ? (
                <p className="dash-muted mt-3 text-[13px]">
                  {intraOnNow
                    ? `Sipped after meal ${getAt(values, "intra.afterMeal")}: ${r0(intra.calories)} cal, ${r0(intra.carbs)} C, ${r0(intra.sodiumMg)} mg sodium, ${r0(intra.potassiumMg)} mg potassium (counted in the day total).`
                    : "No intra-workout row: it is off, or the day has fewer meals than the after-meal setting."}
                </p>
              ) : null}
            </details>

            <div className="overflow-x-auto">
              <table className="dash-table max-w-[560px]">
                <thead>
                  <tr>
                    <th scope="col">{nameOf(activeDay)}</th>
                    {cols.map(([label]) => (
                      <th key={label} scope="col" className="dash-num">{label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th scope="row">Target</th>
                    {cols.map(([label, , tk]) => (
                      <td key={label} className="dash-num">{target ? r0(target[tk]) : "-"}</td>
                    ))}
                  </tr>
                  {mode === "meals" ? (
                    <>
                      <tr>
                        <th scope="row">Total</th>
                        {cols.map(([label, mk]) => (
                          <td key={label} className="dash-num font-semibold !text-[var(--color-text)]">
                            {totals ? r0(totals[mk as keyof typeof totals] as number) : "-"}
                          </td>
                        ))}
                      </tr>
                      <tr>
                        <th scope="row">Diff</th>
                        {cols.map(([label, mk, tk]) => (
                          <td key={label} className="dash-num">
                            {totals && target ? signed((totals[mk as keyof typeof totals] as number) - target[tk]) : "-"}
                          </td>
                        ))}
                      </tr>
                    </>
                  ) : null}
                </tbody>
              </table>
            </div>

            <details open={targetsOpen || mode === "macros" || targetsHaveError || undefined} onToggle={(e) => setTargetsOpen(e.currentTarget.open)} className="max-w-[720px]">
              <summary className="cursor-pointer text-[14px] font-semibold">
                Macro targets for {nameOf(activeDay)}
              </summary>
              <div className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-4">
                {TARGET_FIELDS.map(([key, label]) => (
                  <label key={key} className="flex flex-col gap-1">
                    <span className="dash-muted text-[13px]">{label}</span>
                    {field(`targets.${activeDay}.${key}`, `${nameOf(activeDay)} ${label}`)}
                  </label>
                ))}
                {/* Part of the Dashboard details, kept per day type beside its targets; posted with the rest of the plan. */}
                <label className="flex flex-col gap-1">
                  <span className="dash-muted text-[13px]">Free meal</span>
                  {field(`dashboard.freeMeal.${activeDay}`, `${nameOf(activeDay)} free meal`, {
                    inputMode: "text",
                    note: freeMealHint ? "free-meal-note" : undefined,
                  })}
                  {freeMealHint ? (
                    <span id="free-meal-note" className="dash-muted text-[13px]">Written only when Dashboard details are on.</span>
                  ) : null}
                </label>
              </div>
            </details>
        </div>
      </PlanSection>

      <PlanSection {...sectionProps("rotation")}>
          <table className="dash-table max-w-[520px]">
            <thead>
              <tr>
                <th scope="col">Day</th>
                <th scope="col">Day type</th>
                <th scope="col">Training</th>
              </tr>
            </thead>
            <tbody>
              {WEEKDAYS.map((w) => (
                <tr key={w}>
                  <th scope="row">{DAY_TITLE[w]}</th>
                  <td>
                    <select
                      className="dash-input"
                      name={`rotation.${w}.diet`}
                      data-changed={edited(`rotation.${w}.diet`)}
                      value={getAt(values, `rotation.${w}.diet`)}
                      onChange={(e) => set([`rotation.${w}.diet`, e.target.value])}
                      aria-label={`${DAY_TITLE[w]} day type`}
                      aria-invalid={errors[`rotation.${w}.diet`] ? true : undefined}
                    >
                      {DIETS.map((k) => (
                        <option key={k} value={k} disabled={k === "refeed" && !thirdOn}>
                          {nameOf(k)}
                          {k === "refeed" && !thirdOn ? " (hidden)" : ""}
                        </option>
                      ))}
                    </select>
                    {err(`rotation.${w}.diet`)}
                  </td>
                  <td>
                    <select
                      className="dash-input"
                      name={`rotation.${w}.training`}
                      data-changed={edited(`rotation.${w}.training`)}
                      value={getAt(values, `rotation.${w}.training`)}
                      onChange={(e) => set([`rotation.${w}.training`, e.target.value])}
                      aria-label={`${DAY_TITLE[w]} training`}
                    >
                      <option value="train">Train</option>
                      <option value="rest">Rest</option>
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
      </PlanSection>

      <PlanSection {...sectionProps("training")}>
        <TrainingSection
          get={(path) => getAt(values, path)}
          set={set}
          field={field}
          errors={errors}
          exerciseNames={exerciseNames}
        />
      </PlanSection>

      <PlanSection {...sectionProps("supplements")}>
        <SupplementsSection
          get={(path) => getAt(values, path)}
          set={set}
          field={field}
          errors={errors}
          supplementNames={supplementNames}
        />
      </PlanSection>

      <PlanSection {...sectionProps("dayNotes")}>
        <DayNotesSection
          get={(path) => getAt(values, path)}
          set={set}
          edited={edited}
          errors={errors}
        />
      </PlanSection>

      <PlanSection {...sectionProps("dashboard")}>
        <DashboardSection
          get={(path) => getAt(values, path)}
          set={set}
          edited={edited}
          errors={errors}
          contact={contact}
          clientId={clientId}
          dobFromIntake={dobFromIntake && getAt(values, "dashboard.dob") === intakeDob}
        />
      </PlanSection>

      <PlanSection {...sectionProps("standardTexts")}>
        <StandardTextsSection
          get={(path) => getAt(values, path)}
          set={set}
          edited={edited}
          errors={errors}
          defaults={standardTextDefaults}
        />
      </PlanSection>

      <PlanSection {...sectionProps("cardio")}>
          <div className="grid max-w-[620px] grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-4">
            {CARDIO_FIELDS.map(([key, label]) => (
              <label key={key} className="flex flex-col gap-1">
                <span className="dash-muted text-[13px]">{label}</span>
                {field(`cardio.${key}`, `Cardio ${label}`)}
              </label>
            ))}
          </div>
          <label className="mt-4 flex max-w-[620px] flex-col gap-1">
            <span className="dash-muted text-[13px]">Cardio notes (shown to the client)</span>
            {field("cardio.notes", "Cardio notes", { inputMode: "text" })}
          </label>
      </PlanSection>

      <section>
        <h2 className="m-0 mb-2 text-[16px] font-semibold">What will change</h2>
        {changes.length === 0 ? (
          <p className="dash-muted m-0">
            {checked.ok
              ? "No changes."
              : fixIds.length > 0
                ? `Fix the fields marked in ${listTitles(fixIds, mode)} first.`
                : "Fix the highlighted fields to see the changes."}
          </p>
        ) : (
          <ul className="m-0 list-none p-0">
            {changes.map((c) => (
              <li key={c.fieldPath}>
                {fieldLabel(c.fieldPath, names)}{" "}
                <span className="dash-muted">
                  {changeLabel(c.fieldPath, c.oldValue, c.newValue, names)}
                </span>
              </li>
            ))}
          </ul>
        )}
        {changes.length > 0 && trainingWarnings.length > 0 ? (
          <ul className="dash-err m-0 mt-3 list-none p-0" aria-label="Training warnings">
            {trainingWarnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        ) : null}
        {changes.length > 0 && supplementWarnings.length > 0 ? (
          <ul className="dash-err m-0 mt-3 list-none p-0" aria-label="Supplements warnings">
            {supplementWarnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        ) : null}
        {changes.length > 0 && dayNoteWarnings.length > 0 ? (
          <ul className="dash-err m-0 mt-3 list-none p-0" aria-label="Day notes warnings">
            {dayNoteWarnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        ) : null}
        {changes.length > 0 && dashWarnings.length > 0 ? (
          <ul className="dash-err m-0 mt-3 list-none p-0" aria-label="Dashboard details warnings">
            {dashWarnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        ) : null}
        {changes.length > 0 && textWarnings.length > 0 ? (
          <ul className="dash-err m-0 mt-3 list-none p-0" aria-label="Standard texts warnings">
            {textWarnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        ) : null}
      </section>

      <section className="flex max-w-[620px] flex-col gap-2">
        <label htmlFor="reason" className="text-[16px] font-semibold">
          Why <span className="dash-muted text-[13px] font-normal">(optional, private)</span>
        </label>
        <textarea
          id="reason"
          name="reason"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          maxLength={500}
          rows={3}
          className="dash-input h-auto py-2"
        />
      </section>

      <div className="flex flex-wrap items-center gap-4">
        <button type="submit" className="dash-btn dash-btn-primary" disabled={pending || (changes.length === 0 && !hasErrors)}>
          {pending ? "Saving" : "Save plan"}
        </button>
        <div role="status" aria-live="polite">
          {fixAsked && fixIds.length > 0 ? (
            <span className="dash-err">Fix the fields marked in {listTitles(fixIds, mode)}.</span>
          ) : (
            <>
              {state.status === "saved" ? <span className="text-[var(--color-status-done)]">{state.message}</span> : null}
              {state.status === "error" ? <span className="dash-err">{state.message}</span> : null}
            </>
          )}
        </div>
      </div>
    </form>
  );
}
