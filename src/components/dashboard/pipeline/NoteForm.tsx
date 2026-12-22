"use client";

import { useActionState } from "react";
import { saveApplicationNoteAction } from "@/app/app/pipeline-actions";
import type { SettingsFormState } from "@/app/app/form-state";
import { MAX_COACH_NOTE } from "@/lib/applications/validate";
import { FormMessage, submitWithoutReset } from "../checkins/form-bits";
import { useSavedValue } from "../use-saved-value";

/** The coach's private note on an application. Only shown in the coach app. */
export default function NoteForm({ id, current }: { id: string; current: string | null }) {
  const [state, formAction, pending] = useActionState(saveApplicationNoteAction, { status: "idle" } as SettingsFormState);
  const [note, setNote] = useSavedValue(current ?? "", pending);

  return (
    <form onSubmit={submitWithoutReset(formAction)} className="flex flex-col gap-2">
      <input type="hidden" name="id" value={id} />
      <label className="flex flex-col gap-1">
        <span className="dash-muted text-[13px]">My note (private)</span>
        <textarea
          className="dash-input min-h-[72px]"
          name="note"
          rows={3}
          maxLength={MAX_COACH_NOTE}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      <div>
        <button type="submit" className="dash-btn dash-btn-ghost" disabled={pending}>
          Save note
        </button>
      </div>
      <FormMessage state={state} />
    </form>
  );
}
