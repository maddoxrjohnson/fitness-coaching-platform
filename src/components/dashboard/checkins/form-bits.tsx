import { type FormEvent, startTransition } from "react";
import type { SettingsFormState } from "@/app/app/form-state";

/**
 * Submits a form to a `useActionState` action without React's automatic form reset. That reset runs the native
 * form.reset(), which puts checkboxes, radios and selects back to how they first rendered even when they are controlled.
 */
export function submitWithoutReset(action: (data: FormData) => void) {
  return (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    startTransition(() => action(data));
  };
}

/** Props that tie a field to its error message, for screen readers. */
export function fieldProps(state: SettingsFormState, form: string, k: string) {
  return {
    "aria-invalid": state.errors?.[k] ? true : undefined,
    "aria-describedby": state.errors?.[k] ? `err-${form}-${k}` : undefined,
  };
}

export function FieldError({ state, form, k }: { state: SettingsFormState; form: string; k: string }) {
  return state.errors?.[k] ? (
    <div className="dash-err" id={`err-${form}-${k}`}>
      {state.errors[k]}
    </div>
  ) : null;
}

/** An alert when the form failed and nothing otherwise, for controls whose success shows on the page by itself. */
export function FormError({ state }: { state: { status: string; message?: string } }) {
  return state.status === "error" ? (
    <p role="alert" className="dash-err m-0">
      {state.message}
    </p>
  ) : null;
}

/** The form's outcome: a status line when saved, an alert when not. */
export function FormMessage({ state }: { state: SettingsFormState }) {
  if (state.status === "idle") return null;
  return state.status === "error" ? (
    <FormError state={state} />
  ) : (
    <div role="status" className="dash-muted m-0 text-[13px]">
      <p className="m-0">{state.message}</p>
      {state.command ? <code className="mt-1 block break-all text-[12px]">{state.command}</code> : null}
    </div>
  );
}
