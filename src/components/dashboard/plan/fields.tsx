import type { ReactNode } from "react";

/** The plan form's values as its sections use them: read and set by path (`supplements.rows.0.name`). */
export type PlanEditor = {
  get: (path: string) => string;
  /** Sets every pair at once. */
  set: (...pairs: [string, string][]) => void;
  /** Whether a field differs from the saved plan. */
  edited: (path: string) => true | undefined;
  /** What is wrong, by field path. */
  errors: Record<string, string>;
};

/** The ids that describe a field: its note, if it has one, and its error while there is one. */
export const describedBy = (errors: Record<string, string>, path: string, note?: string) =>
  [note, errors[path] ? `err-${path}` : undefined].filter(Boolean).join(" ") || undefined;

export function FieldError({ errors, path }: { errors: Record<string, string>; path: string }) {
  return errors[path] ? (
    <div id={`err-${path}`} className="dash-err">
      {errors[path]}
    </div>
  ) : null;
}

/** A one-line box with its error. `kind` picks the keyboard a phone shows, or the browser's date picker. */
export function PlanInput({
  get,
  set,
  edited,
  errors,
  path,
  label,
  kind = "decimal",
  list,
  note,
}: PlanEditor & { path: string; label: string; kind?: "date" | "decimal" | "numeric" | "text"; list?: string; note?: string }) {
  return (
    <>
      <input
        className="dash-input"
        name={path}
        data-changed={edited(path)}
        type={kind === "date" ? "date" : undefined}
        inputMode={kind === "date" ? undefined : kind}
        list={list}
        value={get(path)}
        onChange={(e) => set([path, e.target.value])}
        aria-invalid={errors[path] ? true : undefined}
        aria-label={label}
        aria-describedby={describedBy(errors, path, note)}
      />
      <FieldError errors={errors} path={path} />
    </>
  );
}

/** A dropdown with its error. */
export function PlanSelect({
  get,
  set,
  edited,
  errors,
  path,
  label,
  className = "dash-input",
  onPick,
  beside,
  children,
}: PlanEditor & {
  path: string;
  label: string;
  className?: string;
  /** What picking an option does, when it is more than setting this field. */
  onPick?: (value: string) => void;
  /** Shown between the box and its error. */
  beside?: ReactNode;
  /** The options. */
  children: ReactNode;
}) {
  return (
    <>
      <select
        className={className}
        name={path}
        data-changed={edited(path)}
        value={get(path)}
        onChange={(e) => (onPick ? onPick(e.target.value) : set([path, e.target.value]))}
        aria-label={label}
        aria-invalid={errors[path] ? true : undefined}
        aria-describedby={describedBy(errors, path)}
      >
        {children}
      </select>
      {beside}
      <FieldError errors={errors} path={path} />
    </>
  );
}

/** The switch that says whether Update sheet writes a section to the client's sheet, with a line on what it does now. */
export function ManagedSwitch({
  get,
  set,
  errors,
  path,
  label,
  noteId,
  on,
  off,
  onToggle = (next) => set([path, next ? "true" : "false"]),
}: Omit<PlanEditor, "edited"> & {
  path: string;
  label: string;
  noteId: string;
  /** The line under the switch while it is on, and while it is off. */
  on: string;
  off: string;
  onToggle?: (next: boolean) => void;
}) {
  const checked = get(path) === "true";
  return (
    <div className="flex max-w-[720px] flex-col gap-1">
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => onToggle(e.target.checked)}
          aria-invalid={errors[path] ? true : undefined}
          aria-describedby={describedBy(errors, path, noteId)}
        />
        {label}
      </label>
      <p id={noteId} className="dash-muted m-0 text-[13px]">
        {checked ? on : off}
      </p>
      <FieldError errors={errors} path={path} />
    </div>
  );
}

/** A row of day tabs, each saying when its day needs a fix. */
export function DayTabs<D extends string>({
  label,
  days,
  active,
  nameOf,
  hasError,
  onPick,
  children,
}: {
  label: string;
  days: readonly D[];
  active: D;
  nameOf: (day: D) => string;
  hasError: (day: D) => boolean;
  onPick: (day: D) => void;
  /** Shown after the tabs. */
  children?: ReactNode;
}) {
  return (
    <div role="tablist" aria-label={label} className="flex flex-wrap items-center gap-2">
      {days.map((d) => (
        <button key={d} type="button" role="tab" aria-selected={d === active} className="dash-tab" onClick={() => onPick(d)}>
          {nameOf(d)}
          {hasError(d) ? " (needs a fix)" : ""}
        </button>
      ))}
      {children}
    </div>
  );
}
