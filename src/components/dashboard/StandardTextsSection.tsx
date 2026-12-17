"use client";

import { fieldLabel } from "@/lib/plan/labels";
import { STANDARD_TEXT_FIELDS, type StandardTextField, applyDefault, fillEmptyFromDefaults, textAt, textsFrom } from "@/lib/plan/standard-texts";
import type { StandardTextsContent } from "@/lib/plan/types";

const MANAGED = "standardTexts.managed";
const pathOf = (f: StandardTextField) => `standardTexts.${f}`;

/**
 * The plan editor's standard texts: the Dashboard's expectations and disclaimer, the Daily Tracker's notes boxes and
 * the day tabs' overview and note lines. The plan form keeps the state and submits it; this only reads and sets the
 * form's values by path (`standardTexts.noteLines.3`). Turning the switch on fills every empty box from the coach's
 * defaults, and each box can take its default by hand.
 */
export default function StandardTextsSection({
  get,
  set,
  edited,
  errors,
  defaults,
}: {
  get: (path: string) => string;
  set: (...pairs: [string, string][]) => void;
  /** Whether a field differs from the saved plan, to mark it as the form's own fields are. */
  edited: (path: string) => true | undefined;
  errors: Record<string, string>;
  /** The coach's default texts, from the Settings page. */
  defaults: StandardTextsContent;
}) {
  const managed = get(MANAGED) === "true";

  // The texts as the form holds them now, and the pairs that set the boxes that differ in `next`.
  const current = () => textsFrom((f) => get(pathOf(f)));
  const changedPairs = (next: StandardTextsContent) =>
    STANDARD_TEXT_FIELDS.filter((f) => textAt(next, f) !== get(pathOf(f))).map((f): [string, string] => [pathOf(f), textAt(next, f)]);

  const toggle = (on: boolean) =>
    set([MANAGED, on ? "true" : "false"], ...(on ? changedPairs(fillEmptyFromDefaults(current(), defaults)) : []));

  const err = (path: string) =>
    errors[path] ? (
      <div id={`err-${path}`} className="dash-err">
        {errors[path]}
      </div>
    ) : null;
  const describedBy = (path: string, note?: string) => [note, errors[path] ? `err-${path}` : undefined].filter(Boolean).join(" ") || undefined;

  const box = (f: StandardTextField, rows?: number) => {
    const path = pathOf(f);
    const label = fieldLabel(path);
    const isDefault = get(path) === textAt(defaults, f);
    const props = {
      id: `field-${path}`,
      className: "dash-input",
      name: path,
      "data-changed": edited(path),
      value: get(path),
      "aria-invalid": errors[path] ? true : undefined,
      "aria-describedby": describedBy(path),
    };
    return (
      <div key={path} className="flex flex-col gap-1">
        <div className="flex items-end justify-between gap-2">
          <label htmlFor={props.id} className="dash-muted text-[13px]">
            {label}
          </label>
          <button
            type="button"
            className="dash-btn dash-btn-ghost !h-[32px] !px-3"
            disabled={isDefault}
            onClick={() => {
              set(...changedPairs(applyDefault(current(), defaults, f)));
              // The button disables itself once the box holds its default, which would drop the focus; keep it on the box.
              requestAnimationFrame(() => document.getElementById(props.id)?.focus());
            }}
            aria-label={`Use default for ${label}`}
          >
            Use default
          </button>
        </div>
        {rows ? (
          <textarea {...props} rows={rows} onChange={(e) => set([path, e.target.value])} />
        ) : (
          <input {...props} inputMode="text" onChange={(e) => set([path, e.target.value])} />
        )}
        {err(path)}
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-4">

      <div className="flex max-w-[720px] flex-col gap-1">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={managed}
            onChange={(e) => toggle(e.target.checked)}
            aria-invalid={errors[MANAGED] ? true : undefined}
            aria-describedby={describedBy(MANAGED, "standard-texts-managed-note")}
          />
          Write these texts to the client&apos;s sheet
        </label>
        <p id="standard-texts-managed-note" className="dash-muted m-0 text-[13px]">
          {managed
            ? "On: Update sheet writes these to the Dashboard, Daily Tracker and day tabs."
            : "Off: these texts on the sheet are left alone. Saved here, not written. Turning this on fills empty boxes from your defaults."}
        </p>
        {err(MANAGED)}
      </div>

      <fieldset className="m-0 flex min-w-0 max-w-[720px] flex-col gap-3 border-0 p-0">
        <legend className="mb-1 p-0 text-[13px] font-semibold">Dashboard</legend>
        {STANDARD_TEXT_FIELDS.filter((f) => f.startsWith("expectations.")).map((f) => box(f))}
        {box("disclaimer", 5)}
      </fieldset>

      <fieldset className="m-0 flex min-w-0 max-w-[720px] flex-col gap-3 border-0 p-0">
        <legend className="mb-1 p-0 text-[13px] font-semibold">Daily Tracker</legend>
        {(["trackerNotes.log", "trackerNotes.meals", "trackerNotes.activity"] as const).map((f) => box(f, 6))}
      </fieldset>

      <fieldset className="m-0 flex min-w-0 max-w-[720px] flex-col gap-3 border-0 p-0">
        <legend className="mb-1 p-0 text-[13px] font-semibold">Day tabs</legend>
        {box("overview", 5)}
        {STANDARD_TEXT_FIELDS.filter((f) => f.startsWith("noteLines.")).map((f) => box(f))}
      </fieldset>
    </div>
  );
}
