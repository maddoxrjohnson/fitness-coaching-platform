"use client";

import { useActionState, useState } from "react";
import type { SettingsFormState } from "@/app/app/checkin-actions";
import { deleteQuestionAction, deleteWaitlistAction } from "@/app/app/question-actions";
import { confirmsDelete, DELETE_WORD } from "@/lib/people/confirm-name";
import { FormMessage, submitWithoutReset } from "../checkins/form-bits";

const KINDS = {
  question: { action: deleteQuestionAction, summary: "Delete this question", text: "Deletes this question. This cannot be undone." },
  waitlist: {
    action: deleteWaitlistAction,
    summary: "Delete this waitlist entry",
    text: "Deletes this waitlist entry, with its intake answers and signed waiver. This cannot be undone.",
  },
};

/**
 * Deletes one question, or one waitlist entry (`kind` "waitlist"), behind a type-the-name confirm, as
 * DeleteApplicationForm does for an application; the word "delete" works too (confirmsDelete).
 */
export default function DeleteQuestionForm({ id, name, kind = "question" }: { id: string; name: string; kind?: keyof typeof KINDS }) {
  const k = KINDS[kind];
  const [state, formAction, pending] = useActionState(k.action, { status: "idle" } as SettingsFormState);
  const [typed, setTyped] = useState("");
  const matches = confirmsDelete(typed, name);

  return (
    <details>
      <summary className="dash-muted cursor-pointer text-[13px] underline underline-offset-4">{k.summary}</summary>
      <form onSubmit={submitWithoutReset(formAction)} className="mt-3 flex flex-col gap-3">
        <p className="dash-muted m-0 max-w-[60ch] text-[13px]">{k.text}</p>
        <input type="hidden" name="id" value={id} />
        <label className="flex w-[320px] max-w-full flex-col gap-1">
          <span className="dash-muted text-[13px]">Type {name}, or the word {DELETE_WORD}, to confirm</span>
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
