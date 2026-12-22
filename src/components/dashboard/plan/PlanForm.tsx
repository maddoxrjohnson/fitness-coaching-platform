"use client";

import { type FormEvent, startTransition, useActionState, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { BankFood } from "@/lib/foodbank/store";
import type { SeasoningBlocks } from "@/lib/foodbank/seasoning";
import { diffPlans } from "@/lib/plan/diff";
import { type Values, dayNameIn, flattenValues, getAt, isEdited, setAt, toStrings } from "@/lib/plan/form";
import { type PlanFormState, reasonAfter } from "@/lib/plan/form-state";
import type { DayNames } from "@/lib/plan/labels";
import { type SectionId, dayHasError, editedSections, errorSections, listTitles, revealTarget, sectionTitle } from "@/lib/plan/sections";
import { DIETS, type DietKey, type Plan, type StandardTextsContent } from "@/lib/plan/types";
import { validatePlan } from "@/lib/plan/validate";
import CardioSection from "./CardioSection";
import DashboardSection from "./DashboardSection";
import DayNotesSection from "./DayNotesSection";
import type { PlanEditor } from "./fields";
import MealsSection from "./MealsSection";
import PlanChanges from "./PlanChanges";
import PlanSection from "./PlanSection";
import RotationSection from "./RotationSection";
import StandardTextsSection from "./StandardTextsSection";
import SupplementsSection from "./SupplementsSection";
import TrainingSection from "./TrainingSection";
import { usePlanValues } from "./use-plan-values";
import { useShownDays } from "./use-shown";

// One object for every render: the server returns what it is given, so a new one each time would look like a new save
// result whenever the form sets state while rendering, and render forever.
const IDLE: PlanFormState = { status: "idle" };

/**
 * The plan editor. It holds the whole plan as text values by path, checks and compares them on every edit, and saves
 * them; each section below only reads and sets the values of its part.
 */
export default function PlanForm({
  clientId,
  initial,
  stamp,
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
  /** Names the saved plan `initial` is (`planStamp`): a save over another one is refused, with a word on why. */
  stamp: string;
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
  const [reason, setReason] = useState("");
  const [day, setDay] = useState<DietKey>("high");
  const [state, formAction, pending] = useActionState(action, IDLE);
  const { values, setValues, dobFromIntake } = usePlanValues(initial, intakeDob, today, pending);
  // What was last submitted: the save's own field errors are shown while the form still holds exactly these values.
  const [submitted, setSubmitted] = useState<{ values: Values; reason: string } | null>(null);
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

  const knownTsp = useMemo(() => new Map(seasoning.tspOptions.map((o) => [o.label.toLowerCase(), o.label])), [seasoning]);
  const knownFoods = useMemo(() => new Set(foods.map((f) => f.name.toLowerCase())), [foods]);
  const checked = useMemo(() => validatePlan(values, { knownFoods, knownTsp, today }), [values, knownFoods, knownTsp, today]);
  // The editor checks as the save does; the save's errors are a backstop (say the date moved on), until the next edit.
  const serverErrors = state.status === "error" && submitted?.values === values ? (state.errors ?? {}) : {};
  const errors: Record<string, string> = { ...serverErrors, ...(checked.ok ? {} : checked.errors) };
  const plan = checked.ok ? checked.plan : null;
  const changes = plan ? diffPlans(initial, plan) : [];

  const get = (path: string) => getAt(values, path);
  const set = (...pairs: [string, string][]) => setValues((v) => setAt(v, ...pairs));
  const mode = getAt(values, "mode") === "macros" ? "macros" : "meals";
  const enabledDays = useShownDays(get, day, (d) => dayHasError(errors, d));
  const activeDay: DietKey = enabledDays.includes(day) ? day : "high";
  const names = Object.fromEntries(DIETS.map((d) => [d, dayNameIn(get, d)])) as DayNames;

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
    setReason(reasonAfter(state, reason, submitted?.reason ?? ""));
    if (state.status === "error" && submitted?.values === values && Object.keys(state.errors ?? {}).length > 0) revealErrors();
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

  // Submit from state, not from the DOM: React resets form fields after a form action, which would
  // snap the dropdowns back to their first option and make the next save overwrite the plan.
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pending) return;
    if (hasErrors) return revealErrors();
    if (changes.length === 0) return;
    setFixAsked(false);
    const data = new FormData();
    data.set("clientId", clientId);
    data.set("base", stamp);
    data.set("reason", reason);
    for (const [path, v] of flattenValues(values)) data.set(path, v);
    setSubmitted({ values, reason });
    startTransition(() => formAction(data));
  };

  const saved = useMemo(() => toStrings(initial) as Values, [initial]);
  const edited = (path: string) => (isEdited(saved, values, path) ? true : undefined);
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

  const editor: PlanEditor = { get, set, edited, errors };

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
        <MealsSection
          {...editor}
          values={values}
          setValues={setValues}
          plan={plan}
          mode={mode}
          day={activeDay}
          days={enabledDays}
          onDay={setDay}
          foods={foods}
          seasoning={seasoning}
        />
      </PlanSection>

      <PlanSection {...sectionProps("rotation")}>
        <RotationSection {...editor} />
      </PlanSection>

      <PlanSection {...sectionProps("training")}>
        <TrainingSection {...editor} exerciseNames={exerciseNames} />
      </PlanSection>

      <PlanSection {...sectionProps("supplements")}>
        <SupplementsSection {...editor} supplementNames={supplementNames} />
      </PlanSection>

      <PlanSection {...sectionProps("dayNotes")}>
        <DayNotesSection {...editor} />
      </PlanSection>

      <PlanSection {...sectionProps("dashboard")}>
        <DashboardSection
          {...editor}
          contact={contact}
          clientId={clientId}
          dobFromIntake={dobFromIntake}
        />
      </PlanSection>

      <PlanSection {...sectionProps("standardTexts")}>
        <StandardTextsSection {...editor} defaults={standardTextDefaults} />
      </PlanSection>

      <PlanSection {...sectionProps("cardio")}>
        <CardioSection {...editor} />
      </PlanSection>

      <PlanChanges saved={initial} plan={plan} changes={changes} names={names} fixIds={fixIds} mode={mode} />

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
