"use client";

import { type FormEvent, startTransition, useActionState, useRef, useState } from "react";
import { saveStandardTextDefaultsAction } from "@/app/app/actions";
import type { SettingsFormState } from "@/app/app/form-state";
import { fieldLabel } from "@/lib/plan/labels";
import { MASTER_STANDARD_TEXTS } from "@/lib/plan/standard-texts-master";
import type { StandardTextsContent } from "@/lib/plan/types";
import { FieldError, FormMessage, fieldProps } from "./checkins/form-bits";
import { useOnChange } from "./use-on-change";

const FORM = "std";
type TrackerKey = keyof StandardTextsContent["trackerNotes"];

/** The coach's standard-text defaults: the boxes new plans start from, grouped as they sit on the sheet. */
export default function StandardTextsDefaultsForm({ current }: { current: StandardTextsContent }) {
  const [state, formAction, pending] = useActionState(saveStandardTextDefaultsAction, { status: "idle" } as SettingsFormState);
  // Submitted from this state, never read back from the DOM: React resets a form's fields after its action runs.
  const [texts, setTexts] = useState<StandardTextsContent>(current);
  // The Save button is disabled while it saves, which drops focus; the outcome takes it, and is scrolled into view
  // below this long form.
  const result = useRef<HTMLDivElement>(null);
  useOnChange(state, () => {
    if (state.status !== "idle") result.current?.focus();
  });

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData();
    data.set("texts", JSON.stringify(texts));
    startTransition(() => formAction(data));
  };
  const setLine = (k: "expectations" | "noteLines", i: number, v: string) =>
    setTexts((t) => ({ ...t, [k]: t[k].map((old, j) => (j === i ? v : old)) }));
  const setTracker = (k: TrackerKey, v: string) => setTexts((t) => ({ ...t, trackerNotes: { ...t.trackerNotes, [k]: v } }));

  const line = (k: "expectations" | "noteLines", i: number) => {
    const path = `${k}.${i}`;
    return (
      <label key={path} className="flex flex-col gap-1">
        <span className="dash-muted text-[13px]">{fieldLabel(`standardTexts.${path}`)}</span>
        <input className="dash-input" value={texts[k][i]} onChange={(e) => setLine(k, i, e.target.value)} {...fieldProps(state, FORM, path)} />
        <FieldError state={state} form={FORM} k={path} />
      </label>
    );
  };
  const box = (path: string, value: string, onChange: (v: string) => void, rows: number) => (
    <label key={path} className="flex flex-col gap-1">
      <span className="dash-muted text-[13px]">{fieldLabel(`standardTexts.${path}`)}</span>
      <textarea className="dash-input" rows={rows} value={value} onChange={(e) => onChange(e.target.value)} {...fieldProps(state, FORM, path)} />
      <FieldError state={state} form={FORM} k={path} />
    </label>
  );

  return (
    <form onSubmit={submit} className="flex max-w-[720px] flex-col gap-5">
      <fieldset className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
        <legend className="mb-1 p-0 text-[13px] font-semibold">Dashboard</legend>
        {texts.expectations.map((_, i) => line("expectations", i))}
        {box("disclaimer", texts.disclaimer, (v) => setTexts((t) => ({ ...t, disclaimer: v })), 5)}
      </fieldset>

      <fieldset className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
        <legend className="mb-1 p-0 text-[13px] font-semibold">Daily Tracker</legend>
        {(["log", "meals", "activity"] as const).map((k) => box(`trackerNotes.${k}`, texts.trackerNotes[k], (v) => setTracker(k, v), 6))}
      </fieldset>

      <fieldset className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
        <legend className="mb-1 p-0 text-[13px] font-semibold">Day tabs</legend>
        {box("overview", texts.overview, (v) => setTexts((t) => ({ ...t, overview: v })), 5)}
        {texts.noteLines.map((_, i) => line("noteLines", i))}
      </fieldset>

      <div className="flex flex-wrap gap-2">
        <button type="submit" className="dash-btn dash-btn-primary" disabled={pending}>
          Save standard texts
        </button>
        <button type="button" className="dash-btn dash-btn-ghost" disabled={pending} onClick={() => setTexts(structuredClone(MASTER_STANDARD_TEXTS))}>
          Reset to master text
        </button>
      </div>
      <p className="dash-muted m-0 text-[13px]">Reset isn&apos;t saved until you press Save.</p>
      <div ref={result} tabIndex={-1}>
        <FormMessage state={state} />
      </div>
    </form>
  );
}
