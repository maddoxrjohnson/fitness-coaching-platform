"use client";

import { useActionState, useState } from "react";
import { deleteApplicationAction } from "@/app/app/actions";
import type { SettingsFormState } from "@/app/app/checkin-actions";
import { normalName } from "@/lib/people/confirm-name";
import { FormMessage, submitWithoutReset } from "../checkins/form-bits";

/** Deletes an applicant who never became a client, behind a type-the-name confirm. */
export default function DeleteApplicationForm({ id, name }: { id: string; name: string }) {
  const [state, formAction, pending] = useActionState(deleteApplicationAction, { status: "idle" } as SettingsFormState);
  const [typed, setTyped] = useState("");
  const matches = normalName(typed) !== "" && normalName(typed) === normalName(name);

  return (
    <details>
      <summary className="dash-muted cursor-pointer text-[13px] underline underline-offset-4">Delete this application</summary>
      <form onSubmit={submitWithoutReset(formAction)} className="mt-3 flex flex-col gap-3">
        <p className="dash-muted m-0 max-w-[60ch] text-[13px]">
          Deletes this application, any other application with the same email, and any checkout they started but did not pay. This cannot be
          undone.
        </p>
        <input type="hidden" name="id" value={id} />
        <label className="flex w-[320px] max-w-full flex-col gap-1">
          <span className="dash-muted text-[13px]">Type {name} to confirm</span>
          <input className="dash-input" name="confirmName" autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} />
        </label>
        <div>
          <button type="submit" className="dash-btn dash-btn-danger" disabled={pending || !matches}>
            {pending ? "Deleting" : "Delete"}
          </button>
        </div>
        <FormMessage state={state} />
      </form>
    </details>
  );
}
