import type { ReactNode } from "react";

/** What a field's control takes from Field: its id, the hint and error it is described by, and whether it has an error. */
type ControlProps = { id: string; describedBy?: string; invalid?: true };

/** A field with its label above, its hint, and its error below; `name` is the control's id, and the hint's and error's ids start with it. */
export default function Field({ name, label, hint, error, children }: { name: string; label: string; hint?: string; error?: string; children: (control: ControlProps) => ReactNode }) {
  const ids = [hint ? `${name}-hint` : null, error ? `${name}-err` : null].filter(Boolean).join(" ");
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={name} className="text-[length:var(--text-body-sm)] font-medium">
        {label}
      </label>
      {hint ? (
        <span id={`${name}-hint`} className="text-[length:var(--text-caption)] font-medium text-[var(--color-text-muted)]">
          {hint}
        </span>
      ) : null}
      {children({ id: name, describedBy: ids || undefined, invalid: error ? true : undefined })}
      {error ? (
        <span id={`${name}-err`} className="apply-err">
          {error}
        </span>
      ) : null}
    </div>
  );
}
