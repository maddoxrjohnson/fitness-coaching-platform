"use client";

import { useActionState, useState } from "react";
import type { SettingsFormState } from "@/app/app/form-state";
import { FormMessage, submitWithoutReset } from "./checkins/form-bits";

/** Deletes one thing by its id, folded away behind a typed confirm: `matches` says when what was typed opens the button. */
export default function ConfirmDeleteForm({
  id,
  action,
  summary,
  text,
  ask,
  matches,
}: {
  id: string;
  action: (prev: SettingsFormState, data: FormData) => Promise<SettingsFormState>;
  summary: string;
  /** What goes with it. */
  text: string;
  /** The box's label: what to type. */
  ask: string;
  matches: (typed: string) => boolean;
}) {
  const [state, formAction, pending] = useActionState(action, { status: "idle" } as SettingsFormState);
  const [typed, setTyped] = useState("");

  return (
    <details>
      <summary className="dash-muted cursor-pointer text-[13px] underline underline-offset-4">{summary}</summary>
      <form onSubmit={submitWithoutReset(formAction)} className="mt-3 flex flex-col gap-3">
        <p className="dash-muted m-0 max-w-[60ch] text-[13px]">{text}</p>
        <input type="hidden" name="id" value={id} />
        <label className="flex w-[320px] max-w-full flex-col gap-1">
          <span className="dash-muted text-[13px]">{ask}</span>
          <input className="dash-input" name="confirmName" autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} />
        </label>
        <div>
          <button type="submit" className="dash-btn dash-btn-danger" disabled={pending || !matches(typed)}>
            {pending ? "Deleting" : "Delete"}
          </button>
        </div>
        <FormMessage state={state} />
      </form>
    </details>
  );
}
